# Daily corpus ingestion for the Gemini free tier (run by the "InterviewAI-corpus-ingest" scheduled task).
#
# The free tier allows roughly 1,000 embeddings a day, so the full corpus loads over several days.
# Each run picks up where the last one stopped (documents already loaded are skipped). Once everything
# is loaded the task keeps running daily as a refresh: only changed documents are re-embedded, and
# documents removed from corpus/sources.json are dropped.
#
# Log: backend/logs/corpus-daily.log      Run by hand:  powershell -File scripts/corpus-daily.ps1

$ErrorActionPreference = 'Continue'
$backend = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $backend 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir 'corpus-daily.log'


function Write-Log($msg) { Add-Content -Path $log -Value ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding utf8 }

$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }

Write-Log '--- run started'
Set-Location $backend
$out = & $node 'scripts/corpus.js' 'ingest' 2>&1 | ForEach-Object { $_.ToString() }
$code = $LASTEXITCODE

# Keep the log short: the summary lines only, not one line per document.
$out | Where-Object { $_ -match '\[corpus\] (done|stopped|failed:|removed:|not pruning)' } | ForEach-Object { Write-Log ($_ -replace '\x1b\[[0-9;]*m', '') }

if ($code -eq 0) {
  # Keep running daily: upstream documents change, and a refresh re-embeds only what changed and retires
  # questions grounded in outdated passages. (Earlier versions disabled the task once the corpus was loaded.)
  Write-Log 'all documents are loaded and current'
} elseif ($code -eq 2) {
  Write-Log 'daily quota reached; will resume at the next run'
} else {
  Write-Log "finished with exit code $code (some documents failed; they are retried next run)"
}
exit $code
