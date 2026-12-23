param([string]$Agent, [switch]$Json, [int]$TimeoutSec, [string]$CodexPath, [string]$WorkDir)

if ($Agent -eq 'claude') { exit 1 }
if ($Agent -eq 'codex') {
    '{"agent":"codex","availability":"available","windows":[{"remainingPercent":80},{"remainingPercent":0}]}'
} else {
    '{"agent":"agy","availability":"available","windows":[{"remainingPercent":85}]}'
}
