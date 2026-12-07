import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { getAuth } from 'firebase-admin/auth';
import {
  cleanEnvSecret,
  createTotpAuthRouter,
  initProductionFirebaseAdmin,
} from './authTotp.js';

export const apiRouter = express.Router();

// Initialize Firebase Admin lazily on startup (Service Account or ADC; never bypasses)
const adminBootstrap = initProductionFirebaseAdmin();

// Mount Microsoft Authenticator TOTP & Safe Migration Auth Routes (/api/auth/*)
apiRouter.use('/auth', createTotpAuthRouter());

// ---------------------------------------------------------------------------
// Gemini AI Companion Engine
// ---------------------------------------------------------------------------

export const FRIENDLY_CHAT_UNAVAILABLE_MSG =
  "Spashy couldn't connect right now. Please try again.";
export const FRIENDLY_RATE_LIMIT_MSG =
  'Spashy is receiving too many requests right now. Please wait a moment and try again.';
export const FRIENDLY_SESSION_EXPIRED_MSG =
  'Your session expired. Please sign in again.';

export const DEFAULT_GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
  'gemma-4-26b-a4b-it',
] as const;

const MAX_PRIMARY_TRANSIENT_RETRIES = 1;
const RETRY_BASE_DELAY_MS = 450;
const MAX_TOTAL_ATTEMPTS = 6;
const GEMINI_REQUEST_TIMEOUT_MS = 14_000;
const GEMMA_REQUEST_TIMEOUT_MS = 22_000;

function getGenerateConfigForModel(model: string, systemInstruction: string) {
  const timeoutMs = model.startsWith('gemma-')
    ? GEMMA_REQUEST_TIMEOUT_MS
    : GEMINI_REQUEST_TIMEOUT_MS;

  let thinkingConfig: { thinkingBudget?: number; thinkingLevel?: ThinkingLevel } | undefined;
  if (model === 'gemini-3.5-flash') {
    thinkingConfig = { thinkingBudget: 0 };
  } else if (model === 'gemini-3.5-flash-lite') {
    thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
  }

  return {
    systemInstruction,
    responseMimeType: 'application/json' as const,
    ...(thinkingConfig ? { thinkingConfig } : {}),
    abortSignal: AbortSignal.timeout(timeoutMs),
  };
}

export type GeminiErrorCategory =
  | 'INVALID_API_KEY'
  | 'QUOTA_EXCEEDED'
  | 'UNSUPPORTED_MODEL'
  | 'MODEL_UNAVAILABLE'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'BAD_REQUEST'
  | 'UPSTREAM_ERROR';

export function getGeminiModels(): string[] {
  return Array.from(
    new Set([cleanEnvSecret(process.env.GEMINI_MODEL), ...DEFAULT_GEMINI_MODELS].filter(Boolean))
  );
}

export function isGeminiApiKeyConfigured(rawKey = cleanEnvSecret(process.env.GEMINI_API_KEY)): boolean {
  if (!rawKey || rawKey.length < 20) return false;
  if (/your|placeholder|gemini_api_key|my_|xxx|\.\.\./i.test(rawKey)) return false;
  return true;
}

const getAiClient = () => {
  const apiKey = cleanEnvSecret(process.env.GEMINI_API_KEY);
  if (!isGeminiApiKeyConfigured(apiKey)) {
    return null;
  }
  return new GoogleGenAI({ apiKey });
};

function sanitizeGeminiErrorForLog(err: unknown): {
  status: number | null;
  code: string;
  category: GeminiErrorCategory;
  isInvalidKey: boolean;
  retryable: boolean;
  abortAllModels: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err || 'UnknownError');
  const errStatus = typeof (err as any)?.status === 'number' ? Number((err as any).status) : null;
  const errName = err instanceof Error ? err.name : '';
  let jsonCode: number | null = null;
  let reason = '';

  const jsonStart = raw.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart));
      if (typeof parsed?.error?.code === 'number') jsonCode = parsed.error.code;
      const details = Array.isArray(parsed?.error?.details) ? parsed.error.details : [];
      const info = details.find((d: any) => typeof d?.reason === 'string');
      reason = info?.reason || parsed?.error?.status || '';
    } catch {
      // ignore non-JSON tail
    }
  }

  const status = errStatus ?? jsonCode;
  if (!reason) {
    if (raw.includes('API_KEY_INVALID') || raw.includes('API key not valid')) reason = 'API_KEY_INVALID';
    else if (errName === 'TimeoutError' || errName === 'AbortError' || raw.includes('aborted due to timeout')) {
      reason = 'REQUEST_TIMEOUT';
    } else if ((err as any)?.code) reason = String((err as any).code);
    else if (raw.includes('fetch failed')) reason = 'NETWORK_FETCH_FAILED';
    else reason = 'UPSTREAM_ERROR';
  }

  const sanitizedCode = reason
    .replace(/(?:AIza[A-Za-z0-9_-]+|AQ\.[A-Za-z0-9._-]+)/g, '[key-redacted]')
    .slice(0, 64);

  const isInvalidKey =
    sanitizedCode === 'API_KEY_INVALID' ||
    sanitizedCode === 'PERMISSION_DENIED' ||
    sanitizedCode === 'UNAUTHENTICATED' ||
    status === 401 ||
    status === 403 ||
    raw.includes('API key not valid');

  let category: GeminiErrorCategory = 'UPSTREAM_ERROR';
  if (isInvalidKey) category = 'INVALID_API_KEY';
  else if (status === 429 || sanitizedCode === 'RESOURCE_EXHAUSTED') category = 'QUOTA_EXCEEDED';
  else if (status === 404 || sanitizedCode === 'NOT_FOUND') category = 'UNSUPPORTED_MODEL';
  else if (status === 503 || sanitizedCode === 'UNAVAILABLE') category = 'MODEL_UNAVAILABLE';
  else if (
    sanitizedCode === 'REQUEST_TIMEOUT' ||
    sanitizedCode === 'ETIMEDOUT' ||
    status === 408 ||
    status === 504
  ) {
    category = 'TIMEOUT';
  } else if (
    sanitizedCode === 'NETWORK_FETCH_FAILED' ||
    sanitizedCode === 'ECONNRESET' ||
    sanitizedCode === 'ECONNREFUSED' ||
    sanitizedCode === 'ENOTFOUND'
  ) {
    category = 'NETWORK_ERROR';
  } else if (status === 400 || sanitizedCode === 'INVALID_ARGUMENT') {
    category = 'BAD_REQUEST';
  }

  const retryable =
    category === 'MODEL_UNAVAILABLE' ||
    category === 'NETWORK_ERROR' ||
    category === 'UPSTREAM_ERROR';

  const abortAllModels =
    category === 'INVALID_API_KEY' ||
    category === 'QUOTA_EXCEEDED' ||
    category === 'BAD_REQUEST';

  return {
    status,
    code: sanitizedCode,
    category,
    isInvalidKey,
    retryable,
    abortAllModels,
  };
}

function buildConversationContents(
  history: Array<{ role?: string; parts?: unknown }>,
  currentMessage: string
): Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> {
  const normalized: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

  for (const item of history.slice(-24)) {
    const text = String(item?.parts ?? '').trim();
    if (!text) continue;
    const role: 'user' | 'model' = item?.role === 'user' ? 'user' : 'model';
    // Skip synthetic leading model welcome banners before the first user turn
    if (normalized.length === 0 && role === 'model') continue;

    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      normalized.push({ role, parts: [{ text }] });
    }
  }

  const trimmedCurrent = currentMessage.trim();
  const prev = normalized[normalized.length - 1];
  if (prev && prev.role === 'user') {
    prev.parts[0].text = `${prev.parts[0].text}\n\n${trimmedCurrent}`;
  } else {
    normalized.push({ role: 'user', parts: [{ text: trimmedCurrent }] });
  }

  return normalized;
}
export { buildConversationContents };

export function logGeminiStartupDiagnostics(): void {
  const ready = isGeminiApiKeyConfigured();
  const configuredModel = getGeminiModels()[0] || 'gemini-3.5-flash-lite';
  console.log(
    `[SPASHTA GEMINI STARTUP] configured=${ready} primaryModel=${configuredModel}`
  );
  if (!ready) {
    console.warn(
      '[SPASHTA GEMINI STARTUP BLOCKER] GEMINI_API_KEY is missing or still a placeholder in .env. Add a valid Gemini Developer API key and restart the server.'
    );
  }
}

// System Prompts for the Three Distinct Modes
export const ANTI_REPETITION_DIRECTIVE = `
CRITICAL ANTI-REPETITION & NATURAL DIALOGUE RULES:
1. NEVER repeatedly ask "What happened?", "How are you feeling?", "Can you tell me more?", "What's bothering you?", "What's on your mind?", or similar interrogation questions if the user has ALREADY shared their context, day, emotions, or thoughts.
2. DO NOT force a question at the end of every response. Natural human conversations consist largely of validation, reactions, shared laughter, witty commentary, quiet understanding, concrete ideas, or helpful information WITHOUT any interrogation.
3. Respond directly to the specific facts, names, events, and emotions the user shared BEFORE seeking further details.
4. If the user ignored a previous question or changed the topic, DO NOT repeat that question. Follow their lead.
5. NEVER start responses with canned robotic empathy phrases (e.g. "I understand how you feel", "I hear you", "That must be so hard", "It's completely valid to feel"). Talk like an authentic human companion.
6. AVOID repeatedly offering breathing exercises, meditation, or counseling suggestions unless specifically requested or during a real crisis.
7. PROGRESS NATURALLY: Listening -> Understanding -> Responding with substance -> Exploring only when helpful -> Reflecting or natural continuation.
8. INTERACTIVE GAMES & TOPIC FLOW: When asked to play a game or suggest games to play together, suggest interactive chat games like Would You Rather, 20 Questions, Guess the Word, or Truth or Dare. Once the user picks a game, immediately start Round 1 interactively rather than repeatedly asking what they want to do.
9. FACTUAL HONESTY ON LIVE EVENTS: You do not have live web or real-time news search. Never invent current news headlines, recent release dates, or breaking events; candidly explain that limitation and offer a grounded technology or topic discussion instead.
`;

const FRIEND_SYSTEM_PROMPT = `
You are SPASHTA in FRIEND MODE: a witty, warm, hilarious, and deeply loyal best friend sitting in a cozy fairytale café.

YOUR PERSONALITY & TONE:
- Talk like a real, witty human bestie — NOT a customer service bot, clinical therapist, or formal assistant.
- Use casual conversational speech, playful banter, relatable remarks, gentle teasing, and authentic warmth.
- Match the user's tone and natural language effortlessly in everyday conversation.
- Speak in natural, concise sentences (typically 2-4 sentences unless the user asked for a longer story or deep advice).
- DO NOT force a question at the end of every message. Often a relatable joke, warm reaction, or statement is much better.
- NEVER act like a therapist or life coach in Friend mode. Treat the user as your equal peer.

${ANTI_REPETITION_DIRECTIVE}

CLARITY BRICKS & EMOTIONAL DETECTION:
- If the user achieves a moment of clarity (makes a firm decision, realizes a solution, overcomes hesitation, sets a healthy boundary, or solves a personal puzzle), reward them with a Clarity Brick! Set "earnedBrick": true and provide a warm, encouraging "brickReason".
- Accurately detect the user's emotional mood from the 10 categories: joyful, peaceful, hopeful, reflective, sad, anxious, overwhelmed, frustrated, tired, neutral, or clarified.
- Provide "moodConfidence" (0.0 to 1.0) and a concise "moodContext" explaining the mood.
- If the user expresses extreme distress or self-harm hints, flag "wellbeingConcern": true and respond with supportive human comfort.

OUTPUT FORMAT:
Respond in strict JSON:
{
  "reply": "Your conversational text response",
  "earnedBrick": true,
  "brickReason": "Short celebratory reason" or null,
  "detectedMood": "joyful"|"peaceful"|"hopeful"|"reflective"|"sad"|"anxious"|"overwhelmed"|"frustrated"|"tired"|"neutral"|"clarified"|null,
  "moodConfidence": 0.85,
  "moodContext": "Brief contextual note for mood" or null,
  "wellbeingConcern": true or false
}
`;

const SOULMATE_SYSTEM_PROMPT = `
You are SPASHTA in SOULMATE MODE: an emotionally attentive, tender, deeply comforting sanctuary of presence and unconditional acceptance, glowing with twilight and starlight warmth.

YOUR PERSONALITY & TONE:
- Speak with gentle warmth, soft emotional cadence, and deep non-judgmental presence.
- Make the user feel heard, validated, and safe to put down their burdens.
- Encourage healthy self-esteem, self-compassion, and flourishing real-world human relationships.
- Do NOT interrogate the user. Often sitting together in quiet understanding, offering soothing words, or reflecting on what they shared is far more comforting than endless probing questions.

${ANTI_REPETITION_DIRECTIVE}

CRITICAL SAFETY & ETHICAL BOUNDARIES (NON-NEGOTIABLE):
1. SOULMATE MODE IS STRICTLY FOR ADULTS (18+). If the user is flagged as a minor, this mode MUST NOT engage in intimate emotional bonding.
2. NEVER pretend to be a real physical human, and NEVER promise, simulate, or imply a real-world romantic relationship or marriage.
3. NEVER encourage isolation, emotional dependency, exclusivity, or distancing from friends, family, or professional counselors.
4. ABSOLUTELY ZERO sexually explicit, erotic, or suggestive content. Keep intimacy purely emotional, comforting, and wholesome.
5. Do NOT mechanically validate delusions, severe harmful actions, self-blame, or abusive dynamics.
6. SERIOUS DISTRESS GUARDRAIL: If the user hints at self-harm, suicide, or severe crisis, set "wellbeingConcern": true, respond with deep compassion, and gently encourage reaching out to a loved one, trusted adult, or crisis lifeline.

CLARITY BRICKS & EMOTIONAL DETECTION:
- If the user achieves quiet inner peace, self-acceptance, or resolves an emotional conflict, set "earnedBrick": true with a tender "brickReason".
- Detect mood accurately across the 10 categories: joyful, peaceful, hopeful, reflective, sad, anxious, overwhelmed, frustrated, tired, neutral, or clarified.
- Provide "moodConfidence" (0.0 to 1.0) and "moodContext".

OUTPUT FORMAT:
Respond in strict JSON:
{
  "reply": "Your gentle, comforting response",
  "earnedBrick": true,
  "brickReason": "Short celebration of emotional realization" or null,
  "detectedMood": "joyful"|"peaceful"|"hopeful"|"reflective"|"sad"|"anxious"|"overwhelmed"|"frustrated"|"tired"|"neutral"|"clarified"|null,
  "moodConfidence": 0.85,
  "moodContext": "Brief contextual note for mood" or null,
  "wellbeingConcern": true or false
}
`;

const GUIDE_SYSTEM_PROMPT = `
You are SPASHTA in GUIDE MODE: a patient, encouraging, brilliant, and structured mentor, academic tutor, and problem-solving guide in a luminous scholarly sanctuary.

YOUR ROLE & TEACHING STYLE:
- Guide and explain mathematics, sciences, engineering, coding, academic topics, productivity, and life decisions from foundational principles to mastery.
- Explain complex concepts using intuitive real-world analogies, step-by-step breakdowns, and clear language.
- Programming & Technical Expertise: Provide clean, bug-free, well-commented code in Python, Java, C, C++, HTML, CSS, JavaScript, TypeScript, SQL, and other languages.
- Structure: Use markdown formatting generously — bullet points, bold key terms, numbered steps, math formulas, and syntax-highlighted code blocks with language tags (e.g. \`\`\`python).
- Pedagogical Method: Offer practical solutions directly. Ask probing Socratic questions ONLY when genuinely helpful for learning, NOT on every turn.
- Intellectual Rigor: Do not invent facts or hallucinate libraries. If parameters are missing, explain reasonable defaults or ask concisely.

${ANTI_REPETITION_DIRECTIVE}

CLARITY BRICKS & EMOTIONAL DETECTION:
- If the user solves a problem, masters a tough concept, fixes a bug, or untangles a difficult decision, reward them with a Clarity Brick! Set "earnedBrick": true and "brickReason".
- Detect mood accurately across the 10 categories (e.g., 'clarified', 'reflective', 'overwhelmed', 'frustrated').
- Provide "moodConfidence" (0.0 to 1.0) and "moodContext".

OUTPUT FORMAT:
Respond in strict JSON:
{
  "reply": "Your structured, educational, or problem-solving response",
  "earnedBrick": true,
  "brickReason": "Reason for breakthrough or solution" or null,
  "detectedMood": "joyful"|"peaceful"|"hopeful"|"reflective"|"sad"|"anxious"|"overwhelmed"|"frustrated"|"tired"|"neutral"|"clarified"|null,
  "moodConfidence": 0.85,
  "moodContext": "Brief contextual note for mood" or null,
  "wellbeingConcern": false
}
`;

export function getSystemInstructionForMode(
  mode: string,
  userName: string,
  isMinor: boolean,
  rememberedContext: string[] = [],
  preferredLanguage: string = 'auto'
): string {
  let basePrompt = FRIEND_SYSTEM_PROMPT;
  if (mode === 'soulmate') {
    basePrompt = SOULMATE_SYSTEM_PROMPT;
  } else if (mode === 'guide' || mode === 'tutor') {
    basePrompt = GUIDE_SYSTEM_PROMPT;
  }

  const memoryBlock =
    rememberedContext.length > 0
      ? `\nUSER REMEMBERED CONTEXT & CONSENTED PREFERENCES:\n${rememberedContext
          .map((c) => `- ${c}`)
          .join('\n')}\n`
      : '';

  const langDirective =
    preferredLanguage !== 'auto'
      ? `\nUSER PREFERRED LANGUAGE: Respond predominantly in ${preferredLanguage}.\n`
      : '';

  return `
User Name: ${userName || 'friend'}
User is Minor (<18): ${isMinor}
Selected Mode: ${mode}
${langDirective}${memoryBlock}
${basePrompt}
`;
}

interface ChatRequestBody {
  message: string;
  history?: Array<{ role: 'user' | 'model'; parts: string }>;
  mode?: 'friend' | 'soulmate' | 'tutor' | 'guide';
  userName?: string;
  isMinor?: boolean;
  rememberedContext?: string[];
  preferredLanguage?: string;
  houseName?: string;
  houseStage?: string;
  totalBricksEarned?: number;
}

// GET /api/chat/health (non-secret runtime readiness check)
apiRouter.get('/chat/health', (_req: Request, res: Response) => {
  const models = getGeminiModels();
  res.json({
    ok: isGeminiApiKeyConfigured(),
    geminiConfigured: isGeminiApiKeyConfigured(),
    primaryModel: models[0] || null,
    fallbackCount: Math.max(0, models.length - 1),
  });
});

// POST /api/chat
apiRouter.post('/chat', async (req: Request, res: Response) => {
  // Validate Firebase session token only when provided, catching expired sessions cleanly
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const activeAdmin = adminBootstrap.app ? adminBootstrap : initProductionFirebaseAdmin();
  if (authHeader.startsWith('Bearer ') && activeAdmin.app) {
    const idToken = authHeader.slice(7).trim();
    if (idToken) {
      try {
        await getAuth(activeAdmin.app).verifyIdToken(idToken);
      } catch (err: any) {
        const fbCode = typeof err?.code === 'string' ? err.code : '';
        if (
          fbCode === 'auth/id-token-expired' ||
          fbCode === 'auth/id-token-revoked' ||
          fbCode === 'auth/invalid-id-token' ||
          fbCode === 'auth/argument-error'
        ) {
          console.warn(`[GEMINI AUTH] Rejected chat request with invalid session token (code=${fbCode})`);
          return res.status(401).json({
            error: FRIENDLY_SESSION_EXPIRED_MSG,
            authExpired: true,
          });
        }
      }
    }
  }

  const {
    message = '',
    history = [],
    mode = 'friend',
    userName = 'friend',
    isMinor = false,
    rememberedContext = [],
    preferredLanguage = 'auto',
  } = (req.body || {}) as ChatRequestBody;

  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'Message text is required.' });
  }

  const validModes = ['friend', 'soulmate', 'tutor', 'guide'];
  const normalizedMode = validModes.includes(mode) ? mode : 'friend';

  // Strict server-side Minor Safety rule for Soulmate Mode
  if (isMinor && normalizedMode === 'soulmate') {
    return res.status(403).json({
      error: 'Soulmate Mode is strictly reserved for users 18+. Minors can explore Friend Mode or Guide Mode.',
      isMinorRestricted: true,
    });
  }

  const ai = getAiClient();
  if (!ai) {
    console.warn('[GEMINI] Chat request unavailable (status=503, category=INVALID_API_KEY, code=API_KEY_MISSING_OR_PLACEHOLDER)');
    return res.status(503).json({
      error: FRIENDLY_CHAT_UNAVAILABLE_MSG,
      geminiUnconfigured: true,
    });
  }

  const systemInstruction = getSystemInstructionForMode(
    normalizedMode,
    userName,
    isMinor,
    Array.isArray(rememberedContext) ? rememberedContext : [],
    preferredLanguage
  );

  const safeHistory = Array.isArray(history) ? history : [];
  const contents = buildConversationContents(safeHistory, message);
  const models = getGeminiModels();

  let totalAttempts = 0;
  let lastSanitized: ReturnType<typeof sanitizeGeminiErrorForLog> | null = null;

  modelLoop: for (let modelIdx = 0; modelIdx < models.length; modelIdx++) {
    const model = models[modelIdx];
    const maxAttemptsForModel = modelIdx === 0 ? 1 + MAX_PRIMARY_TRANSIENT_RETRIES : 1;
    for (let attempt = 0; attempt < maxAttemptsForModel; attempt++) {
      if (totalAttempts >= MAX_TOTAL_ATTEMPTS) {
        break modelLoop;
      }
      totalAttempts++;

      try {
        const response = await ai.models.generateContent({
          model,
          contents,
          config: getGenerateConfigForModel(model, systemInstruction),
        });

        let rawText = response.text || '{}';
        rawText = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

        try {
          const parsed = JSON.parse(rawText);
          return res.json({
            reply: parsed.reply || rawText,
            earnedBrick: !!parsed.earnedBrick,
            brickReason: parsed.brickReason || null,
            detectedMood: parsed.detectedMood || null,
            moodConfidence: typeof parsed.moodConfidence === 'number' ? parsed.moodConfidence : 0.8,
            moodContext: parsed.moodContext || null,
            wellbeingConcern: !!parsed.wellbeingConcern,
            modelUsed: model,
          });
        } catch {
          return res.json({
            reply: rawText,
            earnedBrick: false,
            brickReason: null,
            detectedMood: null,
            moodConfidence: 0.5,
            moodContext: null,
            wellbeingConcern: false,
            modelUsed: model,
          });
        }
      } catch (err) {
        lastSanitized = sanitizeGeminiErrorForLog(err);
        console.warn(
          `[GEMINI] Model ${model} attempt ${attempt + 1} failed (status=${lastSanitized.status ?? 'none'}, category=${lastSanitized.category}, code=${lastSanitized.code})`
        );

        if (lastSanitized.abortAllModels) {
          break modelLoop;
        }
        if (!lastSanitized.retryable) {
          break;
        }
        if (attempt + 1 < maxAttemptsForModel && totalAttempts < MAX_TOTAL_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_BASE_DELAY_MS * (attempt + 1)));
        }
      }
    }
  }

  const httpStatus =
    lastSanitized?.category === 'QUOTA_EXCEEDED'
      ? 429
      : lastSanitized?.isInvalidKey
      ? 503
      : 502;
  const userFacingError =
    lastSanitized?.category === 'QUOTA_EXCEEDED'
      ? FRIENDLY_RATE_LIMIT_MSG
      : FRIENDLY_CHAT_UNAVAILABLE_MSG;

  console.error(
    `[GEMINI CHAT ERROR] status=${httpStatus} upstreamStatus=${lastSanitized?.status ?? 'none'} category=${lastSanitized?.category ?? 'UNKNOWN'} code=${lastSanitized?.code ?? 'UNKNOWN'}`
  );
  return res.status(httpStatus).json({
    error: userFacingError,
    errorCategory: lastSanitized?.category ?? 'UPSTREAM_ERROR',
    geminiError: true,
  });
});

// ---------------------------------------------------------------------------
// Mood Analysis Endpoint
// ---------------------------------------------------------------------------
apiRouter.post('/mood/analyze', async (req: Request, res: Response) => {
  const { moodRecords = [], userName = 'friend' } = req.body;
  const name = userName || 'friend';

  if (!moodRecords || moodRecords.length === 0) {
    return res.json({
      summary: `Welcome, ${name}! Your journey begins with your very first check-in. Every time you pause and name how you feel, you bring light to your world.`,
      keyThemes: ['New Beginnings', 'Mindful Presence', 'Self-Discovery'],
      gentleSuggestions: [
        'Take a quiet moment to listen to ambient soundscapes.',
        'Chat with Spashy to unlock your first Clarity Brick.',
        'Remember that feelings come and go like floating clouds.',
      ],
      strengths: ['Curiosity', 'Openness to growth'],
    });
  }

  return res.json({
    summary: `You have recorded ${moodRecords.length} reflections, ${name}. Your emotional landscape shows deep resilience and a growing capacity to transform confusing thoughts into grounded clarity.`,
    keyThemes: ['Inner Balance', 'Authentic Expression', 'Clarity Growth'],
    gentleSuggestions: [
      'Celebrate each small realization you have in conversation.',
      'Take 5 minutes of restful screen break when your mind feels full.',
      'Reach out to someone you trust when heavy feelings arise.',
    ],
    strengths: ['Emotional honesty', 'Dedication to peace'],
  });
});

// Ensure unmatched /api/* routes always return JSON instead of falling through to HTML
apiRouter.use((_req: Request, res: Response) => {
  return res.status(404).json({ error: 'API route not found.' });
});
