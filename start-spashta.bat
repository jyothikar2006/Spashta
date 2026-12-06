@echo off
setlocal
pushd "%~dp0"

echo ============================================================
echo   Starting SPASHTA Local Server
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 goto :MissingNode

if not exist "node_modules" goto :MissingModules

if not exist ".env" goto :MissingEnv

echo Launching Express backend and Vite dev server on http://localhost:3000 ...
echo Press Ctrl+C in this window to stop the server cleanly.
echo.
call npm run dev
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo SPASHTA server stopped with exit code %EXIT_CODE%.
popd
pause
exit /b %EXIT_CODE%

:MissingNode
echo [ERROR] Node.js is not installed. Run setup-windows.bat after installing Node.js LTS.
echo.
popd
pause
exit /b 1

:MissingModules
echo [ERROR] node_modules not found. Please run setup-windows.bat or npm ci first.
echo.
popd
pause
exit /b 1

:MissingEnv
echo [WARNING] ".env" file not found in project root.
echo Copy ".env.example" to ".env" and configure your Firebase and Gemini keys first.
echo See SETUP_NEW_PC.md for instructions.
echo.
popd
pause
exit /b 1
