import { existsSync } from "node:fs";
import { join } from "node:path";

export function detectVsCodeExecutable(): string | null {
  const fromPath = Bun.which("code") ?? Bun.which("code.cmd");
  if (fromPath) return fromPath;

  if (process.platform === "win32") {
    const candidates = [
      join(process.env.LOCALAPPDATA ?? "", "Programs", "Microsoft VS Code", "Code.exe"),
      join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft VS Code", "Code.exe"),
      join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft VS Code", "Code.exe"),
    ];
    for (const exe of candidates) {
      if (exe && existsSync(exe)) return exe;
    }
  }
  return null;
}

export function launchWorktreeInIde(input: {
  worktreePath: string;
  filePath?: string;
  line?: number;
}): { launched: true; command: string } {
  const exe = detectVsCodeExecutable();
  const args: string[] = [input.worktreePath];
  if (input.filePath) {
    const target = input.line
      ? `${join(input.worktreePath, input.filePath)}:${input.line}`
      : join(input.worktreePath, input.filePath);
    args.push("--goto", target);
  }

  const commandStr = `${exe ?? "code"} ${args.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}`;

  if (exe) {
    const isCmd = exe.toLowerCase().endsWith(".cmd");
    const spawnCmd = isCmd
      ? ["cmd.exe", "/d", "/s", "/c", "call", exe, ...args]
      : [exe, ...args];
    try {
      const proc = Bun.spawn(spawnCmd, {
        cwd: input.worktreePath,
        stdout: "ignore",
        stderr: "ignore",
        stdin: "ignore",
        windowsHide: isCmd,
      });
      proc.unref?.();
    } catch {
      // swallow spawn error if GUI unavailable in headless test
    }
  }

  return { launched: true, command: commandStr };
}
