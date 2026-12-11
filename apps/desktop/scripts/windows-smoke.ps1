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
                $serverId = [int]((Get-Content $receipt)[2])
                if ($serverId -gt 0 -and (Get-Process -Id $serverId -ErrorAction SilentlyContinue)) {
                    return $serverId
                }
            }
        }
        Start-Sleep -Seconds 1
    }
    throw 'The installed CLI could not connect to its server'
}

Invoke-InstalledProgram $installer[0].FullName "/S /D=$install"
try {
    foreach ($file in @('carbon-helper.exe', 'CarbonDesktop.exe', 'bin/carbon.exe', 'bin/carbon-serve.exe')) {
        if (!(Test-Path (Join-Path $install $file))) { throw "Missing $file" }
    }
    & $cli --version
    if ($LASTEXITCODE -ne 0) { throw 'CLI version failed' }
    $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
    $server = Wait-CarbonServer
    Invoke-InstalledProgram $gui '--background'
    if ((Wait-CarbonServer) -ne $server) { throw 'A second launch replaced the server' }
    $window = Start-Process -FilePath $gui -PassThru
    try {
        for ($i = 0; $i -lt 60; $i++) {
            $window.Refresh()
            if ($window.HasExited) { throw 'Carbon exited during desktop startup' }
            if ($window.MainWindowHandle -ne 0 -and $window.Responding) { break }
            Start-Sleep -Seconds 1
        }
        if ($window.MainWindowHandle -eq 0 -or !$window.Responding) { throw 'Carbon did not show a responsive window' }
        $runtime = Join-Path $env:USERPROFILE '.carbon/cef/*/runtime'
        for ($i = 0; $i -lt 240; $i++) {
            if ($window.HasExited) { throw 'Carbon exited while setting up Chromium' }
            if (Test-Path "$runtime/libcef.dll") { break }
            Start-Sleep -Seconds 1
        }
        foreach ($file in @('libcef.dll', 'icudtl.dat', 'resources.pak', 'locales/en-US.pak')) {
            if (!(Test-Path "$runtime/$file")) { throw "Chromium setup failed to install $file" }
        }
        if ((Wait-CarbonServer) -ne $server) { throw 'The desktop replaced the running server' }
    } finally {
        if (!$window.HasExited) {
            $null = $window.CloseMainWindow()
            if (!$window.WaitForExit(3000)) {
                $null = $window.CloseMainWindow()
                if (!$window.WaitForExit(15000)) { throw 'The desktop failed to close' }
            }
        }
    }
    if ((Wait-CarbonServer) -ne $server) { throw 'Closing the window interrupted the server' }
    Invoke-InstalledProgram $gui '--prepare-update'
    if (!$supervisor.WaitForExit(15000)) { throw 'Idle shutdown failed' }
    if (Test-Path $receipt) { Remove-Item $receipt }
    $supervisor = Start-Process -FilePath $gui -ArgumentList '--background' -PassThru
    $null = Wait-CarbonServer
    Invoke-InstalledProgram $gui '--stop-server'
    if (!$supervisor.WaitForExit(15000)) { throw 'Complete quit failed' }
} finally {
    $log = Join-Path $env:CARBON_HOME 'server.log'
    if (Test-Path $log) { Get-Content $log -Tail 30 }
    Invoke-InstalledProgram (Join-Path $install 'uninstall.exe') '/S'
}
for ($i = 0; $i -lt 30 -and (Test-Path $gui); $i++) { Start-Sleep -Seconds 1 }
if (Test-Path $gui) { throw 'Uninstall left Carbon installed' }
