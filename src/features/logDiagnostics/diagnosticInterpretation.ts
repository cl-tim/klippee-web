import { failureRules, matchingFailureRules, type FailureRule } from "./failureRules";
import { correlatePersistentUsbEvidence, type PersistentUsbEvidence } from "./persistentUsbEvidence";
import { difference, escapeRegExp, isNumber, numeric } from "./diagnosticNumbers";
import { inferSourceKind } from "./diagnosticSource";
import type { DiagnosticFinding, DiagnosticSeverity, FailureFamily, KlippyEvent, KlippySession, ShutdownDump } from "./types";

export type ClassifiedLine = {
  category: FailureFamily | "lifecycle" | "shutdown";
  diagnosticIds: string[];
  severity: DiagnosticSeverity;
};

const severityRank: Record<DiagnosticSeverity, number> = { critical: 0, error: 1, warning: 2, info: 3 };

export function classifyDiagnosticLine(line: string): ClassifiedLine | null {
  const rules = matchingFailureRules(line);
  const diagnosticIds = rules.map((rule) => rule.id);
  if (/^TMC '[^']+' reports (?:GSTAT|DRV_STATUS):\s*0+\b/i.test(line)) {
    return { category: "stepper", diagnosticIds: ["tmc-status-cleared"], severity: "info" };
  }
  if (line.startsWith("Transition to shutdown state:")) return { category: "shutdown", diagnosticIds, severity: "critical" };
  if (/MCU '[^']+' shutdown:/i.test(line)) {
    return { category: rules[0]?.family ?? "firmware", diagnosticIds, severity: "critical" };
  }
  if (rules.length) {
    const mostSevere = [...rules].sort((left, right) => severityRank[left.severity] - severityRank[right.severity])[0];
    return { category: mostSevere.family, diagnosticIds, severity: mostSevere.severity };
  }
  if (/action:(?:paused|resumed|cancel(?:led)?)\b|Print (?:already paused|is not paused, resume aborted)/i.test(line)) {
    return { category: "print", diagnosticIds, severity: "info" };
  }
  if (/^(?:SD busy|Printer not ready|SD write not supported)$/i.test(line)) {
    return { category: "print", diagnosticIds, severity: "warning" };
  }
  if (/^(?:Virtual sdcard|Upcoming \(|Dumping gcode input|gcode command)/i.test(line)) {
    return { category: "print", diagnosticIds, severity: "info" };
  }
  if (/Got error|Got EOF|Communication timeout|Timeout with MCU/i.test(line)) return { category: "communication", diagnosticIds, severity: "error" };
  if (/Traceback|CommandError:|Error:|Exception:|Unable to/i.test(line)) return { category: "software", diagnosticIds, severity: "error" };
  if (/warning|deprecated/i.test(line)) return { category: "software", diagnosticIds, severity: "warning" };
  if (/^(?:Loaded MCU|Configured MCU|Git version:|Start printer at|Starting Klippy|Restarting printer|Starting SD card print|Finished SD card print|Exiting SD card print|Done printing file|File opened:|File selected|SAVE_CONFIG to |Printer is ready|Printer is shutdown|Klipper state:)/.test(line)) {
    return { category: "lifecycle", diagnosticIds, severity: "info" };
  }
  return null;
}


export function buildDiagnosticFindings(
  sessions: KlippySession[],
  shutdownDumps: ShutdownDump[],
  usbEvidence: PersistentUsbEvidence[] = [],
): DiagnosticFinding[] {
  const findings: DiagnosticFinding[] = [];
  sessions.forEach((session) => {
    const firstShutdownLine = session.events
      .filter((event) => event.category === "shutdown" || event.diagnosticIds.includes("mcu-scheduling"))
      .reduce((earliest, event) => Math.min(earliest, event.firstLine), Infinity);
    const matchedRules = new Map<string, { events: KlippyEvent[]; rule: FailureRule }>();
    session.events.forEach((event) => event.diagnosticIds.forEach((id) => {
      if (id === "python-exception" && event.diagnosticIds.includes("qidi-toolchange-adapter-mismatch")) return;
      const rule = failureRules.find((candidate) => candidate.id === id);
      if (!rule) return;
      const entry = matchedRules.get(id) ?? { events: [], rule };
      entry.events.push(event);
      matchedRules.set(id, entry);
    }));
    const clearedStartupTmcFaults = session.events.filter((event) =>
      isClearedStartupTmcFault(session, event));
    matchedRules.forEach(({ events: matchedEvents, rule }) => {
      const events = rule.id === "tmc-driver-failure" || rule.id === "power-reset"
        ? matchedEvents.filter((event) => !clearedStartupTmcFaults.includes(event))
        : matchedEvents;
      if (!events.length) return;
      const downstreamCommunication = new Set(["mcu-communication-loss", "serial-quality", "usb-device-loss"]);
      const consequenceOnly = Number.isFinite(firstShutdownLine)
        && downstreamCommunication.has(rule.id)
        && events.every((event) => event.firstLine > firstShutdownLine);
      findings.push({
        checks: rule.checks,
        confidence: consequenceOnly ? "observed" : rule.confidence,
        detail: consequenceOnly
          ? `This was logged only after Klipper had already entered shutdown, so it is likely fallout rather than the initiating fault. ${rule.detail}`
          : rule.detail,
        evidence: events.slice(0, 6).map((event) => ({ line: event.firstLine, message: event.message, session: session.number, source: event.source, time: event.firstTime })),
        family: rule.family,
        id: rule.id,
        session: session.number,
        severity: consequenceOnly ? "warning" : rule.severity,
        title: consequenceOnly ? `${rule.title} reported after shutdown` : rule.title,
      });
    });
    if (clearedStartupTmcFaults.length) {
      findings.push(tmcStartupTransientFinding(session, clearedStartupTmcFaults));
    }

    findings.push(...printOutcomeFindings(session));
    findings.push(...shakeTuneFindings(session));
    findings.push(...timerSchedulingCorrelationFindings(session));
    findings.push(...thermalTrackingFindings(session));
    findings.push(...thermalHealthFindings(session));
    findings.push(...mcuTrendFindings(session));
    findings.push(...shutdownDumpFindings(
      session,
      shutdownDumps.filter((dump) => dump.session === session.number),
    ));

    const stalled = session.mcus.filter((mcu) => mcu.stalledForSeconds >= 3 && session.shutdownReason);
    if (stalled.length) {
      findings.push({
        checks: ["Use the last advancing receive counter to distinguish the first failed MCU from devices stopped by shutdown.", "Compare whether failed endpoints share a USB hub, CAN segment, power rail, or harness."],
        confidence: "observed",
        detail: `Receive counters stopped advancing for at least three seconds on ${stalled.map((mcu) => mcu.name).join(", ")}.`,
        evidence: session.events.filter((event) => event.category === "shutdown").slice(0, 1).map((event) => ({ line: event.firstLine, message: event.message, session: session.number, source: event.source, time: event.firstTime })),
        family: "communication",
        id: "mcu-counter-stall",
        session: session.number,
        severity: "error",
        title: "MCU receive counters stopped advancing",
      });
    }

    const repeated = [...session.events].filter((event) => event.count >= 10).sort((left, right) => right.count - left.count)[0];
    if (repeated) {
      findings.push({
        checks: ["Resolve or suppress the first underlying exception before interpreting later log noise.", "Check whether the repeated operation is a status poll, macro loop, or reconnect attempt."],
        confidence: "observed",
        detail: `Repeated ${repeated.count.toLocaleString()} times: ${repeated.message}`,
        evidence: [{ line: repeated.firstLine, message: repeated.message, session: session.number, source: repeated.source, time: repeated.firstTime }],
        family: "software",
        id: `repeated-${repeated.firstLine}`,
        session: session.number,
        severity: "warning",
        title: "High-frequency recurring message",
      });
    }

    if ((session.host.maxSystemLoad ?? 0) >= 10) {
      findings.push(hostFinding(session, "host-high-load", "High host load observed", `Maximum reported system load was ${session.host.maxSystemLoad?.toFixed(2)}.`, "Check CPU saturation, I/O wait, thermal throttling, and competing services."));
    }
    if ((session.host.minAvailableMemoryMib ?? Infinity) < 64) {
      findings.push(hostFinding(session, "host-low-memory", "Low host memory observed", `Minimum available memory was ${session.host.minAvailableMemoryMib?.toFixed(1)} MiB.`, "Check memory pressure, swap activity, and services growing during the print."));
    }

    if (session.shutdownReason && !hasSpecificShutdownFinding(findings, session.number)) {
      const shutdown = session.events.find((event) => event.category === "shutdown")!;
      findings.push({
        checks: ["Use the exact shutdown reason and immediately preceding timeline events as the starting point.", "Preserve the complete log so an additional diagnostic rule can be added without guessing."],
        confidence: "observed",
        detail: session.shutdownReason,
        evidence: [{ line: shutdown.firstLine, message: shutdown.message, session: session.number, source: shutdown.source, time: shutdown.firstTime }],
        family: "software",
        id: "unclassified-shutdown",
        session: session.number,
        severity: "critical",
        title: "Klipper entered shutdown for an unclassified reason",
      });
    }
  });
  correlateMissingMcuWithKernelUsbDisconnects(sessions, shutdownDumps, findings);
  correlatePersistentUsbEvidence(usbEvidence, sessions, shutdownDumps, findings);
  return findings.sort((left, right) => severityRank[left.severity] - severityRank[right.severity] || right.session - left.session || left.title.localeCompare(right.title));
}

function isClearedStartupTmcFault(session: KlippySession, event: KlippyEvent) {
  if (!/\b(?:uv_cp|undervoltage)\b/i.test(event.message)) return false;
  const driver = /TMC '([^']+)'/i.exec(event.message)?.[1];
  if (!driver) return false;
  const firstPrintLine = session.prints.reduce(
    (earliest, print) => Math.min(earliest, print.startLine),
    Infinity,
  );
  if (!Number.isFinite(firstPrintLine) || event.firstLine >= firstPrintLine) return false;
  return session.events.some((candidate) =>
    candidate.firstLine > event.firstLine
    && candidate.firstLine < firstPrintLine
    && candidate.diagnosticIds.includes("tmc-status-cleared")
    && new RegExp(`^TMC '${escapeRegExp(driver)}' reports`, "i").test(candidate.message));
}

function tmcStartupTransientFinding(
  session: KlippySession,
  faults: KlippyEvent[],
): DiagnosticFinding {
  const drivers = [...new Set(faults.flatMap((event) => {
    const driver = /TMC '([^']+)'/i.exec(event.message)?.[1];
    return driver ? [driver] : [];
  }))];
  const clears = session.events.filter((event) =>
    event.diagnosticIds.includes("tmc-status-cleared")
    && drivers.some((driver) => new RegExp(`^TMC '${escapeRegExp(driver)}' reports`, "i").test(event.message)));
  return {
    checks: [
      "Treat this as startup history unless the same driver flag returns during motion or heating.",
      "If it recurs, inspect the named driver supply, wiring, connector, and motor load at the recurrence time.",
      "Compare future occurrences with bed heating and other high-current loads before attributing an unrelated print failure to power.",
    ],
    confidence: "observed",
    detail: `${drivers.join(", ")} reported an undervoltage status before the print, then returned a zero status before printing began. The cleared startup flag is retained as context but is not treated as the initiating print failure.`,
    evidence: [
      ...faults.slice(0, 3).map((event) => ({
        line: event.firstLine,
        message: event.message,
        session: session.number,
        source: event.source,
        time: event.firstTime,
      })),
      ...clears.slice(0, 3).map((event) => ({
        line: event.firstLine,
        message: event.message,
        session: session.number,
        source: event.source,
        time: event.firstTime,
      })),
    ],
    family: "stepper",
    id: "tmc-startup-status-cleared",
    session: session.number,
    severity: "warning",
    title: "TMC startup fault cleared before printing",
  };
}

function timerSchedulingCorrelationFindings(session: KlippySession): DiagnosticFinding[] {
  const failure = session.events
    .filter((event) => /Timer too close/i.test(event.message))
    .sort((left, right) => left.firstLine - right.firstLine)[0];
  if (!failure) return [];

  const preFailureSamples = session.samples.filter((sample) => sample.line <= failure.firstLine);
  if (!preFailureSamples.length) return [];
  const namedMcu = /MCU '([^']+)'/i.exec(failure.message)?.[1] ?? "";
  const candidates = session.mcus
    .map((mcu) => ({
      mcu,
      observations: preFailureSamples.filter((sample) => sample.mcus[mcu.name]),
    }))
    .filter((candidate) => candidate.observations.length > 0)
    .map((candidate) => {
      const first = candidate.observations[0];
      const last = candidate.observations[candidate.observations.length - 1];
      return {
        ...candidate,
        invalidDelta: difference(
          first.mcus[candidate.mcu.name].bytes_invalid,
          last.mcus[candidate.mcu.name].bytes_invalid,
        ),
        retransmitDelta: difference(
          first.mcus[candidate.mcu.name].bytes_retransmit,
          last.mcus[candidate.mcu.name].bytes_retransmit,
        ),
        sequenceLag: Math.max(
          0,
          (numeric(last.mcus[candidate.mcu.name].send_seq) ?? 0)
            - (numeric(last.mcus[candidate.mcu.name].receive_seq) ?? 0),
        ),
      };
    });
  const selected = candidates.find((candidate) => candidate.mcu.name === namedMcu)
    ?? [...candidates].sort((left, right) =>
      right.retransmitDelta - left.retransmitDelta
      || right.sequenceLag - left.sequenceLag)[0];
  if (!selected) return [];

  const lastSampleTime = preFailureSamples[preFailureSamples.length - 1].time;
  const localWindow = preFailureSamples.filter((sample) => sample.time >= lastSampleTime - 120);
  const loads = localWindow.map((sample) => numeric(sample.host.sysload)).filter(isNumber);
  const memory = localWindow.map((sample) => numeric(sample.host.memavail)).filter(isNumber);
  const cpuSamples = localWindow.flatMap((sample) => {
    const cputime = numeric(sample.host.cputime);
    return cputime === null ? [] : [{ cputime, time: sample.time }];
  });
  const cpuRate = cpuSamples.length >= 2
    ? (cpuSamples[cpuSamples.length - 1].cputime - cpuSamples[0].cputime)
      / Math.max(1, cpuSamples[cpuSamples.length - 1].time - cpuSamples[0].time)
    : null;
  const maximumLoad = loads.length ? Math.max(...loads) : null;
  const minimumMemoryMib = memory.length ? Math.min(...memory) / 1024 : null;
  const hostTemperature = localWindow.flatMap((sample) =>
    Object.entries(sample.sensors).flatMap(([name, fields]) => {
      const temperature = numeric(fields.temp);
      return temperature !== null && /(?:^|[\s_-])(?:cb1|host|soc|cpu|raspberry|rpi)(?:$|[\s_-])/i.test(name)
        ? [{ name, temperature }]
        : [];
    })).sort((left, right) => right.temperature - left.temperature)[0];
  const normalHostTelemetry = maximumLoad !== null
    && maximumLoad < 4
    && minimumMemoryMib !== null
    && minimumMemoryMib >= 128
    && (cpuRate === null || cpuRate < 0.9)
    && (!hostTemperature || hostTemperature.temperature < 80);
  const transportChanged = selected.retransmitDelta > 0
    || selected.invalidDelta > 0
    || selected.sequenceLag >= 4;
  const endpoint = selected.mcu.serialPath
    ? `${selected.mcu.name} (${selected.mcu.serialPath})`
    : selected.mcu.name;
  const hostContext = [
    maximumLoad === null ? "" : `maximum system load ${maximumLoad.toFixed(2)}`,
    minimumMemoryMib === null ? "" : `minimum available memory ${minimumMemoryMib.toFixed(1)} MiB`,
    cpuRate === null ? "" : `Klipper CPU rate ${cpuRate.toFixed(2)} CPU-seconds/second`,
    hostTemperature ? `maximum ${hostTemperature.name} temperature ${hostTemperature.temperature.toFixed(1)} C` : "",
  ].filter(Boolean).join(", ");
  const interpretation = transportChanged && normalHostTelemetry
    ? "This combination favors a transient host, IRQ, or serial scheduling delay over sustained CPU, memory, or thermal saturation."
    : transportChanged
    ? "The pre-shutdown transport trend is relevant, but the retained telemetry cannot by itself distinguish host scheduling from physical link or MCU-side latency."
    : normalHostTelemetry
    ? "The retained telemetry does not show sustained host resource pressure; check transient scheduling and MCU workload rather than relying on session-wide averages."
    : "The retained log proves the missed deadline but does not contain enough local host telemetry to isolate host, transport, or MCU workload.";
  const firstObservation = selected.observations[0];
  const lastObservation = selected.observations[selected.observations.length - 1];

  return [{
    checks: [
      "Check CPU frequency governors, thermal throttling, I/O wait, and late-starting host optimization services around the failure.",
      "Inspect the affected serial or CAN IRQ affinity together with the Klipper and Moonraker CPU masks; avoid concentrating every latency-sensitive task and interrupt on one CPU.",
      "Compare pre-failure retransmit and invalid-byte growth with kernel serial, USB, or CAN errors before deciding whether the physical link or host scheduling is primary.",
      "If host and transport evidence remain clean, review MCU step rate, software PWM load, clock configuration, and other work scheduled near the missed deadline.",
    ],
    confidence: transportChanged && normalHostTelemetry ? "high" : "medium",
    detail: `${endpoint} reached a Timer-too-close shutdown after accumulating ${selected.retransmitDelta} retransmitted and ${selected.invalidDelta} invalid bytes before the fault, with final sequence lag ${selected.sequenceLag}.${hostContext ? ` In the final 120 seconds, host telemetry recorded ${hostContext}.` : ""} ${interpretation}`,
    evidence: [
      {
        line: firstObservation.line,
        message: `${selected.mcu.name} baseline before shutdown: retransmit=${String(firstObservation.mcus[selected.mcu.name].bytes_retransmit ?? "?")} invalid=${String(firstObservation.mcus[selected.mcu.name].bytes_invalid ?? "?")}`,
        session: session.number,
        source: session.source,
        time: firstObservation.time,
      },
      {
        line: lastObservation.line,
        message: `${selected.mcu.name} last pre-shutdown sample: retransmit=${String(lastObservation.mcus[selected.mcu.name].bytes_retransmit ?? "?")} invalid=${String(lastObservation.mcus[selected.mcu.name].bytes_invalid ?? "?")} sequence_lag=${selected.sequenceLag}`,
        session: session.number,
        source: session.source,
        time: lastObservation.time,
      },
      {
        line: failure.firstLine,
        message: failure.message,
        session: session.number,
        source: failure.source,
        time: failure.firstTime,
      },
    ],
    family: "host",
    id: "mcu-scheduling-latency-correlation",
    session: session.number,
    severity: "critical",
    title: transportChanged && normalHostTelemetry
      ? "Pre-shutdown evidence points to transient host or serial latency"
      : "Timer deadline miss correlated with pre-shutdown telemetry",
  }];
}

function shakeTuneFindings(session: KlippySession): DiagnosticFinding[] {
  const schedulingEvents = session.events
    .filter((event) => event.diagnosticIds.includes("mcu-scheduling"))
    .sort((left, right) => left.firstLine - right.firstLine);
  const failure = schedulingEvents[0];
  if (!failure) return [];

  const command = [...session.shakeTune.commands]
    .sort((left, right) => Math.abs(left.line - failure.firstLine) - Math.abs(right.line - failure.firstLine))[0];
  const frequencyNearFailure = session.shakeTune.lastFrequencyLine !== null
    && session.shakeTune.lastFrequencyLine <= failure.firstLine
    && failure.firstLine - session.shakeTune.lastFrequencyLine <= 250;
  const commandNearFailure = command && Math.abs(command.line - failure.firstLine) <= 500;
  if (!frequencyNearFailure && !commandNearFailure) return [];

  const writeBackpressure = session.events.find((event) =>
    /Resource temporarily unavailable/i.test(event.message)
    && Math.abs(event.firstLine - failure.firstLine) <= 100);
  const preFailureSamples = session.samples.filter((sample) => sample.line <= failure.firstLine);
  const mainMcuSamples = preFailureSamples.filter((sample) => sample.mcus.mcu);
  const firstMainMcu = mainMcuSamples[0]?.mcus.mcu;
  const lastMainSample = mainMcuSamples[mainMcuSamples.length - 1];
  const lastMainMcu = lastMainSample?.mcus.mcu;
  const retransmittedDelta = firstMainMcu && lastMainMcu
    ? difference(firstMainMcu.bytes_retransmit, lastMainMcu.bytes_retransmit)
    : null;
  const invalidDelta = firstMainMcu && lastMainMcu
    ? difference(firstMainMcu.bytes_invalid, lastMainMcu.bytes_invalid)
    : null;
  const sequenceLag = lastMainMcu
    ? Math.max(0, (numeric(lastMainMcu.send_seq) ?? 0) - (numeric(lastMainMcu.receive_seq) ?? 0))
    : null;
  const cleanTransport = retransmittedDelta === 0 && invalidDelta === 0 && (sequenceLag ?? Infinity) <= 2;
  const hostTemperature = session.sensors
    .filter((sensor) => /(?:^|[\s_-])(?:cb1|host|soc|cpu|raspberry|pi)(?:$|[\s_-])/i.test(sensor.name))
    .sort((left, right) => right.maximum - left.maximum)[0];
  const commandName = command?.command ?? "a Shake&Tune calibration";
  const frequencyText = frequencyNearFailure && session.shakeTune.lastFrequencyHz !== null
    ? ` at ${session.shakeTune.lastFrequencyHz.toFixed(1)} Hz`
    : "";
  const versionText = session.shakeTune.version ? ` ${session.shakeTune.version}` : "";
  const pressureText = writeBackpressure
    ? " The host also reported “Resource temporarily unavailable” immediately before shutdown, which is direct evidence of write or scheduling backpressure."
    : "";
  const transportText = cleanTransport
    ? ` The last pre-shutdown main-MCU telemetry showed no growth in retransmitted or invalid bytes and sequence lag ${sequenceLag}, so the retained evidence does not point first to CAN or serial corruption.`
    : "";
  const hostText = [
    session.host.maxSystemLoad === null ? "" : `maximum system load ${session.host.maxSystemLoad.toFixed(2)}`,
    session.host.minAvailableMemoryMib === null ? "" : `minimum available memory ${session.host.minAvailableMemoryMib.toFixed(1)} MiB`,
    hostTemperature ? `maximum ${hostTemperature.name} temperature ${hostTemperature.maximum.toFixed(1)} °C` : "",
  ].filter(Boolean).join(", ");

  const evidence: DiagnosticFinding["evidence"] = [];
  if (command) evidence.push({
    line: command.line,
    message: `${command.command} invoked${session.shakeTune.version ? ` with Shake&Tune ${session.shakeTune.version}` : ""}`,
    session: session.number,
    source: session.source,
    time: command.time,
  });
  if (frequencyNearFailure && session.shakeTune.lastFrequencyLine !== null && session.shakeTune.lastFrequencyHz !== null) {
    evidence.push({
      line: session.shakeTune.lastFrequencyLine,
      message: `Shake&Tune sweep reached ${session.shakeTune.lastFrequencyHz.toFixed(1)} Hz`,
      session: session.number,
      source: session.source,
      time: failure.firstTime,
    });
  }
  if (writeBackpressure) evidence.push({
    line: writeBackpressure.firstLine,
    message: writeBackpressure.message,
    session: session.number,
    source: writeBackpressure.source,
    time: writeBackpressure.firstTime,
  });
  if (lastMainSample && cleanTransport) evidence.push({
    line: lastMainSample.line,
    message: `Pre-shutdown mcu counters: retransmit delta=${retransmittedDelta}, invalid delta=${invalidDelta}, sequence lag=${sequenceLag}`,
    session: session.number,
    source: session.source,
    time: lastMainSample.time,
  });
  evidence.push({
    line: failure.firstLine,
    message: failure.message,
    session: session.number,
    source: failure.source,
    time: failure.firstTime,
  });

  return [{
    checks: [
      "Check host CPU use, I/O wait, memory pressure, storage latency, and thermal throttling during the calibration.",
      "Update Shake&Tune and verify its temporary/result files are written on a healthy local filesystem; stop competing webcam, display, indexing, or backup workloads for a comparison run.",
      "Compare retransmit, invalid-byte, CAN error, and sequence counters before replacing cabling or changing CAN topology.",
      "If the failure follows a repeatable sweep frequency, review step rate, microsteps, velocity, and the calibration frequency range for excessive MCU workload.",
    ],
    confidence: writeBackpressure || frequencyNearFailure ? "high" : "medium",
    detail: `A Timer-too-close scheduling shutdown occurred while ${commandName} was running under Shake&Tune${versionText}${frequencyText}.${pressureText}${transportText}${hostText ? ` Recorded host context: ${hostText}.` : ""}`,
    evidence,
    family: "host",
    id: "shaketune-scheduling-pressure",
    session: session.number,
    severity: "critical",
    title: "Shake&Tune run coincided with a scheduling deadline failure",
  }];
}

function shutdownDumpFindings(session: KlippySession, dumps: ShutdownDump[]): DiagnosticFinding[] {
  return dumps.flatMap((dump, index) => {
    const results: DiagnosticFinding[] = [];
    const lostMcu = /Lost communication with MCU '([^']+)'/i.exec(dump.reason)?.[1] ?? "";
    const respondingMcus = dump.mcus.filter((mcu) => isCommandedMcuShutdown(mcu.reason));
    const dumpedNames = new Set(dump.mcus.map((mcu) => mcu.name));
    if (lostMcu && !dumpedNames.has(lostMcu) && respondingMcus.length) {
      results.push({
        checks: [
          `Inspect ${lostMcu}'s power, data path, connector, and controller before replacing or rewiring the responding MCUs.`,
          "Compare the failed endpoint with the responding MCUs to identify shared hubs, CAN segments, power rails, or harnesses.",
          "Use the retained send/receive queues to check what activity immediately preceded communication loss.",
        ],
        confidence: "high",
        detail: `${lostMcu} stopped responding and could not provide a shutdown dump. ${respondingMcus.map((mcu) => mcu.name).join(", ")} remained reachable long enough to report host-commanded shutdown reasons after the initiating communication loss (${respondingMcus.map((mcu) => `${mcu.name} (${mcu.reason})`).join(", ")}).`,
        evidence: [
          {
            line: dump.line,
            message: dump.reason,
            session: session.number,
            source: dump.source,
            time: dump.time,
          },
          ...respondingMcus.slice(0, 4).map((mcu) => ({
            line: mcu.line,
            message: `MCU '${mcu.name}' shutdown: ${mcu.reason}`,
            session: session.number,
            source: dump.source,
            time: lastMcuActivity(mcu),
          })),
        ],
        family: "communication",
        id: `shutdown-dump-lost-mcu-${index + 1}`,
        session: session.number,
        severity: "error",
        title: `${lostMcu} was the non-responding MCU`,
      });
    }

    const selfShutdowns = dump.mcus.filter((mcu) => !isCommandedMcuShutdown(mcu.reason));
    selfShutdowns.forEach((mcu) => {
      results.push({
        checks: [
          "Treat the named MCU and its exact firmware reason as the initiating fault.",
          "Compare its final serial counters and queue activity with other controllers before changing unrelated hardware.",
          "Check the MCU firmware source for the recorded shutdown reason and the hardware condition that raises it.",
        ],
        confidence: "high",
        detail: `${mcu.name} reported its own firmware shutdown reason: ${mcu.reason}. Its dump retained ${mcu.sentMessages.length} recent sent and ${mcu.receivedMessages.length} recent received messages.`,
        evidence: [{
          line: mcu.line,
          message: `MCU '${mcu.name}' shutdown: ${mcu.reason}`,
          session: session.number,
          source: dump.source,
          time: lastMcuActivity(mcu),
        }],
        family: "firmware",
        id: `shutdown-dump-mcu-reason-${mcu.name}-${index + 1}`,
        session: session.number,
        severity: "error",
        title: `${mcu.name} reported the initiating firmware shutdown`,
      });
    });
    return results;
  });
}

function correlateMissingMcuWithKernelUsbDisconnects(
  sessions: KlippySession[],
  dumps: ShutdownDump[],
  findings: DiagnosticFinding[],
) {
  const maximumCorrelationSeconds = 15;
  const missingMcuDumps = dumps.flatMap((dump) => {
    const lostMcu = /Lost communication with MCU '([^']+)'/i.exec(dump.reason)?.[1] ?? "";
    if (!lostMcu || dump.mcus.some((mcu) => mcu.name === lostMcu)) return [];
    return [{ dump, lostMcu }];
  });
  if (missingMcuDumps.length !== 1) return;

  const [{ dump, lostMcu }] = missingMcuDumps;
  const session = sessions.find((candidate) => candidate.number === dump.session);
  if (
    dump.time === null
    || session?.startSystemTime === null
    || session?.startMonotonicTime === null
    || session?.startSystemTime === undefined
    || session?.startMonotonicTime === undefined
  ) return;
  const shutdownEpoch = session.startSystemTime + (dump.time - session.startMonotonicTime);
  if (!Number.isFinite(shutdownEpoch)) return;

  const kernelDisconnects = sessions.flatMap((session) => session.events.flatMap((event) => {
    if (inferSourceKind(event.source) !== "kernel" || !event.diagnosticIds.includes("usb-device-loss")) return [];
    const path = /\busb\s+([0-9]+-[0-9.]+):\s+USB disconnect\b/i.exec(event.message)?.[1] ?? "";
    const epoch = parseKernelJournalEpoch(event.message);
    return path && epoch !== null && Math.abs(epoch - shutdownEpoch) <= maximumCorrelationSeconds
      ? [{ event, path }]
      : [];
  }));
  if (!kernelDisconnects.length || new Set(kernelDisconnects.map((item) => item.path)).size !== 1) return;

  const finding = findings.find((item) =>
    item.session === dump.session
    && item.id.startsWith("shutdown-dump-lost-mcu-")
    && item.evidence.some((evidence) => evidence.source === dump.source && evidence.line === dump.line));
  if (!finding) return;

  const path = kernelDisconnects[0].path;
  const count = kernelDisconnects.reduce((total, item) => total + item.event.count, 0);
  finding.detail += ` The same diagnostic capture contains ${count} kernel USB-disconnect record${count === 1 ? "" : "s"} for usb ${path} within ${maximumCorrelationSeconds} seconds of this shutdown. The kernel lines alone do not preserve the udev-to-topology mapping needed to prove this port is ${lostMcu}, but their timing independently supports a physical USB disappearance or controller reset.`;
  finding.checks = [
    `Confirm that kernel USB path ${path} maps to ${lostMcu}'s configured serial endpoint before replacing hardware.`,
    ...finding.checks,
  ];
  finding.evidence.push(...kernelDisconnects.slice(0, 4).map(({ event }) => ({
    line: event.firstLine,
    message: event.message,
    session: event.session,
    source: event.source,
    time: event.firstTime,
  })));
}

function parseKernelJournalEpoch(message: string) {
  const timestamp = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/.exec(message)?.[1];
  if (!timestamp) return null;
  const normalized = timestamp
    .replace(",", ".")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const milliseconds = Date.parse(normalized);
  return Number.isFinite(milliseconds) ? milliseconds / 1_000 : null;
}

function isCommandedMcuShutdown(reason: string) {
  return /^(?:shutdown due to )?(?:command|host) request$/i.test(reason.trim())
    || /^emergency stop$/i.test(reason.trim())
    || /^(?:emergency stop|shutdown) requested by host$/i.test(reason.trim());
}

function lastMcuActivity(mcu: ShutdownDump["mcus"][number]) {
  const times = [...mcu.sentMessages, ...mcu.receivedMessages]
    .map((message) => message.time)
    .filter(isNumber);
  return times.length ? Math.max(...times) : null;
}

function printOutcomeFindings(session: KlippySession): DiagnosticFinding[] {
  const findings: DiagnosticFinding[] = [];
  session.prints.forEach((print, index) => {
    const progress = print.progress === null ? "" : ` at ${(print.progress * 100).toFixed(1)}%`;
    if (print.outcome === "failed") {
      findings.push({
        checks: ["Start with the recorded G-code or shutdown error rather than treating the virtual SD exit as the root cause.", "Inspect the timeline immediately before the exit for a macro, runout, thermal, motion, or communication event.", "Correct the underlying error before retrying the same file."],
        confidence: "high",
        detail: `${print.fileName} stopped${progress}. ${print.reason}`,
        evidence: [{
          line: print.endLine ?? print.startLine,
          message: print.reason,
          session: session.number,
          source: print.source,
          time: print.endTime,
        }],
        family: "print",
        id: `print-failed-${index + 1}`,
        session: session.number,
        severity: "error",
        title: "Virtual SD print failed before completion",
      });
      return;
    }
    if (print.outcome === "interrupted") {
      findings.push({
        checks: ["Review the events immediately before the restart to determine whether it was requested or unexpected.", "Check whether a client, macro, service restart, host reboot, or Klipper shutdown interrupted the print.", "Use file position and size to identify how far the print progressed."],
        confidence: "observed",
        detail: `${print.fileName} was interrupted${progress}. ${print.reason}`,
        evidence: [{
          line: print.endLine ?? print.startLine,
          message: print.reason,
          session: session.number,
          source: print.source,
          time: print.endTime,
        }],
        family: "print",
        id: `print-interrupted-${index + 1}`,
        session: session.number,
        severity: "warning",
        title: "Print ended at a Klipper restart",
      });
    }
  });
  return findings;
}

function thermalTrackingFindings(session: KlippySession): DiagnosticFinding[] {
  const names = [...new Set(session.samples.flatMap((sample) => Object.keys(sample.sensors)))];
  return names.flatMap((name) => {
    const powered = session.samples.flatMap((sample, sampleIndex) => {
      const fields = sample.sensors[name];
      const target = numeric(fields?.target);
      const temp = numeric(fields?.temp);
      const pwm = numeric(fields?.pwm);
      return target !== null && target >= 5 && temp !== null && pwm !== null && pwm >= 0.95
        ? [{ line: sample.line, printTime: numeric(sample.host.print_time), pwm, sampleIndex, target, temp, time: sample.time }]
        : [];
    });
    if (powered.length < 2) return [];

    const groups = powered.reduce<typeof powered[]>((result, point) => {
      const group = result[result.length - 1];
      const previous = group?.[group.length - 1];
      if (!previous || point.sampleIndex !== previous.sampleIndex + 1 || Math.abs(point.target - previous.target) > 1) result.push([point]);
      else group.push(point);
      return result;
    }, []);
    const failingGroup = groups
      .filter((group) => {
        const first = group[0];
        const last = group[group.length - 1];
        return last.time - first.time >= 15
          && last.target - last.temp >= 5
          && last.temp - first.temp <= -0.5;
      })
      .sort((left, right) => (right[right.length - 1].time - right[0].time) - (left[left.length - 1].time - left[0].time))[0];
    if (!failingGroup) return [];

    const first = failingGroup[0];
    const last = failingGroup[failingGroup.length - 1];
    const duration = last.time - first.time;
    const target = last.target.toFixed(1);
    const start = first.temp.toFixed(1);
    const end = last.temp.toFixed(1);
    const printClockStalled = first.printTime !== null
      && last.printTime !== null
      && Math.abs(last.printTime - first.printTime) < 0.1;
    const printContext = printClockStalled
      ? " The print clock was not advancing during this trace, so the print was likely waiting for this heater to reach its setpoint when Klipper was restarted."
      : "";
    return [{
      checks: [
        `Inspect ${name} heater wiring, terminals, crimps, fuse, output connector, and heater resistance before retrying.`,
        "Measure the heater supply voltage both idle and at full output; check for a weak power supply, voltage drop, or failed output channel.",
        "Confirm the requested setpoint is achievable for this machine and environment, but do not weaken Klipper heater safety checks to mask the fault.",
      ],
      confidence: "high",
      detail: `${name} was commanded to ${target} °C at full heater power, but its measured temperature fell from ${start} °C to ${end} °C over ${duration.toFixed(0)} seconds.${printContext}`,
      evidence: [
        { line: first.line, message: `${name}: target=${target} temp=${start} pwm=${first.pwm.toFixed(3)}`, session: session.number, source: session.source, time: first.time },
        { line: last.line, message: `${name}: target=${target} temp=${end} pwm=${last.pwm.toFixed(3)}`, session: session.number, source: session.source, time: last.time },
      ],
      family: "heating",
      id: `heater-target-not-tracking-${name}`,
      session: session.number,
      severity: "error",
      title: `${name} could not hold its requested temperature`,
    }];
  });
}

function hostFinding(session: KlippySession, id: string, title: string, detail: string, check: string): DiagnosticFinding {
  return { checks: [check], confidence: "observed", detail, evidence: [], family: "host", id, session: session.number, severity: "warning", title };
}

function hasSpecificShutdownFinding(findings: DiagnosticFinding[], session: number) {
  return findings.some((finding) =>
    finding.session === session
    && finding.id !== "mcu-communication-loss"
    && finding.id !== "python-exception"
    && (finding.severity === "critical" || finding.id === "requested-shutdown"));
}

function thermalHealthFindings(session: KlippySession): DiagnosticFinding[] {
  const findings: DiagnosticFinding[] = [];
  const names = [...new Set(session.samples.flatMap((sample) => Object.keys(sample.sensors)))];
  names.forEach((name) => {
    const observations = session.samples.flatMap((sample) => {
      const fields = sample.sensors[name];
      const temp = numeric(fields?.temp);
      return temp === null ? [] : [{
        line: sample.line,
        pwm: numeric(fields?.pwm),
        target: numeric(fields?.target),
        temp,
        time: sample.time,
      }];
    });
    for (let index = 1; index < observations.length; index += 1) {
      const previous = observations[index - 1];
      const current = observations[index];
      const elapsed = current.time - previous.time;
      if (previous.temp <= 1 || current.temp <= 1) continue;
      if (elapsed <= 0 || elapsed > 5 || Math.abs(current.temp - previous.temp) < 25) continue;
      findings.push({
        checks: ["Inspect the sensor wiring and connector for an intermittent open or short.", "Confirm sensor_type and pull-up configuration.", "Compare the jump with toolhead or bed movement that may be flexing the cable."],
        confidence: "high",
        detail: `${name} changed ${Math.abs(current.temp - previous.temp).toFixed(1)} °C in ${elapsed.toFixed(1)} seconds, which is not physically plausible for normal printer heating.`,
        evidence: [
          { line: previous.line, message: `${name}: ${previous.temp.toFixed(1)} °C`, session: session.number, source: session.source, time: previous.time },
          { line: current.line, message: `${name}: ${current.temp.toFixed(1)} °C`, session: session.number, source: session.source, time: current.time },
        ],
        family: "heating",
        id: `thermal-jump-${name}`,
        session: session.number,
        severity: "critical",
        title: `${name} reported an implausible temperature jump`,
      });
      break;
    }

    const powered = observations.filter((item) =>
      item.target !== null && item.target - item.temp >= 8 && item.pwm !== null && item.pwm >= 0.9);
    if (powered.length >= 2) {
      const first = powered[0];
      const last = powered[powered.length - 1];
      const duration = last.time - first.time;
      const values = powered.map((item) => item.temp);
      const rise = last.temp - first.temp;
      if (duration >= 30 && Math.max(...values) - Math.min(...values) <= 0.2) {
        findings.push({
          checks: ["Check for a disconnected heater or sensor value that is stuck in firmware.", "Measure heater voltage and resistance while the output is commanded on.", "Inspect the sensor connector and confirm its reading changes with controlled warming."],
          confidence: "high",
          detail: `${name} remained within ${(Math.max(...values) - Math.min(...values)).toFixed(1)} °C for ${duration.toFixed(0)} seconds while at least 90% heater power was requested.`,
          evidence: [
            { line: first.line, message: `${name}: target=${first.target} temp=${first.temp} pwm=${first.pwm}`, session: session.number, source: session.source, time: first.time },
            { line: last.line, message: `${name}: target=${last.target} temp=${last.temp} pwm=${last.pwm}`, session: session.number, source: session.source, time: last.time },
          ],
          family: "heating",
          id: `thermal-flatline-${name}`,
          session: session.number,
          severity: "error",
          title: `${name} did not respond to heater power`,
        });
      } else if (duration >= 60 && rise >= -0.5 && rise < 2) {
        findings.push({
          checks: ["Check heater resistance, supply voltage under load, output terminals, and connector heating.", "Confirm the configured heater can reach the requested target in the current ambient conditions.", "Inspect unexpected cooling from fans or an open chamber."],
          confidence: "medium",
          detail: `${name} rose only ${rise.toFixed(1)} °C over ${duration.toFixed(0)} seconds while driven at at least 90% power and still well below target.`,
          evidence: [
            { line: first.line, message: `${name}: target=${first.target} temp=${first.temp} pwm=${first.pwm}`, session: session.number, source: session.source, time: first.time },
            { line: last.line, message: `${name}: target=${last.target} temp=${last.temp} pwm=${last.pwm}`, session: session.number, source: session.source, time: last.time },
          ],
          family: "heating",
          id: `thermal-slow-rise-${name}`,
          session: session.number,
          severity: "warning",
          title: `${name} heated unusually slowly`,
        });
      }
    }

    const overshoot = observations.find((item) => item.target !== null && item.target >= 5 && item.temp - item.target >= 10);
    if (overshoot) {
      findings.push({
        checks: ["Confirm the sensor is firmly mounted and reading the controlled heater.", "Review PID tuning and heater power limits.", "Check for a stuck output only after verifying the reported temperature is real."],
        confidence: "observed",
        detail: `${name} exceeded its ${overshoot.target?.toFixed(1)} °C target by ${(overshoot.temp - (overshoot.target ?? overshoot.temp)).toFixed(1)} °C.`,
        evidence: [{ line: overshoot.line, message: `${name}: target=${overshoot.target} temp=${overshoot.temp}`, session: session.number, source: session.source, time: overshoot.time }],
        family: "heating",
        id: `thermal-overshoot-${name}`,
        session: session.number,
        severity: "warning",
        title: `${name} significantly overshot its target`,
      });
    }
  });
  return findings;
}

function mcuTrendFindings(session: KlippySession): DiagnosticFinding[] {
  return session.mcus.flatMap((mcu) => {
    const firstShutdownLine = session.events
      .filter((event) => event.category === "shutdown" || event.diagnosticIds.includes("mcu-scheduling"))
      .reduce((earliest, event) => Math.min(earliest, event.firstLine), Infinity);
    const observations = session.samples.filter((sample) =>
      sample.line <= firstShutdownLine && sample.mcus[mcu.name]);
    if (!observations.length) return [];
    const firstFields = observations[0].mcus[mcu.name];
    const lastFields = observations[observations.length - 1].mcus[mcu.name];
    const retransmittedBytesDelta = difference(firstFields.bytes_retransmit, lastFields.bytes_retransmit);
    const invalidBytesDelta = difference(firstFields.bytes_invalid, lastFields.bytes_invalid);
    const maxSequenceLag = observations.reduce((maximum, sample) => Math.max(
      maximum,
      Math.max(0, (numeric(sample.mcus[mcu.name].send_seq) ?? 0) - (numeric(sample.mcus[mcu.name].receive_seq) ?? 0)),
    ), 0);
    const maxQueuedBytes = observations.reduce((maximum, sample) =>
      Math.max(maximum, numeric(sample.mcus[mcu.name].upcoming_bytes) ?? 0), 0);
    if (retransmittedBytesDelta <= 0 && invalidBytesDelta <= 0 && maxSequenceLag < 4 && maxQueuedBytes < 2048) return [];
    const last = observations[observations.length - 1];
    return [{
      checks: ["Inspect the named MCU first rather than every controller stopped by the resulting shutdown.", "Compare cabling, power, hubs, CAN topology, and controller temperature.", "Use the incident timeline to see whether degradation began when a heater, fan, or motor load changed."],
      confidence: "observed",
      detail: `${mcu.name} accumulated ${retransmittedBytesDelta} retransmitted bytes and ${invalidBytesDelta} invalid bytes before shutdown, with maximum sequence lag ${maxSequenceLag} and ${maxQueuedBytes} queued bytes.`,
      evidence: last ? [{
        line: last.line,
        message: `MCU ${mcu.name}: pre-shutdown max_lag=${maxSequenceLag} retransmit_delta=${retransmittedBytesDelta} invalid_delta=${invalidBytesDelta}`,
        session: session.number,
        source: session.source,
        time: last.time,
      }] : [],
      family: "communication",
      id: `mcu-degradation-${mcu.name}`,
      session: session.number,
      severity: maxSequenceLag >= 8 || maxQueuedBytes >= 8192 ? "error" : "warning",
      title: `${mcu.name} communication degraded during the session`,
    } satisfies DiagnosticFinding];
  });
}
