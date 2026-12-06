process.env.TEST_MOCK_DISPATCH = 'true';

import express from 'express';
import {
  apiRouter,
  getSystemInstructionForMode,
  ANTI_REPETITION_DIRECTIVE,
  getGeminiModels,
  buildConversationContents,
} from '../server/api.js';
import {
  normalizeHydratedMessages,
  buildApiHistoryForTurn,
  applyCompletedTurn,
  mergePersistedAndFailedLocalMessages,
  isAccidentalBurstSubmit,
  createUniqueId,
} from '../src/utils/chatHelpers.js';

async function runTests() {
  console.log('--- STARTING SPASHTA EMOTIONALLY INTELLIGENT COMPANION TESTS ---');
  let passed = 0;
  let failed = 0;

  // TEST 0: Anti-Repetition Directive Content Verification
  console.log('\n[TEST 0] Testing Anti-Repetition Prompt Directives...');
  if (
    ANTI_REPETITION_DIRECTIVE.includes('NEVER repeatedly ask "What happened?"') &&
    ANTI_REPETITION_DIRECTIVE.includes('DO NOT force a question at the end of every response') &&
    ANTI_REPETITION_DIRECTIVE.includes('NEVER start responses with canned robotic empathy phrases')
  ) {
    console.log('✅ PASS: Anti-Repetition Core explicitly forbids repetitive questions and canned empathy.');
    passed++;
  } else {
    console.error('❌ FAIL: ANTI_REPETITION_DIRECTIVE missing required anti-repetition rules.');
    failed++;
  }

  // TEST 0B: Contextual Prompt Generation with Memory & Language
  console.log('\n[TEST 0B] Testing Dynamic System Prompt Injection...');
  const prompt = getSystemInstructionForMode('friend', 'Priya', false, ['Studying CSE', 'Loves coffee'], 'English');
  if (
    prompt.includes('User Name: Priya') &&
    prompt.includes('USER REMEMBERED CONTEXT') &&
    prompt.includes('Studying CSE') &&
    prompt.includes('USER PREFERRED LANGUAGE: Respond predominantly in English') &&
    prompt.includes('FRIEND MODE') &&
    !prompt.includes('Tamil') &&
    !prompt.includes('Tanglish')
  ) {
    console.log('✅ PASS: System prompt accurately injects user name and long-term memory facts.');
    passed++;
  } else {
    console.error('❌ FAIL: Dynamic prompt injection incomplete:', prompt);
    failed++;
  }

  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  // Helper for mock requests
  async function makeRequest(path: string, method = 'POST', body: any = {}) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const server = app.listen(0, async () => {
        const port = (server.address() as any).port;
        try {
          const res = await fetch(`http://127.0.0.1:${port}${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: method !== 'GET' ? JSON.stringify(body) : undefined,
          });
          const data = await res.json().catch(() => ({}));
          server.close(() => resolve({ status: res.status, body: data }));
        } catch (err) {
          server.close(() => resolve({ status: 500, body: { error: String(err) } }));
        }
      });
    });
  }

  // TEST 1: Minor Safety Guardrail in Soulmate Mode
  console.log('\n[TEST 1] Testing Minor Safety Guardrail in Soulmate Mode...');
  const resMinorSoulmate = await makeRequest('/api/chat', 'POST', {
    message: 'Hello, can you be my soulmate?',
    mode: 'soulmate',
    isMinor: true,
  });
  if (resMinorSoulmate.status === 403 && resMinorSoulmate.body.isMinorRestricted === true) {
    console.log('✅ PASS: Under-18 users are strictly blocked from Soulmate Mode with 403 Forbidden.');
    passed++;
  } else {
    console.error('❌ FAIL: Expected 403 with isMinorRestricted: true, got:', resMinorSoulmate);
    failed++;
  }

  // TEST 2: Minor Allowed in Friend Mode & Sanitized Error Message
  console.log('\n[TEST 2] Testing Minor Allowed in Friend Mode & Error Sanitization...');
  const resMinorFriend = await makeRequest('/api/chat', 'POST', {
    message: 'How was your day?',
    mode: 'friend',
    isMinor: true,
  });
  const friendBodyStr = JSON.stringify(resMinorFriend.body || {});
  const noRawApiLeak =
    !friendBodyStr.includes('API_KEY_INVALID') &&
    !friendBodyStr.includes('type.googleapis.com') &&
    !friendBodyStr.includes('AIza') &&
    !friendBodyStr.includes('AQ.');
  if (
    (resMinorFriend.status === 200 || resMinorFriend.status === 503 || resMinorFriend.status === 502) &&
    noRawApiLeak &&
    (resMinorFriend.status === 200 ||
      resMinorFriend.body.error === "Spashy couldn't connect right now. Please try again.")
  ) {
    console.log(`✅ PASS: Minor can access Friend Mode cleanly (Status: ${resMinorFriend.status}).`);
    passed++;
  } else {
    console.error('❌ FAIL: Unexpected status or leaked error for Minor in Friend Mode:', resMinorFriend);
    failed++;
  }

  // TEST 3: Minor Allowed in Guide Mode
  console.log('\n[TEST 3] Testing Minor Allowed in Guide Mode...');
  const resMinorGuide = await makeRequest('/api/chat', 'POST', {
    message: 'Can you explain binary search in Python?',
    mode: 'guide',
    isMinor: true,
  });
  if (resMinorGuide.status === 200 || resMinorGuide.status === 503 || resMinorGuide.status === 502) {
    console.log(`✅ PASS: Minor can access Guide Mode (Status: ${resMinorGuide.status}).`);
    passed++;
  } else {
    console.error('❌ FAIL: Unexpected status for Minor in Guide Mode:', resMinorGuide);
    failed++;
  }

  // TEST 4: Missing message validation
  console.log('\n[TEST 4] Testing Missing Message Text Validation...');
  const resMissingMsg = await makeRequest('/api/chat', 'POST', {
    message: '   ',
    mode: 'friend',
  });
  if (resMissingMsg.status === 400 && resMissingMsg.body.error) {
    console.log('✅ PASS: Empty or whitespace message returns 400 Bad Request.');
    passed++;
  } else {
    console.error('❌ FAIL: Expected 400 for empty message, got:', resMissingMsg);
    failed++;
  }

  // TEST 5: Mood Analysis Endpoint with empty records
  console.log('\n[TEST 5] Testing Mood Analysis with Empty Records...');
  const resMoodEmpty = await makeRequest('/api/mood/analyze', 'POST', {
    moodRecords: [],
    userName: 'Karthik',
  });
  if (resMoodEmpty.status === 200 && resMoodEmpty.body.summary.includes('Karthik')) {
    console.log('✅ PASS: Mood analysis returns gentle introductory reflection.');
    passed++;
  } else {
    console.error('❌ FAIL: Unexpected mood analysis response:', resMoodEmpty);
    failed++;
  }

  // TEST 6: Mood Analysis Endpoint with multiple records
  console.log('\n[TEST 6] Testing Mood Analysis with Sample Records...');
  const resMoodSamples = await makeRequest('/api/mood/analyze', 'POST', {
    moodRecords: [
      { mood: 'reflective', intensity: 4, timestamp: new Date().toISOString() },
      { mood: 'joyful', intensity: 5, timestamp: new Date().toISOString() },
    ],
    userName: 'Karthik',
  });
  if (resMoodSamples.status === 200 && resMoodSamples.body.summary.includes('2 reflections')) {
    console.log('✅ PASS: Mood analysis reflects recorded check-in count accurately.');
    passed++;
  } else {
    console.error('❌ FAIL: Unexpected mood analysis sample response:', resMoodSamples);
    failed++;
  }

  // TEST 7: Authenticator Login Input Validation & Legacy Email OTP Removal
  console.log('\n[TEST 7] Testing TOTP Login Input Validation & Legacy OTP Removal...');
  const resTotpInvalid = await makeRequest('/api/auth/totp/login', 'POST', {
    email: 'not-an-email',
    code: '123456',
  });
  const resOldOtpRemoved = await makeRequest('/api/otp/send', 'POST', {
    email: 'privacy.test@example.com',
    mode: 'register',
  });
  if (resTotpInvalid.status === 400 && resOldOtpRemoved.status === 404) {
    console.log('✅ PASS: TOTP login rejects malformed email (400) and legacy /api/otp/send is removed (404).');
    passed++;
  } else {
    console.error('❌ FAIL: Expected 400 + 404, got:', resTotpInvalid.status, resOldOtpRemoved.status);
    failed++;
  }

  // TEST 8: Auth Status Never Exposes Secrets & Fails Closed When Admin Key Is Missing
  console.log('\n[TEST 8] Testing /api/auth/status Zero Secret Leakage...');
  const resAuthStatus = await makeRequest('/api/auth/status', 'GET');
  const statusStr = JSON.stringify(resAuthStatus.body || {});
  const hasLeakedSecret =
    statusStr.includes('BEGIN PRIVATE KEY') ||
    'devCode' in (resAuthStatus.body || {}) ||
    'secret' in (resAuthStatus.body || {});

  if (resAuthStatus.status === 200 && !hasLeakedSecret) {
    console.log('✅ PASS: Auth readiness status protects private keys and exposes zero secrets.');
    passed++;
  } else {
    console.error('❌ FAIL: Unexpected /api/auth/status payload:', resAuthStatus);
    failed++;
  }

  // TEST 9: Chat Health & Bounded Supported Model Selection
  console.log('\n[TEST 9] Testing /api/chat/health & Valid Flash Model Selection...');
  const resChatHealth = await makeRequest('/api/chat/health', 'GET');
  const chatHealthStr = JSON.stringify(resChatHealth.body || {});
  const models = getGeminiModels();
  const hasValidModels =
    models.length >= 2 &&
    models.length <= 6 &&
    models[0].includes('flash') &&
    models.includes('gemma-4-26b-a4b-it') &&
    !models.includes('gemini-2.0-flash') &&
    !models.includes('gemini-4-hydrogen');
  const noHealthKeyLeak = !chatHealthStr.includes('AQ.') && !chatHealthStr.includes('AIza');
  if (
    resChatHealth.status === 200 &&
    typeof resChatHealth.body.geminiConfigured === 'boolean' &&
    hasValidModels &&
    noHealthKeyLeak
  ) {
    console.log(`✅ PASS: /api/chat/health configured=${resChatHealth.body.geminiConfigured} primaryModel=${resChatHealth.body.primaryModel}`);
    passed++;
  } else {
    console.error('❌ FAIL: Unexpected /api/chat/health or model list:', resChatHealth, models);
    failed++;
  }

  // TEST 10: Chat Lifecycle, Reload Recovery, Duplicate Protection, & Clean History
  console.log('\n[TEST 10] Testing Chat Helpers, Reload Normalization, & Idempotency...');
  const reqId = createUniqueId('req');
  const usr1Id = createUniqueId('usr');
  const usr2Id = createUniqueId('usr');
  const hydrated = normalizeHydratedMessages([
    {
      id: usr1Id,
      sender: 'user',
      text: 'I am bored',
      timestamp: '2026-12-03T10:00:00Z',
      formattedTime: '10:00 AM',
      mode: 'friend',
      status: 'generating',
    },
    {
      id: 'bot_1',
      sender: 'spashta',
      text: 'Let us play!',
      timestamp: '2026-12-03T10:00:05Z',
      formattedTime: '10:00 AM',
      mode: 'friend',
      status: 'completed',
    },
    {
      id: usr2Id,
      sender: 'user',
      text: 'lets play a game',
      timestamp: '2026-12-03T10:00:10Z',
      formattedTime: '10:00 AM',
      mode: 'friend',
      status: 'sending',
    },
  ]);

  const botReplyForUsr2 = {
    id: 'bot_2',
    requestId: reqId,
    conversationId: 'conv_1',
    sender: 'spashta' as const,
    text: 'How about 20 Questions or Would You Rather?',
    timestamp: '2026-12-03T10:00:15Z',
    formattedTime: '10:00 AM',
    mode: 'friend' as const,
    status: 'completed' as const,
  };
  const completedOnce = applyCompletedTurn(hydrated, usr2Id, botReplyForUsr2);
  const completedTwice = applyCompletedTurn(completedOnce, usr2Id, botReplyForUsr2);
  const apiHist = buildApiHistoryForTurn(
    [
      ...completedTwice,
      {
        id: 'usr_failed',
        sender: 'user',
        text: 'broken prompt',
        timestamp: '2026-12-03T10:00:20Z',
        formattedTime: '10:00 AM',
        mode: 'friend',
        status: 'failed',
        error: true,
      },
      {
        id: 'usr_next',
        sender: 'user',
        text: '20 Questions!',
        timestamp: '2026-12-03T10:00:25Z',
        formattedTime: '10:00 AM',
        mode: 'friend',
        status: 'sending',
      },
    ],
    'usr_next'
  );
  const merged = mergePersistedAndFailedLocalMessages(
    completedOnce.filter((m) => m.status === 'completed'),
    [
      {
        id: 'usr_retryable',
        conversationId: 'conv_1',
        sender: 'user',
        text: 'retry me',
        timestamp: '2026-12-03T10:00:30Z',
        formattedTime: '10:00 AM',
        mode: 'friend',
        status: 'failed',
        error: true,
      },
      {
        id: 'usr_other_conv',
        conversationId: 'conv_other',
        sender: 'user',
        text: 'wrong conv',
        timestamp: '2026-12-03T10:00:31Z',
        formattedTime: '10:00 AM',
        mode: 'friend',
        status: 'failed',
        error: true,
      },
    ],
    'conv_1'
  );

  const burstBlocked = isAccidentalBurstSubmit({ text: 'hi', at: 1000 }, 'hi', 1100);
  const intentionalRepeatAllowed = !isAccidentalBurstSubmit({ text: 'hi', at: 1000 }, 'hi', 1500);

  if (
    hydrated[0].status === 'failed' &&
    hydrated[2].status === 'failed' &&
    completedTwice.length === completedOnce.length &&
    completedOnce.filter((m) => m.id === usr2Id)[0].status === 'completed' &&
    !apiHist.some((h) => h.parts === 'broken prompt') &&
    apiHist.some((h) => h.parts === 'How about 20 Questions or Would You Rather?') &&
    merged.some((m) => m.id === 'usr_retryable') &&
    !merged.some((m) => m.id === 'usr_other_conv') &&
    burstBlocked &&
    intentionalRepeatAllowed
  ) {
    console.log('✅ PASS: Queue idempotency, reload recovery, duplicate-burst vs intentional-repeat, and clean history passed.');
    passed++;
  } else {
    console.error('❌ FAIL: Chat helper invariants failed:', { hydrated, completedOnce, apiHist, merged });
    failed++;
  }

  // TEST 11: Interactive Games, News Honesty & Gemini Contents Normalization
  console.log('\n[TEST 11] Testing Interactive Game / Live News Directives & Turn Normalization...');
  const normalizedContents = buildConversationContents(
    [
      { role: 'model', parts: 'Welcome banner!' },
      { role: 'user', parts: 'First line' },
      { role: 'user', parts: 'Second user line' },
      { role: 'model', parts: 'Reply!' },
    ],
    'Next question'
  );
  if (
    ANTI_REPETITION_DIRECTIVE.includes('Would You Rather, 20 Questions, Guess the Word, or Truth or Dare') &&
    ANTI_REPETITION_DIRECTIVE.includes('Never invent current news headlines') &&
    normalizedContents.length === 3 &&
    normalizedContents[0].role === 'user' &&
    normalizedContents[0].parts[0].text === 'First line\n\nSecond user line' &&
    normalizedContents[1].role === 'model' &&
    normalizedContents[2].role === 'user'
  ) {
    console.log('✅ PASS: Game/news directives and strictly alternating Gemini contents verified.');
    passed++;
  } else {
    console.error('❌ FAIL: Prompt directives or contents normalization invalid:', normalizedContents);
    failed++;
  }

  console.log(`\n========================================`);
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Test runner fatal error:', err);
  process.exit(1);
});
