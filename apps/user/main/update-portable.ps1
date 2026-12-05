$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1')
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
$update = $env:AIC_PORTABLE_UPDATE | ConvertFrom-Json
Remove-Item Env:AIC_PORTABLE_UPDATE
Remove-Item Env:AIC_PORTABLE_SCRIPT -ErrorAction SilentlyContinue
$replaced = @()
$appExited = $false

try {
    foreach ($file in $update.files) {
        if ((Get-FileHash -LiteralPath $file.staged -Algorithm SHA256).Hash -ne $update.sha256 -or
            [Diagnostics.FileVersionInfo]::GetVersionInfo($file.staged).ProductVersion -ne $update.version) {
            throw 'The downloaded launcher failed verification.'
        }
        $previousSignature = Get-AuthenticodeSignature -LiteralPath $file.target
        if ($previousSignature.SignerCertificate) {
            $nextSignature = Get-AuthenticodeSignature -LiteralPath $file.staged
            if ($nextSignature.Status -ne 'Valid' -or
                $nextSignature.SignerCertificate.Subject -ne $previousSignature.SignerCertificate.Subject) {
                throw 'The downloaded launcher does not have a valid signature from the current publisher.'
            }
        }
    }

    $running = Get-Process -Id $update.pid -ErrorAction SilentlyContinue
    [IO.File]::WriteAllText($update.ready, '')
    if ($running -and -not $running.WaitForExit(30000)) { throw 'The running app did not exit.' }
    $appExited = $true

    foreach ($file in $update.files) {
        $deadline = [DateTime]::UtcNow.AddSeconds(35)
        while ($true) {
            try {
                [IO.File]::Replace($file.staged, $file.target, $file.backup)
                $replaced += $file
                break
            } catch [IO.IOException] {
                # The outer portable launcher may still be cleaning its extraction directory.
                if ([DateTime]::UtcNow -ge $deadline -or [IO.File]::Exists($file.backup) -or
                    -not [IO.File]::Exists($file.staged) -or -not [IO.File]::Exists($file.target)) { throw }
                Start-Sleep -Milliseconds 250
            }
        }
    }

    Start-Process -FilePath $update.launcher -WorkingDirectory ([IO.Path]::GetDirectoryName($update.launcher)) -WindowStyle Hidden
    foreach ($file in $replaced) { Remove-Item -LiteralPath $file.backup -ErrorAction SilentlyContinue }
} catch {
    $failure = $_.Exception.Message
    foreach ($file in $update.files) {
        if ([IO.File]::Exists($file.backup)) {
            try {
                if ([IO.File]::Exists($file.target)) { [IO.File]::Replace($file.backup, $file.target, [NullString]::Value) }
                else { [IO.File]::Move($file.backup, $file.target) }
            } catch { $failure += " Rollback failed. Previous launcher: $($file.backup)" }
        }
    }
    [IO.File]::WriteAllText($update.error, $failure)
    if ($appExited -and [IO.File]::Exists($update.launcher)) {
        Start-Process -FilePath $update.launcher -WorkingDirectory ([IO.Path]::GetDirectoryName($update.launcher)) -WindowStyle Hidden
    }
    exit 1
} finally {
    Remove-Item -LiteralPath $update.ready -ErrorAction SilentlyContinue
    foreach ($file in $update.files) { Remove-Item -LiteralPath $file.staged -ErrorAction SilentlyContinue }
}
