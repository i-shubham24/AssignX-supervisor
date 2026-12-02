/**
 * Upload checks for files staff send through portal-api (migration 0180).
 *
 * The declared type and extension are never trusted: the real bytes decide the type, and the
 * stored content type comes from that verified type. SVG and HTML are refused because they can
 * carry script. There is no antivirus engine yet, so "clean" means "verified allowed type".
 */

export type FileFamily =
  | "pdf" | "doc" | "zip" | "png" | "jpeg" | "webp" | "gif"
  | "mp4" | "mp3" | "wav" | "psd" | "text";

const OOXML: Record<string, string> = {
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const TEXT_TYPES: Record<string, string> = { ".txt": "text/plain", ".csv": "text/csv", ".md": "text/markdown" };

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function startsWith(bytes: Uint8Array, sig: number[], offset = 0): boolean {
  if (bytes.length < offset + sig.length) return false;
  return sig.every((b, i) => bytes[offset + i] === b);
}

function looksLikeUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
    return true;
  } catch {
    return false;
  }
}

/** The file family from the leading bytes, or null when it is not an allowed type. */
export function sniff(bytes: Uint8Array, extension: string): FileFamily | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return "pdf";
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "gif";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x41, 0x56, 0x45], 8)) return "wav";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) || startsWith(bytes, [0x50, 0x4b, 0x05, 0x06])) return "zip";
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "doc";
  if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return "mp4"; // ....ftyp (mp4, mov, m4a)
  if (startsWith(bytes, [0x49, 0x44, 0x33]) || startsWith(bytes, [0xff, 0xfb]) || startsWith(bytes, [0xff, 0xf3])) return "mp3";
  if (startsWith(bytes, [0x38, 0x42, 0x50, 0x53])) return "psd";
  // Plain text has no signature: only for text extensions, and only if it really is UTF-8 text.
  if (extension in TEXT_TYPES && looksLikeUtf8Text(bytes)) return "text";
  return null;
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot === filename.length - 1) return "";
  const ext = filename.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "");
  return ext ? `.${ext}` : "";
}

/** A display name with no path, control characters or odd length. */
export function safeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "file";
  // Drop control characters (code points below 32, and 127).
  const cleaned = Array.from(base)
    .filter((ch) => {
      const c = ch.codePointAt(0) ?? 0;
      return c >= 32 && c !== 127;
    })
    .join("")
    .trim()
    .slice(0, 200);
  return cleaned || "file";
}

function contentType(family: FileFamily, extension: string): string {
  switch (family) {
    case "pdf": return "application/pdf";
    case "doc": return "application/msword";
    case "zip": return OOXML[extension] ?? "application/zip";
    case "png": return "image/png";
    case "jpeg": return "image/jpeg";
    case "webp": return "image/webp";
    case "gif": return "image/gif";
    case "mp4": return extension === ".mov" ? "video/quicktime" : extension === ".m4a" ? "audio/mp4" : "video/mp4";
    case "mp3": return "audio/mpeg";
    case "wav": return "audio/wav";
    case "psd": return "image/vnd.adobe.photoshop";
    case "text": return TEXT_TYPES[extension] ?? "text/plain";
  }
}

export type FileCheck =
  | { ok: true; filename: string; extension: string; mimeType: string; bytes: Uint8Array; family: FileFamily }
  | { ok: false; status: number; message: string };

/** Read and verify one uploaded file. imagesOnly is for snapshots. */
export async function checkUpload(value: unknown, opts: { imagesOnly?: boolean } = {}): Promise<FileCheck> {
  if (!(value instanceof File)) return { ok: false, status: 400, message: "Attach a file." };
  const limit = opts.imagesOnly ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
  if (value.size === 0) return { ok: false, status: 400, message: "That file is empty." };
  if (value.size > limit) return { ok: false, status: 413, message: `Files can be up to ${Math.round(limit / 1048576)} MB.` };
  const bytes = new Uint8Array(await value.arrayBuffer());
  const filename = safeFilename(value.name);
  const extension = extensionOf(filename);
  const family = sniff(bytes, extension);
  if (!family) return { ok: false, status: 415, message: "That file type isn't allowed. Use PDF, Office, images, video, audio, ZIP or plain text." };
  if (opts.imagesOnly && !["png", "jpeg", "webp", "gif"].includes(family)) {
    return { ok: false, status: 415, message: "Snapshots must be an image (PNG, JPEG, WebP or GIF)." };
  }
  return { ok: true, filename, extension, mimeType: contentType(family, extension), bytes, family };
}
