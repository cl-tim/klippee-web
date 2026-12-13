import { ShutdownDumpCollector } from "./shutdownDump";
import { buildDiagnosticSummary } from "./summary";
import { buildDiagnosticFindings, classifyDiagnosticLine, type ClassifiedLine } from "./diagnosticInterpretation";
import { difference, isNumber, numeric } from "./diagnosticNumbers";
import { inferSourceKind } from "./diagnosticSource";
import type {
  DiagnosticSeverity,
  IncidentContext,
  IncidentLine,
  KlippyEvent,
  KlippyLogAnalysis,
  KlippySession,
  KlippyStatsSample,
  LogSourceSummary,
  McuSummary,
  PrintOutcome,
  PrintRunSummary,
  SensorSummary,
  StatsFields,
} from "./types";
import { VendorProfileDetector } from "./vendorProfiles";
import { parsePersistentUsbRecord, persistentUsbMessage, type PersistentUsbEvidence } from "./persistentUsbEvidence";

export { inferSourceKind } from "./diagnosticSource";

const statsPattern = /^Stats\s+([0-9]+(?:\.[0-9]+)?):\s*(.*)$/;
const eventTimePattern = /\beventtime=([0-9]+(?:\.[0-9]+)?)/;
const fieldPattern = /([A-Za-z_][\w.-]*)=([^\s]+)/g;
const mcuCounterKeys = new Set([
  "bytes_invalid",
  "bytes_read",
  "bytes_retransmit",
  "bytes_write",
  "ready_bytes",
  "receive_seq",
  "retransmit_seq",
  "send_seq",
  "upcoming_bytes",
]);
const hostKeys = ["buffer_time", "cputime", "gcodein", "memavail", "print_stall", "print_time", "sysload"];
const defaultLimits: AnalyzerLimits = {
  incidentAfterLines: 12,
  incidentBeforeLines: 24,
  maxEvents: 20_000,
  maxIncidentContexts: 300,
  maxLineLength: 1_000_000,
  maxMcusPerSession: 32,
  maxSamplesPerSession: 20_000,
  maxSensorsPerSession: 64,
  maxShutdownDumps: 20,
  maxShutdownMessagesPerStream: 30,
};

export type AnalyzerLimits = {
  incidentAfterLines: number;
  incidentBeforeLines: number;
  maxEvents: number;
  maxIncidentContexts: number;
  maxLineLength: number;
  maxMcusPerSession: number;
  maxSamplesPerSession: number;
  maxSensorsPerSession: number;
  maxShutdownDumps: number;
  maxShutdownMessagesPerStream: number;
};

export type StreamingAnalyzerOptions = {
  byteSize?: number;
  fileName?: string;
  limits?: Partial<AnalyzerLimits>;
};

type MutableSession = {
  configSection: string | null;
  endLine: number;
  eventIndex: Map<string, KlippyEvent>;
  events: KlippyEvent[];
  inConfig: boolean;
  klipperVersion: string;
  mcuVersions: Record<string, string>;
  mcuNames: Set<string>;
  number: number;
  activePrint: MutablePrintRun | null;
  pendingPrintFile: { fileName: string; fileSize: number | null } | null;
  prints: MutablePrintRun[];
  reason: string;
  samples: KlippyStatsSample[];
  sampleStride: number;
  samplesSeen: number;
  sensorNames: Set<string>;
  shakeTune: KlippySession["shakeTune"];
  serialPaths: Record<string, string>;
  source: string;
  startLine: number;
  startMonotonicTime: number | null;
  startSystemTime: number | null;
  wallTime: string;
};

type MutablePrintRun = Omit<PrintRunSummary, "outcome" | "session"> & {
  lastError: { line: number; message: string; time: number | null } | null;
  lastInterruption: { line: number; message: string; time: number | null } | null;
  outcome: PrintOutcome;
};

type PendingIncident = IncidentContext & { remainingAfterLines: number };

export function analyzeKlippyLog(
  text: string,
  options: StreamingAnalyzerOptions = {},
): KlippyLogAnalysis {
  const analyzer = new StreamingKlippyLogAnalyzer(options);
  analyzer.beginSource({
    compressed: false,
    kind: inferSourceKind(options.fileName ?? "klippy.log"),
    lineCount: 0,
    name: options.fileName ?? "klippy.log",
    size: options.byteSize ?? new Blob([text]).size,
  });
  analyzer.pushChunk(text);
  analyzer.endSource();
  return analyzer.finish();
}

export class StreamingKlippyLogAnalyzer {
  private carry = "";
  private current: MutableSession | null = null;
  private currentSource: LogSourceSummary | null = null;
  private incidents: PendingIncident[] = [];
  private lastTime: number | null = null;
  private limits: AnalyzerLimits;
  private lineCount = 0;
  private pendingIncidents: PendingIncident[] = [];
  private recentCommands: string[] = [];
  private recentLines: IncidentLine[] = [];
  private sessions: MutableSession[] = [];
  private sources: LogSourceSummary[] = [];
  private usbEvents: PersistentUsbEvidence[] = [];
  private usbBootId: string | null = null;
  private sourceLine = 0;
  private shutdownCollector: ShutdownDumpCollector;
  private truncation = {
    droppedEvents: 0,
    droppedIncidentContexts: 0,
    droppedMcuNames: 0,
    droppedSamples: 0,
    droppedSensorNames: 0,
    droppedShutdownDumps: 0,
    droppedShutdownMessages: 0,
    longLines: 0,
  };
  private vendorDetector = new VendorProfileDetector();

  constructor(private options: StreamingAnalyzerOptions = {}) {
    this.limits = { ...defaultLimits, ...options.limits };
    this.shutdownCollector = new ShutdownDumpCollector({
      maxDumps: this.limits.maxShutdownDumps,
      maxMessagesPerStream: this.limits.maxShutdownMessagesPerStream,
    }, this.truncation);
  }

  beginSource(source: LogSourceSummary) {
    if (this.currentSource) this.endSource();
    if (this.current) {
      finalizeOpenPrint(this.current, "interrupted", "The log source ended before this print recorded a completion.", this.current.endLine, this.lastTime);
      this.current = null;
    }
    this.currentSource = { ...source, lineCount: 0 };
    this.sources.push(this.currentSource);
    this.sourceLine = 0;
    this.lastTime = null;
    this.carry = "";
    this.recentCommands = [];
    this.recentLines = [];
    this.usbBootId = null;
  }

  pushChunk(chunk: string) {
    if (!this.currentSource) throw new Error("beginSource must be called before pushChunk");
    const data = this.carry + chunk;
    let start = 0;
    for (let index = 0; index < data.length; index += 1) {
      const code = data.charCodeAt(index);
      if (code !== 10 && code !== 13) continue;
      if (code === 13 && index === data.length - 1) break;
      this.processPhysicalLine(data.slice(start, index));
      if (code === 13 && data.charCodeAt(index + 1) === 10) index += 1;
      start = index + 1;
    }
    this.carry = data.slice(start);
    if (this.carry.length > this.limits.maxLineLength) {
      this.processPhysicalLine(this.carry.slice(0, this.limits.maxLineLength));
      this.carry = "";
      this.truncation.longLines += 1;
    }
  }

  endSource() {
    if (!this.currentSource) return;
    if (this.carry.endsWith("\r")) this.carry = this.carry.slice(0, -1);
    if (this.carry) this.processPhysicalLine(this.carry);
    this.carry = "";
    this.pendingIncidents = [];
    this.currentSource = null;
  }

  finish(): KlippyLogAnalysis {
    if (this.currentSource) this.endSource();
    const retainedSessions = this.sessions.filter((session) => session.samples.length || session.events.length);
    const sessionNumbers = new Map(retainedSessions.map((session, index) => [session.number, index + 1]));
    const finalizedSessions = retainedSessions.map((session, index) => finalizeSession(session, index + 1));
    const shutdownDumps = this.shutdownCollector.finish(sessionNumbers);
    const events = finalizedSessions.flatMap((session) => session.events);
    const prints = finalizedSessions.flatMap((session) => session.prints);
    const usbEvidence = this.usbEvents.map((record) => ({ ...record, session: sessionNumbers.get(record.session) ?? record.session }));
    const findings = buildDiagnosticFindings(finalizedSessions, shutdownDumps, usbEvidence);
    const incidents = this.incidents.map((incident) => ({
      after: incident.after,
      anchor: incident.anchor,
      before: incident.before,
      category: incident.category,
      commandContext: incident.commandContext,
      session: sessionNumbers.get(incident.session) ?? incident.session,
      severity: incident.severity,
      source: incident.source,
      time: incident.time,
    }));
    return {
      bundle: null,
      byteSize: this.options.byteSize ?? this.sources.reduce((total, source) => total + source.size, 0),
      events,
      fileName: this.options.fileName ?? (this.sources.length === 1 ? this.sources[0]?.name : `${this.sources.length} log files`),
      findings,
      incidents,
      lineCount: this.lineCount,
      prints,
      sessions: finalizedSessions,
      shutdownDumps,
      sources: this.sources,
      summary: buildDiagnosticSummary(finalizedSessions, findings),
      truncation: this.truncation,
      vendors: this.vendorDetector.finish(),
    };
  }

  private startSession(line: number, reason: string) {
    if (this.current) {
      finalizeOpenPrint(this.current, "interrupted", "Klipper restarted before the print recorded a completion, cancellation, or explicit G-code error.", line - 1, this.lastTime);
      this.current.endLine = Math.max(this.current.endLine, line - 1);
    }
    this.current = createMutableSession(
      this.sessions.length + 1,
      line,
      reason,
      this.currentSource?.name ?? "klippy.log",
    );
    this.sessions.push(this.current);
    this.lastTime = null;
    return this.current;
  }

  private processPhysicalLine(rawLine: string) {
    if (!this.currentSource) return;
    this.sourceLine += 1;
    this.lineCount += 1;
    this.currentSource.lineCount += 1;
    const logicalLines = rawLine.split("\0");
    logicalLines.forEach((logicalLine, logicalIndex) => {
      const active = this.current ?? this.startSession(this.sourceLine, logicalIndex ? "concatenated log boundary" : "start of file");
      if (logicalIndex > 0 && (active.samples.length || active.events.length)) this.startSession(this.sourceLine, "concatenated log boundary");
      this.processLine(logicalLine, this.sourceLine);
    });
  }

  private processLine(rawLine: string, lineNumber: number) {
    if (!this.current) return;
    let line = rawLine.trim();
    if (!line) {
      this.current.endLine = lineNumber;
      return;
    }
    if (line.length > this.limits.maxLineLength) {
      line = line.slice(0, this.limits.maxLineLength);
      this.truncation.longLines += 1;
    }
    if (this.currentSource?.kind === "usb") {
      const record = parsePersistentUsbRecord(line);
      if (!record) return;
      if (this.usbBootId !== null && this.usbBootId !== record.bootId) this.current = this.startSession(lineNumber, "host boot changed");
      this.usbBootId = record.bootId;
      this.current.endLine = lineNumber;
      if (this.usbEvents.length >= this.limits.maxEvents) {
        this.truncation.droppedEvents += 1;
        return;
      }
      this.usbEvents.push({ ...record, line: lineNumber, source: this.currentSource.name, session: this.current.number });
      addEvent(this.current, lineNumber, record.monotonic, record.action === "remove" ? "warning" : "info", "communication",
        persistentUsbMessage(record), [], this.limits.maxEvents, this.truncation);
      return;
    }
    this.vendorDetector.observe(line);
    this.captureAfterContext(lineNumber, line);
    this.shutdownCollector.observe({
      line: lineNumber,
      session: this.current.number,
      source: this.currentSource?.name ?? this.current.source,
      text: line,
      time: this.lastTime,
    });

    const printerStart = /^Start printer at (.+?) \(/.exec(line);
    const printerStartAnchors = /^Start printer at (.+?) \(([0-9]+(?:\.[0-9]+)?)\s+([0-9]+(?:\.[0-9]+)?)\)\s*$/.exec(line);
    if (
      printerStart
      && this.current.startLine !== lineNumber
      && (this.current.samples.length > 0 || this.current.events.length > 0 || this.current.inConfig)
    ) {
      this.current = this.startSession(lineNumber, "printer start");
    }
    this.current.endLine = lineNumber;
    observeShakeTuneActivity(this.current, line, lineNumber, this.lastTime);

    const statsMatch = statsPattern.exec(line);
    if (statsMatch) {
      const time = Number(statsMatch[1]);
      if (this.lastTime !== null && time < this.lastTime - 5) this.current = this.startSession(lineNumber, "Stats time reset");
      const sample = parseStats(this.current, lineNumber, time, statsMatch[2], this.limits, this.truncation);
      detectCounterChanges(this.current, sample, this.limits.maxEvents, this.truncation);
      retainSample(this.current, sample, this.limits.maxSamplesPerSession, this.truncation);
      this.lastTime = time;
      this.rememberLine(lineNumber, line);
      return;
    }

    if (line === "===== Config file =====") {
      this.current.inConfig = true;
      this.current.configSection = null;
      this.rememberLine(lineNumber, line);
      return;
    }
    if (this.current.inConfig && line.startsWith("=======================")) {
      this.current.inConfig = false;
      this.current.configSection = null;
      this.rememberLine(lineNumber, line);
      return;
    }
    if (this.current.inConfig) {
      parseConfigLine(this.current, line);
      this.rememberLine(lineNumber, line);
      return;
    }

    if (printerStart) this.current.wallTime = printerStart[1];
    if (printerStartAnchors) {
      this.current.startSystemTime = Number(printerStartAnchors[2]);
      this.current.startMonotonicTime = Number(printerStartAnchors[3]);
    }
    if (line.startsWith("Git version:")) this.current.klipperVersion = line.slice(line.indexOf(":") + 1).trim().replace(/^'|'$/g, "");
    const loadedMcu = /^Loaded MCU '([^']+)'\s+\d+ commands \((.*)\)$/.exec(line);
    if (loadedMcu) this.current.mcuVersions[loadedMcu[1]] = loadedMcu[2];
    if (/^(?:Virtual sdcard|Upcoming \(|Dumping gcode input|gcode command)/i.test(line)) {
      this.recentCommands.push(line.slice(0, 500));
      if (this.recentCommands.length > 12) this.recentCommands.shift();
    }

    const classification = classifyDiagnosticLine(line);
    trackPrintState(this.current, line, lineNumber, this.lastTime, classification);
    if (classification) {
      const explicitTime = eventTimePattern.exec(line);
      const time = explicitTime ? Number(explicitTime[1]) : this.lastTime;
      addEvent(
        this.current,
        lineNumber,
        time,
        classification.severity,
        classification.category,
        line,
        classification.diagnosticIds,
        this.limits.maxEvents,
        this.truncation,
      );
      if (classification.severity === "critical" || classification.severity === "error") {
        this.startIncident(lineNumber, line, time, classification);
      }
    }
    this.rememberLine(lineNumber, line);
  }

  private rememberLine(line: number, text: string) {
    this.recentLines.push({ line, text: text.slice(0, 2_000) });
    if (this.recentLines.length > this.limits.incidentBeforeLines) this.recentLines.shift();
  }

  private startIncident(line: number, text: string, time: number | null, classification: ClassifiedLine) {
    if (!this.current || !this.currentSource) return;
    if (this.incidents.length >= this.limits.maxIncidentContexts) {
      this.truncation.droppedIncidentContexts += 1;
      return;
    }
    const incident: PendingIncident = {
      after: [],
      anchor: { line, text: text.slice(0, 2_000) },
      before: [...this.recentLines],
      category: classification.category,
      commandContext: [...this.recentCommands],
      remainingAfterLines: this.limits.incidentAfterLines,
      session: this.current.number,
      severity: classification.severity,
      source: this.currentSource.name,
      time,
    };
    this.incidents.push(incident);
    this.pendingIncidents.push(incident);
  }

  private captureAfterContext(line: number, text: string) {
    this.pendingIncidents.forEach((incident) => {
      if (incident.remainingAfterLines <= 0) return;
      incident.after.push({ line, text: text.slice(0, 2_000) });
      incident.remainingAfterLines -= 1;
    });
    this.pendingIncidents = this.pendingIncidents.filter((incident) => incident.remainingAfterLines > 0);
  }
}

function createMutableSession(number: number, line: number, reason: string, source: string): MutableSession {
  return {
    configSection: null,
    endLine: line,
    eventIndex: new Map(),
    events: [],
    inConfig: false,
    klipperVersion: "",
    mcuVersions: {},
    mcuNames: new Set(),
    number,
    activePrint: null,
    pendingPrintFile: null,
    prints: [],
    reason,
    samples: [],
    sampleStride: 1,
    samplesSeen: 0,
    sensorNames: new Set(),
    shakeTune: {
      commands: [],
      frequencySamples: 0,
      lastFrequencyHz: null,
      lastFrequencyLine: null,
      maximumFrequencyHz: null,
      version: "",
    },
    serialPaths: {},
    source,
    startLine: line,
    startMonotonicTime: null,
    startSystemTime: null,
    wallTime: "",
  };
}

function observeShakeTuneActivity(
  session: MutableSession,
  line: string,
  lineNumber: number,
  fallbackTime: number | null,
) {
  const version = /Shake&Tune version:\s*(v?[0-9][^\s]*)/i.exec(line);
  if (version) session.shakeTune.version = version[1];

  const command = /"script"\s*:\s*"(COMPARE_BELTS_RESPONSES|AXES_SHAPER_CALIBRATION|AXES_MAP_CALIBRATION|CREATE_VIBRATIONS_PROFILE)\b[^"]*"/i.exec(line)
    ?? /^(COMPARE_BELTS_RESPONSES|AXES_SHAPER_CALIBRATION|AXES_MAP_CALIBRATION|CREATE_VIBRATIONS_PROFILE)\b/i.exec(line);
  if (command && session.shakeTune.commands.length < 20) {
    const receivedTime = /^Received\s+([0-9]+(?:\.[0-9]+)?):/.exec(line);
    const entry = {
      command: command[1].toUpperCase(),
      line: lineNumber,
      time: receivedTime ? Number(receivedTime[1]) : fallbackTime,
    };
    const previous = session.shakeTune.commands[session.shakeTune.commands.length - 1];
    if (!previous || previous.command !== entry.command || previous.line !== entry.line) {
      session.shakeTune.commands.push(entry);
    }
  }

  const frequency = /^Testing frequency:\s*([0-9]+(?:\.[0-9]+)?)\s*Hz/i.exec(line);
  if (!frequency) return;
  const value = Number(frequency[1]);
  session.shakeTune.frequencySamples += 1;
  session.shakeTune.lastFrequencyHz = value;
  session.shakeTune.lastFrequencyLine = lineNumber;
  session.shakeTune.maximumFrequencyHz = Math.max(session.shakeTune.maximumFrequencyHz ?? value, value);
}

function trackPrintState(
  session: MutableSession,
  line: string,
  lineNumber: number,
  time: number | null,
  classification: ClassifiedLine | null,
) {
  const opened = /^File opened:\s*(.+?)\s+Size:(\d+)\s*$/i.exec(line);
  if (opened) {
    finalizeOpenPrint(session, "interrupted", "A different print file was selected before this print recorded a completion.", lineNumber, time);
    session.pendingPrintFile = { fileName: opened[1], fileSize: Number(opened[2]) };
    return;
  }

  const started = /^Starting SD card print \(position (\d+)\)/i.exec(line);
  if (started) {
    const position = Number(started[1]);
    if (session.activePrint && session.activePrint.outcome === "paused") {
      session.activePrint.outcome = "unknown";
      session.activePrint.reason = "";
      session.activePrint.endLine = null;
      session.activePrint.endPosition = null;
      session.activePrint.endTime = null;
      session.activePrint.lastError = null;
      return;
    }
    finalizeOpenPrint(session, "interrupted", "Another print started before this print recorded a completion.", lineNumber, time);
    const selected = session.pendingPrintFile;
    const print: MutablePrintRun = {
      endLine: null,
      endPosition: null,
      endTime: null,
      fileName: selected?.fileName ?? "Unknown file",
      fileSize: selected?.fileSize ?? null,
      lastError: null,
      lastInterruption: null,
      outcome: "unknown",
      progress: null,
      reason: "",
      source: session.source,
      startLine: lineNumber,
      startPosition: position,
      startTime: time,
    };
    session.activePrint = print;
    session.prints.push(print);
    return;
  }

  const active = session.activePrint;
  if (!active) return;

  if (/Filament Sensor .*runout event detected/i.test(line)) {
    active.lastInterruption = { line: lineNumber, message: line, time };
  } else if (/action:paused|Print already paused/i.test(line)) {
    active.lastInterruption = { line: lineNumber, message: line, time };
  } else if (/action:resumed/i.test(line)) {
    active.lastInterruption = null;
  } else if (/action:cancel(?:led)?\b|Cancelling print|Canceling print/i.test(line)) {
    closePrint(active, "cancelled", "The print was cancelled by a user, macro, or connected client.", lineNumber, time);
    session.activePrint = null;
    return;
  }

  if (
    classification
    && classification.severity !== "info"
    && classification.category !== "lifecycle"
    && !classification.diagnosticIds.includes("requested-shutdown")
    && !classification.diagnosticIds.includes("filament-runout")
  ) {
    active.lastError = { line: lineNumber, message: line, time };
  }

  if (/^(?:Finished SD card print|Done printing file)$/i.test(line)) {
    closePrint(active, "complete", "Klipper reached the end of the selected G-code file.", lineNumber, time, active.fileSize);
    session.activePrint = null;
    return;
  }

  const exited = /^Exiting SD card print \(position (\d+)\)/i.exec(line);
  if (!exited) return;
  const position = Number(exited[1]);
  if (active.outcome === "complete") {
    closePrint(active, "complete", active.reason, lineNumber, time, position);
    session.activePrint = null;
  } else if (active.lastError) {
    closePrint(active, "failed", active.lastError.message, lineNumber, time, position);
    session.activePrint = null;
  } else {
    const interruption = active.lastInterruption;
    closePrint(
      active,
      "paused",
      interruption ? `Print paused after: ${interruption.message}` : "Klipper exited the virtual SD worker without recording completion or an error.",
      lineNumber,
      time,
      position,
    );
  }
}

function closePrint(
  print: MutablePrintRun,
  outcome: PrintOutcome,
  reason: string,
  line: number,
  time: number | null,
  position: number | null = print.endPosition,
) {
  print.endLine = line;
  print.endPosition = position;
  print.endTime = time;
  print.outcome = outcome;
  print.progress = position !== null && print.fileSize ? Math.min(1, Math.max(0, position / print.fileSize)) : null;
  print.reason = reason;
}

function finalizeOpenPrint(
  session: MutableSession,
  outcome: PrintOutcome,
  reason: string,
  line?: number,
  time: number | null = null,
) {
  if (!session.activePrint) return;
  if (session.activePrint.outcome !== "complete" && session.activePrint.outcome !== "cancelled" && session.activePrint.outcome !== "failed") {
    if (session.activePrint.lastError) {
      closePrint(
        session.activePrint,
        "failed",
        session.activePrint.lastError.message,
        session.activePrint.lastError.line,
        session.activePrint.lastError.time,
      );
    } else if (line === undefined) {
      session.activePrint.outcome = outcome;
      session.activePrint.reason = reason;
    } else {
      closePrint(session.activePrint, outcome, reason, line, time);
    }
  }
  session.activePrint = null;
}

function parseConfigLine(session: MutableSession, line: string) {
  const section = /^\[([^\]]+)\]$/.exec(line);
  if (section) {
    const mcu = /^mcu(?:\s+(.+))?$/i.exec(section[1]);
    session.configSection = mcu ? mcu[1] ?? "mcu" : section[1].toLowerCase() === "beacon" ? "beacon" : null;
    return;
  }
  if (session.configSection && /^serial\s*=/i.test(line)) {
    session.serialPaths[session.configSection] = line.slice(line.indexOf("=") + 1).trim();
  }
}

function parseStats(
  session: MutableSession,
  line: number,
  time: number,
  body: string,
  limits: AnalyzerLimits,
  truncation: KlippyLogAnalysis["truncation"],
): KlippyStatsSample {
  const sample: KlippyStatsSample = { host: {}, line, mcus: {}, sensors: {}, session: session.number, source: session.source, time };
  const segmentPattern = /([A-Za-z_][\w.-]*):\s+/g;
  const segments = [...body.matchAll(segmentPattern)];
  const prefixEnd = segments[0]?.index ?? body.length;
  Object.assign(sample.host, parseFields(body.slice(0, prefixEnd), new Set(hostKeys)));

  segments.forEach((segment, index) => {
    const start = (segment.index ?? 0) + segment[0].length;
    const end = segments[index + 1]?.index ?? body.length;
    const fields = parseFields(body.slice(start, end));
    if (Object.keys(fields).some((key) => mcuCounterKeys.has(key))) {
      if (session.mcuNames.has(segment[1]) || session.mcuNames.size < limits.maxMcusPerSession) {
        session.mcuNames.add(segment[1]);
        sample.mcus[segment[1]] = fields;
      } else {
        truncation.droppedMcuNames += 1;
      }
    }
    if ("temp" in fields || "target" in fields) {
      if (session.sensorNames.has(segment[1]) || session.sensorNames.size < limits.maxSensorsPerSession) {
        session.sensorNames.add(segment[1]);
        sample.sensors[segment[1]] = fields;
      } else {
        truncation.droppedSensorNames += 1;
      }
    }
    Object.entries(fields).forEach(([name, value]) => {
      if (name !== "temp" && /_(?:temp|temperature)$/.test(name) && typeof value === "number" && Number.isFinite(value)) {
        const sensorName = `${segment[1]} ${name}`;
        if (session.sensorNames.has(sensorName) || session.sensorNames.size < limits.maxSensorsPerSession) {
          session.sensorNames.add(sensorName);
          sample.sensors[sensorName] = { temp: value };
        } else {
          truncation.droppedSensorNames += 1;
        }
      }
    });
  });

  hostKeys.forEach((key) => {
    const match = new RegExp(`(?:^|\\s)${key}=([^\\s]+)`).exec(body);
    if (match) sample.host[key] = parseValue(match[1]);
  });
  return sample;
}

function parseFields(value: string, allowed?: Set<string>): StatsFields {
  const result: StatsFields = {};
  for (const match of value.matchAll(fieldPattern)) {
    if (!allowed || allowed.has(match[1])) result[match[1]] = parseValue(match[2]);
  }
  return result;
}

function parseValue(value: string): number | string {
  const normalized = value.replace(/,$/, "");
  const number = Number(normalized);
  return normalized !== "" && Number.isFinite(number) ? number : normalized;
}


function addEvent(
  session: MutableSession,
  line: number,
  time: number | null,
  severity: DiagnosticSeverity,
  category: KlippyEvent["category"],
  rawMessage: string,
  diagnosticIds: string[],
  maximumEvents: number,
  truncation: KlippyLogAnalysis["truncation"],
) {
  const message = rawMessage.replace(/\s+/g, " ").trim().slice(0, 1200);
  const key = `${severity}\0${category}\0${message}`;
  const existing = session.eventIndex.get(key);
  if (existing) {
    existing.count += 1;
    existing.lastLine = line;
    existing.lastTime = time ?? existing.lastTime;
    existing.diagnosticIds = [...new Set([...existing.diagnosticIds, ...diagnosticIds])];
    return;
  }
  if (session.eventIndex.size >= maximumEvents) {
    truncation.droppedEvents += 1;
    return;
  }
  const event: KlippyEvent = {
    category,
    count: 1,
    diagnosticIds: [...new Set(diagnosticIds)],
    firstLine: line,
    firstTime: time,
    lastLine: line,
    lastTime: time,
    message,
    session: session.number,
    severity,
    source: session.source,
  };
  session.eventIndex.set(key, event);
  session.events.push(event);
}

function detectCounterChanges(
  session: MutableSession,
  sample: KlippyStatsSample,
  maximumEvents: number,
  truncation: KlippyLogAnalysis["truncation"],
) {
  const previous = session.samples[session.samples.length - 1];
  if (!previous) return;
  Object.entries(sample.mcus).forEach(([name, fields]) => {
    const oldFields = previous.mcus[name];
    if (!oldFields) return;
    ([
      ["bytes_retransmit", "retransmitted bytes"],
      ["bytes_invalid", "invalid bytes"],
    ] as const).forEach(([key, label]) => {
      const before = numeric(oldFields[key]);
      const after = numeric(fields[key]);
      if (before !== null && after !== null && after > before) {
        addEvent(session, sample.line, sample.time, "warning", "communication", `MCU '${name}' ${label} increased by ${Math.round(after - before)} (${Math.round(before)} to ${Math.round(after)})`, ["serial-quality"], maximumEvents, truncation);
      }
    });
  });
}

function retainSample(
  session: MutableSession,
  sample: KlippyStatsSample,
  maximumSamples: number,
  truncation: KlippyLogAnalysis["truncation"],
) {
  session.samplesSeen += 1;
  session.samples.push(sample);
  if (session.samples.length <= maximumSamples) return;
  const previousLength = session.samples.length;
  const compacted = session.samples.filter((_, index) =>
    index === 0 || index === previousLength - 1 || index % 2 === 0);
  session.samples = compacted;
  session.sampleStride *= 2;
  truncation.droppedSamples += previousLength - compacted.length;
}

function finalizeSession(session: MutableSession, number: number): KlippySession {
  finalizeOpenPrint(
    session,
    "unknown",
    "The supplied log ended while this print was still active, so its final outcome is not recorded.",
    session.endLine,
    session.samples[session.samples.length - 1]?.time ?? null,
  );
  session.number = number;
  session.events.forEach((event) => { event.session = number; });
  session.samples.forEach((sample) => { sample.session = number; });
  const firstTime = session.samples[0]?.time ?? null;
  const lastTime = session.samples[session.samples.length - 1]?.time ?? null;
  const loads = session.samples.map((sample) => numeric(sample.host.sysload)).filter(isNumber);
  const memory = session.samples.map((sample) => numeric(sample.host.memavail)).filter(isNumber);
  const shutdown = session.events.find((event) => event.category === "shutdown");
  return {
    endLine: session.endLine,
    events: session.events.sort((left, right) => left.firstLine - right.firstLine),
    firstTime,
    host: {
      maxSystemLoad: loads.length ? Math.max(...loads) : null,
      minAvailableMemoryMib: memory.length ? Math.min(...memory) / 1024 : null,
    },
    klipperVersion: session.klipperVersion,
    lastTime,
    mcus: summarizeMcus(session),
    number,
    prints: session.prints.map((print) => ({
      endLine: print.endLine,
      endPosition: print.endPosition,
      endTime: print.endTime,
      fileName: print.fileName,
      fileSize: print.fileSize,
      outcome: print.outcome,
      progress: print.progress,
      reason: print.reason,
      session: number,
      source: print.source,
      startLine: print.startLine,
      startPosition: print.startPosition,
      startTime: print.startTime,
    })),
    reason: session.reason,
    samples: session.samples,
    sensors: summarizeSensors(session.samples),
    shakeTune: session.shakeTune,
    shutdownReason: shutdown?.message.replace(/^Transition to shutdown state:\s*/, "") ?? "",
    source: session.source,
    startLine: session.startLine,
    startMonotonicTime: session.startMonotonicTime,
    startSystemTime: session.startSystemTime,
    wallTime: session.wallTime,
  };
}

function summarizeMcus(session: MutableSession): McuSummary[] {
  const names = [...new Set(session.samples.flatMap((sample) => Object.keys(sample.mcus)))].sort();
  const firstShutdownLine = session.events
    .filter((event) => event.category === "shutdown" || event.diagnosticIds.includes("mcu-scheduling"))
    .reduce((earliest, event) => Math.min(earliest, event.firstLine), Infinity);
  return names.map((name) => {
    const observations = session.samples.filter((sample) => sample.mcus[name]);
    const first = observations[0];
    const last = observations[observations.length - 1];
    const preShutdown = observations.filter((sample) => sample.line <= firstShutdownLine);
    const preShutdownLast = preShutdown[preShutdown.length - 1] ?? first;
    const preShutdownFields = preShutdownLast.mcus[name];
    let lastActivityTime = first.time;
    let previousRead = numeric(first.mcus[name].bytes_read);
    let maxSequenceLag = 0;
    let maxQueuedBytes = 0;
    observations.forEach((sample) => {
      const fields = sample.mcus[name];
      const read = numeric(fields.bytes_read);
      if (read !== null && read !== previousRead) lastActivityTime = sample.time;
      previousRead = read;
      const lag = Math.max(0, (numeric(fields.send_seq) ?? 0) - (numeric(fields.receive_seq) ?? 0));
      maxSequenceLag = Math.max(maxSequenceLag, lag);
      maxQueuedBytes = Math.max(maxQueuedBytes, numeric(fields.upcoming_bytes) ?? 0);
    });
    const firstFields = first.mcus[name];
    const lastFields = last.mcus[name];
    return {
      finalSequenceLag: Math.max(0, (numeric(lastFields.send_seq) ?? 0) - (numeric(lastFields.receive_seq) ?? 0)),
      invalidBytesDelta: difference(firstFields.bytes_invalid, lastFields.bytes_invalid),
      lastActivityTime,
      maxQueuedBytes,
      maxSequenceLag,
      name,
      postShutdownInvalidBytesDelta: difference(preShutdownFields.bytes_invalid, lastFields.bytes_invalid),
      postShutdownRetransmittedBytesDelta: difference(preShutdownFields.bytes_retransmit, lastFields.bytes_retransmit),
      preShutdownInvalidBytesDelta: difference(firstFields.bytes_invalid, preShutdownFields.bytes_invalid),
      preShutdownRetransmittedBytesDelta: difference(firstFields.bytes_retransmit, preShutdownFields.bytes_retransmit),
      retransmittedBytesDelta: difference(firstFields.bytes_retransmit, lastFields.bytes_retransmit),
      samples: observations.length,
      serialPath: session.serialPaths[name] ?? "",
      stalledForSeconds: Math.max(0, last.time - lastActivityTime),
      version: session.mcuVersions[name] ?? "",
    };
  });
}

function summarizeSensors(samples: KlippyStatsSample[]): SensorSummary[] {
  const names = [...new Set(samples.flatMap((sample) => Object.keys(sample.sensors)))].sort();
  return names.flatMap((name) => {
    const values = samples.map((sample) => numeric(sample.sensors[name]?.temp)).filter(isNumber);
    if (!values.length) return [];
    return [{ final: values[values.length - 1], maximum: Math.max(...values), minimum: Math.min(...values), name, samples: values.length }];
  });
}
