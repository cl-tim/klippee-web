import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";
import { chromium } from "playwright";
import { createServer } from "vite";

function assertBinaryStl(stl) {
  const triangles = new DataView(stl.buffer, stl.byteOffset, stl.byteLength).getUint32(80, true);
  assert.ok(triangles > 0 && stl.byteLength === 84 + 50 * triangles, "Expected a nonempty binary STL");
}

async function assertBinSize(page, stl) {
  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const size = page.getByRole("group", { name: "Overall dimensions in millimetres" });
  for (const [axis, label] of ["X", "Y", "Z"].entries()) {
    let low = Infinity, high = -Infinity;
    for (let facet = 84; facet < stl.byteLength; facet += 50) {
      for (const offset of [12, 24, 36]) {
        const value = view.getFloat32(facet + offset + 4 * axis, true);
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    const expected = `${label} ${Number((high - low).toFixed(2))}`;
    assert.equal(await size.getByText(expected, { exact: true }).count(), 1, `Expected ${expected} in ${await size.innerText()}`);
  }
}

function closedMeshVolume(stl) {
  assertBinaryStl(stl);
  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const edges = new Map();
  let volume = 0;
  for (let offset = 84; offset < stl.byteLength; offset += 50) {
    const vertices = Array.from({ length: 3 }, (_, i) => Array.from({ length: 3 }, (_, axis) =>
      view.getFloat32(offset + 12 + 12 * i + 4 * axis, true)));
    const [a, b, c] = vertices;
    const u = b.map((value, axis) => value - a[axis]);
    const v = c.map((value, axis) => value - a[axis]);
    const normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    assert.ok(Math.hypot(...normal) > 0, `Gridfinity STL contains a zero-area triangle at ${a}`);
    volume += a.reduce((sum, value, axis) => sum + value * normal[axis], 0) / 6;

    const ids = vertices.map((vertex) => vertex.join(","));
    for (let i = 0; i < 3; i += 1) {
      const key = [ids[i], ids[(i + 1) % 3]].sort().join("|");
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok([...edges.values()].every((count) => count === 2), "Every Gridfinity STL edge must join two triangles");
  return volume;
}

function frontWallAtHeight(stl, z) {
  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  let front = Infinity;
  for (let facet = 84; facet < stl.byteLength; facet += 50) {
    for (let i = 0; i < 3; i += 1) {
      const a = facet + 12 + 12 * i;
      const b = facet + 12 + 12 * ((i + 1) % 3);
      const az = view.getFloat32(a + 8, true);
      const bz = view.getFloat32(b + 8, true);
      if (z < Math.min(az, bz) || z >= Math.max(az, bz)) continue;
      const ay = view.getFloat32(a + 4, true);
      const by = view.getFloat32(b + 4, true);
      front = Math.min(front, ay + (by - ay) * (z - az) / (bz - az));
    }
  }
  return front;
}

function assertFlushStackingLip(stl) {
  // The default six-unit bin joins the straight wall to its stacking lip at 42 mm.
  const step = Math.abs(frontWallAtHeight(stl, 41.99) - frontWallAtHeight(stl, 42.01));
  assert.ok(step < 0.002, `Expected a flush stacking lip, found a ${step.toFixed(4)} mm step`);
}

function assertFullWidthLabelShelf(stl) {
  const view = new DataView(stl.buffer, stl.byteOffset, stl.byteLength);
  const intervals = [];
  // Section through the flat label surface of the default 2×1×6 bin.
  const shelfHeight = 40.8;
  const shelfDepth = 10;
  const tolerance = 0.002;
  for (let facet = 84; facet < stl.byteLength; facet += 50) {
    const points = [12, 24, 36].map((offset) => [0, 4, 8].map((axis) =>
      view.getFloat32(facet + offset + axis, true)));
    if (points.some((point) => Math.abs(point[2] - shelfHeight) > tolerance)) continue;
    const crossings = [];
    for (const [i, [x, y]] of points.entries()) {
      const [nextX, nextY] = points[(i + 1) % 3];
      if (shelfDepth < Math.min(y, nextY) || shelfDepth >= Math.max(y, nextY)) continue;
      crossings.push(x + (nextX - x) * (shelfDepth - y) / (nextY - y));
    }
    if (crossings.length === 2) intervals.push(crossings.sort((a, b) => a - b));
  }
  let end = -38;
  for (const [left, right] of intervals.sort(([a], [b]) => a - b)) {
    if (left > end + tolerance) break;
    end = Math.max(end, right);
  }
  assert.ok(end >= 38, `Expected a continuous label shelf across the bin, got to x=${end.toFixed(2)} mm`);
}

// Exercise the actual Cloudflare/Vite configuration. The general UI smoke
// runner intentionally omits the Worker and cannot catch its HTML CSP errors.
let server;
let browser;
try {
  let baseUrl = process.env.KLIPPEE_DEV_SMOKE_URL;
  if (!baseUrl) {
    server = await createServer({
      configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
      clearScreen: false,
      logLevel: "warn",
      server: { host: "127.0.0.1", port: 4176, strictPort: false },
    });
    await server.listen();
    const address = server.httpServer.address();
    assert.ok(address && typeof address !== "string");
    baseUrl = `http://127.0.0.1:${address.port}`;
  }

  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(new URL(baseUrl).hostname), "Use a loopback Vite URL for development startup checks");
  const response = await fetch(baseUrl);
  assert.equal(response.status, 200);
  const policy = response.headers.get("content-security-policy") ?? "";
  const nonce = policy.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(nonce, "Development HTML must keep a nonce-based script policy");
  const scriptPolicy = policy.split("; ").find((part) => part.startsWith("script-src "));
  assert.ok(!scriptPolicy.includes("'unsafe-inline'"), "Script policy must not allow arbitrary inline scripts");
  assert.ok(!scriptPolicy.includes("'wasm-unsafe-eval'"), "WebAssembly permission belongs on the CAD worker scripts");
  const html = await response.text();
  const inlineScripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attributes, source]) => !/\bsrc\s*=/.test(attributes) && source.trim());
  assert.ok(inlineScripts.some(([, , source]) => source.includes("injectIntoGlobalHook")), "Use the actual React refresh preamble");
  for (const [, attributes] of inlineScripts) {
    assert.ok(attributes.includes(`nonce="${nonce}"`), "React refresh startup script lacks a nonce allowed by CSP");
  }
  const secondResponse = await fetch(baseUrl);
  const secondNonce = secondResponse.headers.get("content-security-policy")?.match(/'nonce-([^']+)'/)?.[1];
  assert.ok(secondNonce);
  assert.notEqual(secondNonce, nonce, "Each HTML response needs a fresh nonce");
  assert.ok((await secondResponse.text()).includes(`nonce="${secondNonce}"`));
  assert.equal(response.headers.get("cache-control"), "no-store");
  console.log("ok - React refresh inline scripts match the HTML security policy");

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    if (globalThis.location.pathname !== "/gridfinity") return;
    globalThis.Worker = class extends globalThis.Worker {
      postMessage(request, ...args) {
        if (request.mode === "preview" && (request.repairStlFacets || request.kind === "gridfinity")) {
          this.addEventListener("message", ({ data }) => {
            if (data.result?.buffer) globalThis.gridfinityPreview = new Uint8Array(data.result.buffer);
          }, { once: true });
        }
        super.postMessage(request, ...args);
      }
    };
  });
  const errors = [];
  let hmrConnections = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
    if (message.text().includes("[vite] connected")) hmrConnections += 1;
  });
  // Anonymous fixtures avoid reading or changing the developer's local account
  // data. HTML, scripts, styles and their security headers pass through intact.
  await page.route("**/api/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    assert.equal(route.request().method(), "GET", "Startup must not write account data");
    const payload = pathname === "/api/auth/me" ? { user: null }
      : pathname === "/api/packages" ? { packages: [] } : null;
    assert.ok(payload, `Unexpected startup API request: ${pathname}`);
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(payload) });
  });
  await page.goto(baseUrl, { waitUntil: "commit" });
  await page.getByRole("heading", { name: "Sign in required", exact: true }).waitFor({ timeout: 90_000 });
  console.log("ok - default route mounts under the real development security policy");
  const cadNav = page.getByRole("group", { name: "CAD", exact: true });
  await cadNav.getByText("CAD", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Collapse app menu" }).click();
  await cadNav.getByText("CAD", { exact: true }).waitFor();
  await cadNav.getByRole("link", { name: "OpenGrid Editor", exact: true }).waitFor();
  await page.getByRole("button", { name: "Expand app menu" }).click();
  await page.goto(new URL("/openscad-studio", baseUrl).href, { waitUntil: "commit" });
  await page.getByLabel("CAD source panel", { exact: true }).waitFor({ timeout: 90_000 });
  assert.ok((await page.getByRole("textbox", { name: /Source/ }).inputValue()).includes("cube("));
  assert.deepEqual(errors, [], "Development startup must not emit browser errors");
  assert.ok(hmrConnections > 0, "Vite's hot-reload WebSocket must connect");
  console.log("ok - OpenSCAD source panel mounts without browser startup errors");

  const studioStatus = page.getByRole("status").filter({ hasText: /^Draft preview ready/ });
  await studioStatus.waitFor({ timeout: 60_000 });
  const originalStudioSize = (await studioStatus.textContent()).split(" · ")[1];
  await page.getByRole("textbox", { name: /Source/ }).fill('linear_extrude(2) text("Klippee", font="Liberation Sans:style=Bold");');
  await studioStatus.waitFor({ timeout: 60_000 });
  assert.notEqual((await studioStatus.textContent()).split(" · ")[1], originalStudioSize);
  console.log("ok - OpenSCAD previews automatically and renders text after a source edit under CSP");

  const desktop = page.viewportSize();
  assert.ok(desktop);
  await page.setViewportSize({ width: 390, height: 844 });
  const openMenu = page.getByRole("button", { name: "Open navigation menu" });
  await openMenu.click();
  await cadNav.getByRole("link", { name: "OpenGrid Editor", exact: true }).click();
  await openMenu.waitFor();
  await page.setViewportSize(desktop);
  const liteTile = page.getByRole("button", { name: "Lite Tile", exact: true, pressed: true });
  await liteTile.waitFor({ timeout: 60_000 });
  assert.equal(await cadNav.getByRole("link", { name: "OpenGrid Editor", exact: true }).getAttribute("aria-current"), "page");
  console.log("ok - the CAD sidebar group works in expanded, collapsed, and mobile navigation");
  const panelStatus = page.getByRole("status").filter({ hasText: /^Preview ready/ });
  await panelStatus.waitFor({ timeout: 60_000 });
  const originalSize = (await panelStatus.textContent()).split(" · ")[1];
  await page.getByRole("textbox", { name: "Width", exact: true }).fill("3");
  await panelStatus.waitFor({ timeout: 60_000 });
  assert.notEqual((await panelStatus.textContent()).split(" · ")[1], originalSize);
  const panelDownload = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("button", { name: "Export STL", exact: true }).click();
  assertBinaryStl(await readFile(await (await panelDownload).path()));
  await page.getByRole("button", { name: "Full Tile", exact: true }).click();
  await page.getByRole("link", { name: "OpenGrid Editor", exact: true }).click();
  await liteTile.waitFor({ timeout: 60_000 });
  console.log("ok - OpenGrid opens Lite Tile by default, previews edits, and exports STL");

  await page.goto(new URL("/opengrid-underware", baseUrl).href, { waitUntil: "commit" });
  const straightChannel = page.getByRole("button", { name: "Straight Channel", exact: true, pressed: true });
  await straightChannel.waitFor({ timeout: 60_000 });
  const design = page.getByRole("combobox", { name: "Design", exact: true });
  assert.equal(await design.inputValue(), "monokini-i-channel");
  await panelStatus.waitFor({ timeout: 60_000 });
  await design.selectOption("i-channel");
  await panelStatus.waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Bridge Channel", exact: true }).click();
  await page.getByRole("button", { name: "Bridge Channel", exact: true, pressed: true }).waitFor();
  await page.getByRole("link", { name: "OpenGrid Underware Editor", exact: true }).click();
  await straightChannel.waitFor({ timeout: 60_000 });
  await design.locator("option:checked").filter({ hasText: /^Monokini$/ }).waitFor({ state: "attached" });
  assert.equal(await design.inputValue(), "monokini-i-channel");
  console.log("ok - Underware opens Straight Channel by default and previews both designs from one list entry");

  await page.goto(new URL("/gridfinity", baseUrl).href, { waitUntil: "commit" });
  const selectedBins = page.getByRole("button", { name: "Bins", exact: true, pressed: true });
  await selectedBins.waitFor({ timeout: 60_000 });
  assert.equal(await page.getByRole("textbox", { name: "X", exact: true }).inputValue(), "2");
  assert.equal(await page.getByRole("textbox", { name: "Y", exact: true }).inputValue(), "1");
  const labelTab = page.getByRole("combobox", { name: "Label tab", exact: true });
  assert.equal(await labelTab.inputValue(), "Full");
  await panelStatus.waitFor({ timeout: 60_000 });
  const previewStl = async () => Uint8Array.from(await page.evaluate(() => Array.from(globalThis.gridfinityPreview)));
  const exportStl = async () => {
    const stl = page.waitForEvent("download", { timeout: 60_000 });
    await page.getByRole("button", { name: "Export STL", exact: true }).click();
    return readFile(await (await stl).path());
  };
  const fullPreview = await previewStl();
  const fullExport = await exportStl();
  await assertBinSize(page, fullExport);
  const fullPreviewVolume = closedMeshVolume(fullPreview);
  const fullExportVolume = closedMeshVolume(fullExport);
  assertFlushStackingLip(fullPreview);
  assertFlushStackingLip(fullExport);
  assertFullWidthLabelShelf(fullPreview);
  assertFullWidthLabelShelf(fullExport);
  const scoops = page.getByRole("combobox", { name: "Scooped floor", exact: true });
  assert.equal(await scoops.inputValue(), "Front");
  await scoops.selectOption("Both ends");
  await panelStatus.waitFor({ timeout: 60_000 });
  const bothPreview = await previewStl();
  const bothExport = await exportStl();
  await assertBinSize(page, bothExport);
  assert.ok(closedMeshVolume(bothPreview) > fullPreviewVolume + 100);
  assert.ok(closedMeshVolume(bothExport) > fullExportVolume + 100);
  assertFullWidthLabelShelf(bothExport);
  assertFlushStackingLip(bothExport);
  await scoops.selectOption("Front");
  await labelTab.selectOption("None");
  await panelStatus.waitFor({ timeout: 60_000 });
  assert.ok(fullPreviewVolume > closedMeshVolume(await previewStl()) + 100, "Full must add a label tab to the 2×1 preview");
  assert.ok(fullExportVolume > closedMeshVolume(await exportStl()) + 100, "Full must add a label tab to the 2×1 exported STL");
  await labelTab.selectOption("Full");
  console.log("ok - Gridfinity 2×1 preview and export have a full-width label shelf and a flush stacking lip");

  await page.getByRole("textbox", { name: "Z", exact: true }).fill("1.5");
  await page.getByRole("textbox", { name: "X", exact: true }).fill("1.5");
  await scoops.selectOption("Both ends");
  await panelStatus.waitFor({ timeout: 60_000 });
  const shallow = await exportStl();
  await assertBinSize(page, shallow);
  assert.ok(closedMeshVolume(shallow) < fullExportVolume, "The shallow 1.5-unit bin must still export");
  await page.getByRole("button", { name: "Reset parameters", exact: true }).click();

  await page.getByRole("button", { name: "Lite Bins", exact: true }).click();
  await panelStatus.waitFor({ timeout: 60_000 });
  assert.equal(await scoops.inputValue(), "None");
  const lite = await exportStl();
  await assertBinSize(page, lite);
  await scoops.selectOption("Both ends");
  await panelStatus.waitFor({ timeout: 60_000 });
  const liteBoth = await exportStl();
  assert.ok(closedMeshVolume(liteBoth) > closedMeshVolume(lite) + 100);
  await assertBinSize(page, liteBoth);
  await page.getByRole("combobox", { name: "Z measured in" }).selectOption("Internal height (mm)");
  await page.getByRole("textbox", { name: "Z", exact: true }).fill("21");
  await page.getByRole("combobox", { name: "Stacking lip" }).selectOption("None");
  await panelStatus.waitFor({ timeout: 60_000 });
  const flatLite = await exportStl();
  await assertBinSize(page, flatLite);
  assert.ok(closedMeshVolume(flatLite) > 0);
  console.log("ok - Gridfinity sizes match closed exports for shallow, fractional and multi-compartment bins with opposing scoops");

  await page.getByRole("button", { name: "Labelled Bins", exact: true }).click();
  assert.equal(await scoops.inputValue(), "Front");
  await scoops.selectOption("Both ends");
  await page.getByText("3D preview ready", { exact: true }).waitFor({ timeout: 120_000 });
  const download = page.waitForEvent("download", { timeout: 120_000 });
  await page.getByRole("button", { name: "Export with label inlay", exact: true }).click();
  const archive = unzipSync(await readFile(await (await download).path()));
  assert.deepEqual(Object.keys(archive), ["bin.stl", "labels.stl"]);
  Object.values(archive).forEach(assertBinaryStl);
  await assertBinSize(page, archive["bin.stl"]);
  assert.ok(closedMeshVolume(archive["bin.stl"]) > 0);
  await page.getByRole("link", { name: "Gridfinity Editor", exact: true }).click();
  await selectedBins.waitFor({ timeout: 60_000 });
  await page.getByRole("status").filter({ hasText: /^Preview ready/ }).waitFor({ timeout: 120_000 });
  assert.deepEqual(errors, [], "CAD preview and export must not emit browser errors");
  console.log("ok - Gridfinity opens Bins by default and renders both Bins and the Labelled Bins inlay ZIP under CSP");

  const inlineBlocked = await page.evaluate(() => new Promise((resolve) => {
    globalThis.__klippeeInlineProbe = false;
    const timeout = setTimeout(() => resolve(false), 2000);
    globalThis.document.addEventListener("securitypolicyviolation", (event) => {
      if (event.blockedURI === "inline" && event.effectiveDirective.startsWith("script-src")) {
        clearTimeout(timeout);
        resolve(!globalThis.__klippeeInlineProbe);
      }
    }, { once: true });
    const script = globalThis.document.createElement("script");
    script.textContent = "globalThis.__klippeeInlineProbe = true";
    globalThis.document.head.append(script);
  }));
  assert.equal(inlineBlocked, true, "Unmarked inline scripts must still be blocked");
  console.log("ok - hot reload connects and unmarked inline scripts remain blocked");
} finally {
  await browser?.close();
  await server?.close();
}
