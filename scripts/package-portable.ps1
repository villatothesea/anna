[CmdletBinding()]
param(
  [Alias("InstallDir")]
  [string]$OutDir = "",
  [string]$SourceRepo = "",
  [string]$TargetInstallDir = "",
  [switch]$Ready,
  # Rollback switch (also ANNA_SKIP_MATH_PATCH=1): build with upstream nsh-base (no KaTeX CJK
  # fallback, no anna.math.typeset host handler in ANNA.exe). See scripts/patch-nsh-render.ps1.
  [switch]$SkipMathPatch,
  # Public external release build (also ANNA_PUBLIC_RELEASE=1): stamps releaseChannel="public" and
  # defaults experimental V2 feature flags (v2Orchestration / v2Memory / v2ForwardCard / v2Probe) off.
  [switch]$PublicRelease
)

$ErrorActionPreference = "Stop"

function Write-Step([string]$msg) {
  Write-Host "[anna-package] $msg"
}

$WinIconToolsPath = Join-Path $PSScriptRoot "lib\win-icon-tools.ps1"
if (-not (Test-Path -LiteralPath $WinIconToolsPath -PathType Leaf)) {
  throw "Missing shared icon tooling: $WinIconToolsPath"
}
. $WinIconToolsPath

function Replace-DirectoryAtomic([string]$SourceDir, [string]$DestDir) {
  $parent = Split-Path -Path $DestDir -Parent
  $oldDir = Join-Path $parent (".anna-portable-old-" + [Guid]::NewGuid().ToString("N"))
  $movedOld = $false

  try {
    if (Test-Path -LiteralPath $DestDir) {
      for ($attempt = 1; $attempt -le 5; $attempt++) {
        try {
          [System.IO.Directory]::Move($DestDir, $oldDir)
          $movedOld = $true
          break
        } catch {
          if ($attempt -eq 5) { throw }
          Start-Sleep -Milliseconds 250
        }
      }
    }

    for ($attempt = 1; $attempt -le 5; $attempt++) {
      try {
        [System.IO.Directory]::Move($SourceDir, $DestDir)
        break
      } catch {
        if ($attempt -eq 5) { throw }
        Start-Sleep -Milliseconds 250
      }
    }

    if ($movedOld -and (Test-Path -LiteralPath $oldDir)) {
      Remove-Item -LiteralPath $oldDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  } catch {
    if ($movedOld -and (-not (Test-Path -LiteralPath $DestDir)) -and (Test-Path -LiteralPath $oldDir)) {
      try { [System.IO.Directory]::Move($oldDir, $DestDir) } catch {}
    }
    throw
  }
}

if ([string]::IsNullOrWhiteSpace($SourceRepo)) {
  $SourceRepo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
} else {
  $SourceRepo = (Resolve-Path $SourceRepo).Path
}

$DefaultReadyDir = if (-not [string]::IsNullOrWhiteSpace($env:ANNA_PREBUILT_DIR)) {
  [System.IO.Path]::GetFullPath($env:ANNA_PREBUILT_DIR)
} else {
  [System.IO.Path]::GetFullPath((Join-Path $SourceRepo "dist\portable-ready"))
}

$IsReadyOutput = $Ready.IsPresent -or [string]::IsNullOrWhiteSpace($OutDir)
$ResolvedOutDir = if ($IsReadyOutput) {
  $DefaultReadyDir
} else {
  [System.IO.Path]::GetFullPath($OutDir)
}
$ResolvedOutDir = $ResolvedOutDir.TrimEnd("\")

$MetaInstallDir = if (-not [string]::IsNullOrWhiteSpace($TargetInstallDir)) {
  [System.IO.Path]::GetFullPath($TargetInstallDir)
} elseif ($IsReadyOutput) {
  "C:\Programs\ANNA"
} else {
  $ResolvedOutDir
}

$DesktopDir = Join-Path $SourceRepo "apps\desktop"
$DaemonEntry = Join-Path $SourceRepo "packages\daemon\src\index.ts"
$IconIco = Join-Path $SourceRepo "assets\anna-icon.ico"
$IconGenerator = Join-Path $SourceRepo "scripts\generate-app-icon.ps1"
$NeedsIconRegen = (-not (Test-Path -LiteralPath $IconIco)) -or (
  (Test-Path -LiteralPath $IconGenerator) -and
  ((Get-Item -LiteralPath $IconGenerator).LastWriteTimeUtc -gt (Get-Item -LiteralPath $IconIco).LastWriteTimeUtc)
)
if ($NeedsIconRegen -and (Test-Path -LiteralPath $IconGenerator)) {
  Write-Step "Regenerating Nord Light 2x2 app icons via generate-app-icon.ps1..."
  & $IconGenerator -RepoRoot $SourceRepo
}
$RustWorkspace = Join-Path $DesktopDir ".nsh\rust"
$WinAppMainRs = Join-Path $RustWorkspace "windows-app\main.rs"
$WinAppCargoToml = Join-Path $RustWorkspace "windows-app\Cargo.toml"

if (-not (Test-Path $DesktopDir)) { throw "Desktop directory not found: $DesktopDir" }
if (-not (Test-Path $DaemonEntry)) { throw "Daemon entry not found: $DaemonEntry" }

# 1. Resolve exact HEAD short commit hash from source repo & installed nsh version
$BuildCommit = (git -C $SourceRepo rev-parse --short HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($BuildCommit)) {
  throw "Failed to resolve git HEAD commit in $SourceRepo"
}
$NshVersionRaw = (& nsh --version)
$NshVersionExit = $LASTEXITCODE
$NshVersionLine = if ($null -ne $NshVersionRaw) { ($NshVersionRaw | Out-String).Trim() } else { "" }
$NshVersion = if ($NshVersionLine -match 'nsh\s+([0-9]+\.[0-9]+\.[0-9]+[^\s]*)') { $Matches[1] } else { "" }
if ($NshVersionExit -ne 0 -or [string]::IsNullOrWhiteSpace($NshVersion)) {
  throw "Failed to resolve installed nsh version (exit code $NshVersionExit, output='$NshVersionLine')"
}
$BuiltAt = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
Write-Step "SourceRepo=$SourceRepo | Commit=$BuildCommit | Nsh=$NshVersionLine | OutDir=$ResolvedOutDir | MetaInstallDir=$MetaInstallDir"

$OutParent = Split-Path -Path $ResolvedOutDir -Parent
if ([string]::IsNullOrWhiteSpace($OutParent)) {
  throw "Invalid output directory (no parent directory): $ResolvedOutDir"
}
New-Item -ItemType Directory -Force -Path $OutParent | Out-Null

# BUG-8: Auto-reap stale .anna-portable-stage-* / .anna-portable-old-* directories (>30 min old)
$StaleCutoff = (Get-Date).AddMinutes(-30)
Get-ChildItem -LiteralPath $OutParent -Directory -Force -ErrorAction SilentlyContinue |
  Where-Object {
    ($_.Name -like ".anna-portable-stage-*" -or $_.Name -like ".anna-portable-old-*") -and
    $_.LastWriteTime -lt $StaleCutoff
  } |
  ForEach-Object {
    Write-Step "Cleaning stale portable staging dir: $($_.Name)"
    Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
  }

# Stage on the exact same volume as $ResolvedOutDir so final replacement is atomic (no partial packages)
$StageRoot = Join-Path $OutParent (".anna-portable-stage-" + [Guid]::NewGuid().ToString("N"))
$NshOutDir = Join-Path $StageRoot "nsh-out"
$PayloadDir = Join-Path $StageRoot "payload"
$PayloadNshDir = Join-Path $PayloadDir "nsh"
New-Item -ItemType Directory -Force -Path $NshOutDir, $PayloadNshDir | Out-Null

try {
  # 2. Build production JS bytecode + assets + nsh metadata (clean nsh/ bundle folder ~1.2 MB)
  #    Clean stale .nsh/out first so removed legacy assets (e.g. old fonts) never leak into portable builds.
  $IsPublicReleaseBuild = $PublicRelease.IsPresent -or ($env:ANNA_PUBLIC_RELEASE -eq "1") -or ($env:ANNA_PUBLIC_RELEASE -eq "true")
  $NshBuildOutDir = Join-Path $DesktopDir ".nsh\out"
  if (Test-Path -LiteralPath $NshBuildOutDir) {
    Write-Step "Cleaning stale .nsh/out build directory..."
    Remove-Item -LiteralPath $NshBuildOutDir -Recurse -Force
  }
  $PublicFlagPath = Join-Path $DesktopDir "src\publicReleaseFlag.ts"
  $OrigPublicFlag = $null
  $Utf8NoBomPre = New-Object System.Text.UTF8Encoding($false)
  if ($IsPublicReleaseBuild -and (Test-Path -LiteralPath $PublicFlagPath -PathType Leaf)) {
    $OrigPublicFlag = Get-Content -LiteralPath $PublicFlagPath -Raw
    $StampedPublicFlag = $OrigPublicFlag -replace "export const ANNA_PUBLIC_RELEASE_BUILD = false;", "export const ANNA_PUBLIC_RELEASE_BUILD = true;"
    [System.IO.File]::WriteAllText($PublicFlagPath, $StampedPublicFlag, $Utf8NoBomPre)
    Write-Step "Injected build-time __ANNA_PUBLIC_RELEASE__ = true into desktop bundle."
  }
  Write-Step "Building release JS bundle & assets via nsh build --release..."
  Push-Location $DesktopDir
  try {
    & nsh build --release
    if ($LASTEXITCODE -ne 0) {
      throw "nsh build --release failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
    if ($null -ne $OrigPublicFlag) {
      [System.IO.File]::WriteAllText($PublicFlagPath, $OrigPublicFlag, $Utf8NoBomPre)
    }
  }

  foreach ($f in @("app.json", "bundle.nshc", "capabilities.json")) {
    $src = Join-Path $NshBuildOutDir $f
    if (-not (Test-Path $src)) { throw "Missing nsh build artifact: $src" }
    Copy-Item -Path $src -Destination (Join-Path $PayloadNshDir $f) -Force
  }
  $OutAssets = Join-Path $NshBuildOutDir "assets"
  if (Test-Path $OutAssets) {
    Copy-Item -Path $OutAssets -Destination (Join-Path $PayloadNshDir "assets") -Recurse -Force
  }
  if (Test-Path $IconIco) {
    Copy-Item -Path $IconIco -Destination (Join-Path $PayloadNshDir "icon.ico") -Force
  }

  # 3. Compile stripped minimal native ANNA.exe (~24.5 MB, NO shader/webview/crypto/plot/rich-editor/emoji-picker)
  #    with built-in zero-console-flash daemon auto-launcher (ZERO .vbs / .cmd clutter!)
  #    Ensure .nsh/rust exists and matches the installed nsh toolchain version (e.g. 0.10.1) before compiling.
  # Set runner profile env vars BEFORE any `nsh package` or `cargo build` so cross-version
  # refresh and slim runner compilation share identical profile flags (avoids double Fat-LTO).
  $env:CARGO_PROFILE_RUNNER_STRIP = "true"
  $env:CARGO_PROFILE_RUNNER_OPT_LEVEL = "z"
  $env:CARGO_PROFILE_RUNNER_PANIC = "abort"
  # S4 runner size flags (strictly NO UPX, which breaks <=100MB shared working-set budget)
  $RunnerRustFlags = "-C symbol-mangling-version=v0 -C force-frame-pointers=no -C link-arg=/OPT:REF -C link-arg=/OPT:ICF"
  if ([string]::IsNullOrWhiteSpace($env:RUSTFLAGS)) {
    $env:RUSTFLAGS = $RunnerRustFlags
  } elseif (-not $env:RUSTFLAGS.Contains("/OPT:ICF")) {
    $env:RUSTFLAGS = "$($env:RUSTFLAGS) $RunnerRustFlags"
  }

  $NeedsRustRefresh = (-not (Test-Path $WinAppMainRs)) -or (-not (Test-Path $WinAppCargoToml))
  if (-not $NeedsRustRefresh -and -not [string]::IsNullOrWhiteSpace($NshVersion)) {
    $CargoTomlText = Get-Content -Path $WinAppCargoToml -Raw
    if ($CargoTomlText -notmatch ("version\s*=\s*`"={0}`"" -f [Regex]::Escape($NshVersion))) {
      Write-Step "Detected stale .nsh/rust workspace (expected nsh =$NshVersion); regenerating via nsh package..."
      $NeedsRustRefresh = $true
    }
  }
  if ($NeedsRustRefresh) {
    if (Test-Path $RustWorkspace) {
      $StaleCargoLock = Join-Path $RustWorkspace "Cargo.lock"
      if (Test-Path $StaleCargoLock) {
        Write-Step "Removing stale Cargo.lock before .nsh/rust refresh..."
        Remove-Item -Path $StaleCargoLock -Force
      }
    }
    Write-Step "Generating .nsh/rust Windows runner workspace for nsh $NshVersion..."
    Push-Location $DesktopDir
    try {
      & nsh package --target windows -o $NshOutDir
      if ($LASTEXITCODE -ne 0) {
        throw "nsh package --target windows failed while refreshing .nsh/rust (exit code $LASTEXITCODE)"
      }
    } finally {
      Pop-Location
    }
  }
  if (-not (Test-Path $WinAppMainRs)) {
    throw "Missing nsh generated Windows runner source: $WinAppMainRs"
  }
  $OrigMainRs = Get-Content -Path $WinAppMainRs -Raw
  $SlimMainRs = @'
//! ANNA Slim Windows Runner: stripped nsh/base parts + built-in silent portable daemon auto-launch.

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
fn resolve_bun_exe(app_dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let bundled = app_dir.join("nsh").join("bun.exe");
    if bundled.is_file() {
        return Some(bundled);
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let direct = dir.join("bun.exe");
            if direct.is_file() {
                return Some(direct);
            }
            let npm_bun = dir.join("node_modules").join("bun").join("bin").join("bun.exe");
            if npm_bun.is_file() {
                return Some(npm_bun);
            }
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let p = std::path::PathBuf::from(home).join(".bun").join("bin").join("bun.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        let p = std::path::PathBuf::from(appdata)
            .join("npm")
            .join("node_modules")
            .join("bun")
            .join("bin")
            .join("bun.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

#[cfg(target_os = "windows")]
const SAFE_A_ENV: &[(&str, &str)] = &[
    // SAFE-A runtime memory profile (preserves DFG JIT & bun:ffi; cuts idle/steady Priv by ~40 MB).
    ("BUN_JSC_useConcurrentGC", "0"),
    ("BUN_JSC_numberOfGCMarkers", "1"),
    ("BUN_JSC_useConcurrentJIT", "0"),
    ("BUN_JSC_useFTLJIT", "0"),
    ("MIMALLOC_PURGE_DELAY", "0"),
    ("MIMALLOC_PURGE_DECOMMITS", "1"),
    ("MIMALLOC_ARENA_EAGER_COMMIT", "0"),
];

#[cfg(target_os = "windows")]
struct PortableDaemonLaunch {
    app_dir: std::path::PathBuf,
    daemon_js: std::path::PathBuf,
    build_meta: Option<std::path::PathBuf>,
    port: u16,
}

#[cfg(target_os = "windows")]
fn prepare_portable_daemon_env() -> Option<PortableDaemonLaunch> {
    let exe = std::env::current_exe().ok()?;
    let app_dir = exe.parent()?.to_path_buf();
    let nsh_dir = app_dir.join("nsh");
    let daemon_js = nsh_dir.join("annad.js");
    if !daemon_js.is_file() {
        return None;
    }

    let build_meta_path = nsh_dir.join("build-meta.json");
    let build_meta = build_meta_path.is_file().then_some(build_meta_path);

    // Export exact portable runtime paths & SAFE-A defaults before spawning any background threads
    // so both the JS auto-respawn watchdog and the background daemon launcher inherit them safely.
    // SAFETY: Called during single-threaded main() startup before any threads are spawned.
    unsafe {
        std::env::set_var("ANNA_APP_DIR", &app_dir);
        std::env::set_var("ANNA_DAEMON_JS", &daemon_js);
        if let Some(ref meta) = build_meta {
            std::env::set_var("ANNA_BUILD_META", meta);
        }
        for &(k, v) in SAFE_A_ENV {
            if std::env::var_os(k).is_none() {
                std::env::set_var(k, v);
            }
        }
    }

    let port: u16 = std::env::var("ANNA_PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(48219);
    Some(PortableDaemonLaunch {
        app_dir,
        daemon_js,
        build_meta,
        port,
    })
}

#[cfg(target_os = "windows")]
fn ensure_portable_daemon_bg(launch: PortableDaemonLaunch) {
    use std::net::{SocketAddr, TcpStream};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::Duration;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    // Leave any Job Object ANNA.exe itself runs in (terminal / IDE / updater jobs often carry
    // KILL_ON_JOB_CLOSE), so closing or updating the desktop never takes annad down with it.
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

    let addr = SocketAddr::from(([127, 0, 0, 1], launch.port));
    if TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok() {
        return;
    }

    let mut cmd = if let Some(bun_exe) = resolve_bun_exe(&launch.app_dir) {
        let mut c = Command::new(bun_exe);
        c.args(["--smol", "run"]).arg(&launch.daemon_js);
        c
    } else {
        let mut c = Command::new("cmd.exe");
        c.args(["/d", "/s", "/c", "bun", "--smol", "run"]).arg(&launch.daemon_js);
        c
    };

    // CRITICAL on Windows 11: NEVER combine DETACHED_PROCESS with CREATE_NO_WINDOW!
    // DETACHED_PROCESS leaves bun.exe with NULL console, causing Windows Terminal to pop up
    // a visible window for every child `git` / CLI process. CREATE_NO_WINDOW alone gives bun.exe
    // an invisible console that all child processes inherit silently.
    // annad writes its own ~/.anna/annad.log (timestamps + stacks), so stdio can stay null.
    // The full environment (PATH, ANNA_*, APPDATA, ...) is inherited from ANNA.exe.
    cmd.current_dir(&launch.app_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB);
    if let Some(ref meta) = launch.build_meta {
        cmd.env("ANNA_BUILD_META", meta);
    }
    for &(k, v) in SAFE_A_ENV {
        if std::env::var_os(k).is_none() {
            cmd.env(k, v);
        }
    }

    // A job without JOB_OBJECT_LIMIT_BREAKAWAY_OK rejects the breakaway flag (ERROR_ACCESS_DENIED):
    // retry inside the job rather than not starting annad at all.
    // P1 #5: Never sleep-poll on startup — BootSplash mounts in 0ms on the main thread and the
    // desktop WebSocket client reconnects automatically as soon as annad begins listening.
    let _ = cmd.spawn().or_else(|_| {
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
        cmd.spawn()
    });
}

#[cfg(target_os = "windows")]
fn parse_install_plugin_arg() -> Option<String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir().ok();
    let normalize = |raw: &str| -> Option<String> {
        let trimmed = raw.trim().trim_matches('"').trim_matches('\'').trim();
        if trimmed.is_empty() {
            return None;
        }
        let p = std::path::PathBuf::from(trimmed);
        let resolved = if p.is_absolute() {
            p
        } else if let Some(ref base) = cwd {
            base.join(p)
        } else {
            p
        };
        Some(resolved.to_string_lossy().into_owned())
    };

    for i in 0..args.len() {
        let tok = args[i].trim();
        if tok == "--install-plugin" {
            if let Some(next) = args.get(i + 1) {
                if !next.trim().starts_with('-') {
                    return normalize(next);
                }
            }
            return None;
        }
        if let Some(val) = tok.strip_prefix("--install-plugin=") {
            return normalize(val);
        }
    }
    for tok in &args {
        let t = tok.trim().trim_matches('"');
        if !t.starts_with('-') && t.to_ascii_lowercase().ends_with(".annaplugin") {
            return normalize(t);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn ensure_annaplugin_file_association() {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};

    const HKEY_CURRENT_USER: isize = -2147483647; // 0x80000001
    const REG_SZ: u32 = 1;
    const RRF_RT_REG_SZ: u32 = 0x0000_0002;
    const SHCNE_ASSOCCHANGED: i32 = 0x0800_0000;
    const SHCNF_IDLIST: u32 = 0x0000;

    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn RegGetValueW(
            hkey: isize,
            lp_sub_key: *const u16,
            lp_value: *const u16,
            dw_flags: u32,
            pdw_type: *mut u32,
            pv_data: *mut u8,
            pcb_data: *mut u32,
        ) -> i32;
        fn RegSetKeyValueW(
            hkey: isize,
            lp_sub_key: *const u16,
            lp_value_name: *const u16,
            dw_type: u32,
            lp_data: *const u8,
            cb_data: u32,
        ) -> i32;
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHChangeNotify(w_event_id: i32, u_flags: u32, dw_item1: *const u8, dw_item2: *const u8);
    }

    let to_wide = |s: &str| -> Vec<u16> { OsStr::new(s).encode_wide().chain(Some(0)).collect() };
    let read_default = |sub_key: &str| -> Option<String> {
        let key_w = to_wide(sub_key);
        let mut size: u32 = 0;
        let rc = unsafe {
            RegGetValueW(HKEY_CURRENT_USER, key_w.as_ptr(), null(), RRF_RT_REG_SZ, null_mut(), null_mut(), &mut size)
        };
        if rc != 0 || size == 0 {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let rc2 = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                key_w.as_ptr(),
                null(),
                RRF_RT_REG_SZ,
                null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if rc2 != 0 {
            return None;
        }
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..end]))
    };
    let set_sz = |sub_key: &str, name: Option<&str>, val: &str| -> bool {
        let key_w = to_wide(sub_key);
        let name_w = name.map(&to_wide);
        let val_w = to_wide(val);
        let rc = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key_w.as_ptr(),
                name_w.as_ref().map_or(null(), |w| w.as_ptr()),
                REG_SZ,
                val_w.as_ptr().cast(),
                (val_w.len() * 2) as u32,
            )
        };
        rc == 0
    };

    let Ok(exe) = std::env::current_exe() else { return };
    let exe_str = exe.to_string_lossy();
    let expected_cmd = format!("\"{exe_str}\" --install-plugin \"%1\"");
    if read_default("Software\\Classes\\.annaplugin").as_deref() == Some("ANNA.PluginPackage")
        && read_default("Software\\Classes\\ANNA.PluginPackage\\shell\\open\\command").as_deref()
            == Some(expected_cmd.as_str())
    {
        return;
    }

    let ok = set_sz("Software\\Classes\\.annaplugin", None, "ANNA.PluginPackage")
        && set_sz("Software\\Classes\\.annaplugin", Some("Content Type"), "application/vnd.anna.plugin+zip")
        && set_sz("Software\\Classes\\.annaplugin\\OpenWithProgids", Some("ANNA.PluginPackage"), "")
        && set_sz("Software\\Classes\\ANNA.PluginPackage", None, "ANNA Plugin Package")
        && set_sz("Software\\Classes\\ANNA.PluginPackage\\DefaultIcon", None, &format!("\"{exe_str}\",0"))
        && set_sz("Software\\Classes\\ANNA.PluginPackage\\shell\\open\\command", None, &expected_cmd);
    if ok {
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, null(), null()) };
    }
}

#[cfg(target_os = "windows")]
fn forward_install_intent_to_running_daemon(file_path: &str) -> bool {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;

    let anna_home = std::env::var_os("ANNA_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| std::env::var_os("USERPROFILE").map(|h| std::path::PathBuf::from(h).join(".anna")));
    let Some(daemon_json_path) = anna_home.map(|h| h.join("daemon.json")) else {
        return false;
    };
    let Ok(raw) = std::fs::read_to_string(daemon_json_path) else {
        return false;
    };
    let extract_str = |key: &str| -> Option<String> {
        let pat = format!("\"{key}\"");
        let idx = raw.find(&pat)?;
        let rest = raw[idx + pat.len()..].trim_start().strip_prefix(':')?.trim_start();
        let rest = rest.strip_prefix('"')?;
        let end = rest.find('"')?;
        Some(rest[..end].to_owned())
    };
    let extract_port = || -> Option<u16> {
        let pat = "\"port\"";
        let idx = raw.find(pat)?;
        let rest = raw[idx + pat.len()..].trim_start().strip_prefix(':')?.trim_start();
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse().ok()
    };
    let (Some(port), Some(token)) = (extract_port(), extract_str("token")) else {
        return false;
    };

    let escaped_path = file_path.replace('\\', "\\\\").replace('"', "\\\"");
    let body = format!("{{\"filePath\":\"{escaped_path}\"}}");
    let req = format!(
        "POST /api/plugins/install-intent HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(250)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut resp = String::new();
    let _ = stream.read_to_string(&mut resp);
    resp.contains("\"delivered\":true") || resp.contains("\"delivered\": true")
}

fn main() -> std::process::ExitCode {
    #[cfg(target_os = "windows")]
    {
        if let Some(pkg_path) = parse_install_plugin_arg() {
            if forward_install_intent_to_running_daemon(&pkg_path) {
                return std::process::ExitCode::SUCCESS;
            }
            // Cold start: pass the `.annaplugin` path into the desktop JS runtime via env var.
            // SAFETY: single-threaded startup before spawning any threads.
            unsafe {
                std::env::set_var("ANNA_INSTALL_PLUGIN_PATH", &pkg_path);
            }
        }
        // P1 #5: Only perform sub-millisecond single-threaded env setup on main(), then offload
        // file-association registry checks & portable daemon launch to a background thread so
        // main() reaches nsh_windows_app::main() + BootSplash with 0ms synchronous blocking.
        let daemon_launch = prepare_portable_daemon_env();
        let _ = std::thread::Builder::new()
            .name("anna-cold-boot".into())
            .spawn(move || {
                ensure_annaplugin_file_association();
                if let Some(launch) = daemon_launch {
                    ensure_portable_daemon_bg(launch);
                }
            });
    }

    #[cfg(target_os = "windows")]
    {
        let mut parts: Vec<nsh_base::parts::Part> = vec![
            nsh_base::parts::core,
            nsh_base::parts::overlays,
            nsh_base::parts::text_view,
            nsh_base::parts::resizable,
        ];
        #[cfg(feature = "editor")]
        {
            parts.push(nsh_base::parts::editor);
            parts.push(nsh_base::parts::diff);
        }
        #[cfg(feature = "term")]
        {
            parts.push(nsh_base::parts::term);
        }
        nsh_platform_windows::set_ui_sets(vec![nsh_base::registry_of(parts)]);
        nsh_platform_windows::set_components(app_components);
        // @ANNA_MATH_HOST_REGISTER@
    }
    nsh_windows_app::main()
}

#[cfg(target_os = "windows")]
fn app_components(__nsh_components: &nsh_platform_windows::Components) {}

// @ANNA_MATH_HOST_FN@

#[cfg(target_os = "windows")]
#[allow(unused_imports)]
use nsh_core::element::__private::no_native_components as __nsh_native_components_windows;
'@

  $RunnerFeatures = @("js", "net", "svg", "editor", "term", "highlight", "math", "websocket", "media")
  if ((Test-Path $WinAppCargoToml) -and ((Get-Content -Path $WinAppCargoToml -Raw) -match '(?m)^\s*webp\s*=')) {
    $RunnerFeatures += "webp"
  }
  $RunnerFeaturesArg = $RunnerFeatures -join ","

  $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)

  # 3a. Vendor & patch the nsh render pipeline (idempotent, ANNA-RENDER-PATCH v13 for nsh 0.10.1):
  #     text stays upstream symmetric grayscale; nsh 0.10.1 natively handles exact-px icon decode (#6230)
  #     and 9-slice shadow baking; retained patches cover scroll pixel snap, minimize_fade, RichEdit
  #     clamp, D2D 12MiB + idle/close trim, canvas fast paths, per-area scissor, L3/image caps,
  #     compact syntect (no two-face), and nsh-base RaTeX CJK fallback + anna.math.typeset host handler.
  #     Must run AFTER any `nsh package` refresh because that regenerates .nsh/rust/Cargo.toml.
  $SkipMath = $SkipMathPatch.IsPresent -or ($env:ANNA_SKIP_MATH_PATCH -eq "1")
  & (Join-Path $SourceRepo "scripts\patch-nsh-render.ps1") -RustWorkspace $RustWorkspace -NshVersion $NshVersion -SkipMathPatch:$SkipMath

  # 3b. The anna.math.typeset host handler exists only with the patched nsh-base (math_layout).
  $MathHostEnabled = (-not $SkipMath) -and (Test-Path (Join-Path $RustWorkspace "vendor\nsh-base\src\text_view\math\anna_layout.rs"))
  $MathHostRegister = ""
  $MathHostFn = ""
  if ($MathHostEnabled) {
    $MathHostRegister = @'
#[cfg(feature = "math")]
        nsh_platform_windows::set_host_handlers(anna_host_handlers);
'@
    $MathHostFn = @'
/// ANNA-RENDER-PATCH v7 (scripts/patch-nsh-render.ps1) + P1 #5: answers the app's
/// `host.call("anna.math.typeset", { tex, display?, fontSize?, color? })` with the patched
/// nsh-base's RaTeX layout (vector paths, CJK text runs, SVG) on a single resident mpsc
/// worker thread with a 256-entry SVG/JSON LRU cache (zero per-formula thread spawning).
#[cfg(all(target_os = "windows", feature = "math"))]
fn anna_host_handlers(host: &nsh_platform_windows::HostChannel) {
    use nsh_base::text_view::math_layout;
    use nsh_platform_windows::HostCall;
    use std::collections::{HashMap, VecDeque};
    use std::sync::{mpsc, Mutex, OnceLock};

    const MATH_LRU_CAP: usize = 256;

    static MATH_TX: OnceLock<Mutex<mpsc::Sender<HostCall>>> = OnceLock::new();
    let tx_lock = MATH_TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel::<HostCall>();
        let _ = std::thread::Builder::new()
            .name("anna-math".into())
            .spawn(move || {
                let mut cache = HashMap::with_capacity(MATH_LRU_CAP);
                let mut order: VecDeque<String> = VecDeque::with_capacity(MATH_LRU_CAP);

                while let Ok(call) = rx.recv() {
                    let args = call.data().clone();
                    let key = args.to_string();
                    if let Some(hit) = cache.get(&key).cloned() {
                        if let Some(pos) = order.iter().position(|k| k == &key) {
                            order.remove(pos);
                            order.push_back(key);
                        }
                        call.reply(Ok(hit));
                        continue;
                    }
                    let res = math_layout::typeset_json(&args);
                    if let Ok(ref val) = res {
                        if cache.len() >= MATH_LRU_CAP {
                            if let Some(evicted) = order.pop_front() {
                                cache.remove(&evicted);
                            }
                        }
                        cache.insert(key.clone(), val.clone());
                        order.push_back(key);
                    }
                    call.reply(res);
                }
            });
        Mutex::new(tx)
    });

    host.handle(math_layout::HOST_FUNCTION, move |call| {
        if call.is_post() {
            return;
        }
        if let Ok(tx) = tx_lock.lock() {
            let _ = tx.send(call);
        }
    });
}
'@
    Write-Step "Slim runner registers host.call handler anna.math.typeset (patched nsh-base math_layout)"
  } else {
    Write-Step "Math patch skipped: slim runner has no anna.math.typeset handler (upstream nsh-base)"
  }
  $SlimMainRs = $SlimMainRs.Replace("// @ANNA_MATH_HOST_REGISTER@", $MathHostRegister.TrimEnd()).Replace("// @ANNA_MATH_HOST_FN@", $MathHostFn.TrimEnd())

  Write-Step "Compiling slim stripped ANNA.exe (features=$RunnerFeaturesArg, LTO + strip + opt-level=z)..."
  [System.IO.File]::WriteAllText($WinAppMainRs, $SlimMainRs, $Utf8NoBom)
  try {
    Push-Location $RustWorkspace
    try {
      & cargo build --profile runner -p nsh-app--windows-app --bin nsh-app--windows-app --no-default-features --features $RunnerFeaturesArg
      if ($LASTEXITCODE -ne 0) {
        throw "Slim runner cargo build failed with exit code $LASTEXITCODE"
      }
    } finally {
      Pop-Location
    }
  } finally {
    [System.IO.File]::WriteAllText($WinAppMainRs, $OrigMainRs, $Utf8NoBom)
  }

  $BuiltRunnerExe = Join-Path $RustWorkspace "target\runner\nsh-app--windows-app.exe"
  if (-not (Test-Path $BuiltRunnerExe)) {
    throw "Expected compiled runner binary missing: $BuiltRunnerExe"
  }
  $AnnaOutExe = Join-Path $PayloadDir "ANNA.exe"
  Copy-Item -Path $BuiltRunnerExe -Destination $AnnaOutExe -Force

  if (-not (Test-Path -LiteralPath $IconIco)) {
    throw "Missing required application icon file: $IconIco"
  }
  Write-Step "Embedding ANNA Nord Light icon into ANNA.exe (DIB <=64px + PNG >=128px)..."
  Embed-WindowsIcon -ExePath $AnnaOutExe -IcoPath $IconIco
  $IconVerifyMsg = Assert-EmbeddedWindowsIcon -ExePath $AnnaOutExe
  Write-Step "Embedded icon verified: $IconVerifyMsg"
  $AnnaExeItem = Get-Item $AnnaOutExe
  Write-Step "Slim ANNA.exe ready ($([math]::Round($AnnaExeItem.Length / 1MB, 2)) MB)"

  # 4. Bundle minified single-file daemon into nsh/annad.js (no splitting -> miThreads=1, unused ajv stripped)
  $AnnadJsOut = Join-Path $PayloadNshDir "annad.js"
  $BuildDaemonScript = Join-Path $SourceRepo "scripts\build-daemon.ts"
  $BuildDaemonArgs = @("run", $BuildDaemonScript, "--entry", $DaemonEntry, "--outfile", $AnnadJsOut, "--single-file")
  if ($IsPublicReleaseBuild) {
    $BuildDaemonArgs += "--public-release"
  }
  Write-Step "Bundling minified single-file nsh/annad.js via build-daemon.ts --single-file (channel=$(if ($IsPublicReleaseBuild) { 'public' } else { 'local' }))..."
  & bun @BuildDaemonArgs
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path $AnnadJsOut)) {
    throw "build-daemon.ts failed with exit code $LASTEXITCODE"
  }
  $AnnadJsItem = Get-Item $AnnadJsOut
  Write-Step "Bundled nsh/annad.js ($([math]::Round($AnnadJsItem.Length / 1MB, 2)) MB)"

  # 5a. Bundle prebuilt mobile update artifacts (optional) into dist\mobile\ BEFORE computing uiHash
  $MobileSrcDir = Join-Path $SourceRepo "dist\mobile"
  $MobileArtifacts = @("ANNA-Mobile.apk", "web-bundle.zip", "version.json")
  $MobileCopied = @()
  foreach ($MobileArtifact in $MobileArtifacts) {
    $MobileArtifactSrc = Join-Path $MobileSrcDir $MobileArtifact
    if (-not (Test-Path -LiteralPath $MobileArtifactSrc -PathType Leaf)) { continue }
    $PayloadMobileDir = Join-Path $PayloadDir "dist\mobile"
    New-Item -ItemType Directory -Force -Path $PayloadMobileDir | Out-Null
    Copy-Item -LiteralPath $MobileArtifactSrc -Destination (Join-Path $PayloadMobileDir $MobileArtifact) -Force
    $MobileCopied += "$MobileArtifact ($([math]::Round((Get-Item -LiteralPath $MobileArtifactSrc).Length / 1MB, 2)) MB)"
  }
  if ($MobileCopied.Count -gt 0) {
    Write-Step "Bundled mobile update artifacts into dist\mobile: $($MobileCopied -join ', ')"
  } else {
    Write-Step "No dist\mobile artifacts (APK / web-bundle.zip) in source repo; skipping mobile update bundle"
  }

  # 5b. Compute deterministic daemonHash & uiHash matching UpdateService (Ordinal SHA256(path + "\0" + sha256(bytes) + "\n"))
  function Get-ArtifactSetSha256([string]$BaseDir, [string[]]$RelPaths) {
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    $uniqueList = [System.Collections.Generic.List[string]]::new()
    foreach ($p in $RelPaths) {
      $norm = $p.Replace("\", "/")
      if ($seen.Add($norm)) { $uniqueList.Add($norm) }
    }
    $sorted = $uniqueList.ToArray()
    [System.Array]::Sort($sorted, [System.StringComparer]::Ordinal)
    $entries = [System.Collections.Generic.List[string]]::new()
    foreach ($rel in $sorted) {
      $full = Join-Path $BaseDir ($rel.Replace("/", "\"))
      if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
      $fileHash = (Get-FileHash -LiteralPath $full -Algorithm SHA256).Hash.ToLowerInvariant()
      $entries.Add("$rel`0$fileHash`n")
    }
    if ($entries.Count -eq 0) { return $null }
    $combined = [string]::Concat($entries)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
      $bytes = [System.Text.Encoding]::UTF8.GetBytes($combined)
      $digest = $sha.ComputeHash($bytes)
      $hex = ([System.BitConverter]::ToString($digest)).Replace("-", "").ToLowerInvariant()
      return "sha256:$hex"
    } finally {
      $sha.Dispose()
    }
  }

  $DaemonRelFiles = [System.Collections.Generic.List[string]]::new()
  foreach ($f in (Get-ChildItem -LiteralPath $PayloadNshDir -File -ErrorAction SilentlyContinue)) {
    if ($f.Name -eq "annad.js" -or ($f.Name -like "annad-*.js") -or $f.Name -eq "bun.exe") {
      $DaemonRelFiles.Add("nsh/$($f.Name)")
    }
  }
  $DaemonHash = Get-ArtifactSetSha256 -BaseDir $PayloadDir -RelPaths $DaemonRelFiles.ToArray()

  $UiRelFiles = [System.Collections.Generic.List[string]]::new()
  foreach ($fixed in @("ANNA.exe", "nsh/bundle.nshc", "nsh/app.json", "nsh/capabilities.json", "nsh/icon.ico")) {
    $UiRelFiles.Add($fixed)
  }
  foreach ($subDir in @("nsh\assets", "dist\mobile")) {
    $absSub = Join-Path $PayloadDir $subDir
    if (Test-Path -LiteralPath $absSub -PathType Container) {
      $baseLen = $PayloadDir.TrimEnd("\").Length + 1
      foreach ($f in (Get-ChildItem -LiteralPath $absSub -Recurse -File -ErrorAction SilentlyContinue)) {
        $UiRelFiles.Add($f.FullName.Substring($baseLen).Replace("\", "/"))
      }
    }
  }
  $UiHash = Get-ArtifactSetSha256 -BaseDir $PayloadDir -RelPaths $UiRelFiles.ToArray()

  # 5c. Write nsh/build-meta.json (UTF-8 without BOM) — keeps root folder clean with ONLY ANNA.exe + nsh/
  #     Public release builds strictly omit local machine paths (sourceRepoPath / installDir).
  $MetaObj = [ordered]@{
    buildCommit    = $BuildCommit
    builtAt        = $BuiltAt
    daemonHash     = $DaemonHash
    uiHash         = $UiHash
    releaseChannel = $(if ($IsPublicReleaseBuild) { "public" } else { "local" })
  }
  if (-not $IsPublicReleaseBuild) {
    $MetaObj.sourceRepoPath = $SourceRepo
    $MetaObj.installDir = $MetaInstallDir
  }
  $MetaJson = ($MetaObj | ConvertTo-Json -Depth 4) + "`n"
  $PayloadMetaPath = Join-Path $PayloadNshDir "build-meta.json"
  [System.IO.File]::WriteAllText($PayloadMetaPath, $MetaJson, $Utf8NoBom)
  Write-Step "Computed artifact hashes: daemonHash=$DaemonHash | uiHash=$UiHash"

  # 6. Verify all required core artifacts before atomic replacement
  $RequiredArtifacts = @(
    "ANNA.exe",
    "nsh\annad.js",
    "nsh\bundle.nshc",
    "nsh\app.json",
    "nsh\capabilities.json",
    "nsh\build-meta.json"
  )
  foreach ($reqFile in $RequiredArtifacts) {
    $fullReq = Join-Path $PayloadDir $reqFile
    if (-not (Test-Path -LiteralPath $fullReq -PathType Leaf)) {
      throw "Staged payload missing required artifact: $reqFile"
    }
    if ((Get-Item -LiteralPath $fullReq).Length -le 0) {
      throw "Staged payload artifact is empty: $reqFile"
    }
  }
  $ParsedMeta = Get-Content -LiteralPath $PayloadMetaPath -Raw | ConvertFrom-Json
  if ([string]::IsNullOrWhiteSpace($ParsedMeta.buildCommit) -or [string]::IsNullOrWhiteSpace($ParsedMeta.builtAt)) {
    throw "Staged nsh/build-meta.json is missing buildCommit or builtAt"
  }

  # 7. Atomically swap staged payload into OutDir on the same drive (zero half-written packages; never touches ~/.anna!)
  Write-Step "Atomically publishing portable package to $ResolvedOutDir..."
  Replace-DirectoryAtomic -SourceDir $PayloadDir -DestDir $ResolvedOutDir
  Refresh-WindowsShellIconCache -ExePath (Join-Path $ResolvedOutDir "ANNA.exe") -InstallDir $ResolvedOutDir

  $TotalBytes = (Get-ChildItem -LiteralPath $ResolvedOutDir -Recurse -File | Measure-Object Length -Sum).Sum
  Write-Step "Portable package ready at $ResolvedOutDir (commit $BuildCommit | total $([math]::Round($TotalBytes / 1MB, 2)) MB)"
} finally {
  if (Test-Path -LiteralPath $StageRoot) {
    Remove-Item -LiteralPath $StageRoot -Recurse -Force -ErrorAction SilentlyContinue
  }
}
