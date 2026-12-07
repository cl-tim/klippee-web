import { Accordion } from "@mantine/core";
import type { ReactNode } from "react";

export function FormSections({
  sections,
  initialOpenCount = sections.length,
}: {
  sections: Array<{ title: string; content: ReactNode }>;
  initialOpenCount?: number;
}) {
  const items = sections.map((section) => ({
    ...section,
    value: encodeURIComponent(JSON.stringify(section.title)),
  }));

  return (
    <Accordion
      className="form-sections"
      classNames={{
        item: "form-section",
        control: "form-section-control",
        label: "form-section-title",
        content: "form-section-content",
      }}
      defaultValue={items.slice(0, initialOpenCount).map(({ value }) => value)}
      multiple
      order={3}
    >
      {items.map(({ title, content, value }) => (
        <Accordion.Item key={value} value={value}>
          <Accordion.Control>{title}</Accordion.Control>
          <Accordion.Panel>{content}</Accordion.Panel>
        </Accordion.Item>
      ))}
    </Accordion>
  );
}
