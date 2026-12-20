import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeTextBuffer, LocalFsService } from "../src/worktree/fs-service.ts";
import type { Repositories } from "../src/db/repos/index.ts";

describe("LocalFsService.readFile encoding, URI & binary safety", () => {
  test("decodeTextBuffer handles UTF-8 BOM, UTF-16LE BOM, UTF-16BE BOM, and rejects binary NUL bytes", () => {
    const utf8Bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hello 世界", "utf8")]);
    expect(decodeTextBuffer(utf8Bom)).toBe("hello 世界");

    const utf16leBom = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("hello 世界", "utf16le")]);
    expect(decodeTextBuffer(utf16leBom)).toBe("hello 世界");

    const rawLe = Buffer.from("hello", "utf16le");
    const rawBe = Buffer.from(rawLe);
    rawBe.swap16();
    const utf16beBom = Buffer.concat([Buffer.from([0xfe, 0xff]), rawBe]);
    expect(decodeTextBuffer(utf16beBom)).toBe("hello");

    const binaryBuf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02]);
    expect(() => decodeTextBuffer(binaryBuf)).toThrow(/Binary file/i);
  });

  test("readFile accepts file:/// URI with #L fragment and rejects binary / traversal / non-file URIs", () => {
    const dir = mkdtempSync(join(tmpdir(), "anna-fs-preview-"));
    try {
      const mdPath = join(dir, "GUIDE.md");
      writeFileSync(mdPath, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# Title\n\nBody\n", "utf8")]));

      const binPath = join(dir, "raw.bin");
      writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02, 0x03]));

      const svc = new LocalFsService({} as Repositories);
      const uriPath = `file:///${mdPath.replace(/\\/g, "/")}#L1-L3`;
      const res = svc.readFile(uriPath);
      expect(res.kind).toBe("md");
      expect(res.name).toBe("GUIDE.md");
      expect(res.content).toBe("# Title\n\nBody\n");

      expect(() => svc.readFile(binPath)).toThrow(/Binary file/i);
      expect(() => svc.readFile("https://example.com/a.md")).toThrow(/forbidden/i);
      expect(() => svc.readFile(`${dir}\\..\\secret.txt`)).toThrow(/forbidden/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
