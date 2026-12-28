@echo off
rem Makes C1.exe in the project folder from launcher\. Takes a few seconds and needs no browser build.
setlocal
set "PATH=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer;%PATH%"
call "%ProgramFiles(x86)%\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
set "OUT=%TEMP%\c1-launcher"
if not exist "%OUT%" mkdir "%OUT%"
cd /d "%~dp0..\launcher" || exit /b 1
rc /nologo /fo "%OUT%\c1.res" c1.rc || exit /b 1
cl /nologo /std:c++20 /O1 /MT /W4 /WX /EHsc /DUNICODE /Fo"%OUT%\\" /Fe"%~dp0..\C1.exe" c1.cc "%OUT%\c1.res" /link /subsystem:windows user32.lib || exit /b 1
