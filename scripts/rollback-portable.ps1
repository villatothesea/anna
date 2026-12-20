[CmdletBinding()]
param(
  [string]$InstallDir = "C:\Program Files\ANNA",
  [switch]$NoLaunch
)

$ErrorActionPreference = "Stop"

$WinIconToolsPath = Join-Path $PSScriptRoot "lib\win-icon-tools.ps1"
if (Test-Path -LiteralPath $WinIconToolsPath -PathType Leaf) {
  . $WinIconToolsPath
}

$InstallDir = [System.IO.Path]::GetFullPath($InstallDir)
$BackupDir = "$InstallDir.prev"

if (-not (Test-Path $BackupDir)) {
  throw "Backup directory not found: $BackupDir. Nothing to roll back."
}
if (-not (Test-Path (Join-Path $BackupDir "ANNA.exe"))) {
  throw "Backup at $BackupDir is incomplete (missing ANNA.exe)."
}

Write-Host "[anna-rollback] Stopping portable ANNA processes in $InstallDir..."
$norm = $InstallDir.TrimEnd("\") + "\"
$procs = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
  $isAnnaExe = $_.ExecutablePath -and
    $_.ExecutablePath.StartsWith($norm, [System.StringComparison]::OrdinalIgnoreCase) -and
    ($_.Name -eq "ANNA.exe" -or $_.Name -eq "annad.exe")
  $isBunAnnad = $_.Name -eq "bun.exe" -and
    $_.CommandLine -and
    $_.CommandLine.IndexOf($norm, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -and
    $_.CommandLine.IndexOf("annad.js", [System.StringComparison]::OrdinalIgnoreCase) -ge 0
  $isAnnaExe -or $isBunAnnad
}
foreach ($p in $procs) {
  Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Milliseconds 500

Write-Host "[anna-rollback] Restoring $BackupDir -> $InstallDir (preserving ~/.anna user data)..."
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
& robocopy $BackupDir $InstallDir /MIR /NFL /NDL /NJH /NJS /NC /NS /NP /R:5 /W:1 | Out-Null
if ($LASTEXITCODE -ge 8) {
  throw "Rollback robocopy failed with exit code $LASTEXITCODE"
}

Write-Host "[anna-rollback] Restored successfully."
$AnnaExe = Join-Path $InstallDir "ANNA.exe"
if (Get-Command Refresh-WindowsShellIconCache -ErrorAction SilentlyContinue) {
  Refresh-WindowsShellIconCache -ExePath $AnnaExe -InstallDir $InstallDir -IncludePinnedShortcuts
}
if (-not $NoLaunch) {
  Write-Host "[anna-rollback] Restarting ANNA via $AnnaExe..."
  Start-Process -FilePath $AnnaExe -WorkingDirectory $InstallDir
}
