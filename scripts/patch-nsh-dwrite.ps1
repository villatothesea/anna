[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$RustWorkspace,
  [Parameter(Mandatory = $true)]
  [string]$NshVersion,
  [switch]$Force
)

<#
  Compatibility entry point. The DirectWrite patch (ANNA-DWRITE-PATCH v1/v2: NATURAL rendering
  mode + system ClearType) has been withdrawn; text rendering is upstream nsh again (symmetric
  grayscale). All vendor patching now lives in scripts/patch-nsh-render.ps1, which also replaces
  any vendor directory left behind by the old patch.
#>

$ErrorActionPreference = "Stop"
& (Join-Path $PSScriptRoot "patch-nsh-render.ps1") -RustWorkspace $RustWorkspace -NshVersion $NshVersion -Force:$Force
