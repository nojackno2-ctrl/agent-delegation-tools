$ErrorActionPreference = 'Stop'

function Assert-Equal {
    param($Expected, $Actual, [string]$Message)
    if ($Expected -ne $Actual) { throw "$Message Expected '$Expected', got '$Actual'." }
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

function Invoke-EncodedChild {
    param([Parameter(Mandatory = $true)][string]$Command)
    $harness = Join-Path ([IO.Path]::GetTempPath()) ("agy-test-harness-{0}.ps1" -f [Guid]::NewGuid().ToString('N'))
    $harnessCommand = $Command + [Environment]::NewLine + 'exit $LASTEXITCODE'
    [IO.File]::WriteAllText($harness, $harnessCommand, (New-Object Text.UTF8Encoding($false)))
    try {
        $previousErrorActionPreference = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $childOutput = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $harness 2>&1)
            $childExitCode = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $previousErrorActionPreference
        }
        return [pscustomobject]@{ ExitCode = $childExitCode; Output = $childOutput }
    }
    finally {
        Remove-Item -LiteralPath $harness -Force -ErrorAction SilentlyContinue
    }
}

function Assert-NoBom {
    param([Parameter(Mandatory = $true)][string]$Path, [string]$Message)
    $bytes = [IO.File]::ReadAllBytes($Path)
    $hasBom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
    Assert-True (-not $hasBom) $Message
}

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$wrapper = Join-Path $repositoryRoot 'skills\agent-delegation-tools\scripts\agy.ps1'
$fakeAgy = Join-Path $PSScriptRoot 'fixtures\fake-agy.ps1'
$testRoot = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetTempPath()) ("agy-wrapper-{0}" -f [Guid]::NewGuid().ToString('N'))))
$safeTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
if (-not $testRoot.StartsWith($safeTempRoot, [StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to use an unexpected test directory: $testRoot"
}

$savedDelegationDepth = $env:AGENT_DELEGATION_DEPTH
Remove-Item Env:AGENT_DELEGATION_DEPTH -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $testRoot | Out-Null
try {
    $workDir = Join-Path $testRoot 'workspace'
    $addDir = Join-Path $testRoot (([char]0x5171) + ([char]0x4EAB))
    New-Item -ItemType Directory -Path $workDir, $addDir | Out-Null
    $argsFile = Join-Path $testRoot 'args.json'
    $cwdFile = Join-Path $testRoot 'cwd.txt'
    $depthFile = Join-Path $testRoot 'depth.txt'
    $outFile = Join-Path $testRoot 'agy-output.txt'
    $prompt = ([char]0x5206) + ([char]0x6790) + ' task with "double quotes", ''single quotes'', and spaces.'
    $expectedOutput = ([char]0x7D50) + ([char]0x679C) + ' "kept"'

    $env:TEST_WRAPPER = $wrapper
    $env:TEST_CLI = $fakeAgy
    $env:TEST_WORKDIR = $workDir
    $env:TEST_ADDDIR = $addDir
    $env:TEST_OUTFILE = $outFile
    $env:TEST_PROMPT = $prompt
    $env:FAKE_AGY_ARGS_FILE = $argsFile
    $env:FAKE_AGY_CWD_FILE = $cwdFile
    $env:FAKE_AGY_DEPTH_FILE = $depthFile
    $env:FAKE_AGY_EXIT_CODE = '0'
    $env:FAKE_AGY_OUTPUT = $expectedOutput

    $command = '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -AddDir $env:TEST_ADDDIR -OutFile $env:TEST_OUTFILE -OutputFormat json -Model fake-model -Effort high -PrintTimeout 7m -Prompt $env:TEST_PROMPT'
    $result = Invoke-EncodedChild $command
    Assert-Equal 0 $result.ExitCode ('AGY wrapper failed: ' + ($result.Output -join [Environment]::NewLine))

    $arguments = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal '-p' $arguments[0] 'AGY print mode flag is missing.'
    Assert-Equal $prompt $arguments[1] 'AGY prompt fidelity failed.'
    Assert-Equal 'plan' $arguments[[Array]::IndexOf($arguments, '--mode') + 1] 'AGY must default to read-only plan mode.'
    Assert-Equal 'json' $arguments[[Array]::IndexOf($arguments, '--output-format') + 1] 'AGY output format was not forwarded.'
    Assert-Equal '7m' $arguments[[Array]::IndexOf($arguments, '--print-timeout') + 1] 'AGY print timeout was not forwarded.'
    $firstAddDir = [Array]::IndexOf($arguments, '--add-dir')
    Assert-Equal $workDir $arguments[$firstAddDir + 1] 'AGY work directory must be registered as a workspace via --add-dir.'
    Assert-Equal '--add-dir' $arguments[$firstAddDir + 2] 'AGY additional directory flag is missing.'
    Assert-Equal $addDir $arguments[$firstAddDir + 3] 'AGY additional directory was not forwarded.'
    Assert-Equal $workDir ([IO.File]::ReadAllText($cwdFile, [Text.Encoding]::UTF8)) 'AGY working directory was not applied.'
    Assert-Equal '1' ([IO.File]::ReadAllText($depthFile, [Text.Encoding]::UTF8)) 'AGY child should receive recursion depth 1.'
    Assert-Equal $expectedOutput ([IO.File]::ReadAllText($outFile, [Text.Encoding]::UTF8)) 'AGY output file content changed.'
    Assert-NoBom $outFile 'AGY output must be UTF-8 without a BOM.'

    $env:FAKE_AGY_EXIT_CODE = '31'
    $env:FAKE_AGY_OUTPUT = ''
    $failure = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Mode workspace-write -Prompt $env:TEST_PROMPT'
    Assert-Equal 31 $failure.ExitCode ('AGY wrapper must propagate CLI failures. Child output: ' + ($failure.Output -join [Environment]::NewLine))
    $writeArguments = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'accept-edits' $writeArguments[[Array]::IndexOf($writeArguments, '--mode') + 1] 'Explicit workspace-write mode was not mapped to accept-edits.'

    $env:FAKE_AGY_EXIT_CODE = '19'
    $env:FAKE_AGY_OUTPUT = 'Authentication required. Please sign in.'
    $authentication = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Mode workspace-write -OutFile $env:TEST_OUTFILE -Prompt $env:TEST_PROMPT'
    Assert-Equal 78 $authentication.ExitCode 'A logged-out AGY CLI must return the login-required exit code.'
    Assert-True (($authentication.Output -join [Environment]::NewLine).Contains("Run 'agy' interactively")) 'A logged-out AGY CLI must tell the user how to sign in.'
    Assert-True (([IO.File]::ReadAllText($outFile, [Text.Encoding]::UTF8)).Contains("Run 'agy' interactively")) 'AGY OutFile must preserve login guidance.'

    $env:FAKE_AGY_EXIT_CODE = '0'
    # Test Gemini 3.7 Flash with explicit effort
    $env:FAKE_AGY_EXIT_CODE = '0'
    $env:FAKE_AGY_OUTPUT = 'gemini 3.7 flash test'
    $gemini37High = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-3.7-flash -Effort high -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini37High.ExitCode ('Gemini 3.7 Flash high effort test failed: ' + ($gemini37High.Output -join [Environment]::NewLine))
    $gemini37HighArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.7-flash' $gemini37HighArgs[[Array]::IndexOf($gemini37HighArgs, '--model') + 1] 'Gemini 3.7 Flash model was not forwarded.'
    Assert-Equal 'high' $gemini37HighArgs[[Array]::IndexOf($gemini37HighArgs, '--effort') + 1] 'Gemini 3.7 Flash effort high was not forwarded.'

    # Test Gemini 3.7 Flash without effort (should default to low)
    $gemini37Auto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-3.7-flash -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini37Auto.ExitCode ('Gemini 3.7 Flash auto effort test failed: ' + ($gemini37Auto.Output -join [Environment]::NewLine))
    $gemini37AutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.7-flash' $gemini37AutoArgs[[Array]::IndexOf($gemini37AutoArgs, '--model') + 1] 'Gemini 3.7 Flash model without effort failed.'
    Assert-Equal 'low' $gemini37AutoArgs[[Array]::IndexOf($gemini37AutoArgs, '--effort') + 1] 'Gemini 3.7 Flash model should auto-default effort to low.'

    # Test Gemini 3.8 Flash with explicit effort
    $env:FAKE_AGY_EXIT_CODE = '0'
    $env:FAKE_AGY_OUTPUT = 'gemini 3.8 flash test'
    $gemini38High = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-3.8-flash -Effort high -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini38High.ExitCode ('Gemini 3.8 Flash high effort test failed: ' + ($gemini38High.Output -join [Environment]::NewLine))
    $gemini38HighArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.8-flash' $gemini38HighArgs[[Array]::IndexOf($gemini38HighArgs, '--model') + 1] 'Gemini 3.8 Flash model was not forwarded.'
    Assert-Equal 'high' $gemini38HighArgs[[Array]::IndexOf($gemini38HighArgs, '--effort') + 1] 'Gemini 3.8 Flash effort high was not forwarded.'

    # Test Gemini 3.8 Flash without effort (should default to low)
    $gemini38Auto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-3.8-flash -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini38Auto.ExitCode ('Gemini 3.8 Flash auto effort test failed: ' + ($gemini38Auto.Output -join [Environment]::NewLine))
    $gemini38AutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.8-flash' $gemini38AutoArgs[[Array]::IndexOf($gemini38AutoArgs, '--model') + 1] 'Gemini 3.8 Flash model without effort failed.'
    Assert-Equal 'low' $gemini38AutoArgs[[Array]::IndexOf($gemini38AutoArgs, '--effort') + 1] 'Gemini 3.8 Flash model should auto-default effort to low.'

    # Test human-readable Gemini 3.8 Flash with parenthesized effort
    $gemini38Human = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini 3.8 Flash (High)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini38Human.ExitCode ('Gemini 3.8 Flash human-readable model test failed: ' + ($gemini38Human.Output -join [Environment]::NewLine))
    $gemini38HumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.8-flash' $gemini38HumanArgs[[Array]::IndexOf($gemini38HumanArgs, '--model') + 1] 'Human-readable Gemini 3.8 Flash was not normalized.'
    Assert-Equal 'high' $gemini38HumanArgs[[Array]::IndexOf($gemini38HumanArgs, '--effort') + 1] 'Parenthesized effort in model name was not parsed.'

    # Test human-readable model with parenthesized effort
    $gemini37Human = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini 3.7 Flash (Medium)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini37Human.ExitCode ('Gemini 3.7 Flash human-readable model test failed: ' + ($gemini37Human.Output -join [Environment]::NewLine))
    $gemini37HumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.7-flash' $gemini37HumanArgs[[Array]::IndexOf($gemini37HumanArgs, '--model') + 1] 'Human-readable Gemini 3.7 Flash was not normalized.'
    Assert-Equal 'medium' $gemini37HumanArgs[[Array]::IndexOf($gemini37HumanArgs, '--effort') + 1] 'Parenthesized effort in model name was not parsed.'

    # Test model name with hyphenated effort (name-high)
    $gemini38Hyphen = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini-3.8-flash-high" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini38Hyphen.ExitCode ('Gemini 3.8 Flash hyphen effort test failed: ' + ($gemini38Hyphen.Output -join [Environment]::NewLine))
    $gemini38HyphenArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.8-flash' $gemini38HyphenArgs[[Array]::IndexOf($gemini38HyphenArgs, '--model') + 1] 'Hyphenated model was not normalized.'
    Assert-Equal 'high' $gemini38HyphenArgs[[Array]::IndexOf($gemini38HyphenArgs, '--effort') + 1] 'Hyphenated effort was not parsed.'

    # Test model name with spaced effort (name high)
    $gemini38Spaced = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini 3.8 flash high" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini38Spaced.ExitCode ('Gemini 3.8 Flash spaced effort test failed: ' + ($gemini38Spaced.Output -join [Environment]::NewLine))
    $gemini38SpacedArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-3.8-flash' $gemini38SpacedArgs[[Array]::IndexOf($gemini38SpacedArgs, '--model') + 1] 'Spaced model was not normalized.'
    Assert-Equal 'high' $gemini38SpacedArgs[[Array]::IndexOf($gemini38SpacedArgs, '--effort') + 1] 'Spaced effort was not parsed.'

    # Test Gemini 4 Argon model normalization (explicit, auto effort, human-readable, hyphenated, spaced)
    $gemini4Auto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-4-argon -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini4Auto.ExitCode ('Gemini 4 Argon auto effort test failed: ' + ($gemini4Auto.Output -join [Environment]::NewLine))
    $gemini4AutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-argon' $gemini4AutoArgs[[Array]::IndexOf($gemini4AutoArgs, '--model') + 1] 'Gemini 4 Argon model without effort failed.'
    Assert-Equal 'low' $gemini4AutoArgs[[Array]::IndexOf($gemini4AutoArgs, '--effort') + 1] 'Gemini 4 Argon model should auto-default effort to low.'

    $gemini4Human = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini 4 Argon (High)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini4Human.ExitCode ('Gemini 4 Argon human-readable model test failed: ' + ($gemini4Human.Output -join [Environment]::NewLine))
    $gemini4HumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-argon' $gemini4HumanArgs[[Array]::IndexOf($gemini4HumanArgs, '--model') + 1] 'Human-readable Gemini 4 Argon was not normalized.'
    Assert-Equal 'high' $gemini4HumanArgs[[Array]::IndexOf($gemini4HumanArgs, '--effort') + 1] 'Parenthesized effort in Gemini 4 Argon was not parsed.'

    $gemini4Hyphen = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini-4-argon-low" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $gemini4Hyphen.ExitCode ('Gemini 4 Argon hyphen effort test failed: ' + ($gemini4Hyphen.Output -join [Environment]::NewLine))
    $gemini4HyphenArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-argon' $gemini4HyphenArgs[[Array]::IndexOf($gemini4HyphenArgs, '--model') + 1] 'Hyphenated Gemini 4 Argon was not normalized.'
    Assert-Equal 'low' $gemini4HyphenArgs[[Array]::IndexOf($gemini4HyphenArgs, '--effort') + 1] 'Hyphenated effort in Gemini 4 Argon was not parsed.'

    # Test Gemini Helium model normalization (auto effort, human-readable XHigh, hyphenated medium)
    $heliumAuto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-helium -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $heliumAuto.ExitCode ('Gemini Helium auto effort test failed: ' + ($heliumAuto.Output -join [Environment]::NewLine))
    $heliumAutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-helium' $heliumAutoArgs[[Array]::IndexOf($heliumAutoArgs, '--model') + 1] 'Gemini Helium model without effort failed.'
    Assert-Equal 'low' $heliumAutoArgs[[Array]::IndexOf($heliumAutoArgs, '--effort') + 1] 'Gemini Helium model should auto-default effort to low.'

    $heliumHuman = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini Helium (XHigh)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $heliumHuman.ExitCode ('Gemini Helium human-readable model test failed: ' + ($heliumHuman.Output -join [Environment]::NewLine))
    $heliumHumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-helium' $heliumHumanArgs[[Array]::IndexOf($heliumHumanArgs, '--model') + 1] 'Human-readable Gemini Helium was not normalized.'
    Assert-Equal 'xhigh' $heliumHumanArgs[[Array]::IndexOf($heliumHumanArgs, '--effort') + 1] 'Parenthesized XHigh effort in Gemini Helium was not parsed.'

    $heliumHyphen = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini-helium-medium" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $heliumHyphen.ExitCode ('Gemini Helium hyphen medium test failed: ' + ($heliumHyphen.Output -join [Environment]::NewLine))
    $heliumHyphenArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-helium' $heliumHyphenArgs[[Array]::IndexOf($heliumHyphenArgs, '--model') + 1] 'Hyphenated Gemini Helium was not normalized.'
    Assert-Equal 'medium' $heliumHyphenArgs[[Array]::IndexOf($heliumHyphenArgs, '--effort') + 1] 'Hyphenated medium effort in Gemini Helium was not parsed.'

    # Test Gemini 4 Hydrogen model normalization (auto effort, human-readable XHigh, hyphenated xhigh)
    $hydroAuto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-4-hydrogen -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $hydroAuto.ExitCode ('Gemini 4 Hydrogen auto effort test failed: ' + ($hydroAuto.Output -join [Environment]::NewLine))
    $hydroAutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-hydrogen' $hydroAutoArgs[[Array]::IndexOf($hydroAutoArgs, '--model') + 1] 'Gemini 4 Hydrogen model without effort failed.'
    Assert-Equal 'low' $hydroAutoArgs[[Array]::IndexOf($hydroAutoArgs, '--effort') + 1] 'Gemini 4 Hydrogen model should auto-default effort to low.'

    $hydroHuman = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini 4 Hydrogen (XHigh)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $hydroHuman.ExitCode ('Gemini 4 Hydrogen human-readable model test failed: ' + ($hydroHuman.Output -join [Environment]::NewLine))
    $hydroHumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-hydrogen' $hydroHumanArgs[[Array]::IndexOf($hydroHumanArgs, '--model') + 1] 'Human-readable Gemini 4 Hydrogen was not normalized.'
    Assert-Equal 'xhigh' $hydroHumanArgs[[Array]::IndexOf($hydroHumanArgs, '--effort') + 1] 'Parenthesized XHigh effort in Gemini 4 Hydrogen was not parsed.'

    $hydroHyphen = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini-4-hydrogen-xhigh" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $hydroHyphen.ExitCode ('Gemini 4 Hydrogen hyphen xhigh test failed: ' + ($hydroHyphen.Output -join [Environment]::NewLine))
    $hydroHyphenArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-hydrogen' $hydroHyphenArgs[[Array]::IndexOf($hydroHyphenArgs, '--model') + 1] 'Hyphenated Gemini 4 Hydrogen was not normalized.'
    Assert-Equal 'xhigh' $hydroHyphenArgs[[Array]::IndexOf($hydroHyphenArgs, '--effort') + 1] 'Hyphenated xhigh effort in Gemini 4 Hydrogen was not parsed.'

    # Test Orchestrator (Argon) omits --effort even when -Effort is supplied
    $orchRun = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Orchestrator (Argon)" -Effort high -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $orchRun.ExitCode ('Orchestrator (Argon) test failed: ' + ($orchRun.Output -join [Environment]::NewLine))
    $orchArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-pro-orchestrator-argon' $orchArgs[[Array]::IndexOf($orchArgs, '--model') + 1] 'Orchestrator (Argon) was not normalized.'
    Assert-True (-not ($orchArgs -contains '--effort')) 'Orchestrator (Argon) must not pass --effort.'

    # Test Orchestrator (Carbon) omits --effort even when -Effort is supplied
    $orchCarbonRun = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Orchestrator (Carbon)" -Effort high -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $orchCarbonRun.ExitCode ('Orchestrator (Carbon) test failed: ' + ($orchCarbonRun.Output -join [Environment]::NewLine))
    $orchCarbonArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-pro-orchestrator' $orchCarbonArgs[[Array]::IndexOf($orchCarbonArgs, '--model') + 1] 'Orchestrator (Carbon) was not normalized.'
    Assert-True (-not ($orchCarbonArgs -contains '--effort')) 'Orchestrator (Carbon) must not pass --effort.'

    # Test Gemini 4 Carbon model normalization (auto effort, human-readable High, hyphenated medium)
    $carbonAuto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-4-carbon -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $carbonAuto.ExitCode ('Gemini 4 Carbon auto effort test failed: ' + ($carbonAuto.Output -join [Environment]::NewLine))
    $carbonAutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-carbon' $carbonAutoArgs[[Array]::IndexOf($carbonAutoArgs, '--model') + 1] 'Gemini 4 Carbon model without effort failed.'
    Assert-Equal 'low' $carbonAutoArgs[[Array]::IndexOf($carbonAutoArgs, '--effort') + 1] 'Gemini 4 Carbon model should auto-default effort to low.'

    $carbonHuman = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini 4 Carbon (High)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $carbonHuman.ExitCode ('Gemini 4 Carbon human-readable model test failed: ' + ($carbonHuman.Output -join [Environment]::NewLine))
    $carbonHumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-carbon' $carbonHumanArgs[[Array]::IndexOf($carbonHumanArgs, '--model') + 1] 'Human-readable Gemini 4 Carbon was not normalized.'
    Assert-Equal 'high' $carbonHumanArgs[[Array]::IndexOf($carbonHumanArgs, '--effort') + 1] 'Parenthesized High effort in Gemini 4 Carbon was not parsed.'

    $carbonHyphen = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini-4-carbon-medium" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $carbonHyphen.ExitCode ('Gemini 4 Carbon hyphen medium test failed: ' + ($carbonHyphen.Output -join [Environment]::NewLine))
    $carbonHyphenArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-carbon' $carbonHyphenArgs[[Array]::IndexOf($carbonHyphenArgs, '--model') + 1] 'Hyphenated Gemini 4 Carbon was not normalized.'
    Assert-Equal 'medium' $carbonHyphenArgs[[Array]::IndexOf($carbonHyphenArgs, '--effort') + 1] 'Hyphenated medium effort in Gemini 4 Carbon was not parsed.'

    # Test Gemini 4 Neon model normalization (auto effort, human-readable XHigh, hyphenated xhigh)
    $neonAuto = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model gemini-4-neon -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $neonAuto.ExitCode ('Gemini 4 Neon auto effort test failed: ' + ($neonAuto.Output -join [Environment]::NewLine))
    $neonAutoArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-neon' $neonAutoArgs[[Array]::IndexOf($neonAutoArgs, '--model') + 1] 'Gemini 4 Neon model without effort failed.'
    Assert-Equal 'low' $neonAutoArgs[[Array]::IndexOf($neonAutoArgs, '--effort') + 1] 'Gemini 4 Neon model should auto-default effort to low.'

    $neonHuman = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini 4 Neon (XHigh)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $neonHuman.ExitCode ('Gemini 4 Neon human-readable model test failed: ' + ($neonHuman.Output -join [Environment]::NewLine))
    $neonHumanArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-neon' $neonHumanArgs[[Array]::IndexOf($neonHumanArgs, '--model') + 1] 'Human-readable Gemini 4 Neon was not normalized.'
    Assert-Equal 'xhigh' $neonHumanArgs[[Array]::IndexOf($neonHumanArgs, '--effort') + 1] 'Parenthesized XHigh effort in Gemini 4 Neon was not parsed.'

    $neonHyphen = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "gemini-4-neon-xhigh" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $neonHyphen.ExitCode ('Gemini 4 Neon hyphen xhigh test failed: ' + ($neonHyphen.Output -join [Environment]::NewLine))
    $neonHyphenArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-neon' $neonHyphenArgs[[Array]::IndexOf($neonHyphenArgs, '--model') + 1] 'Hyphenated Gemini 4 Neon was not normalized.'
    Assert-Equal 'xhigh' $neonHyphenArgs[[Array]::IndexOf($neonHyphenArgs, '--effort') + 1] 'Hyphenated xhigh effort in Gemini 4 Neon was not parsed.'

    # Test Orchestrator (Neon) omits --effort even when -Effort is supplied
    $orchNeonRun = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Orchestrator (Neon)" -Effort high -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $orchNeonRun.ExitCode ('Orchestrator (Neon) test failed: ' + ($orchNeonRun.Output -join [Environment]::NewLine))
    $orchNeonArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-pro-orchestrator-neon' $orchNeonArgs[[Array]::IndexOf($orchNeonArgs, '--model') + 1] 'Orchestrator (Neon) was not normalized.'
    Assert-True (-not ($orchNeonArgs -contains '--effort')) 'Orchestrator (Neon) must not pass --effort.'

    # Test AGY 1.6.1 display names without "4" (Neon, Carbon, Hydrogen)
    $neonNo4 = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini Neon (High)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $neonNo4.ExitCode ('Gemini Neon display-name test failed: ' + ($neonNo4.Output -join [Environment]::NewLine))
    $neonNo4Args = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-neon' $neonNo4Args[[Array]::IndexOf($neonNo4Args, '--model') + 1] 'Gemini Neon (High) was not normalized to gemini-4-neon.'
    Assert-Equal 'high' $neonNo4Args[[Array]::IndexOf($neonNo4Args, '--effort') + 1] 'Gemini Neon (High) effort was not parsed.'

    $carbonNo4 = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini Carbon (Medium)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $carbonNo4.ExitCode ('Gemini Carbon display-name test failed: ' + ($carbonNo4.Output -join [Environment]::NewLine))
    $carbonNo4Args = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-carbon' $carbonNo4Args[[Array]::IndexOf($carbonNo4Args, '--model') + 1] 'Gemini Carbon (Medium) was not normalized to gemini-4-carbon.'
    Assert-Equal 'medium' $carbonNo4Args[[Array]::IndexOf($carbonNo4Args, '--effort') + 1] 'Gemini Carbon (Medium) effort was not parsed.'

    $hydroNo4 = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Model "Gemini Hydrogen (XHigh)" -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $hydroNo4.ExitCode ('Gemini Hydrogen display-name test failed: ' + ($hydroNo4.Output -join [Environment]::NewLine))
    $hydroNo4Args = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-Equal 'gemini-4-hydrogen' $hydroNo4Args[[Array]::IndexOf($hydroNo4Args, '--model') + 1] 'Gemini Hydrogen (XHigh) was not normalized to gemini-4-hydrogen.'
    Assert-Equal 'xhigh' $hydroNo4Args[[Array]::IndexOf($hydroNo4Args, '--effort') + 1] 'Gemini Hydrogen (XHigh) effort was not parsed.'

    # Test --sandbox flag is passed when SkipPermissions is used with workspace-write
    $env:FAKE_AGY_EXIT_CODE = '0'
    $env:FAKE_AGY_OUTPUT = 'sandbox test'
    $sandboxRun = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Mode workspace-write -SkipPermissions -Prompt $env:TEST_PROMPT'
    Assert-Equal 0 $sandboxRun.ExitCode ('AGY sandbox run failed: ' + ($sandboxRun.Output -join [Environment]::NewLine))
    $sandboxArgs = [IO.File]::ReadAllLines($argsFile, [Text.Encoding]::UTF8)
    Assert-True ($sandboxArgs -contains '--sandbox') 'AGY --sandbox flag must be passed when SkipPermissions is used in workspace-write mode.'
    Assert-True ($sandboxArgs -contains '--dangerously-skip-permissions') 'AGY --dangerously-skip-permissions flag must be passed.'

    # Test TimeoutSec watchdog exits 124
    $env:FAKE_AGY_EXIT_CODE = '0'
    $env:FAKE_AGY_OUTPUT = 'slow output'
    $env:FAKE_AGY_SLEEP_MS = '3000'
    $timeoutRun = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -TimeoutSec 1 -Prompt $env:TEST_PROMPT'
    Assert-Equal 124 $timeoutRun.ExitCode 'AGY wrapper must exit 124 on timeout.'
    Remove-Item Env:FAKE_AGY_SLEEP_MS -ErrorAction SilentlyContinue

    # Test recursion guard exits 75
    $env:AGENT_DELEGATION_DEPTH = '1'
    $recursionRun = Invoke-EncodedChild '& $env:TEST_WRAPPER -AgyPath $env:TEST_CLI -WorkDir $env:TEST_WORKDIR -Prompt $env:TEST_PROMPT'
    Assert-Equal 75 $recursionRun.ExitCode 'AGY recursion guard must exit 75.'
    Remove-Item Env:AGENT_DELEGATION_DEPTH -ErrorAction SilentlyContinue

    'agy-wrapper.Tests.ps1: all tests passed.'
}
finally {
    foreach ($name in @('TEST_WRAPPER','TEST_CLI','TEST_WORKDIR','TEST_ADDDIR','TEST_OUTFILE','TEST_PROMPT','FAKE_AGY_ARGS_FILE','FAKE_AGY_CWD_FILE','FAKE_AGY_DEPTH_FILE','FAKE_AGY_EXIT_CODE','FAKE_AGY_OUTPUT','FAKE_AGY_SLEEP_MS','AGENT_DELEGATION_DEPTH')) {
        Remove-Item -LiteralPath ("Env:$name") -ErrorAction SilentlyContinue
    }
    if ($null -ne $savedDelegationDepth) { $env:AGENT_DELEGATION_DEPTH = $savedDelegationDepth }
    if ($testRoot.StartsWith($safeTempRoot, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $testRoot -Recurse -Force
    }
}
