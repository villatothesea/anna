/**
 * Pure Uint8Array binary PTY frame codec (zero Node/Bun/DOM dependencies, QuickJS & Bun safe).
 * Frame layout:
 *  Byte 0: FrameType (0x01 = PTY_STDOUT, 0x02 = PTY_STDIN, 0x03 = PTY_REPLAY)
 *  Byte 1: IdLength (N, 0..255)
 *  Byte 2..2+N-1: SubAgentId (UTF-8 bytes)
 *  Byte 2+N..end: Raw VT/ANSI payload bytes
 */

export const PTY_FRAME_TYPE = {
  STDOUT: 0x01,
  STDIN: 0x02,
  REPLAY: 0x03,
} as const;

export type PtyFrameType = (typeof PTY_FRAME_TYPE)[keyof typeof PTY_FRAME_TYPE];

export interface DecodedPtyFrame {
  frameType: PtyFrameType;
  subAgentId: string;
  payload: Uint8Array;
}

export function encodeUtf8(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

export function decodeUtf8(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i++]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < bytes.length) {
      const b1 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < bytes.length) {
      const b1 = bytes[i++]!;
      const b2 = bytes[i++]!;
      const b3 = bytes[i++]!;
      const cp =
        (((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f)) -
        0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    } else {
      out += "\uFFFD";
    }
  }
  return out;
}

export function encodePtyFrame(
  frameType: PtyFrameType,
  subAgentId: string,
  data: Uint8Array | string,
): Uint8Array {
  const idBytes = encodeUtf8(subAgentId);
  if (idBytes.length > 255) {
    throw new RangeError(`subAgentId UTF-8 byte length exceeds 255: ${idBytes.length}`);
  }
  const payloadBytes = typeof data === "string" ? encodeUtf8(data) : data;
  const frame = new Uint8Array(2 + idBytes.length + payloadBytes.length);
  frame[0] = frameType;
  frame[1] = idBytes.length;
  frame.set(idBytes, 2);
  frame.set(payloadBytes, 2 + idBytes.length);
  return frame;
}

export function decodePtyFrame(raw: ArrayBuffer | Uint8Array): DecodedPtyFrame {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (bytes.byteLength < 2) {
    throw new RangeError(`PTY binary frame too short: ${bytes.byteLength} bytes`);
  }
  const frameType = bytes[0] as PtyFrameType;
  if (
    frameType !== PTY_FRAME_TYPE.STDOUT &&
    frameType !== PTY_FRAME_TYPE.STDIN &&
    frameType !== PTY_FRAME_TYPE.REPLAY
  ) {
    throw new RangeError(`Unknown PTY frame type: 0x${bytes[0]!.toString(16)}`);
  }
  const idLength = bytes[1]!;
  if (bytes.byteLength < 2 + idLength) {
    throw new RangeError(
      `PTY binary frame truncated: expected at least ${2 + idLength} bytes, got ${bytes.byteLength}`,
    );
  }
  const subAgentId = decodeUtf8(bytes.subarray(2, 2 + idLength));
  const payload = bytes.subarray(2 + idLength);
  return {
    frameType,
    subAgentId,
    payload,
  };
}
