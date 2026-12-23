# Test runner for agent-delegation-tools test suite
# Runs every tests/*.Tests.ps1, prints per-file results, and exits non-zero on any failure.

[CmdletBinding()]
param(
    [string[]]$Filter,
    [ValidateRange(1, 16)][int]$ThrottleLimit = [Math]::Min(4, [Environment]::ProcessorCount)
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$testsDir = $PSScriptRoot
if (-not $testsDir) { $testsDir = (Get-Location).ProviderPath }

$testFiles = Get-ChildItem -LiteralPath $testsDir -Filter '*.Tests.ps1' -File | Sort-Object Name
if ($Filter -and $Filter.Count -gt 0) {
    $testFiles = @($testFiles | Where-Object {
        $name = $_.Name
        $matchesAny = $false
        foreach ($f in $Filter) {
            if ($name -like "*$f*") { $matchesAny = $true; break }
        }
        $matchesAny
    })
}

if ($testFiles.Count -eq 0) {
    Write-Host "No test files matching criteria in $testsDir" -ForegroundColor Yellow
    exit 0
}

Write-Host "========================================" -ForegroundColor Cyan
Write-Host " Running agent-delegation-tools Tests   " -ForegroundColor Cyan
Write-Host " Found $($testFiles.Count) test file(s) " -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

$savedDelegationDepth = $env:AGENT_DELEGATION_DEPTH
Remove-Item Env:AGENT_DELEGATION_DEPTH -ErrorAction SilentlyContinue

$results = [System.Collections.Generic.List[PSObject]]::new()
$overallSw = [System.Diagnostics.Stopwatch]::StartNew()

$priority = @{ 'agy-wrapper.Tests.ps1' = 0; 'delegate-wrapper.Tests.ps1' = 1; 'codex-wrapper.Tests.ps1' = 2 }
$pending = [System.Collections.Generic.Queue[object]]::new()
foreach ($file in @($testFiles | Sort-Object @{ Expression = { if ($priority.ContainsKey($_.Name)) { $priority[$_.Name] } else { 3 } } }, Name)) { $pending.Enqueue($file) }
$running = [System.Collections.Generic.List[object]]::new()
try {
    while ($pending.Count -gt 0 -or $running.Count -gt 0) {
        while ($pending.Count -gt 0 -and $running.Count -lt $ThrottleLimit) {
            $file = $pending.Dequeue()
            $info = New-Object Diagnostics.ProcessStartInfo
            $info.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
            $info.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $file.FullName.Replace('"', '\"') + '"'
            $info.UseShellExecute = $false
            $info.CreateNoWindow = $true
            $info.RedirectStandardOutput = $true
            $info.RedirectStandardError = $true
            if ($PSVersionTable.PSEdition -eq 'Core') { $info.EnvironmentVariables.Remove('PSModulePath') }
            $process = [Diagnostics.Process]::Start($info)
            $running.Add([pscustomobject]@{ File = $file.Name; Process = $process; Output = $process.StandardOutput.ReadToEndAsync(); ErrorOutput = $process.StandardError.ReadToEndAsync(); Stopwatch = [Diagnostics.Stopwatch]::StartNew() })
        }
        foreach ($child in @($running.ToArray())) {
            if (-not $child.Process.HasExited) { continue }
            $child.Stopwatch.Stop()
            $exitCode = $child.Process.ExitCode
            $results.Add([pscustomobject]@{ File = $child.File; Status = $(if ($exitCode -eq 0) { 'PASS' } else { 'FAIL' }); ExitCode = $exitCode; Duration = ('{0:N2}s' -f $child.Stopwatch.Elapsed.TotalSeconds); Output = $child.Output.GetAwaiter().GetResult(); ErrorOutput = $child.ErrorOutput.GetAwaiter().GetResult() })
            $child.Process.Dispose()
            $null = $running.Remove($child)
        }
        if ($running.Count -gt 0) { Start-Sleep -Milliseconds 100 }
    }
    foreach ($result in @($results | Sort-Object File)) {
        if ($result.Status -eq 'PASS') { Write-Host "[PASS] $($result.File) ($($result.Duration))" -ForegroundColor Green }
        else {
            Write-Host "[FAIL] $($result.File) (exit $($result.ExitCode), $($result.Duration))" -ForegroundColor Red
            if ($result.Output) { Write-Host $result.Output -ForegroundColor DarkRed }
            if ($result.ErrorOutput) { Write-Host $result.ErrorOutput -ForegroundColor DarkRed }
        }
    }
}
finally {
    foreach ($child in $running) {
        try {
            if (-not $child.Process.HasExited) {
                & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $child.Process.Id /T /F 2>$null | Out-Null
                if (-not $child.Process.HasExited) { $child.Process.Kill() }
            }
        } catch { }
        $child.Process.Dispose()
    }
    if ($savedDelegationDepth) {
        $env:AGENT_DELEGATION_DEPTH = $savedDelegationDepth
    }
}

$overallSw.Stop()
$totalCount = $results.Count
$passCount = @($results | Where-Object { $_.Status -eq 'PASS' }).Count
$failCount = @($results | Where-Object { $_.Status -eq 'FAIL' }).Count

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " Test Run Summary ($("{0:N2}s" -f $overallSw.Elapsed.TotalSeconds))" -ForegroundColor Cyan
Write-Host " Total : $totalCount" -ForegroundColor Cyan
Write-Host " Passed: $passCount" -ForegroundColor $(if ($passCount -eq $totalCount) { 'Green' } else { 'Yellow' })
Write-Host " Failed: $failCount" -ForegroundColor $(if ($failCount -gt 0) { 'Red' } else { 'Green' })
Write-Host "========================================" -ForegroundColor Cyan

if ($failCount -gt 0) {
    Write-Host "`nFailed tests:" -ForegroundColor Red
    foreach ($r in ($results | Where-Object { $_.Status -eq 'FAIL' })) {
        Write-Host "  - $($r.File) (exit $($r.ExitCode))" -ForegroundColor Red
    }
    exit 1
}

exit 0
