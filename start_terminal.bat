@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8

if exist "%~dp0.pylibs" set "PYTHONPATH=%~dp0.pylibs;%PYTHONPATH%"
if exist "%~dp0..\.pylibs" set "PYTHONPATH=%~dp0..\.pylibs;%PYTHONPATH%"

set "PYCMD="

if exist "%~dp0.venv\Scripts\python.exe" (
    "%~dp0.venv\Scripts\python.exe" -c "import sys" >nul 2>&1
    if !errorlevel! equ 0 (
        set "PYCMD=%~dp0.venv\Scripts\python.exe"
        goto :found_py
    )
)

for %%V in (314 313 312 311 310 39 38) do (
    if exist "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe" (
        "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe" -c "import sys" >nul 2>&1
        if !errorlevel! equ 0 (
            set "PYCMD=%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe"
            goto :found_py
        )
    )
    if exist "C:\Python%%V\python.exe" (
        "C:\Python%%V\python.exe" -c "import sys" >nul 2>&1
        if !errorlevel! equ 0 (
            set "PYCMD=C:\Python%%V\python.exe"
            goto :found_py
        )
    )
)

py -3 -c "import sys" >nul 2>&1
if !errorlevel! equ 0 (
    set "PYCMD=py -3"
    goto :found_py
)

python -c "import sys" >nul 2>&1
if !errorlevel! equ 0 (
    set "PYCMD=python"
    goto :found_py
)

for %%D in (
    "%USERPROFILE%\anaconda3"
    "%USERPROFILE%\miniconda3"
    "%LOCALAPPDATA%\anaconda3"
    "%LOCALAPPDATA%\miniconda3"
    "C:\ProgramData\anaconda3"
    "C:\ProgramData\miniconda3"
    "C:\anaconda3"
    "C:\miniconda3"
    "D:\anaconda3"
    "D:\miniconda3"
) do (
    if exist "%%~D\python.exe" (
        "%%~D\python.exe" -c "import sys" >nul 2>&1
        if !errorlevel! equ 0 (
            set "PYCMD=%%~D\python.exe"
            goto :found_py
        )
    )
)

:no_py
echo ================================================================
echo [ERROR] Real Python 3 was NOT found on this Windows PC.
echo.
echo [OK] Opening ZERO-PYTHON offline terminal in your browser now...
echo      File: quant_terminal_offline.html
echo.
echo [TIP] To enable live Update Domestic / Overseas crawling buttons:
echo       1. Open PowerShell or CMD and run:
echo          winget install Python.Python.3.12
echo       2. Close and reopen this script: start_terminal.bat
echo ================================================================
start "" "%~dp0quant_terminal_offline.html"
pause
exit /b 0

:found_py
echo [INFO] Found Python: %PYCMD%
if "%PYCMD%"=="py -3" (
    py -3 -c "import pandas, numpy, akshare" >nul 2>&1
    if !errorlevel! neq 0 (
        echo [INFO] Installing pandas, numpy, akshare...
        py -3 -m pip install -U pandas numpy akshare --default-timeout=60
    )
    echo [INFO] Launching Quant Terminal at http://127.0.0.1:8765 ...
    py -3 -u app.py %*
) else (
    "%PYCMD%" -c "import pandas, numpy, akshare" >nul 2>&1
    if !errorlevel! neq 0 (
        echo [INFO] Installing pandas, numpy, akshare...
        "%PYCMD%" -m pip install -U pandas numpy akshare --default-timeout=60
    )
    echo [INFO] Launching Quant Terminal at http://127.0.0.1:8765 ...
    "%PYCMD%" -u app.py %*
)

echo.
echo [EXIT] code=%ERRORLEVEL%
pause
