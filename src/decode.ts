import crypto from "crypto";
import sharp from "sharp";

sharp.cache(false);

// A full, strict read of an image: every pixel is decoded (a truncated or damaged file
// FAILS here), and we keep a fingerprint of the decoded pixels plus the properties that
// decide whether two files show "the same thing" (bit depth, channels, colour space...).
export interface Decoded {
  format: string;
  width: number;      // as displayed (camera rotation applied)
  height: number;
  channels: number;
  depth: string;      // "uchar" = 8 bit, "ushort" = 16 bit ...
  space: string;      // "srgb", "b-w", "grey16", ...
  hasAlpha: boolean;
  icc: string;        // fingerprint of the colour profile ("" = none)
  pixelSha: string;   // fingerprint of the decoded pixels at the file's own bit depth
}

const MAX_PIXELS = 150_000_000; // refuse to decode absurdly big images (memory)

export async function decodeFull(file: string): Promise<Decoded> {
  const open = () => sharp(file, { failOn: "warning" });
  const m = await open().metadata();
  if (!m.format || !m.width || !m.height) throw new Error("the file could not be opened as an image");
  if (m.width * m.height > MAX_PIXELS) throw new Error("the image is too large to check safely");
  const depth = m.depth === "ushort" ? "ushort" : "uchar";
  const { data, info } = await open()
    .raw({ depth })
    .toBuffer({ resolveWithObject: true }); // throws if the data is truncated or damaged
  if (info.width !== m.width || info.height !== m.height) throw new Error("the decoded size does not match the header");
  const sideways = (m.orientation ?? 1) >= 5;
  return {
    format: m.format,
    width: sideways ? m.height : m.width,
    height: sideways ? m.width : m.height,
    channels: m.channels ?? info.channels,
    depth: m.depth ?? "uchar",
    space: m.space ?? "",
    hasAlpha: !!m.hasAlpha,
    icc: m.icc ? crypto.createHash("sha256").update(m.icc).digest("hex") : "",
    pixelSha: crypto.createHash("sha256").update(data).digest("hex"),
  };
}

// Same type, size, bit depth, channels, colour space: the minimum for ANY replacement.
export function sameGeometry(a: Decoded, b: Decoded): string | null {
  if (a.format !== b.format) return `different file type (${a.format} vs ${b.format})`;
  if (a.width !== b.width || a.height !== b.height) return "different size in pixels";
  if (a.depth !== b.depth) return `different bit depth (${a.depth} vs ${b.depth})`;
  if (a.channels !== b.channels || a.hasAlpha !== b.hasAlpha) return "different colour channels";
  if (a.space !== b.space) return `different colour space (${a.space} vs ${b.space})`;
  if (a.icc !== b.icc) return "different colour profile";
  return null;
}

// Lossless: geometry AND every pixel value identical.
export function sameContent(a: Decoded, b: Decoded): string | null {
  return sameGeometry(a, b) ?? (a.pixelSha === b.pixelSha ? null : "the pixels are not identical");
}
