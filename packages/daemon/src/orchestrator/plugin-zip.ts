/**
 * Zero-dependency, Zip-Slip-hardened ZIP reader & writer for `.annaplugin` archives.
 *
 * Supports standard Store (method 0) and Deflate (method 8) ZIP entries with UTF-8 file names,
 * CRC-32 verification, path-traversal rejection, and archive size/count caps so untrusted
 * `.annaplugin` files cannot write outside the target staging directory or cause zip-bombs.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export interface ZipEntry {
  /** POSIX-style relative path inside the archive (e.g. `anna-plugin.json`, `dist/index.js`). */
  name: string;
  data: Uint8Array;
}

export interface ZipParseLimits {
  maxEntries?: number;
  maxTotalBytes?: number;
  maxEntryBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 512;
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024; // 64 MiB
const DEFAULT_MAX_ENTRY_BYTES = 32 * 1024 * 1024; // 32 MiB

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Normalizes and validates an archive entry path against Zip-Slip attacks.
 * Rejects absolute paths, Windows drive letters, NUL bytes, and `..` segments.
 */
export function sanitizeArchiveEntryPath(rawName: string): string | null {
  if (!rawName || rawName.includes("\0")) return null;
  const slashNorm = rawName.replace(/\\/g, "/");
  if (slashNorm.startsWith("/") || /^[a-zA-Z]:/.test(slashNorm)) return null;
  const segments = slashNorm.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0) return null;
  for (const seg of segments) {
    if (seg === ".." || /[\u0000-\u001f]/.test(seg)) return null;
  }
  return segments.join("/");
}

/** Parses a standard ZIP archive buffer into validated file entries (directories omitted). */
export function parseZipEntries(input: Uint8Array, limits?: ZipParseLimits): ZipEntry[] {
  const maxEntries = limits?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxTotalBytes = limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxEntryBytes = limits?.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;

  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (buf.length < 22) {
    throw new Error("Archive is too small to be a valid ZIP file");
  }

  // Locate End of Central Directory (EOCD) scanning backwards (max 64 KiB comment)
  const minOffset = Math.max(0, buf.length - 22 - 65535);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: End of Central Directory signature not found");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralSize = buf.readUInt32LE(eocdOffset + 12);
  const centralOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > maxEntries) {
    throw new Error(`ZIP archive has too many entries (${totalEntries} > ${maxEntries})`);
  }
  if (centralOffset + centralSize > eocdOffset) {
    throw new Error("Invalid ZIP archive: central directory exceeds file bounds");
  }

  const entries: ZipEntry[] = [];
  const seen = new Set<string>();
  let totalUncompressed = 0;
  let pos = centralOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (pos + 46 > centralOffset + centralSize || buf.readUInt32LE(pos) !== SIG_CENTRAL) {
      throw new Error("Invalid ZIP archive: corrupted central directory header");
    }
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    // Encrypted entries unsupported
    if ((flags & 0x0001) !== 0) {
      throw new Error(`Encrypted ZIP entry '${rawName}' is not supported`);
    }

    // Reject POSIX symlinks (S_IFLNK = 0o120000 in upper 16 bits of external attributes)
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symbolic link entry '${rawName}' is forbidden in plugin archives`);
    }

    // Skip explicit directory entries
    if (rawName.endsWith("/") || rawName.endsWith("\\")) continue;

    const cleanName = sanitizeArchiveEntryPath(rawName);
    if (!cleanName) {
      throw new Error(`Unsafe archive path '${rawName}' (path traversal or absolute path)`);
    }
    if (seen.has(cleanName.toLowerCase())) {
      throw new Error(`Duplicate archive entry '${cleanName}'`);
    }
    seen.add(cleanName.toLowerCase());

    if (uncompressedSize > maxEntryBytes) {
      throw new Error(`Archive entry '${cleanName}' exceeds size limit (${uncompressedSize} bytes)`);
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxTotalBytes) {
      throw new Error(`Archive total uncompressed size exceeds limit (${maxTotalBytes} bytes)`);
    }

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== SIG_LOCAL) {
      throw new Error(`Invalid ZIP archive: missing local header for '${cleanName}'`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Invalid ZIP archive: entry '${cleanName}' truncated`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let data: Uint8Array;
    if (method === 0) {
      data = new Uint8Array(compressedSlice);
    } else if (method === 8) {
      const inflated = inflateRawSync(compressedSlice, { maxOutputLength: maxEntryBytes });
      data = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for '${cleanName}'`);
    }

    if (data.byteLength !== uncompressedSize) {
      throw new Error(`Archive entry '${cleanName}' size mismatch (expected ${uncompressedSize}, got ${data.byteLength})`);
    }
    if (crc32(data) !== expectedCrc) {
      throw new Error(`Archive entry '${cleanName}' failed CRC-32 integrity check`);
    }

    entries.push({ name: cleanName, data });
  }

  return entries;
}

/** Creates a standard ZIP archive buffer (Deflate / Store with UTF-8 names & CRC-32). */
export function createZipArchive(entries: readonly ZipEntry[]): Uint8Array {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const cleanName = sanitizeArchiveEntryPath(entry.name);
    if (!cleanName) {
      throw new Error(`Cannot pack unsafe archive path '${entry.name}'`);
    }
    const nameBuf = Buffer.from(cleanName, "utf8");
    const raw = Buffer.from(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
    const deflated = deflateRawSync(raw, { level: 6 });
    const useStore = deflated.length >= raw.length;
    const body = useStore ? raw : deflated;
    const method = useStore ? 0 : 8;
    const crc = crc32(raw);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(SIG_LOCAL, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(SIG_CENTRAL, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0, 12);
    ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + body.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  const out = Buffer.concat([...localParts, centralBuf, eocd]);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
