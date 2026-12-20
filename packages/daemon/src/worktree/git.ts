export const WINDOWS_BASE_AGENT_ENV: Record<string, string> = {
  ...(process.env as Record<string, string>),
  PYTHONUTF8: "1",
  PYTHONIOENCODING: "utf-8",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
  FORCE_COLOR: "0",
  NO_COLOR: "1",
  GIT_TERMINAL_PROMPT: "0",
  CI: "true",
};

const GIT_WIN_ARGS = [
  "-c",
  "core.quotepath=false",
  "-c",
  "core.longpaths=true",
  "-c",
  "core.autocrlf=false",
];

export interface GitExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export async function execGit(
  cwd: string,
  args: string[],
  options?: { allowFailure?: boolean; env?: Record<string, string>; timeoutMs?: number },
): Promise<GitExecResult> {
  const proc = Bun.spawn(["git", ...GIT_WIN_ARGS, ...args], {
    cwd,
    env: {
      ...WINDOWS_BASE_AGENT_ENV,
      ...(options?.env ?? {}),
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  if (options?.timeoutMs) {
    timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, options.timeoutMs);
  }

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (timer) clearTimeout(timer);

  if (exitCode !== 0 && !options?.allowFailure) {
    throw new Error(
      `git ${args.join(" ")} failed (exit ${exitCode}) in ${cwd}: ${stderr.trim() || stdout.trim()}`,
    );
  }

  return { exitCode, stdout, stderr };
}
