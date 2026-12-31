export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export interface ZipInputEntry {
  path: string;
  data: Uint8Array | string;
}

export interface ZipReadLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_ZIP_LIMITS: ZipReadLimits = {
  maxEntries: 256,
  maxEntryBytes: 8 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ data[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function bytesOf(data: Uint8Array | string): Uint8Array {
  return typeof data === "string" ? textEncoder.encode(data) : data;
}

/** Normalize an archive path and reject absolute paths, drive prefixes, and traversal. */
export function safeZipPath(path: string, label = "Archive entry path"): string {
  if (path.includes("\0")) throw new ZipError(`${label} contains a null byte.`);
  const cleaned = path.replace(/\\/g, "/");
  if (!cleaned || cleaned.startsWith("/") || /^[A-Za-z]:/.test(cleaned)) {
    throw new ZipError(`${label} "${path}" must be a relative path.`);
  }
  if (cleaned.length > 300) throw new ZipError(`${label} is too long.`);
  const segments: string[] = [];
  for (const segment of cleaned.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") throw new ZipError(`${label} "${path}" contains a traversal segment.`);
    segments.push(segment);
  }
  if (!segments.length) throw new ZipError(`${label} "${path}" is empty.`);
  return segments.join("/");
}

function assertUint32(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new ZipError(`${label} exceeds the ZIP32 limit.`);
  }
}

/**
 * Write a deterministic stored (uncompressed) ZIP archive. Entry order, DOS
 * timestamps, attributes, and UTF-8 flags are fixed so repeated exports are
 * byte-identical.
 */
export function writeZip(entries: readonly ZipInputEntry[]): Uint8Array {
  if (entries.length > 0xffff) throw new ZipError("Too many ZIP entries.");
  if (entries.length === 0) throw new ZipError("ZIP archive must contain at least one entry.");
  const prepared = entries.map((entry) => {
    const path = safeZipPath(entry.path);
    if (path.endsWith("/")) throw new ZipError(`ZIP entry path "${entry.path}" must name a file.`);
    const name = textEncoder.encode(path);
    const data = bytesOf(entry.data);
    assertUint32(data.length, `ZIP entry "${path}" size`);
    return { path, name, data, crc: crc32(data), offset: 0 };
  });
  const seen = new Set<string>();
  for (const entry of prepared) {
    if (seen.has(entry.path)) throw new ZipError(`Duplicate ZIP entry "${entry.path}".`);
    seen.add(entry.path);
  }

  let localSize = 0;
  for (const entry of prepared) localSize += 30 + entry.name.length + entry.data.length;
  const centralSize = prepared.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
  const totalSize = localSize + centralSize + 22;
  if (totalSize > 0xffffffff) throw new ZipError("ZIP archive exceeds the ZIP32 limit.");
  const output = new Uint8Array(totalSize);
  const view = new DataView(output.buffer);
  const dosTime = 0;
  const dosDate = 0x0021; // 1980-01-01
  const utf8Flag = 0x0800;

  let cursor = 0;
  for (const entry of prepared) {
    entry.offset = cursor;
    view.setUint32(cursor, 0x04034b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, utf8Flag, true);
    view.setUint16(cursor + 8, 0, true);
    view.setUint16(cursor + 10, dosTime, true);
    view.setUint16(cursor + 12, dosDate, true);
    view.setUint32(cursor + 14, entry.crc, true);
    view.setUint32(cursor + 18, entry.data.length, true);
    view.setUint32(cursor + 22, entry.data.length, true);
    view.setUint16(cursor + 26, entry.name.length, true);
    view.setUint16(cursor + 28, 0, true);
    output.set(entry.name, cursor + 30);
    output.set(entry.data, cursor + 30 + entry.name.length);
    cursor += 30 + entry.name.length + entry.data.length;
  }

  const centralOffset = cursor;
  for (const entry of prepared) {
    view.setUint32(cursor, 0x02014b50, true);
    view.setUint16(cursor + 4, 20, true);
    view.setUint16(cursor + 6, 20, true);
    view.setUint16(cursor + 8, utf8Flag, true);
    view.setUint16(cursor + 10, 0, true);
    view.setUint16(cursor + 12, dosTime, true);
    view.setUint16(cursor + 14, dosDate, true);
    view.setUint32(cursor + 16, entry.crc, true);
    view.setUint32(cursor + 20, entry.data.length, true);
    view.setUint32(cursor + 24, entry.data.length, true);
    view.setUint16(cursor + 28, entry.name.length, true);
    view.setUint16(cursor + 30, 0, true);
    view.setUint16(cursor + 32, 0, true);
    view.setUint16(cursor + 34, 0, true);
    view.setUint16(cursor + 36, 0, true);
    view.setUint32(cursor + 38, 0, true);
    view.setUint32(cursor + 42, entry.offset, true);
    output.set(entry.name, cursor + 46);
    cursor += 46 + entry.name.length;
  }
  const centralDirectorySize = cursor - centralOffset;

  view.setUint32(cursor, 0x06054b50, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, prepared.length, true);
  view.setUint16(cursor + 10, prepared.length, true);
  view.setUint32(cursor + 12, centralDirectorySize, true);
  view.setUint32(cursor + 16, centralOffset, true);
  view.setUint16(cursor + 20, 0, true);
  return output;
}

async function inflateRaw(data: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") {
    throw new ZipError("Deflate-compressed ZIP entries are not supported in this runtime.");
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const stream = new Blob([copy.buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += chunk.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ZipError(`ZIP entry expands beyond the ${maxBytes} byte limit.`);
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/** Read a ZIP archive with strict path, encryption, method, size, and CRC checks. */
export async function readZip(
  input: Uint8Array,
  limits: Partial<ZipReadLimits> = {},
): Promise<Map<string, Uint8Array>> {
  const resolved: ZipReadLimits = { ...DEFAULT_ZIP_LIMITS, ...limits };
  if (input.length < 22) throw new ZipError("File is too small to be a ZIP archive.");
  const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  const minEocd = Math.max(0, input.length - 22 - 0xffff);
  let eocd = -1;
  for (let offset = input.length - 22; offset >= minEocd; offset -= 1) {
    if (view.getUint32(offset, true) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("ZIP end-of-central-directory record was not found.");
  const diskNumber = view.getUint16(eocd + 4, true);
  const centralDisk = view.getUint16(eocd + 6, true);
  const diskEntries = view.getUint16(eocd + 8, true);
  const totalEntries = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const commentLength = view.getUint16(eocd + 20, true);
  if (diskNumber !== 0 || centralDisk !== 0 || diskEntries !== totalEntries) {
    throw new ZipError("Multi-disk ZIP archives are not supported.");
  }
  if (totalEntries === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    throw new ZipError("ZIP64 archives are not supported.");
  }
  if (eocd + 22 + commentLength > input.length) throw new ZipError("ZIP archive is truncated.");
  if (totalEntries > resolved.maxEntries) {
    throw new ZipError(`ZIP archive contains ${totalEntries} entries; the limit is ${resolved.maxEntries}.`);
  }
  if (centralOffset + centralSize > input.length || centralSize > input.length) {
    throw new ZipError("ZIP central directory is outside the file.");
  }

  const entries = new Map<string, Uint8Array>();
  let cursor = centralOffset;
  let totalBytes = 0;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > input.length) throw new ZipError("ZIP central directory is truncated.");
    if (view.getUint32(cursor, true) !== 0x02014b50) throw new ZipError("Invalid ZIP central directory entry signature.");
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const entryCommentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if (flags & 0x0001) throw new ZipError("Encrypted ZIP entries are not supported.");
    if (cursor + 46 + nameLength + extraLength + entryCommentLength > input.length) {
      throw new ZipError("ZIP central directory entry is truncated.");
    }
    const rawName = input.subarray(cursor + 46, cursor + 46 + nameLength);
    let name: string;
    try {
      name = textDecoder.decode(rawName);
    } catch {
      throw new ZipError("ZIP entry name is not valid UTF-8.");
    }
    cursor += 46 + nameLength + extraLength + entryCommentLength;
    if (name.endsWith("/")) continue; // directory entry

    const safePath = safeZipPath(name);
    if (entries.has(safePath)) throw new ZipError(`Duplicate ZIP entry "${safePath}".`);
    if (uncompressedSize > resolved.maxEntryBytes) {
      throw new ZipError(`ZIP entry "${safePath}" exceeds the ${resolved.maxEntryBytes} byte entry limit.`);
    }
    totalBytes += uncompressedSize;
    if (totalBytes > resolved.maxTotalBytes) {
      throw new ZipError(`ZIP archive expands beyond the ${resolved.maxTotalBytes} byte total limit.`);
    }
    if (method !== 0 && method !== 8) throw new ZipError(`ZIP entry "${safePath}" uses unsupported compression method ${method}.`);

    if (localOffset + 30 > input.length) throw new ZipError(`ZIP entry "${safePath}" local header is outside the file.`);
    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new ZipError(`ZIP entry "${safePath}" has an invalid local header.`);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > input.length) throw new ZipError(`ZIP entry "${safePath}" data is truncated.`);
    const compressed = input.subarray(dataStart, dataStart + compressedSize);
    let data: Uint8Array;
    if (method === 0) {
      if (compressedSize !== uncompressedSize) throw new ZipError(`Stored ZIP entry "${safePath}" has inconsistent sizes.`);
      data = compressed.slice();
    } else {
      data = await inflateRaw(compressed, resolved.maxEntryBytes);
    }
    if (data.length !== uncompressedSize) throw new ZipError(`ZIP entry "${safePath}" expanded to an unexpected size.`);
    if (crc32(data) !== expectedCrc) throw new ZipError(`ZIP entry "${safePath}" failed its CRC-32 check.`);
    entries.set(safePath, data);
  }
  return entries;
}
