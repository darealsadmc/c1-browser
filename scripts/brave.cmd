@echo off
rem Runs a brave-core pnpm command with this project's private toolchain, e.g.  scripts\brave.cmd run build
rem Settings live only in this process: system Node, PATH and global git config stay untouched.
setlocal
if not defined C1_SRC set "C1_SRC=C:\src\c1"
set "PATH=%C1_SRC%\tools\node;%PATH%"
set "DEPOT_TOOLS_WIN_TOOLCHAIN=0"
set "vs2026_install=%ProgramFiles(x86)%\Microsoft Visual Studio\18\BuildTools"
set "GIT_CONFIG_COUNT=4"
set "GIT_CONFIG_KEY_0=core.autocrlf"
set "GIT_CONFIG_VALUE_0=false"
set "GIT_CONFIG_KEY_1=core.filemode"
set "GIT_CONFIG_VALUE_1=false"
set "GIT_CONFIG_KEY_2=core.longpaths"
set "GIT_CONFIG_VALUE_2=true"
set "GIT_CONFIG_KEY_3=core.fscache"
set "GIT_CONFIG_VALUE_3=true"
cd /d "%C1_SRC%\src\brave" || exit /b 1
call pnpm %*
exit /b %ERRORLEVEL%
