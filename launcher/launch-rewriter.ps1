#requires -Version 5.1
<#
  feiyu-etiquette rewriter launcher (llama.cpp llama-server)
  Starts the local compressed (Q4_K_M) llama-server backend on port 8181.

  What it does NOT do (by design):
    - no downloads, no installs, no registry / service / auto-start changes
    - never touches DSH profile or settings
    - never deletes or moves files

  Usage (from this folder):
    .\启动改写器-压缩版.cmd          (double-click friendly)
    powershell -NoProfile -ExecutionPolicy Bypass -File .\launch-rewriter.ps1 -CheckOnly

  Lookup order for llama-server.exe:
    1) -LlamaServer <path>
    2) env FEIYU_LLAMA_SERVER
    3) <this folder>\llama-server.exe
    4) <this folder>\llama-b*\llama-server.exe   (newest build wins)
    5) <this folder>\llama.cpp\llama-server.exe

  Lookup order for the model file:
    1) -ModelPath <path>
    2) env FEIYU_COMPRESSED_GGUF
    3) <this folder>\model\<filename>
    4) <this folder>\<filename>
#>
[CmdletBinding()]
param(
  [string]$ModelPath = '',
  [string]$LlamaServer = '',
  [int]$Port = 8181,
  [int]$CtxSize = 4096,
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$scriptRoot = Split-Path -Parent $PSCommandPath

function Write-Info([string]$msg) { Write-Host "[INFO]  $msg" -ForegroundColor Cyan }
function Write-Warn([string]$msg) { Write-Host "[WARN]  $msg" -ForegroundColor Yellow }
function Write-Err([string]$msg) { Write-Host "[ERROR] $msg" -ForegroundColor Red }

# ---- backend table (keep in sync with config.example.json) -----------------
$defaultModel = 'qwen3-merged-aigc_zhv3-Q4_K_M.gguf'
$envModel = 'FEIYU_COMPRESSED_GGUF'
$label = 'compressed Q4_K_M (GPU if available)'

# ---- 1. locate llama-server.exe -------------------------------------------
function Find-LlamaServer {
  if ($LlamaServer) {
    if (Test-Path -LiteralPath $LlamaServer -PathType Leaf) { return (Resolve-Path -LiteralPath $LlamaServer).Path }
    return $null
  }
  if ($env:FEIYU_LLAMA_SERVER -and (Test-Path -LiteralPath $env:FEIYU_LLAMA_SERVER -PathType Leaf)) {
    return (Resolve-Path -LiteralPath $env:FEIYU_LLAMA_SERVER).Path
  }
  $direct = Join-Path $scriptRoot 'llama-server.exe'
  if (Test-Path -LiteralPath $direct -PathType Leaf) { return $direct }

  $builds = @(Get-ChildItem -LiteralPath $scriptRoot -Directory -Filter 'llama-b*' -ErrorAction SilentlyContinue)
  if ($builds.Count -gt 0) {
    $builds | Sort-Object Name -Descending | ForEach-Object {
      $exe = Join-Path $_.FullName 'llama-server.exe'
      if (Test-Path -LiteralPath $exe -PathType Leaf) { return $exe }
    }
  }

  $nested = Join-Path $scriptRoot 'llama.cpp\llama-server.exe'
  if (Test-Path -LiteralPath $nested -PathType Leaf) { return $nested }
  return $null
}

$llama = Find-LlamaServer
if (-not $llama) {
  Write-Err "llama-server.exe not found."
  Write-Host "  Put llama-server.exe (or the extracted llama.cpp Windows package) next to this launcher,"
  Write-Host "  or pass -LlamaServer <path>, or set the FEIYU_LLAMA_SERVER environment variable."
  Write-Host "  Download: https://github.com/ggml-org/llama.cpp/releases"
  Write-Host "  Pick a 'bin-win-vulkan-x64' or 'bin-win-cpu-x64' package that contains llama-server.exe."
  exit 1
}
Write-Info "llama-server: $llama"

# ---- 2. locate the model file ---------------------------------------------
function Find-Model {
  if ($ModelPath) {
    if (Test-Path -LiteralPath $ModelPath -PathType Leaf) { return (Resolve-Path -LiteralPath $ModelPath).Path }
    return $null
  }
  if ($envModel -and (Test-Path -LiteralPath $envModel -PathType Leaf)) { return (Resolve-Path -LiteralPath $envModel).Path }

  $pluginRoot = Split-Path -Parent $scriptRoot
  $candidates = @(
    (Join-Path $scriptRoot (Join-Path 'model' $defaultModel)),
    (Join-Path $scriptRoot $defaultModel),
    (Join-Path $pluginRoot (Join-Path 'models' $defaultModel)),
    (Join-Path $pluginRoot $defaultModel)
  )
  foreach ($c in $candidates) {
    if (Test-Path -LiteralPath $c -PathType Leaf) { return (Resolve-Path -LiteralPath $c).Path }
  }
  return $null
}

$model = Find-Model
if (-not $model) {
  Write-Err "Model file not found: $defaultModel"
  Write-Host "  Looked in: .\model\$defaultModel  and  .\$defaultModel"
  Write-Host "  Pass -ModelPath <path> or set the $envModel environment variable."
  Write-Host "  Download (public, MIT-labeled on HuggingFace):"
  Write-Host "    https://huggingface.co/skskk/aigc-rewriter/resolve/main/$defaultModel"
  Write-Host "    mirror: https://hf-mirror.com/skskk/aigc-rewriter/resolve/main/$defaultModel"
  exit 1
}
Write-Info "model: $model"

# ---- 3. validate the model file (existence + size + GGUF magic) -----------
$sizeBytes = (Get-Item -LiteralPath $model).Length
if ($sizeBytes -lt 104857600) {
  Write-Err ("Model file looks incomplete: {0:N0} bytes (expected at least 100 MB)." -f $sizeBytes)
  Write-Host "  Re-download it; a partial download cannot be loaded by llama-server."
  exit 1
}
$fs = [IO.File]::OpenRead($model)
try {
  $magic = New-Object byte[] 4
  [void]$fs.Read($magic, 0, 4)
} finally {
  $fs.Close()
}
if ([Text.Encoding]::ASCII.GetString($magic) -ne 'GGUF') {
  Write-Err "Model file does not start with the GGUF magic bytes; it is not a GGUF file (or is corrupted)."
  exit 1
}
Write-Info ("model size: {0:N0} bytes; GGUF header OK" -f $sizeBytes)

# ---- 4. port check ---------------------------------------------------------
$busy = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
if ($busy.Count -gt 0) {
  $pids = ($busy | Select-Object -ExpandProperty OwningProcess -Unique) -join ', '
  Write-Err "Port $Port is already in use (PID: $pids)."
  Write-Host "  Either stop that process, or start with -Port <another port> and update"
  Write-Host "  rewriter.baseUrl in the plugin config to match."
  exit 1
}

# ---- 5. final plan ---------------------------------------------------------
$baseUrl = "http://127.0.0.1:$Port"
Write-Host ''
Write-Host '=========================================================='
Write-Host "  feiyu-etiquette rewriter: $label"
Write-Host "  model  : $model"
Write-Host "  server : $llama"
Write-Host "  listen : $baseUrl"
Write-Host "  check  : $baseUrl/v1/models"
Write-Host '=========================================================='
Write-Host ''

if ($CheckOnly) {
  Write-Info 'CheckOnly: all preflight checks passed. Not starting the server.'
  exit 0
}

# ---- 6. start llama-server (foreground; Ctrl+C to stop) -------------------
# Why run from the model's own folder with a bare file name:
# llama.cpp uses std::fopen on Windows, which interprets the path in the ANSI
# code page. A path containing non-ASCII characters (e.g. a Chinese folder
# name) therefore fails with "failed to open GGUF file (No such file or
# directory)". Relative ASCII file names resolve correctly, so we cd into the
# model folder first. --path is dropped for the same reason (web UI is optional).
$modelDir = Split-Path -Parent $model
$modelName = Split-Path -Leaf $model
Push-Location -LiteralPath $modelDir
try {
  $serverArgs = @(
    '-m', $modelName,
    '--host', '127.0.0.1',
    '--port', "$Port",
    '-c', "$CtxSize",
    '--reasoning', 'off',
    '--reasoning-format', 'none'
  )

  Write-Info 'Starting llama-server... (keep this window open; press Ctrl+C to stop)'
  & $llama @serverArgs
  $code = $LASTEXITCODE
} finally {
  Pop-Location
}
if ($null -ne $code -and $code -ne 0) {
  Write-Err "llama-server exited with code $code. Read the messages above."
  exit $code
}
