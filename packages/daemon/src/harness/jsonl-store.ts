/**
 * Cold JSONL disk logger for raw high-frequency CLI stream frames.
 * Inspired by 0xfe-project/eta (MIT) packages/eta-storage-jsonl.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export class JsonlStore {
  public appendRaw(filePath: string, line: string): void {
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      appendFileSync(filePath, line.endsWith("\n") ? line : `${line}\n`, "utf8");
    } catch {
      // non-fatal disk log error
    }
  }

  public appendObject(filePath: string, obj: Record<string, unknown>): void {
    this.appendRaw(
      filePath,
      JSON.stringify({ ts: Date.now(), ...obj }),
    );
  }

  public readTailLines(filePath: string, maxLines = 100): string[] {
    if (!existsSync(filePath)) return [];
    try {
      const content = readFileSync(filePath, "utf8");
      const lines = content.split(/\r?\n/).filter(Boolean);
      return lines.slice(-maxLines);
    } catch {
      return [];
    }
  }
}
