@echo off
setlocal
pushd "%~dp0"

echo ============================================================
echo   SPASHTA - Windows Setup Verification
echo ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 goto :MissingNode

where npm >nul 2>nul
if errorlevel 1 goto :MissingNpm

for /f "delims=" %%V in ('node -v') do set "NODE_VER=%%V"
for /f "delims=" %%V in ('npm -v') do set "NPM_VER=%%V"
echo Detected Node.js: %NODE_VER%
echo Detected npm:     %NPM_VER%
echo.

echo Installing locked dependencies via npm ci...
call npm ci
if errorlevel 1 goto :NpmCiFailed

echo.
echo [OK] Dependencies installed successfully.
echo.

if exist ".env" goto :EnvExists

echo [ACTION REQUIRED] Local ".env" configuration file was NOT found.
echo.
echo Please create ".env" from ".env.example" before starting SPASHTA:
echo   1. Run: copy .env.example .env
echo   2. Set GEMINI_API_KEY in ".env".
echo   3. Set GOOGLE_APPLICATION_CREDENTIALS to your Firebase Admin JSON path on this PC.
echo   4. Copy your ORIGINAL TOTP_ENCRYPTION_KEY and a separate SESSION_SECRET into ".env".
echo      Do NOT generate a new TOTP_ENCRYPTION_KEY for an existing populated database.
echo.
echo See SETUP_NEW_PC.md for full instructions.
goto :Done

:EnvExists
echo [OK] Found existing ".env" file. Keeping your local secrets untouched.
echo Reminder: Verify GEMINI_API_KEY, GOOGLE_APPLICATION_CREDENTIALS,
echo TOTP_ENCRYPTION_KEY, and SESSION_SECRET are configured before launching.
goto :Done

:MissingNode
echo [ERROR] Node.js is not installed or not on PATH.
echo Please install Node.js LTS from https://nodejs.org/ and reopen this script.
echo.
popd
pause
exit /b 1

:MissingNpm
echo [ERROR] npm was not found on PATH.
echo Please reinstall Node.js LTS from https://nodejs.org/.
echo.
popd
pause
exit /b 1

:NpmCiFailed
echo.
echo [ERROR] npm ci failed. Check your internet connection or Node.js LTS version and try again.
echo.
popd
pause
exit /b 1

:Done
echo.
echo Setup step finished. You can start SPASHTA with start-spashta.bat or "npm run dev".
echo.
popd
pause
