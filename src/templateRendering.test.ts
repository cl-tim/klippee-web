import { describe, expect, it } from "vitest";
import { renderTemplateContent, renderTemplateFiles, TemplateRenderLimitError } from "./templateRendering";

describe("package template rendering", () => {
  it("bounds the total rendered UTF-8 bytes across all files", () => {
    const files = [{ content: "${KLIPPEE:value}" }, { content: "${KLIPPEE:value}" }];
    expect(renderTemplateFiles(files, { value: "éé" }, 8).map((file) => file.content)).toEqual(["éé", "éé"]);
    expect(() => renderTemplateFiles(files, { value: "éé" }, 7)).toThrow(TemplateRenderLimitError);
  });

  it("leaves inherited prototype names unresolved", () => {
    const placeholder = "${KLIPPEE:constructor}";
    expect(renderTemplateContent(placeholder, {})).toBe(placeholder);
    expect(renderTemplateContent(placeholder, { constructor: "explicit" })).toBe("explicit");
  });
});
