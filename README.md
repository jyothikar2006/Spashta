# SPASHTA — A Little Clarity. A World of Possibilities.

SPASHTA is an emotionally intelligent AI companion and personal clarity sanctuary built with React, TypeScript, Tailwind CSS, Express, Firebase (`spashta-d1f5a`), Microsoft Authenticator TOTP security, and Gemini AI.

## Features Preserved
- **Three Companion Modes**: Friend Mode, Soulmate Mode (18+), and Guide Mode
- **Conversational Intelligence**: Context continuity, consented Companion Memory, mood detection, and anti-repetition guardrails
- **Personal Sanctuary**: Mood tracking & analytics history, Clarity Bricks, My City & House construction, PDF export, and the Spashy mascot
- **Security**: Firebase Authentication + Cloud Firestore security rules + server-side AES-256-GCM encrypted Microsoft Authenticator TOTP login & recovery codes

## Prerequisites
- **Node.js LTS** (v20 LTS or newer recommended) with `npm`
- **Google Chrome** (or modern Chromium browser)
- Your SPASHTA credentials configured locally in `.env` (never committed or bundled)

## Quick Local Setup (New Computer)
See [SETUP_NEW_PC.md](./SETUP_NEW_PC.md) for full step-by-step instructions.

1. Extract the project folder and open it in a terminal or VS Code.
2. Install exact dependencies (`npm ci` or run `setup-windows.bat`).
3. Copy `.env.example` to `.env` and fill in your Gemini key, Firebase Admin service account JSON path (`GOOGLE_APPLICATION_CREDENTIALS`), `TOTP_ENCRYPTION_KEY`, and `SESSION_SECRET`.
4. Start the app (`npm run dev` or run `start-spashta.bat`).
5. Open `http://localhost:3000`.

## Useful Scripts
- `npm run dev` — Start the Express API + Vite React dev server on port `3000`
- `npm run build` — Build production frontend bundle to `dist/`
- `npm start` — Serve production build with `node server.ts`
- `npm run lint` — Run TypeScript type checks (`tsc --noEmit`)
