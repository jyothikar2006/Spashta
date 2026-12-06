import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import express from 'express';
import { generate } from 'otplib';
import { initializeApp, cert, deleteApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import {
  createTotpAuthRouter,
  resolveTotpEncryptionKey,
  encryptTotpSecret,
  decryptTotpSecret,
  type AuthBackendPort,
  type AuthUserSummary,
  type AdminCapabilityStatus,
  type TotpCredentialRecord,
  type PendingEnrollmentRecord,
} from '../server/authTotp.js';

// ---------------------------------------------------------------------------
// In-Memory Test Port (Used ONLY inside this test harness to simulate Firebase
// Admin Auth/Firestore after first verifying production router fails closed!)
// ---------------------------------------------------------------------------
class InMemoryFirebaseTestPort implements AuthBackendPort {
  public users = new Map<string, AuthUserSummary>();
  public credentials = new Map<string, TotpCredentialRecord>();
  public pendingEnrollments = new Map<string, PendingEnrollmentRecord>();
  public userWorkspaces = new Map<string, { fullName: string; bricks: number }>();
  public sentMigrationOtps = new Map<string, string>();
  public tokens = new Map<string, DecodedIdToken>();
  public lastCustomTokenClaims: Array<Record<string, unknown> | undefined> = [];

  seedUser(user: AuthUserSummary, token: string, signInProvider = 'password') {
    this.users.set(user.uid, user);
    this.tokens.set(token, {
      uid: user.uid,
      email: user.email,
      email_verified: user.emailVerified,
      aud: 'test-project',
      auth_time: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      iss: 'https://securetoken.google.com/test-project',
      sub: user.uid,
      firebase: {
        identities: {},
        sign_in_provider: signInProvider,
      },
    } as unknown as DecodedIdToken);
  }

  async getCapabilityStatus(): Promise<AdminCapabilityStatus> {
    return {
      firebaseAdminInitialized: true,
      customTokenReady: true,
      totpEncryptionReady: true,
      sessionSecretReady: true,
      secretsDistinct: true,
      legacyMigrationEmailReady: true,
      credentialSource: 'service_account' as const,
      runtimeEnvironment: 'local_node' as const,
      projectId: 'spashta-d1f5a',
      frontendProjectId: 'spashta-d1f5a',
      projectMatch: true,
      blockerMessage: null,
    };
  }

  async verifyIdToken(idToken: string): Promise<DecodedIdToken> {
    const decoded = this.tokens.get(idToken);
    if (!decoded) throw new Error('Invalid test ID token');
    return decoded;
  }

  async getUserByUid(uid: string) {
    return this.users.get(uid) || null;
  }

  async getUserByEmail(email: string) {
    const clean = email.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.email === clean) return u;
    }
    return null;
  }

  async createCustomToken(uid: string, claims?: Record<string, unknown>) {
    this.lastCustomTokenClaims.push(claims);
    const payload = Buffer.from(JSON.stringify({ uid, claims })).toString('base64url');
    return `test-custom-token.${payload}.sig`;
  }

  async setEmailVerified(uid: string) {
    const u = this.users.get(uid);
    if (u) u.emailVerified = true;
  }

  async getCredential(uid: string) {
    return this.credentials.get(uid) || null;
  }

  async saveCredential(record: TotpCredentialRecord) {
    this.credentials.set(record.uid, { ...record, recoveryCodeHashes: [...record.recoveryCodeHashes] });
  }

  async runLoginUpdateTransaction(
    uid: string,
    updater: (current: TotpCredentialRecord | null) => Promise<{
      allow: boolean;
      nextRecord?: TotpCredentialRecord;
      errorStatus?: number;
      errorCode?: string;
      errorField?: 'email' | 'code' | 'form';
      errorMessage?: string;
    }>
  ) {
    const current = this.credentials.get(uid) || null;
    const res = await updater(current ? { ...current } : null);
    if (res.nextRecord) {
      this.credentials.set(uid, res.nextRecord);
    }
    return {
      allow: res.allow,
      errorStatus: res.errorStatus,
      errorCode: res.errorCode,
      errorField: res.errorField,
      errorMessage: res.errorMessage,
    };
  }

  async getPendingEnrollment(uid: string) {
    return this.pendingEnrollments.get(uid) || null;
  }

  async savePendingEnrollment(record: PendingEnrollmentRecord) {
    this.pendingEnrollments.set(record.uid, { ...record });
  }

  async deletePendingEnrollment(uid: string) {
    this.pendingEnrollments.delete(uid);
  }

  async sendMigrationOtpEmail(toEmail: string, code: string) {
    this.sentMigrationOtps.set(toEmail, code);
    return { success: true };
  }
}

async function httpJson(
  app: express.Express,
  path: string,
  method: 'GET' | 'POST',
  body?: Record<string, unknown>,
  bearerToken?: string
): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    const server = app.listen(0, async () => {
      const port = (server.address() as any).port;
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers,
          body: method !== 'GET' ? JSON.stringify(body || {}) : undefined,
        });
        const json = await res.json().catch(() => ({}));
        server.close(() => resolve({ status: res.status, body: json }));
      } catch (err) {
        server.close(() => resolve({ status: 500, body: { error: String(err) } }));
      }
    });
  });
}

async function runTotpSuite() {
  console.log('\n=== SPASHTA MICROSOFT AUTHENTICATOR TOTP INTEGRATION TESTS ===\n');
  let passed = 0;
  let failed = 0;

  // Capture logs to assert zero secrets or codes ever appear in logs
  const capturedLogs: string[] = [];
  const origLog = console.log;
  const origWarn = console.warn;
  console.log = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
    origLog(...args);
  };
  console.warn = (...args: any[]) => {
    capturedLogs.push(args.map(String).join(' '));
    origWarn(...args);
  };

  let simulatedNowMs = 1_800_000_000_000; // Deterministic base epoch (divisible by 30s)
  const testEncKeyHex = crypto.randomBytes(32).toString('hex');
  const testSessionSecret = crypto.randomBytes(32).toString('hex');

  const testPort = new InMemoryFirebaseTestPort();
  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createTotpAuthRouter({
      port: testPort,
      getEncryptionKey: () => resolveTotpEncryptionKey(testEncKeyHex, testSessionSecret),
      now: () => simulatedNowMs,
    })
  );

  // Unconfigured / IAM-blocked router simulation (deterministically tests fail-closed + zero IAM leakage even when local .env is configured)
  const blockedPort = new InMemoryFirebaseTestPort();
  blockedPort.getCapabilityStatus = async () => ({
    firebaseAdminInitialized: true,
    customTokenReady: false,
    totpEncryptionReady: false,
    sessionSecretReady: false,
    secretsDistinct: false,
    legacyMigrationEmailReady: false,
    credentialSource: 'application_default' as const,
    runtimeEnvironment: 'google_cloud' as const,
    projectId: 'spashta-d1f5a',
    frontendProjectId: 'spashta-d1f5a',
    projectMatch: true,
    blockerMessage:
      "Permission 'iam.serviceAccounts.signBlob' denied on resource; https://console.cloud.google.com/iam-admin/troubleshooter/summary",
  });
  const prodApp = express();
  prodApp.use(express.json());
  prodApp.use(
    '/api/auth',
    createTotpAuthRouter({
      port: blockedPort,
      getEncryptionKey: () => resolveTotpEncryptionKey('', ''),
    })
  );

  const seenSecrets: string[] = [];
  const seenCodes: string[] = [];

  try {
    // 1. Key separation & fail-closed production check
    const sameKeyCheck = resolveTotpEncryptionKey(testSessionSecret, testSessionSecret);
    assert.strictEqual(sameKeyCheck.ready, false, 'Encryption key equal to SESSION_SECRET must fail');
    const prodStatusRes = await httpJson(prodApp, '/api/auth/status', 'GET');
    const prodStatusStr = JSON.stringify(prodStatusRes.body || {});
    assert.strictEqual(prodStatusRes.body.ready, false);
    assert.strictEqual(
      prodStatusRes.body.publicMessage,
      'Sign-in is temporarily unavailable. Please try again later.'
    );
    assert.ok(
      !prodStatusStr.includes('signBlob') &&
        !prodStatusStr.includes('console.cloud.google.com') &&
        !prodStatusStr.includes('troubleshooter') &&
        !prodStatusStr.includes('PRIVATE KEY'),
      'Public /api/auth/status must NEVER expose IAM permissions, troubleshooter URLs, or private key details'
    );
    const prodLoginRes = await httpJson(prodApp, '/api/auth/totp/login', 'POST', {
      email: 'alice@example.com',
      code: '123456',
    });
    assert.strictEqual(prodLoginRes.status, 503, 'Production router without valid service account must fail closed with 503');
    assert.strictEqual(
      prodLoginRes.body.error,
      'Sign-in is temporarily unavailable. Please try again later.'
    );

    const welcomeUiSource = fs.readFileSync('src/pages/WelcomePage.tsx', 'utf8');
    assert.ok(
      !welcomeUiSource.includes('BACKEND FIREBASE ADMIN CONFIGURATION REQUIRED') &&
        !welcomeUiSource.includes('TOTP_ENCRYPTION_KEY') &&
        !welcomeUiSource.includes('Add valid FIREBASE_CLIENT_EMAIL'),
      'WelcomePage UI must never render backend admin configuration banners or env var instructions'
    );
    console.log('✅ PASS [1]: Key separation enforced, missing credentials fail closed (503), and UI/API leak zero IAM/URL details.');
    passed++;

    // 2. Unverified account blocked from TOTP enrollment
    testPort.seedUser(
      { uid: 'uid_unverified', email: 'unverified@example.com', emailVerified: false, providerIds: ['password'] },
      'tok_unverified'
    );
    const unverifiedEnroll = await httpJson(
      app,
      '/api/auth/totp/enroll/start',
      'POST',
      {},
      'tok_unverified'
    );
    assert.strictEqual(unverifiedEnroll.status, 403);
    console.log('✅ PASS [2]: Unverified email account strictly blocked from starting TOTP enrollment (403).');
    passed++;

    // 3. New verified user enrollment + QR code + otpauth://totp/ URI + AES-256-GCM at-rest
    testPort.seedUser(
      { uid: 'uid_alice', email: 'alice@example.com', emailVerified: true, displayName: 'Alice', providerIds: ['password'] },
      'tok_alice'
    );
    const enrollStart = await httpJson(
      app,
      '/api/auth/totp/enroll/start',
      'POST',
      { fullName: 'Alice', age: 23 },
      'tok_alice'
    );
    assert.strictEqual(enrollStart.status, 200);
    assert.ok(enrollStart.body.otpauthUri.startsWith('otpauth://totp/'));
    assert.ok(enrollStart.body.otpauthUri.includes('issuer=SPASHTA'));
    assert.ok(enrollStart.body.qrCodeDataUrl.startsWith('data:image/png;base64,'));
    const aliceSecret: string = enrollStart.body.manualEntryKey;
    seenSecrets.push(aliceSecret);

    // Check AES-256-GCM stored secret & AAD cross-uid tamper resistance
    const pendingAlice = await testPort.getPendingEnrollment('uid_alice');
    assert.ok(pendingAlice);
    assert.ok(!pendingAlice.encryptedSecret.includes(aliceSecret), 'Stored secret must not contain plaintext');
    const keyBytes = resolveTotpEncryptionKey(testEncKeyHex, testSessionSecret).keyBytes!;
    assert.strictEqual(decryptTotpSecret('uid_alice', pendingAlice.encryptedSecret, keyBytes), aliceSecret);
    assert.throws(() => decryptTotpSecret('uid_bob', pendingAlice.encryptedSecret, keyBytes), 'Cross-UID decryption must fail');
    console.log('✅ PASS [3]: QR & otpauth URI issued only to verified user; secret encrypted at rest with UID-bound AES-256-GCM.');
    passed++;

    // 4. Verify 6-digit Microsoft Authenticator setup code -> activates TOTP & returns 8 recovery codes
    const aliceEnrollCode = await generate({ secret: aliceSecret, epoch: Math.floor(simulatedNowMs / 1000) });
    seenCodes.push(aliceEnrollCode);
    const enrollVerify = await httpJson(
      app,
      '/api/auth/totp/enroll/verify',
      'POST',
      { enrollmentId: enrollStart.body.enrollmentId, code: aliceEnrollCode },
      'tok_alice'
    );
    assert.strictEqual(enrollVerify.status, 200);
    assert.strictEqual(enrollVerify.body.recoveryCodes.length, 8);
    assert.ok(enrollVerify.body.customToken.startsWith('test-custom-token.'));
    const aliceRecoveryCodes: string[] = enrollVerify.body.recoveryCodes;
    console.log('✅ PASS [4]: Setup 6-digit code activated Authenticator and generated 8 one-time recovery codes.');
    passed++;

    // 5. Replay protection: trying to log in with the SAME code from the enrollment time step MUST fail!
    const replaySameStep = await httpJson(app, '/api/auth/totp/login', 'POST', {
      email: 'alice@example.com',
      code: aliceEnrollCode,
    });
    assert.strictEqual(replaySameStep.status, 401);
    assert.strictEqual(replaySameStep.body.errorCode, 'expired_code');
    console.log('✅ PASS [5]: Replaying previously accepted 6-digit code in same time step is rejected as expired_code.');
    passed++;

    // 6. Advance time by 30 seconds -> fresh 6-digit code logs Alice in with customToken!
    simulatedNowMs += 30_000;
    const aliceFreshCode = await generate({ secret: aliceSecret, epoch: Math.floor(simulatedNowMs / 1000) });
    seenCodes.push(aliceFreshCode);
    const loginSuccess = await httpJson(app, '/api/auth/totp/login', 'POST', {
      email: 'alice@example.com',
      code: aliceFreshCode,
    });
    assert.strictEqual(loginSuccess.status, 200);
    assert.strictEqual(loginSuccess.body.uid, 'uid_alice');
    assert.ok(!('secret' in loginSuccess.body) && !('manualEntryKey' in loginSuccess.body));
    console.log('✅ PASS [6]: Existing user login with fresh 6-digit code succeeds without exposing secret.');
    passed++;

    // 7. Expired code rejection (> 60s old, outside epochTolerance: 30s)
    const oldExpiredCode = await generate({
      secret: aliceSecret,
      epoch: Math.floor((simulatedNowMs - 120_000) / 1000),
    });
    seenCodes.push(oldExpiredCode);
    const expiredRes = await httpJson(app, '/api/auth/totp/login', 'POST', {
      email: 'alice@example.com',
      code: oldExpiredCode,
    });
    assert.strictEqual(expiredRes.status, 401);
    assert.strictEqual(expiredRes.body.errorCode, 'expired_code');
    assert.strictEqual(expiredRes.body.field, 'code');

    const notEnrolledRes = await httpJson(app, '/api/auth/totp/login', 'POST', {
      email: 'nobody@example.com',
      code: '123456',
    });
    assert.strictEqual(notEnrolledRes.body.errorCode, 'not_enrolled');
    assert.strictEqual(notEnrolledRes.body.field, 'email');
    console.log('✅ PASS [7]: Expired TOTP code (expired_code) & un-enrolled email (not_enrolled) strictly classified.');
    passed++;

    // 8. Two separate accounts with independent TOTP secrets (Alice vs Bob)
    testPort.seedUser(
      { uid: 'uid_bob', email: 'bob@example.com', emailVerified: true, displayName: 'Bob', providerIds: ['password'] },
      'tok_bob'
    );
    const bobStart = await httpJson(app, '/api/auth/totp/enroll/start', 'POST', {}, 'tok_bob');
    const bobSecret: string = bobStart.body.manualEntryKey;
    seenSecrets.push(bobSecret);
    assert.notStrictEqual(aliceSecret, bobSecret, 'Each account must have an independent TOTP secret');
    const bobEnrollCode = await generate({ secret: bobSecret, epoch: Math.floor(simulatedNowMs / 1000) });
    seenCodes.push(bobEnrollCode);
    const bobVerify = await httpJson(
      app,
      '/api/auth/totp/enroll/verify',
      'POST',
      { enrollmentId: bobStart.body.enrollmentId, code: bobEnrollCode },
      'tok_bob'
    );
    assert.strictEqual(bobVerify.status, 200);

    simulatedNowMs += 30_000;
    const aliceCodeForBob = await generate({ secret: aliceSecret, epoch: Math.floor(simulatedNowMs / 1000) });
    seenCodes.push(aliceCodeForBob);
    const crossAccountAttempt = await httpJson(app, '/api/auth/totp/login', 'POST', {
      email: 'bob@example.com',
      code: aliceCodeForBob,
    });
    assert.strictEqual(crossAccountAttempt.status, 401);
    assert.strictEqual(crossAccountAttempt.body.errorCode, 'invalid_code');
    console.log('✅ PASS [8]: Independent secrets per user; Alice code rejected on Bob account.');
    passed++;

    // 9. Incorrect code rejection & temporary lockout after 5 failures (on Bob)
    for (let i = 0; i < 4; i++) {
      const bad = await httpJson(app, '/api/auth/totp/login', 'POST', {
        email: 'bob@example.com',
        code: '000000',
      });
      assert.ok(bad.status === 401 || bad.status === 429);
    }
    const fifthBad = await httpJson(app, '/api/auth/totp/login', 'POST', {
      email: 'bob@example.com',
      code: '000000',
    });
    assert.strictEqual(fifthBad.status, 429, 'Account must lock temporarily after 5 consecutive failures');
    assert.strictEqual(fifthBad.body.errorCode, 'too_many_attempts');
    console.log('✅ PASS [9]: Rate limit & temporary account lockout triggered after 5 failed attempts.');
    passed++;

    // 10. One-time recovery code login + atomic single-use consumption (on Alice)
    const rc0 = aliceRecoveryCodes[0];
    const rcLogin = await httpJson(app, '/api/auth/totp/recover-with-code', 'POST', {
      email: 'alice@example.com',
      recoveryCode: rc0,
    });
    assert.strictEqual(rcLogin.status, 200);
    assert.strictEqual(rcLogin.body.recoveryCodesRemaining, 7);

    const rcReplay = await httpJson(app, '/api/auth/totp/recover-with-code', 'POST', {
      email: 'alice@example.com',
      recoveryCode: rc0,
    });
    assert.strictEqual(rcReplay.status, 401, 'Used recovery code cannot be reused');
    console.log('✅ PASS [10]: Single-use recovery code works once and blocks replay.');
    passed++;

    // 11. Legacy Google & Email OTP user safe migration preserving original UID!
    testPort.seedUser(
      {
        uid: 'legacy_google_uid_999',
        email: 'oldgoogle@example.com',
        emailVerified: true,
        displayName: 'Legacy Traveler',
        providerIds: ['google.com'],
      },
      'tok_legacy_google',
      'google.com'
    );
    testPort.userWorkspaces.set('legacy_google_uid_999', { fullName: 'Legacy Traveler', bricks: 42 });

    const migGoogleCheck = await httpJson(
      app,
      '/api/auth/migration/google-verify',
      'POST',
      {},
      'tok_legacy_google'
    );
    assert.strictEqual(migGoogleCheck.status, 200);
    assert.strictEqual(migGoogleCheck.body.uid, 'legacy_google_uid_999');

    const migStart = await httpJson(
      app,
      '/api/auth/totp/enroll/start',
      'POST',
      { isLegacyMigration: true },
      'tok_legacy_google'
    );
    assert.strictEqual(migStart.status, 200);
    const migSecret: string = migStart.body.manualEntryKey;
    seenSecrets.push(migSecret);
    const migCode = await generate({ secret: migSecret, epoch: Math.floor(simulatedNowMs / 1000) });
    seenCodes.push(migCode);

    const migVerify = await httpJson(
      app,
      '/api/auth/totp/enroll/verify',
      'POST',
      { enrollmentId: migStart.body.enrollmentId, code: migCode },
      'tok_legacy_google'
    );
    assert.strictEqual(migVerify.status, 200);
    assert.strictEqual(migVerify.body.uid, 'legacy_google_uid_999', 'UID must be preserved on migration');
    assert.strictEqual(migVerify.body.migratedFromLegacy, true);
    assert.strictEqual(testPort.userWorkspaces.get('legacy_google_uid_999')?.bricks, 42);

    // Once migrated, legacy Google migration endpoint MUST block re-use!
    const postMigGoogleAttempt = await httpJson(
      app,
      '/api/auth/migration/google-verify',
      'POST',
      {},
      'tok_legacy_google'
    );
    assert.strictEqual(postMigGoogleAttempt.status, 403);
    console.log('✅ PASS [11]: Legacy Google user upgraded preserving UID & data, and legacy login locked after migration.');
    passed++;

    // Legacy Email OTP migration path test
    testPort.seedUser(
      {
        uid: 'legacy_otp_uid_777',
        email: 'oldotp@example.com',
        emailVerified: true,
        providerIds: ['custom'],
      },
      'tok_legacy_otp'
    );
    const migOtpSend = await httpJson(app, '/api/auth/migration/otp/send', 'POST', {
      email: 'oldotp@example.com',
    });
    assert.strictEqual(migOtpSend.status, 200);
    const sentOtp = testPort.sentMigrationOtps.get('oldotp@example.com');
    assert.ok(sentOtp && /^\d{6}$/.test(sentOtp));
    const migOtpVerify = await httpJson(app, '/api/auth/migration/otp/verify', 'POST', {
      email: 'oldotp@example.com',
      code: sentOtp,
    });
    assert.strictEqual(migOtpVerify.status, 200);
    assert.strictEqual(migOtpVerify.body.uid, 'legacy_otp_uid_777');
    console.log('✅ PASS [12]: Legacy Email OTP user migration verified and bound to original UID.');
    passed++;

    // 13. Verify Firestore rules enforce owner-only access & block auth_totp_credentials client access
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.ok(rules.includes('allow read, write: if false;'), 'Global default deny must exist in firestore.rules');
    assert.ok(rules.includes('isEmailVerified() && request.auth.uid == userId'), 'Owner-only verified gate required');
    assert.ok(!rules.includes('auth_totp_credentials'), 'Server-only TOTP collection must never be exposed to client rules');
    console.log('✅ PASS [13]: Firestore rules preserve strict cross-user isolation & deny client access to TOTP secrets.');
    passed++;

    // 14. Verify ZERO TOTP secrets, accepted codes, or reserved claims leaked/emitted
    const forbiddenCustomClaims = new Set([
      'email_verified',
      'sub',
      'aud',
      'iss',
      'exp',
      'iat',
      'nbf',
      'jti',
      'auth_time',
      'firebase',
      'user_id',
    ]);
    assert.ok(testPort.lastCustomTokenClaims.length > 0, 'Expected custom tokens to be issued during tests');
    for (const claimObj of testPort.lastCustomTokenClaims) {
      if (!claimObj) continue;
      for (const k of Object.keys(claimObj)) {
        assert.ok(
          !forbiddenCustomClaims.has(k),
          `Reserved Firebase/OIDC claim '${k}' must never be passed into createCustomToken developer claims`
        );
      }
    }

    const joinedLogs = capturedLogs.join('\n');
    for (const s of seenSecrets) {
      assert.ok(!joinedLogs.includes(s), 'TOTP secret leaked into application logs!');
    }
    for (const c of seenCodes) {
      assert.ok(!joinedLogs.includes(c), 'TOTP 6-digit code leaked into application logs!');
    }
    assert.ok(!joinedLogs.includes(testEncKeyHex), 'Encryption key leaked into logs!');

    // Verify firebase-admin local RSA custom token generation format using an isolated ephemeral test keypair
    const { privateKey: testRsaPrivateKey, publicKey: testRsaPublicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });
    const ephemeralApp = initializeApp(
      {
        credential: cert({
          projectId: 'spashta-d1f5a',
          clientEmail: 'ephemeral-test@spashta-d1f5a.iam.gserviceaccount.com',
          privateKey: testRsaPrivateKey,
        }),
        projectId: 'spashta-d1f5a',
      },
      'spashta-local-rsa-custom-token-test'
    );
    try {
      const signedJwt = await getAuth(ephemeralApp).createCustomToken('uid_alice', {
        auth_method: 'totp',
      });
      const jwtParts = signedJwt.split('.');
      assert.strictEqual(jwtParts.length, 3, 'Firebase custom token must be a 3-part JWT');
      const header = JSON.parse(Buffer.from(jwtParts[0], 'base64url').toString('utf8'));
      const payload = JSON.parse(Buffer.from(jwtParts[1], 'base64url').toString('utf8'));
      assert.strictEqual(header.alg, 'RS256');
      assert.strictEqual(payload.uid, 'uid_alice');
      assert.strictEqual(payload.claims?.auth_method, 'totp');
      assert.strictEqual(payload.claims?.email_verified, undefined);
      const verifier = crypto.createVerify('RSA-SHA256');
      verifier.update(`${jwtParts[0]}.${jwtParts[1]}`);
      assert.strictEqual(verifier.verify(testRsaPublicKey, Buffer.from(jwtParts[2], 'base64url')), true);
      assert.ok(!joinedLogs.includes(signedJwt), 'Custom token must never appear in logs');
    } finally {
      await deleteApp(ephemeralApp).catch(() => {});
    }

    console.log('✅ PASS [14]: Zero TOTP secrets/codes in logs, zero reserved claims, and RS256 local custom-token signing verified.');
    passed++;
  } catch (err) {
    console.error('❌ FAIL:', err);
    failed++;
  } finally {
    console.log = origLog;
    console.warn = origWarn;
  }

  console.log(`\n========================================`);
  console.log(`TOTP AUTH TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log(`========================================`);

  if (failed > 0) process.exit(1);
}

runTotpSuite().catch((err) => {
  console.error('Fatal error running TOTP test suite:', err);
  process.exit(1);
});
