[CmdletBinding()]
param(
  [string]$SourceRepo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,
  [string]$InstallDir = "C:\Programs\ANNA",
  [string]$PrebuiltDir = "",
  [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"

$AnnaHome = if ($env:ANNA_HOME) { $env:ANNA_HOME } else { Join-Path $env:USERPROFILE ".anna" }
$LogDir = Join-Path $AnnaHome "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$LogFile = Join-Path $LogDir "upgrade-portable.log"

function Write-Log([string]$msg) {
  $ts = (Get-Date).ToString("yyyy-MM-dd HH:mm:ss")
  $line = "[$ts] $msg"
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
  Write-Host $line
}

$WinIconToolsPath = Join-Path $PSScriptRoot "lib\win-icon-tools.ps1"

function Start-AsyncShellIconCacheRefresh([string]$ExePath, [string]$TargetDir) {
  if (-not (Test-Path -LiteralPath $WinIconToolsPath -PathType Leaf)) { return }
  try {
    $escTools = $WinIconToolsPath.Replace("'", "''")
    $escExe = $ExePath.Replace("'", "''")
    $escDir = $TargetDir.Replace("'", "''")
    $cmd = ". '$escTools'; Refresh-WindowsShellIconCache -ExePath '$escExe' -InstallDir '$escDir' -IncludePinnedShortcuts"
    $encoded = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($cmd))
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "powershell.exe"
    $psi.Arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand $encoded"
    $psi.UseShellExecute = $true
    $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    [void][System.Diagnostics.Process]::Start($psi)
    Write-Log "Scheduled asynchronous Windows Shell icon cache refresh for $ExePath."
  } catch {
    Write-Log "Async Shell icon cache refresh schedule failed (non-fatal): $($_.Exception.Message)"
  }
}

function Get-PortableUiProcesses([string]$TargetDir) {
  $norm = [System.IO.Path]::GetFullPath($TargetDir).TrimEnd("\") + "\"
  return Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ExecutablePath -and
      $_.ExecutablePath.StartsWith($norm, [System.StringComparison]::OrdinalIgnoreCase) -and
      ($_.Name -eq "ANNA.exe")
  }
}

function Get-PortableDaemonProcesses([string]$TargetDir) {
  $norm = [System.IO.Path]::GetFullPath($TargetDir).TrimEnd("\") + "\"
  return Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $isAnnadExe = $_.ExecutablePath -and
      $_.ExecutablePath.StartsWith($norm, [System.StringComparison]::OrdinalIgnoreCase) -and
      ($_.Name -eq "annad.exe")
    $isBunAnnad = $_.Name -eq "bun.exe" -and
      $_.CommandLine -and
      $_.CommandLine.IndexOf($norm, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
      $_.CommandLine.IndexOf("annad.js", [System.StringComparison]::OrdinalIgnoreCase) -ge 0
    $isAnnadExe -or $isBunAnnad
  }
}

function Get-PortableProcesses([string]$TargetDir) {
  $ui = @(Get-PortableUiProcesses -TargetDir $TargetDir)
  $dm = @(Get-PortableDaemonProcesses -TargetDir $TargetDir)
  return @($ui + $dm)
}

function Stop-ProcessListGracefully([scriptblock]$QueryFn, [int]$WaitSteps = 25) {
  $procs = @(& $QueryFn)
  foreach ($p in $procs) {
    Write-Log "Stopping portable process $($p.Name) (pid=$($p.ProcessId))"
    try { Stop-Process -Id $p.ProcessId -ErrorAction SilentlyContinue } catch {}
  }

  for ($i = 0; $i -lt $WaitSteps; $i++) {
    if (@(& $QueryFn).Count -eq 0) { return }
    Start-Sleep -Milliseconds 200
  }

  foreach ($p in @(& $QueryFn)) {
    Write-Log "Force stopping locked process $($p.Name) (pid=$($p.ProcessId))"
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Milliseconds 400
}

function Stop-PortableUiOnly([string]$TargetDir) {
  Stop-ProcessListGracefully -QueryFn { Get-PortableUiProcesses -TargetDir $TargetDir }
}

function Stop-PortableProcesses([string]$TargetDir) {
  Stop-ProcessListGracefully -QueryFn { Get-PortableProcesses -TargetDir $TargetDir }
}

function Get-DaemonArtifactSetSha256([string]$BaseDir) {
  $nshDir = Join-Path $BaseDir "nsh"
  if (-not (Test-Path -LiteralPath $nshDir -PathType Container)) { return $null }
  $relPaths = [System.Collections.Generic.List[string]]::new()
  foreach ($f in (Get-ChildItem -LiteralPath $nshDir -File -ErrorAction SilentlyContinue)) {
    if ($f.Name -eq "annad.js" -or ($f.Name -like "annad-*.js") -or $f.Name -eq "bun.exe") {
      $relPaths.Add("nsh/$($f.Name)")
    }
  }
  if ($relPaths.Count -eq 0) { return $null }
  $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
  $uniqueList = [System.Collections.Generic.List[string]]::new()
  foreach ($p in $relPaths) {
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
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $bytes = [System.Text.Encoding]::UTF8.GetBytes([string]::Concat($entries))
    $hex = ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace("-", "").ToLowerInvariant()
    return "sha256:$hex"
  } finally {
    $sha.Dispose()
  }
}

function Resolve-PortableUpgradeMode([string]$InstalledDir, [string]$StagedPrebuiltDir, $StagedPrebuiltMeta) {
  if (-not (Test-Path -LiteralPath $InstalledDir -PathType Container)) {
    return "full_stack"
  }
  $instHash = $null
  $instMetaPath = Join-Path $InstalledDir "nsh\build-meta.json"
  if (Test-Path -LiteralPath $instMetaPath -PathType Leaf) {
    try {
      $instMeta = Get-Content -LiteralPath $instMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($instMeta -and -not [string]::IsNullOrWhiteSpace($instMeta.daemonHash)) {
        $instHash = ([string]$instMeta.daemonHash).Trim().ToLowerInvariant()
      }
    } catch {}
  }
  if (-not $instHash) {
    $instHash = Get-DaemonArtifactSetSha256 -BaseDir $InstalledDir
  }

  $preHash = $null
  if ($StagedPrebuiltMeta -and -not [string]::IsNullOrWhiteSpace($StagedPrebuiltMeta.daemonHash)) {
    $preHash = ([string]$StagedPrebuiltMeta.daemonHash).Trim().ToLowerInvariant()
  }
  if (-not $preHash) {
    $preHash = Get-DaemonArtifactSetSha256 -BaseDir $StagedPrebuiltDir
  }

  if ($instHash -and $preHash -and $instHash.Equals($preHash, [System.StringComparison]::OrdinalIgnoreCase)) {
    return "ui_only"
  }
  return "full_stack"
}

function Invoke-DaemonLoopbackPost([string]$EndpointPath, [int]$TimeoutSec = 5) {
  $discoveryPath = Join-Path $AnnaHome "daemon.json"
  if (-not (Test-Path -LiteralPath $discoveryPath -PathType Leaf)) {
    Write-Log "Loopback POST $EndpointPath skipped: daemon.json not found at $discoveryPath"
    return $null
  }
  try {
    $disc = Get-Content -LiteralPath $discoveryPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $httpUrl = if ($disc.httpUrl) { ([string]$disc.httpUrl).TrimEnd("/") } else { "http://127.0.0.1:$($disc.port)" }
    $token = [string]$disc.token
    if ([string]::IsNullOrWhiteSpace($token)) { return $null }
    $uri = "$httpUrl$EndpointPath"
    $headers = @{ Authorization = "Bearer $token" }
    $res = Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -ContentType "application/json" -Body "{}" -TimeoutSec $TimeoutSec -ErrorAction Stop
    Write-Log "Loopback POST $EndpointPath succeeded."
    return $res
  } catch {
    Write-Log "Loopback POST $EndpointPath failed (non-fatal): $($_.Exception.Message)"
    return $null
  }
}

function Validate-PrebuiltRelease([string]$DirPath) {
  if (-not (Test-Path -LiteralPath $DirPath -PathType Container)) {
    throw "Prebuilt directory not found: $DirPath"
  }

  $requiredFiles = @(
    "ANNA.exe",
    "nsh\annad.js",
    "nsh\bundle.nshc",
    "nsh\app.json",
    "nsh\capabilities.json",
    "nsh\build-meta.json"
  )

  $missing = @()
  foreach ($rel in $requiredFiles) {
    $full = Join-Path $DirPath $rel
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
      $missing += $rel
      continue
    }
    $item = Get-Item -LiteralPath $full
    if ($item.Length -le 0) {
      $missing += "$rel (empty)"
    }
  }
  if ($missing.Count -gt 0) {
    throw "Prebuilt package at $DirPath is incomplete; missing required file(s): $($missing -join ', ')"
  }

  $metaPath = Join-Path $DirPath "nsh\build-meta.json"
  try {
    $metaRaw = Get-Content -LiteralPath $metaPath -Raw -Encoding UTF8
    $metaObj = $metaRaw | ConvertFrom-Json
  } catch {
    throw "Prebuilt nsh\build-meta.json at $metaPath is not valid JSON: $($_.Exception.Message)"
  }

  if ($null -eq $metaObj -or [string]::IsNullOrWhiteSpace($metaObj.buildCommit)) {
    throw "Prebuilt nsh\build-meta.json at $metaPath is missing a non-empty buildCommit field."
  }

  return $metaObj
}

$StartedAt = Get-Date

if (-not [string]::IsNullOrWhiteSpace($SourceRepo)) {
  if (Test-Path -LiteralPath $SourceRepo) {
    $SourceRepo = (Resolve-Path -LiteralPath $SourceRepo).Path
  } else {
    $SourceRepo = [System.IO.Path]::GetFullPath($SourceRepo)
  }
}

if ([string]::IsNullOrWhiteSpace($PrebuiltDir)) {
  if (-not [string]::IsNullOrWhiteSpace($env:ANNA_PREBUILT_DIR)) {
    $PrebuiltDir = [System.IO.Path]::GetFullPath($env:ANNA_PREBUILT_DIR)
  } elseif (-not [string]::IsNullOrWhiteSpace($SourceRepo)) {
    $PrebuiltDir = [System.IO.Path]::GetFullPath((Join-Path $SourceRepo "dist\portable-ready"))
  } else {
    Write-Log "ERROR: Neither -PrebuiltDir, ANNA_PREBUILT_DIR, nor -SourceRepo was provided."
    exit 1
  }
} else {
  $PrebuiltDir = [System.IO.Path]::GetFullPath($PrebuiltDir)
}

$PrebuiltDir = $PrebuiltDir.TrimEnd("\")
$InstallDir = [System.IO.Path]::GetFullPath($InstallDir).TrimEnd("\")
$BackupDir = "$InstallDir.prev"

Write-Log "=== Fast zero-compile upgrade started: PrebuiltDir=$PrebuiltDir -> InstallDir=$InstallDir ==="

$DeployStarted = $false

try {
  # 1. Validate prebuilt release completeness BEFORE stopping running ANNA or touching InstallDir
  if ($PrebuiltDir.Equals($InstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "PrebuiltDir and InstallDir resolve to the same path ($InstallDir); refusing to mirror in place."
  }

  $PrebuiltMeta = Validate-PrebuiltRelease -DirPath $PrebuiltDir
  $TargetCommit = $PrebuiltMeta.buildCommit.Trim()
  $UpgradeMode = Resolve-PortableUpgradeMode -InstalledDir $InstallDir -StagedPrebuiltDir $PrebuiltDir -StagedPrebuiltMeta $PrebuiltMeta
  Write-Log "Prebuilt package verified (commit=$TargetCommit, builtAt=$($PrebuiltMeta.builtAt), mode=$UpgradeMode). Zero-compile install proceeding."

  # 2. Backup current InstallDir -> InstallDir.prev (never touches ~/.anna user data!)
  if (Test-Path -LiteralPath $InstallDir) {
    Write-Log "Backing up $InstallDir -> $BackupDir..."
    if (Test-Path -LiteralPath $BackupDir) {
      Remove-Item -LiteralPath $BackupDir -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    & robocopy $InstallDir $BackupDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP /R:2 /W:1 | Out-Null
    if ($LASTEXITCODE -ge 8) {
      throw "Backup robocopy failed with exit code $LASTEXITCODE"
    }
  }

  # 3. Stop processes according to UpgradeMode:
  #    - ui_only: ONLY stop ANNA.exe; keep running annad + all active CLI tasks 100% untouched!
  #    - full_stack: stop ANNA.exe + gracefully stop annad via loopback endpoint (settling Workers & checkpointing WAL)
  if ($UpgradeMode -eq "ui_only") {
    Write-Log "UI-only upgrade mode detected (daemonHash unchanged): stopping ANNA.exe only; keeping annad + CLI running."
    Stop-PortableUiOnly -TargetDir $InstallDir
  } else {
    Write-Log "Full-stack upgrade mode detected (daemonHash changed): stopping ANNA.exe and gracefully shutting down annad."
    Stop-PortableUiOnly -TargetDir $InstallDir
    if (@(Get-PortableDaemonProcesses -TargetDir $InstallDir).Count -gt 0) {
      $stopRes = Invoke-DaemonLoopbackPost -EndpointPath "/api/system/graceful-stop" -TimeoutSec 6
      if ($stopRes) {
        # Wait up to 6s for annad to stop bound CLIs, checkpoint SQLite WAL, clean daemon.json & exit cleanly
        for ($i = 0; $i -lt 30; $i++) {
          if (@(Get-PortableDaemonProcesses -TargetDir $InstallDir).Count -eq 0) { break }
          Start-Sleep -Milliseconds 200
        }
      }
      if (@(Get-PortableDaemonProcesses -TargetDir $InstallDir).Count -gt 0) {
        Stop-ProcessListGracefully -QueryFn { Get-PortableDaemonProcesses -TargetDir $InstallDir }
      }
    }
  }

  # 4. Instant mirror deploy PrebuiltDir -> InstallDir (with automatic rollback on failure)
  $DeployStarted = $true
  Write-Log "Deploying prebuilt release into $InstallDir (mode=$UpgradeMode)..."
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  if ($UpgradeMode -eq "ui_only") {
    # Exclude daemon runtime files so running bun.exe / annad.js / chunks never hit ERROR_SHARING_VIOLATION
    & robocopy $PrebuiltDir $InstallDir /MIR /XF annad.js "annad-*.js" bun.exe /NFL /NDL /NJH /NJS /NC /NS /NP /R:5 /W:1 | Out-Null
  } else {
    & robocopy $PrebuiltDir $InstallDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP /R:5 /W:1 | Out-Null
  }
  if ($LASTEXITCODE -ge 8) {
    throw "Deploy robocopy failed with exit code $LASTEXITCODE"
  }

  # Ensure installed nsh\build-meta.json records the exact deployed InstallDir while preserving hashes
  # (public release builds stay strictly path-redacted: never re-inject sourceRepoPath / installDir).
  $DeployedMetaPath = Join-Path $InstallDir "nsh\build-meta.json"
  if (Test-Path -LiteralPath $DeployedMetaPath -PathType Leaf) {
    $DeployedMeta = Get-Content -LiteralPath $DeployedMetaPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $IsPublicMeta = $DeployedMeta.releaseChannel -eq "public"
    if (-not $IsPublicMeta) {
      $RecordedInstall = if ($DeployedMeta.installDir) { [System.IO.Path]::GetFullPath($DeployedMeta.installDir).TrimEnd("\") } else { "" }
      if (-not $RecordedInstall.Equals($InstallDir, [System.StringComparison]::OrdinalIgnoreCase)) {
        $UpdatedMetaObj = [ordered]@{
          buildCommit    = $TargetCommit
          builtAt        = if ($DeployedMeta.builtAt) { [string]$DeployedMeta.builtAt } else { "" }
          sourceRepoPath = if ($DeployedMeta.sourceRepoPath) { [string]$DeployedMeta.sourceRepoPath } else { $SourceRepo }
          installDir     = $InstallDir
          releaseChannel = if ($DeployedMeta.releaseChannel) { [string]$DeployedMeta.releaseChannel } else { "local" }
        }
        if ($DeployedMeta.daemonHash) { $UpdatedMetaObj.daemonHash = [string]$DeployedMeta.daemonHash }
        if ($DeployedMeta.uiHash) { $UpdatedMetaObj.uiHash = [string]$DeployedMeta.uiHash }
        $Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($DeployedMetaPath, (($UpdatedMetaObj | ConvertTo-Json -Depth 4) + "`n"), $Utf8NoBom)
      }
    }
  }

  # In ui_only mode, notify the still-running annad to refresh build-meta.json in memory (0ms interruption, with brief retry)
  if ($UpgradeMode -eq "ui_only") {
    $reloaded = $null
    for ($attempt = 1; $attempt -le 3; $attempt++) {
      $reloaded = Invoke-DaemonLoopbackPost -EndpointPath "/api/system/reload-build-meta" -TimeoutSec 5
      if ($reloaded) { break }
      Start-Sleep -Milliseconds 300
    }
  }

  Write-Log "Prebuilt release (commit=$TargetCommit, mode=$UpgradeMode) deployed successfully to $InstallDir."

  # 5. Relaunch updated ANNA.exe FIRST so cold launch starts immediately without waiting on Shell icon refresh
  $DeployedExe = Join-Path $InstallDir "ANNA.exe"
  if (-not $NoLaunch) {
    $AnnaExe = $DeployedExe
    Write-Log "Launching updated ANNA directly via $AnnaExe..."
    Start-Process -FilePath $AnnaExe -WorkingDirectory $InstallDir
  }

  # 5b. Asynchronously invalidate Windows Shell / Explorer / Task Manager / pinned taskbar icon cache
  #     in the background so updated EXE icons take effect without stalling ANNA.exe startup.
  Start-AsyncShellIconCacheRefresh -ExePath $DeployedExe -TargetDir $InstallDir

  $ElapsedSec = [math]::Round(((Get-Date) - $StartedAt).TotalSeconds, 2)
  Write-Log "=== Upgrade completed (commit=$TargetCommit, mode=$UpgradeMode, elapsed=${ElapsedSec}s) ==="
} catch {
  Write-Log "ERROR: $($_.Exception.Message)"
  $BackupExe = Join-Path $BackupDir "ANNA.exe"
  if ($DeployStarted -and (Test-Path -LiteralPath $BackupExe)) {
    Write-Log "Deploy failed after start; rolling back $InstallDir from $BackupDir..."
    try {
      if ($UpgradeMode -eq "ui_only") {
        # Preserve running annad & active Workers during UI-only rollback!
        Stop-PortableUiOnly -TargetDir $InstallDir
        New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
        & robocopy $BackupDir $InstallDir /MIR /XF annad.js "annad-*.js" bun.exe /NFL /NDL /NJH /NJS /NC /NS /NP /R:5 /W:1 | Out-Null
      } else {
        Stop-PortableProcesses -TargetDir $InstallDir
        New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
        & robocopy $BackupDir $InstallDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP /R:5 /W:1 | Out-Null
      }
      if ($LASTEXITCODE -ge 8) {
        Write-Log "CRITICAL: Rollback robocopy failed with exit code $LASTEXITCODE"
      } else {
        Write-Log "Rollback restored $InstallDir from $BackupDir."
        $RestoredExe = Join-Path $InstallDir "ANNA.exe"
        if (-not $NoLaunch) {
          if (Test-Path -LiteralPath $RestoredExe) {
            Write-Log "Relaunching rolled-back ANNA via $RestoredExe..."
            Start-Process -FilePath $RestoredExe -WorkingDirectory $InstallDir
          }
        }
        Start-AsyncShellIconCacheRefresh -ExePath $RestoredExe -TargetDir $InstallDir
      }
    } catch {
      Write-Log "CRITICAL: Rollback failed: $($_.Exception.Message)"
    }
  }
  exit 1
}
