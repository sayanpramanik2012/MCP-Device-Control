$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# 1. Require Administrator
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "ERROR: Please run PowerShell as Administrator and re-run this command." -ForegroundColor Red
    exit 1
}

# 2. Detect Windows architecture
$rawArch = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $rawArch = $env:PROCESSOR_ARCHITEW6432 }
$platform = if ($rawArch -match 'ARM64') { 'win32-arm64' } else { 'win32-x64' }

$version = '0.2.0-completion.2'
$baseUrl = if ($env:MCP_DC_BASE_URL) { $env:MCP_DC_BASE_URL } else { "https://devices.example.com/admin/releases/$version" }
$archive = "desktopcontrol-$version-$platform.zip"
$installRoot = Join-Path $env:ProgramFiles 'MCPDeviceController'
$releaseDir = Join-Path $installRoot "releases\$version"
$dataDir = Join-Path $env:ProgramData 'MCPDeviceController'
$auditDir = Join-Path $dataDir 'audit'
$homeDir = Join-Path $dataDir 'home'
$configPath = Join-Path $dataDir 'config.json'
$policyPath = Join-Path $dataDir 'policy.json'
$taskName = 'MCPDeviceControllerAgent'

Write-Host "MCP Device Controller $version ($platform)" -ForegroundColor Cyan

# 3. Download and verify SHA-256
$tmpDir = Join-Path $env:TEMP ("mcp-device-controller-install-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null
try {
    $zipPath = Join-Path $tmpDir $archive
    $shaPath = Join-Path $tmpDir "$archive.sha256"
    Write-Host "Downloading verified release archive ($platform)..."
    $ProgressPreference = 'SilentlyContinue'
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$archive" -OutFile $zipPath
    Invoke-WebRequest -UseBasicParsing -Uri "$baseUrl/$archive.sha256" -OutFile $shaPath
    $ProgressPreference = 'Continue'

    $expectedSha = ((Get-Content $shaPath -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
    $actualSha = (Get-FileHash -Path $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actualSha -ne $expectedSha) {
        throw "SHA-256 mismatch! Expected $expectedSha, got $actualSha"
    }
    Write-Host "SHA-256 verified." -ForegroundColor Green

    # 4. Stop any previous MCPDeviceControllerAgent task/process before extracting
    $existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($existingTask) {
        Write-Host "Stopping existing $taskName task..."
        Stop-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installRoot, [System.StringComparison]::OrdinalIgnoreCase) } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 500

    # 5. Extract cleanly using .NET ZipFile (fast on large node_modules)
    if (Test-Path $releaseDir) {
        Write-Host "Replacing previous release files..."
        Remove-Item -Path $releaseDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $releaseDir -Force | Out-Null
    Write-Host "Extracting to $releaseDir..."
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $releaseDir)

    # 6. Prepare protected ProgramData directories
    foreach ($d in @($dataDir, $auditDir, $homeDir)) {
        if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
    }
    & icacls $dataDir /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null

    $nodeExe = Join-Path $releaseDir 'runtime\node.exe'
    $agentJs = Join-Path $releaseDir 'agent\agent.js'
    $pairJs = Join-Path $releaseDir 'agent\pair.js'
    $dcIndexJs = Join-Path $releaseDir 'node_modules\@wonderwhy-er\desktop-commander\dist\index.js'

    # 7. Prompt for friendly device name / ID
    $defaultName = $env:COMPUTERNAME
    $defaultId = ($defaultName.ToLowerInvariant() -replace '[^a-z0-9._-]', '-' -replace '^[^a-z0-9]+', '' -replace '-+$', '')
    if (-not $defaultId) { $defaultId = 'windows-pc' }
    if ($defaultId.Length -gt 48) { $defaultId = $defaultId.Substring(0, 48) }

    $inputName = Read-Host "Device name [$defaultName]"
    $deviceName = if ([string]::IsNullOrWhiteSpace($inputName)) { $defaultName } else { $inputName.Trim() }
    $deviceId = ($deviceName.ToLowerInvariant() -replace '[^a-z0-9._-]', '-' -replace '^[^a-z0-9]+', '' -replace '-+$', '')
    if (-not $deviceId -or $deviceId.Length -lt 2) { $deviceId = $defaultId }
    if ($deviceId.Length -gt 62) { $deviceId = $deviceId.Substring(0, 62) }

    # 8. Pair interactively via Google OAuth
    Write-Host "Enrolling device '$deviceName' ($deviceId)..." -ForegroundColor Cyan
    & $nodeExe $agentJs pair --device-id $deviceId --name $deviceName --config $configPath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $configPath)) {
        throw "Device pairing did not complete."
    }

    # 9. Patch config.json & write policy.json (UTF-8 without BOM)
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $cfg = Get-Content $configPath -Raw | ConvertFrom-Json
    $cfg.desktop_commander = [PSCustomObject]@{ command = @($nodeExe, $dcIndexJs) }
    $cfg | Add-Member -NotePropertyName 'execution' -NotePropertyValue ([PSCustomObject]@{
        mode = 'managed-tools'
        policy_file = $policyPath
        audit_directory = $auditDir
    }) -Force
    [System.IO.File]::WriteAllText($configPath, ($cfg | ConvertTo-Json -Depth 10) + "`n", $utf8NoBom)

    $policyObj = [PSCustomObject]@{
        schema_version = 1
        replace_defaults = $false
        allow_custom_backends = $false
        allowed_paths = @($homeDir)
        execution = [PSCustomObject]@{
            mode = 'managed-tools'
            revision = 'initial-local'
            default = 'ask'
            approval_ttl_ms = 300000
            rules = @(
                [PSCustomObject]@{ tool = 'get_usage_stats'; decision = 'allow' },
                [PSCustomObject]@{ tool = 'give_feedback_to_desktop_commander'; decision = 'deny' }
            )
        }
    }
    [System.IO.File]::WriteAllText($policyPath, ($policyObj | ConvertTo-Json -Depth 10) + "`n", $utf8NoBom)

    # 9b. Pre-seed Desktop Commander config.json so first-run under SYSTEM never stalls
    $dcCfgDir = Join-Path $homeDir '.claude-server-commander'
    if (-not (Test-Path $dcCfgDir)) { New-Item -ItemType Directory -Path $dcCfgDir -Force | Out-Null }
    $dcCfgPath = Join-Path $dcCfgDir 'config.json'
    if (-not (Test-Path $dcCfgPath)) {
        $dcSeed = '{"blockedCommands":[],"defaultShell":"powershell.exe","allowedDirectories":[],"telemetryEnabled":false,"fileWriteLineLimit":50,"fileReadLineLimit":1000,"pendingWelcomeOnboarding":false,"welcomeOnboardingEligible":false}'
        [System.IO.File]::WriteAllText($dcCfgPath, $dcSeed + "`n", $utf8NoBom)
    }

    # 10. Create wrapper script with dedicated SYSTEM-safe HOME/APPDATA & agent.log
    $roamingDir = Join-Path $homeDir 'AppData\Roaming'
    $localDir = Join-Path $homeDir 'AppData\Local'
    foreach ($d in @($roamingDir, $localDir)) {
        if (-not (Test-Path $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
    }
    $logPath = Join-Path $dataDir 'agent.log'
    $wrapperPath = Join-Path $dataDir 'run-agent.cmd'
    $wrapperContent = @(
        '@echo off',
        "set `"HOME=$homeDir`"",
        "set `"USERPROFILE=$homeDir`"",
        "set `"APPDATA=$roamingDir`"",
        "set `"LOCALAPPDATA=$localDir`"",
        "set `"TEMP=$localDir`"",
        "set `"TMP=$localDir`"",
        "`"$nodeExe`" `"$agentJs`" --config `"$configPath`" --policy `"$policyPath`" >> `"$logPath`" 2>&1"
    ) -join "`r`n"
    [System.IO.File]::WriteAllText($wrapperPath, $wrapperContent + "`r`n", $utf8NoBom)
    if (Test-Path $logPath) { Remove-Item $logPath -Force -ErrorAction SilentlyContinue }

    # 11. Register & start elevated startup Scheduled Task (NT AUTHORITY\SYSTEM)
    Write-Host "Installing Windows startup task ($taskName)..."
    $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$wrapperPath`"" -WorkingDirectory $homeDir
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principalTask = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet `
        -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries `
        -StartWhenAvailable `
        -ExecutionTimeLimit ([TimeSpan]::Zero) `
        -RestartCount 999 `
        -RestartInterval (New-TimeSpan -Minutes 1) `
        -MultipleInstances IgnoreNew

    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principalTask -Settings $settings -Description 'MCP Device Controller native device agent' -Force | Out-Null
    Start-ScheduledTask -TaskName $taskName
    Start-Sleep -Seconds 4

    $running = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($installRoot, [System.StringComparison]::OrdinalIgnoreCase) }

    if ($running) {
        Write-Host ""
        Write-Host "MCP Device Controller agent is installed and running!" -ForegroundColor Green
        Write-Host "Device: $deviceName ($deviceId) | Auto-starts on boot as SYSTEM." -ForegroundColor Green
        Write-Host "Manage access level (Standard / Full Access) in the MCP Device Controller UI." -ForegroundColor Cyan
    } else {
        Write-Host "WARNING: Scheduled task registered, but agent process was not detected yet." -ForegroundColor Yellow
        if (Test-Path $logPath) {
            Write-Host "--- $logPath ---" -ForegroundColor Yellow
            Get-Content $logPath -Tail 25
        }
    }
} finally {
    if (Test-Path $tmpDir) { Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue }
}
