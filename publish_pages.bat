@echo off
py "%~dp0publish_pages.py" %*
if %ERRORLEVEL% NEQ 0 pause
