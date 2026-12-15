param(
    [string]$Token,
    [string]$TokenFile,
    [switch]$RemoveTokenFile,
    [string]$ApiBase = 'https://overdrafter.vercel.app',
    [string]$InstallDir = "$env:USERPROFILE\overdrafter-swconvert",
    [string]$SwExe = 'C:\Program Files\SOLIDWORKS 2022\SOLIDWORKS\SLDWORKS.exe',
    [switch]$NoStart,
    [switch]$Uninstall
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$taskName = 'OverdrafterSwConvert'
if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    Write-Output 'Scheduled task removed; files and user token retained.'
    return
}
$redist = 'C:\Program Files\SOLIDWORKS 2022\SOLIDWORKS\api\redist'
$required = @($SwExe, (Join-Path $redist 'SolidWorks.Interop.sldworks.dll'), (Join-Path $redist 'SolidWorks.Interop.swconst.dll'), 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe')
foreach ($file in $required) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file not found: $file" }
}
if ([string]::IsNullOrWhiteSpace($Token) -and $TokenFile) {
    # Preferred for remote installs: the token never appears on a command line or in a transcript.
    $Token = (Get-Content -LiteralPath $TokenFile -Raw).Trim()
}
if ([string]::IsNullOrWhiteSpace($Token)) {
    $Token = [Environment]::GetEnvironmentVariable('OVERDRAFTER_CONVERTER_TOKEN', 'User')
}
if ([string]::IsNullOrWhiteSpace($Token)) { throw 'A converter token is required via -Token or the existing user environment variable.' }
New-Item -ItemType Directory -Force -Path $InstallDir, (Join-Path $InstallDir 'logs') | Out-Null
foreach ($file in @('OverdrafterSwConvert.cs', 'ReferencePlan.cs', 'SessionRules.cs', 'build.cmd', 'run.cmd')) {
    $source = Join-Path $PSScriptRoot $file
    $destination = Join-Path $InstallDir $file
    if ([IO.Path]::GetFullPath($source) -ne [IO.Path]::GetFullPath($destination)) { Copy-Item -LiteralPath $source -Destination $destination -Force }
}
# The exe loads the SOLIDWORKS interop assemblies from its own folder at runtime.
foreach ($dll in @('SolidWorks.Interop.sldworks.dll', 'SolidWorks.Interop.swconst.dll')) {
    Copy-Item -LiteralPath (Join-Path $redist $dll) -Destination (Join-Path $InstallDir $dll) -Force
}
& (Join-Path $InstallDir 'build.cmd')
if ($LASTEXITCODE -ne 0) { throw "Converter build failed with exit code $LASTEXITCODE" }
@{ apiBase = $ApiBase; pollSeconds = 20; swExe = $SwExe; tempRoot = (Join-Path $env:TEMP 'ovd-swconv'); workerId = "$env:COMPUTERNAME-sw2022"; startupTimeoutSeconds = 120; jobTimeoutSeconds = 900; recycleAfterJobs = 40 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $InstallDir 'config.json') -Encoding UTF8
[Environment]::SetEnvironmentVariable('OVERDRAFTER_CONVERTER_TOKEN', $Token, 'User')
if ($TokenFile -and $RemoveTokenFile) { Remove-Item -LiteralPath $TokenFile -Force }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/c ""{0}""' -f (Join-Path $InstallDir 'run.cmd'))
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
if (-not $NoStart) { Start-ScheduledTask -TaskName $taskName }
$state = (Get-ScheduledTask -TaskName $taskName).State
$tokenSet = -not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable('OVERDRAFTER_CONVERTER_TOKEN', 'User'))
Write-Output "Task: $taskName ($state)"
Write-Output "Executable: $(Join-Path $InstallDir 'OverdrafterSwConvert.exe')"
Write-Output "User token set: $(if ($tokenSet) { 'yes' } else { 'no' })"
