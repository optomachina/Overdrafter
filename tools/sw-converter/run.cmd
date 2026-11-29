@echo off
cd /d "%~dp0"
title OverdrafterSwConvert
if not exist logs mkdir logs
OverdrafterSwConvert.exe >> logs\runner.log 2>> logs\runner.err
exit /b %errorlevel%
