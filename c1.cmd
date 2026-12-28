@echo off
rem Opens the C1 browser with the live screen beside it. Close the browser window to stop; the session is saved.
cd /d "%~dp0"
node src\cli.js live %*
if errorlevel 1 pause
