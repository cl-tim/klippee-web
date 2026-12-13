import assert from "node:assert/strict";
import { it } from "node:test";
import { run } from "./helpers.mjs";

it("keeps the generated single-file printer CLI synchronized with its source modules", async () => {
  const result = await run(process.execPath, ["scripts/build-printer-cli.mjs", "--check"]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Printer CLI is up to date/);
});
