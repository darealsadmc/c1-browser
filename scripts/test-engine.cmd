@echo off
rem Compiles and runs the engine tests that do not need a browser build.
setlocal
set "PATH=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer;%PATH%"
call "%ProgramFiles(x86)%\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul || exit /b 1
set "OUT=%TEMP%\c1-engine-test"
if not exist "%OUT%" mkdir "%OUT%"
cd /d "%~dp0..\engine" || exit /b 1
for %%T in (telemetry_ring_test record_format_test cookie_recorder_test api_calls_test causes_test console_calls_test wasm_calls_test turns_test made_scripts_test socket_tape_test answers_test kept_sessions_test) do (
  cl /nologo /std:c++20 /O2 /W4 /WX /wd4324 /EHsc /Fo"%OUT%\\" /Fe"%OUT%\%%T.exe" %%T.cc || exit /b 1
)
"%OUT%\telemetry_ring_test.exe" || exit /b 1
"%OUT%\api_calls_test.exe" || exit /b 1
"%OUT%\causes_test.exe" || exit /b 1
"%OUT%\console_calls_test.exe" || exit /b 1
"%OUT%\kept_sessions_test.exe" || exit /b 1
"%OUT%\wasm_calls_test.exe" || exit /b 1
"%OUT%\turns_test.exe" || exit /b 1
"%OUT%\made_scripts_test.exe" || exit /b 1
rem Also writes the files test\recording.test.js reads.
"%OUT%\record_format_test.exe" "%~dp0..\test\data" || exit /b 1
"%OUT%\cookie_recorder_test.exe" "%~dp0..\test\data" || exit /b 1
rem Reads what test\socket-table.test.js made.
"%OUT%\socket_tape_test.exe" "%~dp0..\test\data" || exit /b 1
rem Reads what test\tape.test.js made from the file it writes.
"%OUT%\answers_test.exe" "%~dp0..\test\data" || exit /b 1
