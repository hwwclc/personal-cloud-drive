@echo off
REM ============================================================
REM  Personal Cloud Drive - refresh firewall-allowed node list
REM
REM  Run as Administrator (right-click -> Run as administrator).
REM  Scans Windows Firewall rules for inbound-allowed node.exe
REM  binaries and writes scripts\firewall-nodes.json, which the
REM  launcher (scripts\launch.js) uses to pick a runtime that
REM  LAN devices can actually reach.
REM ============================================================

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo.
    echo [!] Administrator privileges required.
    echo [!] Right-click this file and choose "Run as administrator".
    echo.
    pause
    exit /b 1
)

set "SCRIPT_DIR=%~dp0"
set "OUT=%SCRIPT_DIR%firewall-nodes.json"

echo.
echo [+] Scanning firewall rules for allowed node.exe...

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$key='HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules'; $out=@(); $props=Get-ItemProperty $key; foreach($prop in $props.PSObject.Properties){ if($prop.Name -like 'PS*'){continue}; $rule=[string]$prop.Value; if($rule -notlike '*node.exe*'){continue}; if($rule -notlike '*Action=Allow*'){continue}; if($rule -notlike '*Active=TRUE*'){continue}; if($rule -notlike '*Dir=In*'){continue}; if($rule -notlike '*Protocol=6*'){continue}; if($rule -notlike '*Profile=Public*'){continue}; $m=[regex]::Match($rule,'App=([^|]+)'); if(-not $m.Success){continue}; $p=$m.Groups[1].Value.Trim(); if($p -and (Test-Path -LiteralPath $p)){ $out+=$p } }; $uniq=@($out | Sort-Object -Unique); $cfg=[ordered]@{ allowedNodePaths=$uniq }; $cfg | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath '%OUT%' -Encoding UTF8; Write-Host ('[OK] Found ' + $uniq.Count + ' allowed node path(s)'); $uniq | ForEach-Object { Write-Host ('     ' + $_) }"

echo.
echo [+] Result file: %OUT%
echo.
pause
