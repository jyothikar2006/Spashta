# SPASHTA — Setup Guide for a New Windows Computer

This guide walks through setting up the portable `SPASHTA-Portable.zip` archive on another Windows laptop or PC while preserving all features and keeping credentials secure.

---

## 1. Install Node.js LTS
1. Download and install **Node.js LTS** (v20+ or v22+ recommended) from [nodejs.org](https://nodejs.org/).
2. Open a new **Command Prompt** or **PowerShell** window and verify installation:
   ```cmd
   node -v
   npm -v
   ```

## 2. Extract `SPASHTA-Portable.zip`
1. Extract `SPASHTA-Portable.zip` to a clean folder (for example `C:\Projects\SPASHTA`).
2. Keep your Firebase service account JSON file in a separate private folder **outside** the extracted SPASHTA folder (for example `C:\SecureKeys\spashta\`).

## 3. Open the Folder in VS Code or Terminal
- In VS Code: **File -> Open Folder...** and select the extracted SPASHTA folder, then open the integrated terminal (`Ctrl+~`).
- Or in Command Prompt / PowerShell: `cd` into the extracted SPASHTA folder.

## 4. Install Exact Dependencies (`npm ci`)
Run:
```cmd
npm ci
```
*(Optional alternative on Windows: double-click or run `setup-windows.bat`, which checks Node.js/npm, runs `npm ci`, and verifies whether `.env` exists without creating or overwriting keys.)*

## 5. Create `.env` from `.env.example`
Create your local `.env` file (never shared or committed):
```cmd
copy .env.example .env
```
Open `.env` in Notepad or VS Code and configure Steps 6–8 below.

## 6. Configure Gemini AI (`GEMINI_API_KEY`)
1. Get your Gemini Developer API key from Google AI Studio (`https://aistudio.google.com/apikey`), or securely transfer your working key.
2. In `.env`, set:
   ```env
   GEMINI_API_KEY=your-real-gemini-api-key
   ```
3. Leave `GEMINI_MODEL=` blank to use the built-in supported Flash cascade (`gemini-3.5-flash-lite` -> `gemini-3.5-flash` -> `gemini-3.8-flash` -> `gemini-3.1-flash-lite`), or set a specific supported model if needed.

## 7. Configure Firebase Admin Service Account JSON (`GOOGLE_APPLICATION_CREDENTIALS`)
The frontend configuration in `firebase-applet-config.json` already connects to your existing Firebase project (`spashta-d1f5a`). **Do not delete or overwrite Firebase data.**

1. Copy your Firebase Admin SDK service account JSON file for `spashta-d1f5a` securely onto the new PC (for example via encrypted USB or password manager) into a private directory outside the app folder (such as `C:\SecureKeys\spashta\spashta-d1f5a-firebase-adminsdk.json`).
   - *Never place the service account JSON inside `src/` or `public/`.*
2. In `.env`, set `GOOGLE_APPLICATION_CREDENTIALS` to the exact absolute path on the **new** computer (use quotes only if needed, SPASHTA strips surrounding quotes automatically even with spaces in folder names):
   ```env
   FIREBASE_PROJECT_ID=spashta-d1f5a
   FIREBASE_DATABASE_ID=(default)
   GOOGLE_APPLICATION_CREDENTIALS=C:\SecureKeys\spashta\spashta-d1f5a-firebase-adminsdk.json
   ```

## 8. Transfer `TOTP_ENCRYPTION_KEY` and `SESSION_SECRET` Securely
> **CRITICAL — Existing Microsoft Authenticator Enrollments:**
> Existing user TOTP secrets stored in Firestore (`spashta-d1f5a`) are encrypted using your original `TOTP_ENCRYPTION_KEY`.
> - **Transfer the exact original `TOTP_ENCRYPTION_KEY`** from your first computer's `.env` into the new computer's `.env` via an encrypted channel (password manager / encrypted file transfer).
> - **Do not generate a new `TOTP_ENCRYPTION_KEY`** for an already-populated database. If the original key is missing or replaced, previously enrolled Microsoft Authenticator secrets cannot be decrypted, and affected users will need to sign in using saved recovery codes or re-enroll Authenticator.
> - Keep `SESSION_SECRET` as a **separate** 32-byte secret (different from `TOTP_ENCRYPTION_KEY`).

## 9. Start SPASHTA
Run:
```cmd
npm run dev
```
*(Or run `start-spashta.bat`, which invokes `npm run dev` and keeps diagnostics visible in the terminal.)*

Confirm startup diagnostics in the terminal show:
- `[SPASHTA GEMINI STARTUP] configured=true primaryModel=gemini-3.5-flash-lite`
- `[SPASHTA AUTH STARTUP] ... projectMatch=true customTokenReady=true totpEncReady=true sessionSecretReady=true secretsDistinct=true`

## 10. Open the App
Open Chrome and visit:
`http://localhost:3000`

## 11. Log In with Microsoft Authenticator
Sign in with your account email/password and enter your current 6-digit Microsoft Authenticator verification code (or register/enroll if creating a new account).

## 12. Verify Your Data & Companion Modes
Check that:
- Existing **Chat History**, **Mood History**, **Clarity Bricks**, and **My City** houses load from Firestore (`spashta-d1f5a`).
- **Friend Mode**, **Guide Mode**, and (for 18+ accounts) **Soulmate Mode** generate live Gemini replies and update mood/memory features.

---

## Troubleshooting

### Missing Dependencies (`tsx` / `vite` / `Cannot find package`)
- Run `npm ci` again inside the extracted project root.
- Make sure `node -v` shows a current Node.js LTS release (v20+). If `node_modules` was partially created, delete `node_modules` and re-run `npm ci`.

### Port `3000` Already in Use (`EADDRINUSE`)
- Close any older SPASHTA terminal or Node.js window holding port `3000`.
- Alternatively, set `PORT=3001` inside `.env` and restart `npm run dev`, then open `http://localhost:3001`.

### Firebase Authentication / Custom-Token Errors
- Verify `GOOGLE_APPLICATION_CREDENTIALS` in `.env` points to the exact service account JSON file path on the new PC and that `project_id` in that JSON is `spashta-d1f5a`.
- Check startup log `[SPASHTA AUTH STARTUP]` for `projectMatch=true customTokenReady=true totpEncReady=true sessionSecretReady=true secretsDistinct=true`.
- If 6-digit TOTP codes fail on the new PC, ensure Windows system date/time ("Set time automatically") is synced accurately, and confirm `TOTP_ENCRYPTION_KEY` matches the original computer's key exactly.

### Gemini API Errors / `"Spashy couldn't connect right now. Please try again."`
- Check terminal output for `[GEMINI]` diagnostic lines (keys are never printed):
  - `API_KEY_MISSING_OR_PLACEHOLDER` or `INVALID_API_KEY`: Verify `GEMINI_API_KEY` in `.env` has no typos or extra characters, then restart the server (`Ctrl+C` and `npm run dev`).
  - `QUOTA_EXCEEDED` (`429`): Wait briefly or check quota usage in Google AI Studio.
  - `MODEL_UNAVAILABLE` (`503`): Google's API had a temporary demand spike; SPASHTA automatically retries once and falls back across active Flash models (`gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-3.8-flash`, `gemini-3.1-flash-lite`).
