@echo off
setlocal
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "NODE_EXE="
rem 1) any doubao sandbox node
for /d %%D in ("%LOCALAPPDATA%\doubao\user data\sandbox_runtime\bases\*") do if not defined NODE_EXE if exist "%%D\node\node.exe" set "NODE_EXE=%%D\node\node.exe"
rem 2) node on PATH
if not defined NODE_EXE for /f "delims=" %%N in ('where node 2^>nul') do set "NODE_EXE=%%N"
if not defined NODE_EXE (echo Node.js runtime not found & pause & exit /b 1)
"%NODE_EXE%" "%ROOT%\scripts\uninstall.js" --root "%ROOT%"
echo.
echo Uninstall finished. You can close this window.
pause
exit /b 0
