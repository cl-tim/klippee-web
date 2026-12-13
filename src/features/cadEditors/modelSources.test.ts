import { posix } from "node:path";
import { expect, it } from "vitest";
import { cadEditorLibraries } from "./libraries";
import { loadModelSources } from "./modelSources";

for (const library of Object.values(cadEditorLibraries)) {
  const entries = new Set(library.models.map(model => model.file));
  it.each([...entries])("loads %s with its local includes and no other designs", async mainFile => {
    const files = await loadModelSources(library.id, mainFile);
    const names = new Set(files.map(file => file.name));
    expect([...names].filter(name => entries.has(name))).toEqual([mainFile]);
    for (const { name, source } of files) {
      expect(source.trim()).not.toBe("");
      // BOSL2 is installed in the worker. Local includes resolve from their parent file.
      for (const [, dependency] of source.matchAll(/^\s*(?:include|use)\s*<([^>]+)>/gm)) {
        if (dependency.startsWith("BOSL2/")) continue;
        expect(names, name).toContain(posix.join(posix.dirname(name), dependency));
      }
    }
  });
}
