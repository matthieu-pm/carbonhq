$ErrorActionPreference = 'Stop'
Write-Output 'CARBON-SSH hello'
$setup = Join-Path ([IO.Path]::GetTempPath()) ("Carbon-" + [Guid]::NewGuid() + ".exe")
try {
    $stream = [IO.File]::Open($setup, 'CreateNew', 'Write', 'None')
    try { [Console]::OpenStandardInput().CopyTo($stream) }
    finally { $stream.Dispose() }
    if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $expected) {
        throw 'The Windows installer transfer was incomplete.'
    }
    Write-Output 'Installing Carbon for this Windows account...'
    $process = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "Carbon setup exited with $($process.ExitCode)." }
} catch {
    Write-Output $_.Exception.Message
    exit 1
} finally {
    Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
}
