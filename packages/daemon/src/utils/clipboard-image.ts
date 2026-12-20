import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export interface ClipboardImageReadResult {
  found: boolean;
  path?: string;
  name?: string;
  mimeType?: "image/png";
  sizeBytes?: number;
  previewUrl?: string;
  reason?: string;
}

export type PowerShellClipboardRunner = (
  script: string,
  env: Record<string, string>,
  timeoutMs: number,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

export interface ClipboardImageReadOptions {
  uploadsDir: string;
  httpUrl?: string;
  authToken?: string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  runPowerShell?: PowerShellClipboardRunner;
}

const WIN_CLIPBOARD_PNG_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName System.Windows.Forms",
  "Add-Type -AssemblyName System.Drawing",
  "$saved = $false",
  "if ([System.Windows.Forms.Clipboard]::ContainsData('PNG')) {",
  "  $pngData = [System.Windows.Forms.Clipboard]::GetData('PNG')",
  "  if ($pngData -is [System.IO.MemoryStream] -and $pngData.Length -gt 8) {",
  "    try { [System.IO.File]::WriteAllBytes($env:ANNA_CLIP_OUT, $pngData.ToArray()); $saved = $true } finally { $pngData.Dispose() }",
  "  }",
  "}",
  "if (-not $saved) {",
  "  $img = [System.Windows.Forms.Clipboard]::GetImage()",
  "  if ($null -ne $img) {",
  "    try { $img.Save($env:ANNA_CLIP_OUT, [System.Drawing.Imaging.ImageFormat]::Png); $saved = $true } finally { $img.Dispose() }",
  "  }",
  "}",
  "if (-not $saved -and [System.Windows.Forms.Clipboard]::ContainsFileDropList()) {",
  "  $files = [System.Windows.Forms.Clipboard]::GetFileDropList()",
  "  if ($null -ne $files -and $files.Count -eq 1) {",
  "    $f = $files[0]",
  "    if ([System.IO.File]::Exists($f) -and $f -match '\\.(png|jpe?g|bmp|gif|webp|tiff?)$') {",
  "      $img2 = [System.Drawing.Image]::FromFile($f)",
  "      try { $img2.Save($env:ANNA_CLIP_OUT, [System.Drawing.Imaging.ImageFormat]::Png); $saved = $true } finally { $img2.Dispose() }",
  "    }",
  "  }",
  "}",
  "if ($saved) { Write-Output 'OK' } else { Write-Output 'EMPTY' }",
].join("; ");

async function defaultRunPowerShell(
  script: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-STA",
      "-Command",
      script,
    ],
    {
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, ...env },
      windowsHide: true,
    },
  );

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    if (timedOut) {
      return { exitCode: -1, stdout, stderr: stderr || "PowerShell clipboard read timed out" };
    }
    return { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads an image from the OS clipboard and saves it as a compact PNG into `uploadsDir`.
 * On Windows, invokes `System.Windows.Forms.Clipboard::GetImage()` in STA mode so arbitrarily large
 * 4K / multi-monitor uncompressed BMP screenshots are transcoded straight to PNG without hitting
 * `nsh`'s native `PasteEvent` byte ceiling. On non-Windows platforms, returns `{ found: false }` gracefully.
 */
export async function readClipboardImageToPng(
  options: ClipboardImageReadOptions,
): Promise<ClipboardImageReadResult> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    return {
      found: false,
      reason: `Clipboard image read is unsupported on platform '${platform}'`,
    };
  }

  const rootDir = resolve(options.uploadsDir);
  mkdirSync(rootDir, { recursive: true });

  const fileName = `clipboard-${Date.now()}-${randomBytes(3).toString("hex")}.png`;
  const outPath = resolve(join(rootDir, fileName));
  if (!outPath.toLowerCase().startsWith((rootDir + sep).toLowerCase())) {
    return { found: false, reason: "Invalid clipboard output path" };
  }

  const runner = options.runPowerShell ?? defaultRunPowerShell;
  const timeoutMs = options.timeoutMs ?? 10_000;

  try {
    const res = await runner(
      WIN_CLIPBOARD_PNG_SCRIPT,
      { ANNA_CLIP_OUT: outPath },
      timeoutMs,
    );

    if (res.exitCode === 0 && res.stdout.includes("OK") && existsSync(outPath)) {
      const sizeBytes = statSync(outPath).size;
      if (sizeBytes > 0) {
        const previewUrl =
          options.httpUrl && options.authToken
            ? `${options.httpUrl}/assets/uploads/${encodeURIComponent(fileName)}?token=${encodeURIComponent(options.authToken)}`
            : undefined;
        return {
          found: true,
          path: outPath,
          name: fileName,
          mimeType: "image/png",
          sizeBytes,
          ...(previewUrl ? { previewUrl } : {}),
        };
      }
    }

    if (existsSync(outPath)) {
      try {
        rmSync(outPath, { force: true });
      } catch {
        // ignore cleanup errors
      }
    }

    if (res.stdout.includes("EMPTY")) {
      return { found: false, reason: "No image currently on clipboard" };
    }
    return {
      found: false,
      reason: res.stderr.trim() || "Failed to read image from clipboard",
    };
  } catch (err) {
    if (existsSync(outPath)) {
      try {
        rmSync(outPath, { force: true });
      } catch {
        // ignore
      }
    }
    return {
      found: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
