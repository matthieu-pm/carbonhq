import type { Document } from "./document";
export type ExportBox = { x: number; y: number; width: number; height: number };
export function exportSvg(doc: Document, layerId: string, boxes?: Map<string, ExportBox>): string;
