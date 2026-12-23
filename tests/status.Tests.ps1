$ErrorActionPreference = 'Stop'

function Assert-Equal {
    param($Expected, $Actual, [string]$Message)
    if ($Expected -ne $Actual) { throw "$Message Expected '$Expected', got '$Actual'." }
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$script = Join-Path $repositoryRoot 'skills\agent-delegation-tools\scripts\status.ps1'
$fakeCodex = Join-Path $PSScriptRoot 'fixtures\fake-codex-app-server.ps1'
$testRoot = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) ("agent-delegation-status-{0}" -f [Guid]::NewGuid().ToString('N'))))
$safeTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
if (-not $testRoot.StartsWith($safeTempRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to use an unexpected test directory: $testRoot"
}

New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
    $argsFile = Join-Path $testRoot 'args.txt'
    $inputFile = Join-Path $testRoot 'initialize.txt'
    $outFile = Join-Path $testRoot 'status.json'
    $reset = [DateTimeOffset]::Now.AddHours(2).ToUnixTimeSeconds()
    $env:FAKE_CODEX_STATUS_ARGS_FILE = $argsFile
    $env:FAKE_CODEX_STATUS_INPUT_FILE = $inputFile
    $env:FAKE_CODEX_STATUS_RESPONSE = '{"id":1,"result":{"rateLimitsByLimitId":{"codex":{"limitId":"codex","primary":{"usedPercent":7,"windowDurationMins":300,"resetsAt":' + $reset + '},"secondary":{"usedPercent":35,"windowDurationMins":10080,"resetsAt":' + ($reset + 3600) + '}}}}}'

    $env:FAKE_CLAUDE_STATUS_RESPONSE = @"
{
  "five_hour": {
    "utilization": 7.4,
    "resets_at": "2026-08-12T10:30:00+08:00"
  },
  "seven_day": {
    "utilization": 26.0,
    "resets_at": "2026-08-18T05:59:59+08:00"
  },
  "seven_day_opus": null,
  "extra_usage": { "is_enabled": false }
}
"@

    $env:FAKE_AGY_STATUS_RESPONSE = @"
{
  "clientModelConfigs": [
    {
      "label": "Gemini 3.7 Flash (High)",
      "quotaInfo": {
        "remainingFraction": 0.9006,
        "resetTime": "2026-08-18T05:25:50Z"
      }
    },
    {
      "label": "Claude Sonnet 4.6 (Thinking)",
      "quotaInfo": {
        "remainingFraction": 1.0,
        "resetTime": "2026-08-18T09:09:25Z"
      }
    }
  ]
}
"@

    $env:FAKE_AGY_CLI_USAGE_OUTPUT = @"
Gemini Models`tWeekly Limit Remaining`t20%`t2026-08-25T23:40:58Z
Gemini Models`tFive Hour Limit Remaining`t99%`t2026-08-24T14:39:11Z
Claude and GPT models`tWeekly Limit Remaining`t66%`t2026-08-28T13:56:54Z
Claude and GPT models`tFive Hour Limit Remaining`t100%`t2026-08-24T17:38:51Z
"@

    # 1. Test All-agent query with JSON output
    $rendered = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script `
        -Agent all -CodexPath $fakeCodex -WorkDir $testRoot -TimeoutSec 5 -OutFile $outFile -Json
    Assert-Equal 0 $LASTEXITCODE 'Usage-status helper should complete successfully.'
    $parsedStatuses = ([IO.File]::ReadAllText($outFile, [Text.Encoding]::UTF8)) | ConvertFrom-Json
    $statuses = @($parsedStatuses | ForEach-Object { $_ })
    Assert-Equal 3 $statuses.Count 'All-provider status should return Codex, AGY, and Claude.'

    # Codex Verification
    $codex = $statuses | Where-Object agent -eq 'codex'
    Assert-Equal 'available' $codex.availability 'Codex usage should be marked available.'
    Assert-Equal 93 $codex.windows[0].remainingPercent 'Codex remaining percentage was not derived correctly.'
    Assert-Equal 7 $codex.windows[0].usedPercent 'Codex used percentage was not derived correctly.'
    Assert-Equal $reset $codex.windows[0].resetsAtUnix 'Codex reset timestamp was not preserved.'
    Assert-True (([IO.File]::ReadAllText($inputFile, [Text.Encoding]::UTF8)).StartsWith('{"method":"initialize"')) 'The app-server handshake must start with initialize and no UTF-8 BOM.'
    $arguments = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-True ($arguments -contains 'app-server') 'Status helper did not launch Codex app-server.'
    Assert-True ($arguments -contains 'stdio://') 'Status helper did not use the stdio transport.'

    # Claude Verification
    $claude = $statuses | Where-Object agent -eq 'claude'
    Assert-Equal 'available' $claude.availability 'Claude usage should be marked available.'
    Assert-Equal 2 @($claude.windows).Count 'Claude should have 2 active windows (5h and 7d).'
    $claude5h = $claude.windows | Where-Object name -eq 'Claude (5h)'
    Assert-Equal 7 $claude5h.usedPercent 'Claude 5h utilization should be rounded to 7%.'
    Assert-Equal 93 $claude5h.remainingPercent 'Claude 5h remaining percentage should be 93%.'
    Assert-Equal 300 $claude5h.windowDurationMins 'Claude 5h duration should be 300 minutes.'
    Assert-Equal '2026-08-12T10:30:00+08:00' $claude5h.resetsAt 'Claude 5h resetsAt should match response.'
    $claude7d = $claude.windows | Where-Object name -eq 'Claude (7d)'
    Assert-Equal 26 $claude7d.usedPercent 'Claude 7d utilization should be rounded to 26%.'
    Assert-Equal 74 $claude7d.remainingPercent 'Claude 7d remaining percentage should be 74%.'
    Assert-Equal 10080 $claude7d.windowDurationMins 'Claude 7d duration should be 10080 minutes.'

    # AGY Verification
    $agy = $statuses | Where-Object agent -eq 'agy'
    Assert-Equal 'available' $agy.availability 'AGY usage should be marked available.'
    Assert-Equal 4 @($agy.windows).Count 'AGY should have weekly and five-hour windows for both model pools.'
    $agyGeminiWeekly = $agy.windows | Where-Object name -eq 'agy (Gemini) 7d'
    Assert-Equal 80 $agyGeminiWeekly.usedPercent 'AGY Gemini weekly used percentage should be 80%.'
    Assert-Equal 20 $agyGeminiWeekly.remainingPercent 'AGY Gemini weekly remaining percentage should be 20%.'
    Assert-Equal 10080 $agyGeminiWeekly.windowDurationMins 'AGY Gemini weekly duration should be 10080 minutes.'
    Assert-Equal '2026-08-25T23:40:58Z' $agyGeminiWeekly.resetsAt 'AGY Gemini weekly reset timestamp should match output.'
    $agyClaudeFiveHour = $agy.windows | Where-Object name -eq 'agy (Claude / GPT) 5h'
    Assert-Equal 0 $agyClaudeFiveHour.usedPercent 'AGY Claude/GPT five-hour used percentage should be 0%.'
    Assert-Equal 100 $agyClaudeFiveHour.remainingPercent 'AGY Claude/GPT five-hour remaining percentage should be 100%.'
    Assert-Equal 300 $agyClaudeFiveHour.windowDurationMins 'AGY Claude/GPT five-hour duration should be 300 minutes.'

    # 3. Test Individual Agent Queries
    $claudeOnlyJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent claude -Json
    Assert-Equal 0 $LASTEXITCODE 'Claude-only query should succeed.'
    $claudeOnly = $claudeOnlyJson -join [Environment]::NewLine | ConvertFrom-Json
    Assert-Equal 'claude' $claudeOnly.agent 'Claude-only query returned wrong agent.'
    Assert-Equal 'available' $claudeOnly.availability 'Claude-only query should be available.'

    $agyOnlyJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent agy -Json
    Assert-Equal 0 $LASTEXITCODE 'AGY-only query should succeed.'
    $agyOnly = $agyOnlyJson -join [Environment]::NewLine | ConvertFrom-Json
    Assert-Equal 'agy' $agyOnly.agent 'AGY-only query returned wrong agent.'
    Assert-Equal 'available' $agyOnly.availability 'AGY-only query should be available.'

    # 4. Test Text Formatting Output
    $textOutput = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script `
        -Agent all -CodexPath $fakeCodex -WorkDir $testRoot -TimeoutSec 5
    Assert-Equal 0 $LASTEXITCODE 'Text-rendered status query should succeed.'
    $textCombined = $textOutput -join [Environment]::NewLine
    Assert-True ($textCombined -match 'codex codex: 93% remaining') 'Text rendering missing Codex remaining info.'
    Assert-True ($textCombined -match 'claude Claude \(5h\): 93% remaining') 'Text rendering missing Claude 5h remaining info.'
    Assert-True ($textCombined -match 'agy agy \(Gemini\) 7d: 20% remaining') 'Text rendering missing AGY Gemini weekly remaining info.'

    # 5. Test Error Handling / Unavailable Responses
    # Exercise the actual child invocation, rather than bypassing it with fake output.
    $usageRows = $env:FAKE_AGY_CLI_USAGE_OUTPUT
    $previousAgyPath = $env:AGY_CLI_PATH
    $fakeAgy = Join-Path $testRoot 'fake-agy.ps1'
    [IO.File]::WriteAllText($fakeAgy, @'
$ErrorActionPreference = 'Stop'
[IO.File]::WriteAllLines($env:FAKE_AGY_ARGS_FILE, [string[]]$args)
if ([Console]::In.ReadToEnd() -ne '') { throw 'Quota stdin must be empty.' }
if ($env:FAKE_AGY_SLEEP_MS) { Start-Sleep -Milliseconds ([int]$env:FAKE_AGY_SLEEP_MS) }
[Console]::WriteLine($env:FAKE_AGY_ROWS)
'@, (New-Object Text.UTF8Encoding($false)))
    $env:FAKE_AGY_ARGS_FILE = Join-Path $testRoot 'agy-args.txt'
    $env:FAKE_AGY_ROWS = $usageRows
    try {
        Remove-Item -LiteralPath Env:FAKE_AGY_CLI_USAGE_OUTPUT, Env:FAKE_AGY_STATUS_RESPONSE
        $env:AGY_CLI_PATH = $fakeAgy
        foreach ($entryPoint in @($script)) {
            $actualJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $entryPoint -Agent agy -TimeoutSec 5 -Json
            Assert-Equal 0 $LASTEXITCODE 'Real AGY child invocation should complete.'
            $actual = $actualJson -join [Environment]::NewLine | ConvertFrom-Json
            Assert-Equal 'available' $actual.availability 'Actual AGY invocation should parse weekly rows.'
            Assert-Equal 4 @($actual.windows).Count 'Actual invocation should retain all four windows.'
            $actualArgs = [IO.File]::ReadAllLines($env:FAKE_AGY_ARGS_FILE)
            Assert-Equal '-p|/usage|--output-format|text|--print-timeout|5s' ($actualArgs -join '|') 'Quota invocation must omit agent mode, model, and effort overrides.'
        }
        $env:FAKE_AGY_SLEEP_MS = '5000'
        $timeoutTimer = [Diagnostics.Stopwatch]::StartNew()
        $agyTimeoutJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent agy -TimeoutSec 1 -Json
        $agyTimeout = $agyTimeoutJson -join [Environment]::NewLine | ConvertFrom-Json
        Assert-Equal 'unavailable' $agyTimeout.availability 'AGY startup timeout must fail closed.'
        Assert-True ($agyTimeout.message -match 'timed out after 1s') 'AGY timeout evidence must be preserved.'
        Assert-Equal 0 @($agyTimeout.windows).Count 'Spent query budget must skip LS diagnostics.'
        Assert-True ($timeoutTimer.Elapsed.TotalSeconds -lt 4) 'AGY timeout must not add LS discovery/RPC waits.'
        Remove-Item -LiteralPath Env:FAKE_AGY_SLEEP_MS
        $env:FAKE_AGY_CLI_USAGE_OUTPUT = "Gemini Models`tFive Hour Limit Remaining`t90%`t2026-10-03T19:17:22Z"
        $shortJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent agy -Json
        $short = $shortJson -join [Environment]::NewLine | ConvertFrom-Json
        Assert-Equal 'unavailable' $short.availability 'Five-hour-only output must fail closed.'
        Assert-Equal 300 $short.windows[0].windowDurationMins 'Short-window diagnostics must not become weekly.'
        $env:FAKE_AGY_CLI_USAGE_OUTPUT = "Claude and GPT models`tWeekly Limit Remaining`t100%`t"
        $unusedJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent agy -Json
        $unused = $unusedJson -join [Environment]::NewLine | ConvertFrom-Json
        Assert-Equal 'available' $unused.availability 'An unused pool has a blank reset time and must still be reported.'
        Assert-Equal 'agy (Claude / GPT) 7d' $unused.windows[0].name 'The unused pool must keep its name.'
        Assert-True ($null -eq $unused.windows[0].resetsAt) 'A blank reset time must be reported as null.'
    }
    finally {
        $env:AGY_CLI_PATH = $previousAgyPath
        $env:FAKE_AGY_CLI_USAGE_OUTPUT = $usageRows
        Remove-Item -LiteralPath Env:FAKE_AGY_ARGS_FILE, Env:FAKE_AGY_ROWS, Env:FAKE_AGY_SLEEP_MS -ErrorAction SilentlyContinue
    }

    $env:FAKE_CLAUDE_STATUS_RESPONSE = '{"error":{"message":"invalid bearer token"}}'
    $claudeErrorJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent claude -Json
    $claudeError = $claudeErrorJson -join [Environment]::NewLine | ConvertFrom-Json
    Assert-Equal 'unavailable' $claudeError.availability 'Claude error response should be marked unavailable.'
    Assert-True ($claudeError.message -match 'invalid bearer token') 'Claude error message should be preserved.'

    Remove-Item -LiteralPath 'Env:FAKE_AGY_CLI_USAGE_OUTPUT' -ErrorAction SilentlyContinue
    $env:FAKE_AGY_STATUS_RESPONSE = '{"error":{"message":"invalid CSRF token"}}'
    $agyErrorJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script -Agent agy -Json
    $agyError = $agyErrorJson -join [Environment]::NewLine | ConvertFrom-Json
    Assert-Equal 'unavailable' $agyError.availability 'AGY error response should be marked unavailable.'
    Assert-True ($agyError.message -match 'invalid CSRF token') 'AGY error message should be preserved.'

    # 6. Test Timeout Handling
    $env:FAKE_CODEX_STATUS_SLEEP_MS = '3000'
    $timeoutJson = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $script `
        -Agent codex -CodexPath $fakeCodex -WorkDir $testRoot -TimeoutSec 1 -Json
    Assert-Equal 0 $LASTEXITCODE 'A status timeout should return structured unavailability, not crash.'
    $timeoutStatus = $timeoutJson -join [Environment]::NewLine | ConvertFrom-Json
    Assert-Equal 'unavailable' $timeoutStatus.availability 'Timed-out Codex usage should be marked unavailable.'
    Assert-True ($timeoutStatus.message -match 'Timed out') 'Timed-out Codex usage should preserve timeout evidence.'

    'status.Tests.ps1: all tests passed.'
}
finally {
    foreach ($name in @('FAKE_CODEX_STATUS_ARGS_FILE','FAKE_CODEX_STATUS_INPUT_FILE','FAKE_CODEX_STATUS_RESPONSE','FAKE_CODEX_STATUS_SLEEP_MS','FAKE_CLAUDE_STATUS_RESPONSE','FAKE_AGY_STATUS_RESPONSE','FAKE_AGY_CLI_USAGE_OUTPUT')) {
        Remove-Item -LiteralPath ("Env:$name") -ErrorAction SilentlyContinue
    }
    if ($testRoot.StartsWith($safeTempRoot, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $testRoot -Recurse -Force
    }
}
