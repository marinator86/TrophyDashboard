@echo off
py "%~dp0export_dashboard.py"
if %ERRORLEVEL% NEQ 0 pause
where pyw >nul 2>&1
if %ERRORLEVEL% EQU 0 (
  start "" /B pyw "%~dp0dashboard_server.py" --open
) else (
  start "" /B py "%~dp0dashboard_server.py" --open
)
