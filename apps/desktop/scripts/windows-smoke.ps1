$ErrorActionPreference = 'Stop'
$root = Join-Path $env:RUNNER_TEMP 'Carbon smoke'
$env:CARBON_HOME = Join-Path $root 'Home with spaces'
$env:CARBON_NO_ANALYTICS = '1'
$install = Join-Path $root 'App'
$installer = @(Get-ChildItem 'src-tauri/target/release/bundle/nsis/*-setup.exe')
if ($installer.Count -ne 1) { throw 'Expected one NSIS setup executable' }
$gui = Join-Path $install 'CarbonDesktop.exe'
$cli = Join-Path $install 'bin/carbon.exe'
$receipt = Join-Path $env:CARBON_HOME 'serve-port'

function Invoke-InstalledProgram([string] $File, [string] $Arguments) {
    $proc = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru
    if (!$proc.WaitForExit(90000)) { throw "$File timed out" }
    if ($proc.ExitCode -ne 0) { throw "$File exited with $($proc.ExitCode)" }
}

function Wait-CarbonServer {
    for ($i = 0; $i -lt 60; $i++) {
        if (Test-Path $receipt) {
            $sessions = & $cli session ls --json 2>$null
            if ($LASTEXITCODE -eq 0) {
                $null = $sessions | ConvertFrom-Json
                return [int](Get-Content $receipt)[2]
            }
        }
        Start-Sleep -Seconds 1
    }
    throw 'The installed CLI could not connect to its server'
}

Invoke-InstalledProgram $installer[0].FullName "/S /D=$install"
try {
    foreach ($file in @('libcef.dll', 'carbon-helper.exe', 'locales/en-US.pak', 'CarbonDesktop.exe', 'bin/carbon.exe')) {
        if (!(Test-Path (Join-Path $install $file))) { throw "Missing $file" }
    }
    & $cli --version
    if ($LASTEXITCODE -ne 0) { throw 'CLI version failed' }
    $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
    $server = Wait-CarbonServer
    Invoke-InstalledProgram $gui '--background'
    if ((Wait-CarbonServer) -ne $server) { throw 'A second launch replaced the server' }
    Invoke-InstalledProgram $gui '--prepare-update'
    if (!$supervisor.WaitForExit(15000)) { throw 'Idle shutdown failed' }
    Remove-Item $receipt
    $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
    $null = Wait-CarbonServer
    Invoke-InstalledProgram $gui '--stop-server'
    if (!$supervisor.WaitForExit(15000)) { throw 'Complete quit failed' }
} finally {
    $log = Join-Path $env:CARBON_HOME 'server.log'
    if (Test-Path $log) { Get-Content $log -Tail 30 }
    Invoke-InstalledProgram (Join-Path $install 'uninstall.exe') '/S'
}
if (Test-Path $gui) { throw 'Uninstall left Carbon installed' }
