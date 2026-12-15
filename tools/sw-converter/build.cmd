@echo off
"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe /platform:x64 /out:"%~dp0OverdrafterSwConvert.exe" /r:"C:\Program Files\SOLIDWORKS 2022\SOLIDWORKS\api\redist\SolidWorks.Interop.sldworks.dll" /r:"C:\Program Files\SOLIDWORKS 2022\SOLIDWORKS\api\redist\SolidWorks.Interop.swconst.dll" /r:System.Web.Extensions.dll "%~dp0OverdrafterSwConvert.cs" "%~dp0ReferencePlan.cs" "%~dp0SessionRules.cs"
exit /b %errorlevel%
