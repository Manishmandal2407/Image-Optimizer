import path from "path";
import { Config } from "./config";

// "What to shrink": which kinds of file Make smaller copies and Replace may touch.
//  * PNG  : lossless (every pixel is proven identical). On by default.
//  * JPEG : lossy (a little detail is lost for good). Off at every start.
//  * PDF  : lossy (the pictures inside are recompressed). Off at every start.
// The choice lives only in memory on purpose: after a restart it is back to "PNG only",
// so a lossy run can never happen by accident. config.json "processing": "lossy" is
// still understood and means "JPEG and PDF start ticked".
export interface Shrink { png: boolean; jpeg: boolean; pdf: boolean }
export type FileKind = "png" | "jpeg" | "pdf";

let current: Shrink | null = null;

export function getShrink(config: Config): Shrink {
  if (!current) {
    const lossy = config.processing === "lossy";
    current = { png: true, jpeg: lossy, pdf: lossy };
  }
  return { ...current };
}

export function setShrink(next: Shrink): void {
  current = { png: !!next.png, jpeg: !!next.jpeg, pdf: !!next.pdf };
}

export function isSelected(config: Config, kind: FileKind): boolean {
  return getShrink(config)[kind];
}

export function kindOf(relativePath: string): FileKind {
  const ext = path.extname(relativePath).toLowerCase();
  if (ext === ".png") return "png";
  if (ext === ".pdf") return "pdf";
  return "jpeg"; // .jpg and .jpeg
}

export const KIND_LABEL: Record<FileKind, string> = { png: "PNG", jpeg: "JPEG", pdf: "PDF" };

export function notSelectedMessage(kind: FileKind): string {
  return `${KIND_LABEL[kind]} files are not ticked in "What to shrink". Tick them first.`;
}
