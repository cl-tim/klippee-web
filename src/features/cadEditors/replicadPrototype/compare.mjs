import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { log } from "node:console";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { URL } from "node:url";
import { unzipSync } from "fflate";
import { chromium } from "playwright";

const fixture = await readFile(new URL("./fixture.json", import.meta.url), "utf8");
const headers = await readFile(new URL("../../../../public/_headers", import.meta.url), "utf8");
const policy = headers.match(/^ {2}Content-Security-Policy: (.+)$/m)?.[1];
assert(policy);
const output = resolve("output/playwright/gridfinity-replicad-csp");
await mkdir(output, { recursive: true });

async function fetchReference() {
  const endpoint = process.env.GRIDFINITY_PROTOTYPE_CAD_URL ?? "http://127.0.0.1:8791";
  const started = performance.now();
  const response = await globalThis.fetch(new URL("/api/gridfinity-bin?mode=inlay", endpoint), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: fixture,
  });
  if (!response.ok) throw new Error(`CAD service returned ${response.status}: ${await response.text()}`);
  const zip = new Uint8Array(await response.arrayBuffer());
  await writeFile(resolve(output, "cad-service-gridfinity-2x2.zip"), zip);
  return { zip, renderMs: Number(response.headers.get("x-cad-duration-ms")), totalMs: Math.round(performance.now() - started) };
}

async function runBrowser() {
  const browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
  try {
    const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1180, height: 900 } });
    const requests = [];
    const errors = [];
    const policies = new Map();
    page.on("request", (request) => requests.push(new URL(request.url()).pathname));
    page.on("response", (response) => {
      policies.set(new URL(response.url()).pathname, response.headers()["content-security-policy"]);
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("http://127.0.0.1:4173/");
    assert(!requests.includes("/opencascade-csp.mjs"), "OpenCascade loaded before preview");
    const status = page.getByRole("status");
    const preview = page.getByRole("button", { name: "Generate 3D preview" });
    await preview.click();
    await status.filter({ hasText: /^(?!Generating preview…$).+/ }).waitFor({ timeout: 360_000 });
    const cold = await status.textContent();
    assert.match(cold, /^Preview ready in \d+ ms/);
    await page.getByRole("img", { name: "3D model preview" }).waitFor();
    await page.evaluate(() => new Promise((done) => globalThis.requestAnimationFrame(
      () => globalThis.requestAnimationFrame(done),
    )));
    await page.screenshot({ path: resolve(output, "preview.png") });

    const download = page.waitForEvent("download", { timeout: 30_000 });
    await page.getByRole("button", { name: "Export with label inlay" }).click();
    const path = resolve(output, (await download).suggestedFilename());
    await (await download).saveAs(path);
    await page.getByText(/^Inlay ZIP downloaded in \d+ ms/).waitFor();
    const warm = await status.textContent();
    assert.match(warm, /^Inlay ZIP downloaded in \d+ ms/);
    const worker = requests.find((url) => /^\/assets\/tray\.worker-/.test(url));
    assert(worker, "No CAD worker request");
    for (const path of ["/", worker, "/opencascade-csp.mjs"]) {
      assert.equal(policies.get(path), policy, `Unexpected Content Security Policy on ${path}`);
    }
    assert(!requests.some((url) => url.endsWith(".wasm")), "Browser requested a native WASM binary");
    assert(!requests.some((url) => url.startsWith("/api/")), "Browser requested the CAD service");
    assert.deepEqual(errors, []);
    return { zip: await readFile(path), cold, warm };
  } finally {
    await browser.close();
  }
}

function meshStats(bytes, splitLabels) {
  const view = Buffer.from(bytes);
  const triangles = view.readUInt32LE(80);
  assert(triangles > 0 && view.length === 84 + triangles * 50, "Invalid binary STL");
  const emptyBounds = () => [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
  const bounds = emptyBounds();
  const labelBounds = [emptyBounds(), emptyBounds()];
  const edges = new Map();
  let volume = 0;
  for (let offset = 96; offset < view.length; offset += 50) {
    const vertices = [0, 12, 24].map((vertex) =>
      [0, 4, 8].map((axis) => view.readFloatLE(offset + vertex + axis)));
    const [a, b, c] = vertices;
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1])
      + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    const keys = vertices.map((vertex) => vertex.map((v) => Math.round(v * 100_000)).join(","));
    vertices.forEach((vertex, index) => {
      const edge = [keys[index], keys[(index + 1) % 3]].sort().join("|");
      edges.set(edge, (edges.get(edge) ?? 0) + 1);
      vertex.forEach((value, axis) => {
        const targets = splitLabels ? [bounds, labelBounds[vertex[0] < 41.75 ? 0 : 1]] : [bounds];
        for (const target of targets) {
          target[axis][0] = Math.min(target[axis][0], value);
          target[axis][1] = Math.max(target[axis][1], value);
        }
      });
    });
  }
  const roundedBounds = (target) => target.map((axis) => axis.map((value) => Number(value.toFixed(5)) + 0));
  return {
    triangles, boundsMm: roundedBounds(bounds), signedVolumeMm3: Number(volume.toFixed(4)),
    edgesWithoutTwoFaces: [...edges.values()].filter((count) => count !== 2).length,
    ...(splitLabels ? { individualLabelBoundsMm: labelBounds.map(roundedBounds) } : {}),
  };
}

function inspect(zip) {
  const archive = unzipSync(zip);
  assert.deepEqual(Object.keys(archive), ["bin.stl", "labels.stl"]);
  return {
    zipBytes: zip.length,
    bin: meshStats(archive["bin.stl"], false),
    labels: meshStats(archive["labels.stl"], true),
  };
}

const browser = await runBrowser();
const reference = await fetchReference();
const report = {
  contentSecurityPolicy: policy,
  reference: { renderMs: reference.renderMs, totalMs: reference.totalMs, ...inspect(reference.zip) },
  browser: { preview: browser.cold, export: browser.warm, ...inspect(browser.zip) },
};
const json = JSON.stringify(report, null, 2);
await writeFile(resolve(output, "comparison.json"), json + "\n");
log(json);
for (const result of [report.browser, report.reference]) {
  assert.deepEqual(result.bin.boundsMm, [[0, 83.5], [0, 83.5], [0, 17.8]]);
  assert.deepEqual(result.labels.boundsMm[2], [12.9, 13.5]);
  assert.equal(result.bin.edgesWithoutTwoFaces, 0);
  assert.equal(result.labels.edgesWithoutTwoFaces, 0);
}
