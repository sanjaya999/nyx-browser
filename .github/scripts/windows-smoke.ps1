$ErrorActionPreference = 'Stop'
# Exercise the packaged application on the disposable Windows runner.
$installer = Get-ChildItem apps/desktop/release/*Setup*.exe | Select-Object -First 1
if (!$installer) { throw 'NSIS installer missing' }
$destination = Join-Path $env:RUNNER_TEMP NyxInstalled
$install = Start-Process -FilePath $installer.FullName -ArgumentList "/S /D=$destination" -PassThru -Wait
if ($install.ExitCode -ne 0) { throw "Installer failed with $($install.ExitCode)" }
$exe = Join-Path $destination 'Nyx Browser.exe'
if (!(Test-Path $exe)) { throw 'Installed Nyx executable missing' }
$browser = Start-Process -FilePath $exe -PassThru
try {
    Start-Sleep -Seconds 15
    if ($browser.HasExited) { throw 'Installed Nyx exited early' }
    $renderers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($browser.Id)" |
        Where-Object { $_.CommandLine -match '--type=renderer' })
    if ($renderers.Count -lt 2) { throw 'Expected distinct shell and tab renderer processes' }
    foreach ($renderer in $renderers) {
        if ($renderer.CommandLine -match '--no-sandbox') { throw 'Unsandboxed renderer detected' }
    }
    Write-Output "Installed Nyx running with $($renderers.Count) renderer processes."
} finally {
    if (!$browser.HasExited) { Stop-Process -Id $browser.Id -Force }
}
