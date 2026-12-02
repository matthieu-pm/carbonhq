import type { Document, Layer } from "./document";

export function fillImage(layer: Pick<Layer, "effects">, effectId?: string): { mime: string; base64: string };
export function exportCode(
  doc: Document,
  root: Layer,
  options: { no_ids?: boolean; tailwind?: boolean },
  measure: (root: Layer) => Map<string, { width: number; height: number }>,
): { jsx: string; css?: string; files?: Record<string, string> };
