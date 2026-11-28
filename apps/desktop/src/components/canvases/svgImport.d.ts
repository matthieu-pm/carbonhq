import type { Layer } from "./document";
export function importSvg(
  markup: string,
  placement: { page: string; parent?: string | null; x?: number; y?: number },
): { layers: Layer[]; root: string; dropped: string[] };
