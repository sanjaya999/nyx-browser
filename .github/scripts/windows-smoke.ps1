$ErrorActionPreference = 'Stop'
# Exercise the packaged application on the disposable Windows runner.
$installer = Get-ChildItem apps/desktop/release/*Setup*.exe | Select-Object -First 1
if (!$installer) { throw 'NSIS installer missing' }
$destination = Join-Path $env:RUNNER_TEMP NyxInstalled
$install = Start-Process -FilePath $installer.FullName -ArgumentList "/S /D=$destination" -PassThru -Wait
if ($install.ExitCode -ne 0) { throw "Installer failed with $($install.ExitCode)" }
$exe = Join-Path $destination 'Nyx Browser.exe'
if (!(Test-Path $exe)) { throw 'Installed Nyx executable missing' }
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NyxCapture {
    [DllImport("user32.dll")]
    public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
}
'@
$browser = Start-Process -FilePath $exe -ArgumentList '--force-renderer-accessibility' -PassThru
try {
    Start-Sleep -Seconds 15
    if ($browser.HasExited) { throw 'Installed Nyx exited early' }
    $renderers = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($browser.Id)" |
        Where-Object { $_.CommandLine -match '--type=renderer' })
    if ($renderers.Count -lt 2) { throw 'Expected distinct shell and tab renderer processes' }
    foreach ($renderer in $renderers) {
        if ($renderer.CommandLine -match '--no-sandbox') { throw 'Unsandboxed renderer detected' }
    }
    $browser.Refresh()
    $handle = $browser.MainWindowHandle
    if ($handle -eq [IntPtr]::Zero) { throw 'No visible Nyx window' }
    $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
    $bounds = $window.Current.BoundingRectangle
    $image = [System.Drawing.Bitmap]::new([int]$bounds.Width, [int]$bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($image)
    $dc = $graphics.GetHdc()
    try {
        [void][NyxCapture]::PrintWindow($handle, $dc, 2)
    } finally {
        $graphics.ReleaseHdc($dc)
        $graphics.Dispose()
    }
    $image.Save((Join-Path $PWD 'nyx-window.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    $image.Dispose()

    function Find-NyxControl([string]$label) {
        $condition = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::NameProperty, $label)
        $control = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
        if (!$control -or $control.Current.IsOffscreen -or $control.Current.BoundingRectangle.Width -le 0) {
            throw "Missing or hidden toolbar control: $label"
        }
        return $control
    }
    $address = Find-NyxControl 'Address or search'
    $null = Find-NyxControl 'Menu and settings'
    $null = Find-NyxControl 'New tab'
    $value = $address.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
    $address.SetFocus()
    $value.SetValue('example.org')
    # Chromium reports accessibility changes from its renderer asynchronously.
    for ($attempt = 0; $attempt -lt 50; $attempt++) {
        Start-Sleep -Milliseconds 100
        if ($value.Current.Value -eq 'example.org') { break }
    }
    if ($value.Current.Value -ne 'example.org') { throw 'Address field did not accept input' }
    Write-Output 'Verified visible tab, menu and editable address field.'
    Write-Output "Installed Nyx running with $($renderers.Count) renderer processes."
} finally {
    if (!$browser.HasExited) { Stop-Process -Id $browser.Id -Force }
}
