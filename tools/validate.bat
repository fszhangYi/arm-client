@echo off
setlocal
cd /d "%~dp0.."
call "%~dp0..\env_python.bat" || exit /b 9009
set "PYTHONPATH=%CD%\src"
"%PYTHON%" -m arm_client validate %*
exit /b %ERRORLEVEL%
