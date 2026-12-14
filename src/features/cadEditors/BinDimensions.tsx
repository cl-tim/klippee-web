import { SimpleGrid, Text } from "@mantine/core";
import type { CadDimensions } from "../cad/browserCad";

export function BinDimensions({ dimensions, pending }: { dimensions?: CadDimensions; pending?: boolean }) {
  return (
    <div role="group" aria-label="Overall dimensions in millimetres" aria-busy={pending}>
      <Text size="xs" c="dimmed">Overall size (mm)</Text>
      {dimensions ? (
        <SimpleGrid cols={3} spacing="xs" mt={4}>
          <Text size="sm" fw={600}>X {Number(dimensions.width.toFixed(2))}</Text>
          <Text size="sm" fw={600}>Y {Number(dimensions.depth.toFixed(2))}</Text>
          <Text size="sm" fw={600}>Z {Number(dimensions.height.toFixed(2))}</Text>
        </SimpleGrid>
      ) : (
        <Text size="sm" mt={4}>{pending ? "Measuring…" : "Dimensions unavailable"}</Text>
      )}
    </div>
  );
}
