import React, { useState, useEffect } from 'react';
import {
  Mail,
  User,
  Calendar,
  Shield,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  KeyRound,
  QrCode,
  Copy,
  Download,
  Lock,
  Smartphone,
  ArrowLeft,
  Eye,
  EyeOff,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { SpashtaMascot } from '../components/mascot/SpashtaMascot';

type AuthStep =
  | 'details'
  | 'verify_email'
  | 'totp_enroll'
  | 'recovery_codes'
  | 'recovery_code_login'
  | 'lost_device_recovery'
  | 'legacy_migration';

interface AuthServerStatus {
  ready: boolean;
  legacyMigrationEmailReady?: boolean;
  publicMessage?: string | null;
}

interface PendingSessionHandoff {
  customToken: string;
  profileSeed?: {
    fullName?: string;
    email?: string;
    age?: number;
    isMinor?: boolean;
    guardianEmail?: string;
    guardianConsentGiven?: boolean;
    isEmailVerified?: boolean;
  };
}

interface FieldErrors {
  fullName?: string;
  age?: string;
  guardianEmail?: string;
  guardianConsent?: string;
  email?: string;
  password?: string;
  code?: string;
  recoveryCode?: string;
  form?: string;
}

const SERVICE_UNAVAILABLE_TEXT = 'Sign-in is temporarily unavailable. Please try again later.';

function sanitizeUiError(raw?: string | null, fallback = SERVICE_UNAVAILABLE_TEXT): string {
  if (!raw || !raw.trim()) return fallback;
  const lower = raw.toLowerCase();
  if (
    lower.includes('signblob') ||
    lower.includes('console.cloud.google') ||
    lower.includes('troubleshooter') ||
    lower.includes('serviceaccount') ||
    lower.includes('service_account') ||
    lower.includes('firebase admin') ||
    lower.includes('private key') ||
    lower.includes('private_key') ||
    lower.includes('totp_encryption_key') ||
    lower.includes('applicationdefault') ||
    lower.includes('iam.serviceaccounts') ||
    lower.includes('invalid-custom-token') ||
    lower.includes('custom token')
  ) {
    return SERVICE_UNAVAILABLE_TEXT;
  }
  return raw;
}

export const WelcomePage: React.FC = () => {
  const {
    user,
    navigateTo,
    setAuthFlowLocked,
    signUpWithEmailPassword,
    resendEmailVerificationLink,
    refreshAndCheckEmailVerified,
    signInWithPasswordForRecovery,
    sendRecoveryPasswordReset,
    signInWithGoogleForMigration,
    signInWithMigrationToken,
    completeTotpSession,
  } = useApp();

  // Tabs & Navigation
  const [authTab, setAuthTab] = useState<'login' | 'signup'>('login');
  const [step, setStep] = useState<AuthStep>('details');

  // Server capability readiness
  const [serverStatus, setServerStatus] = useState<AuthServerStatus | null>(null);

  // Form fields
  const [fullName, setFullName] = useState('');
  const [age, setAge] = useState<number | ''>(21);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Minor protection fields
  const isMinor = typeof age === 'number' && age < 18;
  const [guardianEmail, setGuardianEmail] = useState('');
  const [guardianConsentGiven, setGuardianConsentGiven] = useState(false);

  // TOTP & Recovery Inputs
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');

  // Short-lived Enrollment Session State (memory only)
  const [enrollmentId, setEnrollmentId] = useState<string | null>(null);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState<string | null>(null);
  const [manualEntryKey, setManualEntryKey] = useState<string | null>(null);
  const [showManualKey, setShowManualKey] = useState(false);
  const [enrollSecondsLeft, setEnrollSecondsLeft] = useState(0);
  const [activeIdToken, setActiveIdToken] = useState<string | null>(null);
  const [isReenrollFlow, setIsReenrollFlow] = useState(false);
  const [isLegacyMigrationFlow, setIsLegacyMigrationFlow] = useState(false);

  // Recovery Codes Setup Step
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [savedCodesConfirmed, setSavedCodesConfirmed] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [pendingSession, setPendingSession] = useState<PendingSessionHandoff | null>(null);

  // Legacy Migration Sub-state
  const [migrationEmail, setMigrationEmail] = useState('');
  const [migrationOtpCode, setMigrationOtpCode] = useState('');
  const [migrationOtpSent, setMigrationOtpSent] = useState(false);

  // Clean Inline Feedback & Loading
  const [isLoading, setIsLoading] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [successMessage, setSuccessMessage] = useState('');

  useEffect(() => {
    fetch('/api/auth/status')
      .then((res) => res.json())
      .then((data) => setServerStatus(data))
      .catch(() => setServerStatus(null));
  }, []);

  useEffect(() => {
    if (enrollSecondsLeft > 0 && step === 'totp_enroll') {
      const t = setTimeout(() => setEnrollSecondsLeft((s) => s - 1), 1000);
      return () => clearTimeout(t);
    }
  }, [enrollSecondsLeft, step]);

  async function safeParseResponse(res: Response) {
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      if (res.status >= 500) {
        return { error: SERVICE_UNAVAILABLE_TEXT };
      }
      const looksLikeHtml =
        contentType.toLowerCase().includes('text/html') ||
        text.trimStart().startsWith('<');
      return {
        error: looksLikeHtml
          ? 'SPASHTA API server is not running. Start the app with "npm run dev" (or start-spashta.bat) and refresh.'
          : 'Unexpected response. Please try again.',
      };
    }
  }

  const clearFeedback = () => {
    setFieldErrors({});
    setSuccessMessage('');
  };

  const resetToMainAuth = () => {
    setAuthFlowLocked(false);
    setStep('details');
    setTotpCode('');
    setRecoveryCodeInput('');
    setEnrollmentId(null);
    setQrCodeDataUrl(null);
    setManualEntryKey(null);
    setShowManualKey(false);
    setActiveIdToken(null);
    setRecoveryCodes([]);
    setSavedCodesConfirmed(false);
    setPendingSession(null);
    setIsReenrollFlow(false);
    setIsLegacyMigrationFlow(false);
    setMigrationOtpSent(false);
    setMigrationOtpCode('');
    clearFeedback();
  };

  // Start authenticated TOTP enrollment ceremony on backend
  const startTotpEnrollmentCeremony = async (
    idToken: string,
    opts: { reenroll?: boolean; isLegacyMigration?: boolean; emailOverride?: string } = {}
  ) => {
    setIsLoading(true);
    clearFeedback();
    try {
      const res = await fetch('/api/auth/totp/enroll/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          reenroll: Boolean(opts.reenroll),
          isLegacyMigration: Boolean(opts.isLegacyMigration),
          fullName: fullName.trim() || undefined,
          age: typeof age === 'number' ? age : undefined,
          guardianEmail: isMinor ? guardianEmail.trim() : undefined,
          guardianConsentGiven: isMinor ? guardianConsentGiven : false,
        }),
      });

      const data = await safeParseResponse(res);
      setIsLoading(false);

      if (!res.ok) {
        setFieldErrors({
          form:
            res.status === 503 || data.serviceUnavailable
              ? SERVICE_UNAVAILABLE_TEXT
              : sanitizeUiError(data.error, 'Could not start Microsoft Authenticator setup.'),
        });
        return false;
      }

      if (opts.emailOverride) setEmail(opts.emailOverride);
      setActiveIdToken(idToken);
      setEnrollmentId(data.enrollmentId);
      setQrCodeDataUrl(data.qrCodeDataUrl);
      setManualEntryKey(data.manualEntryKey);
      setEnrollSecondsLeft(data.expiresInSeconds || 600);
      setIsReenrollFlow(Boolean(opts.reenroll));
      setIsLegacyMigrationFlow(Boolean(opts.isLegacyMigration));
      setTotpCode('');
      setStep('totp_enroll');
      return true;
    } catch {
      setIsLoading(false);
      setFieldErrors({ form: 'Network error. Check your connection and try again.' });
      return false;
    }
  };

  // DAILY LOGIN: Email + 6-digit Microsoft Authenticator TOTP Code
  const handleTotpLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim().toLowerCase();
    const cleanCode = totpCode.trim().replace(/\s+/g, '');

    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setFieldErrors({ email: 'Enter a valid registered email address.' });
      return;
    }
    if (!/^\d{6}$/.test(cleanCode)) {
      setFieldErrors({ code: 'Enter the 6-digit code from Microsoft Authenticator.' });
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/totp/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, code: cleanCode }),
      });

      const data = await safeParseResponse(res);
      if (!res.ok) {
        setIsLoading(false);
        const safeMsg =
          res.status === 503 || data.serviceUnavailable
            ? SERVICE_UNAVAILABLE_TEXT
            : sanitizeUiError(data.error, 'Invalid email or Authenticator code.');

        if (data.field === 'email' || data.errorCode === 'not_enrolled' || data.errorCode === 'invalid_email') {
          setFieldErrors({ email: safeMsg });
        } else if (
          data.field === 'code' ||
          data.errorCode === 'invalid_code' ||
          data.errorCode === 'expired_code'
        ) {
          setFieldErrors({ code: safeMsg });
        } else {
          setFieldErrors({ form: safeMsg });
        }
        return;
      }

      setSuccessMessage('Verified! Opening your sanctuary...');
      await completeTotpSession(data.customToken);
      setIsLoading(false);
    } catch (err) {
      setIsLoading(false);
      setSuccessMessage('');
      const msg = err instanceof Error ? err.message : '';
      const isNetwork = msg.toLowerCase().includes('fetch') || msg.toLowerCase().includes('network');
      setFieldErrors({
        form: isNetwork
          ? 'Network error. Check your internet connection and try again.'
          : sanitizeUiError(msg, SERVICE_UNAVAILABLE_TEXT),
      });
    }
  };

  // SIGN UP STEP 1: Name, Email, Password, Age & Minor Consent -> Firebase Email Verification Link
  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim().toLowerCase();
    const nextErrors: FieldErrors = {};

    if (!fullName.trim()) {
      nextErrors.fullName = 'Please enter your full name.';
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      nextErrors.email = 'Please enter a valid email address.';
    }
    if (password.length < 8) {
      nextErrors.password = 'Password must be at least 8 characters.';
    }
    if (!age || age < 10 || age > 115) {
      nextErrors.age = 'Please enter a valid age (10–115).';
    }
    if (isMinor) {
      if (!guardianEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guardianEmail.trim())) {
        nextErrors.guardianEmail = 'Enter a valid parent or legal guardian email.';
      } else if (guardianEmail.trim().toLowerCase() === cleanEmail) {
        nextErrors.guardianEmail = 'Guardian email must differ from your own email.';
      }
      if (!guardianConsentGiven) {
        nextErrors.guardianConsent = 'Confirm parent/guardian consent to continue.';
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setIsLoading(true);
    try {
      await signUpWithEmailPassword(cleanEmail, password, fullName.trim());
      setIsLoading(false);
      setSuccessMessage(`Verification link sent to ${cleanEmail}.`);
      setStep('verify_email');
    } catch (err: any) {
      setIsLoading(false);
      const code = String(err?.code || err?.message || '');
      if (code.includes('email-already-in-use')) {
        setFieldErrors({
          email: 'This email already has an account. Try logging in or use Lost Device / Recover Account.',
        });
      } else if (code.includes('weak-password')) {
        setFieldErrors({
          password: 'Use a stronger password (at least 8 characters with letters and numbers).',
        });
      } else if (code.includes('network-request-failed')) {
        setFieldErrors({ form: 'Network error. Check your connection and try again.' });
      } else {
        setFieldErrors({
          form: sanitizeUiError(err instanceof Error ? err.message : null, 'Could not create account right now.'),
        });
      }
    }
  };

  // SIGN UP STEP 2: Check Firebase emailVerified and launch QR enrollment
  const handleConfirmEmailVerified = async () => {
    clearFeedback();
    setIsLoading(true);
    try {
      const status = await refreshAndCheckEmailVerified();
      if (!status.emailVerified || !status.idToken) {
        setIsLoading(false);
        setFieldErrors({
          form: 'Email is not verified yet. Open the link in your inbox, then click continue.',
        });
        return;
      }

      await startTotpEnrollmentCeremony(status.idToken, {
        reenroll: false,
        isLegacyMigration: false,
      });
    } catch (err) {
      setIsLoading(false);
      setFieldErrors({
        form: sanitizeUiError(err instanceof Error ? err.message : null, 'Unable to verify email status.'),
      });
    }
  };

  // STEP 3: Confirm first 6-digit Microsoft Authenticator setup code
  const handleVerifySetupCode = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanCode = totpCode.trim().replace(/\s+/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setFieldErrors({ code: 'Enter the 6-digit code shown in Microsoft Authenticator.' });
      return;
    }
    if (!activeIdToken) {
      setFieldErrors({ form: 'Setup session expired. Please restart setup.' });
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/totp/enroll/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${activeIdToken}`,
        },
        body: JSON.stringify({
          enrollmentId,
          code: cleanCode,
        }),
      });

      const data = await safeParseResponse(res);
      setIsLoading(false);

      if (!res.ok) {
        setFieldErrors({
          code:
            res.status === 503 || data.serviceUnavailable
              ? undefined
              : sanitizeUiError(data.error, 'Incorrect 6-digit setup code. Try the current code.'),
          form: res.status === 503 || data.serviceUnavailable ? SERVICE_UNAVAILABLE_TEXT : undefined,
        });
        return;
      }

      // Clear temporary QR/key material immediately
      setQrCodeDataUrl(null);
      setManualEntryKey(null);
      setTotpCode('');
      setRecoveryCodes(Array.isArray(data.recoveryCodes) ? data.recoveryCodes : []);
      setSavedCodesConfirmed(false);
      setPendingSession({
        customToken: data.customToken,
        profileSeed: {
          fullName: data.profileSeed?.fullName || fullName.trim() || 'Traveler',
          email: data.email || email.trim().toLowerCase(),
          age: data.profileSeed?.age ?? (typeof age === 'number' ? age : 21),
          isMinor: data.profileSeed?.isMinor ?? isMinor,
          guardianEmail: data.profileSeed?.guardianEmail || (isMinor ? guardianEmail.trim() : undefined),
          guardianConsentGiven: data.profileSeed?.guardianConsentGiven ?? guardianConsentGiven,
          isEmailVerified: true,
        },
      });
      setSuccessMessage('Microsoft Authenticator is linked!');
      setStep('recovery_codes');
    } catch {
      setIsLoading(false);
      setFieldErrors({ form: 'Network error while verifying setup code.' });
    }
  };

  // STEP 4: Recovery Codes Saved -> Complete Authenticated Firebase Session
  const handleFinishWithSavedRecoveryCodes = async () => {
    clearFeedback();
    if (!savedCodesConfirmed) {
      setFieldErrors({ form: 'Please confirm that you saved your recovery codes.' });
      return;
    }
    if (!pendingSession?.customToken) {
      setFieldErrors({ form: SERVICE_UNAVAILABLE_TEXT });
      return;
    }

    setIsLoading(true);
    try {
      setSuccessMessage('Entering your sanctuary...');
      await completeTotpSession(pendingSession.customToken, pendingSession.profileSeed);
      setRecoveryCodes([]);
      setPendingSession(null);
      setIsLoading(false);
    } catch (err) {
      setIsLoading(false);
      setSuccessMessage('');
      setFieldErrors({
        form: sanitizeUiError(err instanceof Error ? err.message : null, SERVICE_UNAVAILABLE_TEXT),
      });
    }
  };

  const handleCopyRecoveryCodes = async () => {
    if (recoveryCodes.length === 0) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleDownloadRecoveryCodes = () => {
    const content = [
      'SPASHTA — One-Time Recovery Codes',
      `Account: ${email}`,
      `Generated: ${new Date().toISOString()}`,
      '',
      'Store these codes safely offline. Each code works ONCE:',
      '',
      ...recoveryCodes.map((c, idx) => `${idx + 1}. ${c}`),
    ].join('\n');

    const blob = new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SPASHTA-Recovery-Codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  };

  // RECOVERY PATH A: Single-Use Recovery Code Login
  const handleRecoveryCodeLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setFieldErrors({ email: 'Enter your registered email address.' });
      return;
    }
    if (recoveryCodeInput.trim().length < 8) {
      setFieldErrors({ recoveryCode: 'Enter a valid 12-character recovery code.' });
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/totp/recover-with-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          recoveryCode: recoveryCodeInput.trim(),
        }),
      });

      const data = await safeParseResponse(res);
      if (!res.ok) {
        setIsLoading(false);
        setFieldErrors({
          form:
            res.status === 503 || data.serviceUnavailable
              ? SERVICE_UNAVAILABLE_TEXT
              : sanitizeUiError(data.error, 'Invalid email or recovery code.'),
        });
        return;
      }

      setSuccessMessage('Recovery code verified! Opening your sanctuary...');
      await completeTotpSession(data.customToken);
      setIsLoading(false);
    } catch (err) {
      setIsLoading(false);
      setSuccessMessage('');
      setFieldErrors({
        form: sanitizeUiError(err instanceof Error ? err.message : null, SERVICE_UNAVAILABLE_TEXT),
      });
    }
  };

  // RECOVERY PATH B: Verified Email + Password Lost-Device Re-enrollment
  const handleLostDevicePasswordVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setFieldErrors({ form: 'Enter both your registered email and account password.' });
      return;
    }

    setIsLoading(true);
    try {
      const authResult = await signInWithPasswordForRecovery(cleanEmail, password);
      if (!authResult.emailVerified) {
        setIsLoading(false);
        setFieldErrors({ form: 'Please click the verification link in your inbox first.' });
        setStep('verify_email');
        return;
      }

      await startTotpEnrollmentCeremony(authResult.idToken, {
        reenroll: true,
        isLegacyMigration: false,
        emailOverride: cleanEmail,
      });
    } catch (err: any) {
      setIsLoading(false);
      const isBadCreds =
        err?.message?.includes('invalid-credential') || err?.code === 'auth/invalid-credential';
      setFieldErrors({
        form: isBadCreds
          ? 'Incorrect email or password.'
          : sanitizeUiError(err instanceof Error ? err.message : null, 'Unable to verify ownership.'),
      });
    }
  };

  // LEGACY MIGRATION PATH A: Google Sign-In Verification inside dedicated recovery/migration flow
  const handleLegacyGoogleMigration = async () => {
    clearFeedback();
    setIsLoading(true);
    try {
      const outcome = await signInWithGoogleForMigration();
      const checkRes = await fetch('/api/auth/migration/google-verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${outcome.idToken}`,
        },
      });
      const checkData = await safeParseResponse(checkRes);

      if (!checkRes.ok) {
        setIsLoading(false);
        setAuthFlowLocked(false);
        setFieldErrors({
          form:
            checkRes.status === 503 || checkData.serviceUnavailable
              ? SERVICE_UNAVAILABLE_TEXT
              : sanitizeUiError(checkData.error, 'Account cannot use Google migration.'),
        });
        return;
      }

      setFullName(outcome.displayName || 'Traveler');
      await startTotpEnrollmentCeremony(outcome.idToken, {
        reenroll: false,
        isLegacyMigration: true,
        emailOverride: outcome.email,
      });
    } catch (err) {
      setIsLoading(false);
      setAuthFlowLocked(false);
      setFieldErrors({
        form: sanitizeUiError(err instanceof Error ? err.message : null, 'Google verification was cancelled.'),
      });
    }
  };

  // LEGACY MIGRATION PATH B: Existing Email OTP Users (only if un-migrated)
  const handleSendLegacyMigrationOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    const cleanEmail = migrationEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setFieldErrors({ email: 'Enter your existing registered email address.' });
      return;
    }

    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/migration/otp/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = await safeParseResponse(res);
      setIsLoading(false);
      if (!res.ok) {
        setFieldErrors({
          form:
            res.status === 503 || data.serviceUnavailable
              ? SERVICE_UNAVAILABLE_TEXT
              : sanitizeUiError(data.error, 'Could not start account upgrade.'),
        });
        return;
      }
      setMigrationOtpSent(true);
      setSuccessMessage('One-time migration code sent to your email.');
    } catch {
      setIsLoading(false);
      setFieldErrors({ form: 'Network error. Please try again.' });
    }
  };

  const handleVerifyLegacyMigrationOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    clearFeedback();
    setIsLoading(true);
    try {
      const res = await fetch('/api/auth/migration/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: migrationEmail.trim().toLowerCase(),
          code: migrationOtpCode.trim(),
        }),
      });
      const data = await safeParseResponse(res);
      if (!res.ok) {
        setIsLoading(false);
        setFieldErrors({
          code: sanitizeUiError(data.error, 'Invalid migration code.'),
        });
        return;
      }

      const idToken = await signInWithMigrationToken(data.customToken);
      await startTotpEnrollmentCeremony(idToken, {
        reenroll: false,
        isLegacyMigration: true,
        emailOverride: migrationEmail.trim().toLowerCase(),
      });
    } catch {
      setIsLoading(false);
      setAuthFlowLocked(false);
      setFieldErrors({ form: SERVICE_UNAVAILABLE_TEXT });
    }
  };

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const inputBaseClass =
    'w-full bg-[#FFFDF9] border-2 border-[#FFE39A] rounded-2xl text-[#292B42] placeholder-[#9498B0] text-sm font-medium focus:outline-none focus:border-[#F5C754] focus:ring-2 focus:ring-[#FFE39A]/50 transition';

  const serviceDownNotice =
    serverStatus && serverStatus.ready === false ? SERVICE_UNAVAILABLE_TEXT : null;

  return (
    <div className="min-h-screen w-full bg-gradient-to-br from-[#FFFDF9] via-[#FFF4DF]/45 to-[#EEF4FF] text-[#292B42] flex items-center justify-center px-4 py-6 sm:py-10 relative overflow-x-hidden selection:bg-[#FFE39A] selection:text-[#292B42]">
      {/* Subtle Background Glows */}
      <div className="absolute inset-0 pointer-events-none select-none overflow-hidden z-0">
        <div className="absolute -top-12 -left-12 w-72 h-72 bg-[#FFE39A]/25 rounded-full blur-3xl" />
        <div className="absolute -bottom-16 -right-12 w-80 h-80 bg-[#C9B8F2]/20 rounded-full blur-3xl" />
      </div>

      {/* Centered Authentication Card */}
      <div className="w-full max-w-md bg-white/95 backdrop-blur-xl border border-[#FFE39A] rounded-3xl p-6 sm:p-8 shadow-[0_18px_50px_rgba(41,43,66,0.08)] relative z-10">
        {/* Minimal Mascot & Brand Header */}
        <div className="flex flex-col items-center text-center mb-6">
          <SpashtaMascot mood={successMessage ? 'celebrating' : 'welcoming'} size="md" showSpeechBubble={false} />
          <h1 className="text-2xl sm:text-3xl font-black font-display text-[#292B42] mt-2 tracking-tight">
            Welcome to <span className="text-[#966E0C]">SPASHTA</span>
          </h1>
          <p className="text-[#525672] text-xs sm:text-sm mt-1 font-medium">
            A little clarity. A world of possibilities.
          </p>
        </div>

        {/* Active Session Quick Return */}
        {user && step === 'details' && (
          <div className="mb-5 px-4 py-2.5 rounded-2xl bg-[#FFF6E5] border border-[#FFE39A] flex items-center justify-between gap-3">
            <span className="text-xs font-bold text-[#292B42] truncate">
              Signed in as {user.fullName}
            </span>
            <button
              type="button"
              onClick={() => navigateTo('dashboard')}
              className="px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] text-[#292B42] text-xs font-black shrink-0 cursor-pointer hover:brightness-95 transition"
            >
              Open →
            </button>
          </div>
        )}

        {/* INITIAL VIEW: LOG IN | REGISTER */}
        {step === 'details' && (
          <div className="space-y-5">
            {/* Segmented Tab Switcher */}
            <div className="grid grid-cols-2 bg-[#FFF4DF] p-1 rounded-2xl border border-[#FFE39A] gap-1">
              <button
                type="button"
                onClick={() => {
                  setAuthTab('login');
                  clearFeedback();
                }}
                className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer ${
                  authTab === 'login'
                    ? 'bg-white text-[#292B42] shadow-sm border border-[#FFE39A]/80'
                    : 'text-[#525672] hover:text-[#292B42]'
                }`}
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthTab('signup');
                  clearFeedback();
                }}
                className={`py-2 px-3 rounded-xl text-xs sm:text-sm font-black transition cursor-pointer ${
                  authTab === 'signup'
                    ? 'bg-white text-[#292B42] shadow-sm border border-[#FFE39A]/80'
                    : 'text-[#525672] hover:text-[#292B42]'
                }`}
              >
                Register
              </button>
            </div>

            {/* LOGIN FORM */}
            {authTab === 'login' && (
              <form onSubmit={handleTotpLogin} className="space-y-4" noValidate>
                <div>
                  <label htmlFor="login-email" className="block text-xs font-bold text-[#292B42] mb-1.5">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-[#8C6D1F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      required
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                      }}
                      className={`${inputBaseClass} pl-10 pr-4 py-2.5 ${
                        fieldErrors.email ? 'border-rose-400 focus:border-rose-500' : ''
                      }`}
                    />
                  </div>
                  {fieldErrors.email && (
                    <p className="mt-1.5 text-xs text-rose-600 font-semibold flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{fieldErrors.email}</span>
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="login-totp" className="block text-xs font-bold text-[#292B42] mb-1.5">
                    Microsoft Authenticator Code
                  </label>
                  <div className="relative">
                    <Smartphone className="w-4 h-4 text-[#8C6D1F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="login-totp"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      maxLength={6}
                      placeholder="6-digit code"
                      value={totpCode}
                      onChange={(e) => {
                        setTotpCode(e.target.value.replace(/\D/g, ''));
                        if (fieldErrors.code) setFieldErrors((p) => ({ ...p, code: undefined }));
                      }}
                      className={`${inputBaseClass} pl-10 pr-4 py-2.5 font-mono tracking-[0.25em] text-base font-bold ${
                        fieldErrors.code ? 'border-rose-400 focus:border-rose-500' : ''
                      }`}
                    />
                  </div>
                  {fieldErrors.code && (
                    <p className="mt-1.5 text-xs text-rose-600 font-semibold flex items-center gap-1">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{fieldErrors.code}</span>
                    </p>
                  )}
                </div>

                <div>
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] via-[#FFD770] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md hover:brightness-[0.99] active:scale-[0.99] disabled:opacity-60 transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
                  >
                    {isLoading ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <span>Log In</span>
                        <ArrowRight className="w-4 h-4 stroke-[2.5]" />
                      </>
                    )}
                  </button>

                  {(fieldErrors.form || serviceDownNotice) && (
                    <p className="mt-2.5 text-xs text-rose-700 font-semibold text-center flex items-center justify-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{fieldErrors.form || serviceDownNotice}</span>
                    </p>
                  )}

                  {successMessage && (
                    <p className="mt-2.5 text-xs text-emerald-700 font-semibold text-center flex items-center justify-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{successMessage}</span>
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#FFE39A]/60 text-xs font-semibold text-[#525672]">
                  <button
                    type="button"
                    onClick={() => {
                      clearFeedback();
                      setStep('recovery_code_login');
                    }}
                    className="text-[#8C6D1F] hover:text-[#292B42] hover:underline cursor-pointer"
                  >
                    Use Recovery Code
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearFeedback();
                      setStep('lost_device_recovery');
                    }}
                    className="hover:text-[#292B42] hover:underline cursor-pointer"
                  >
                    Lost Device / Recover Account
                  </button>
                </div>
              </form>
            )}

            {/* REGISTRATION FORM */}
            {authTab === 'signup' && (
              <form onSubmit={handleSignupSubmit} className="space-y-3.5" noValidate>
                <div>
                  <label htmlFor="reg-name" className="block text-xs font-bold text-[#292B42] mb-1">
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-[#8C6D1F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="reg-name"
                      type="text"
                      autoComplete="name"
                      required
                      placeholder="Your name"
                      value={fullName}
                      onChange={(e) => {
                        setFullName(e.target.value);
                        if (fieldErrors.fullName) setFieldErrors((p) => ({ ...p, fullName: undefined }));
                      }}
                      className={`${inputBaseClass} pl-10 pr-4 py-2.5 ${
                        fieldErrors.fullName ? 'border-rose-400' : ''
                      }`}
                    />
                  </div>
                  {fieldErrors.fullName && (
                    <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.fullName}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="reg-email" className="block text-xs font-bold text-[#292B42] mb-1">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-[#8C6D1F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="reg-email"
                      type="email"
                      autoComplete="email"
                      required
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                      }}
                      className={`${inputBaseClass} pl-10 pr-4 py-2.5 ${
                        fieldErrors.email ? 'border-rose-400' : ''
                      }`}
                    />
                  </div>
                  {fieldErrors.email && (
                    <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.email}</p>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2">
                    <label htmlFor="reg-password" className="block text-xs font-bold text-[#292B42] mb-1">
                      Password
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-[#8C6D1F] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="reg-password"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        minLength={8}
                        placeholder="Min 8 characters"
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: undefined }));
                        }}
                        className={`${inputBaseClass} pl-10 pr-10 py-2.5 ${
                          fieldErrors.password ? 'border-rose-400' : ''
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-[#525672] hover:text-[#292B42] cursor-pointer"
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    {fieldErrors.password && (
                      <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.password}</p>
                    )}
                  </div>

                  <div>
                    <label htmlFor="reg-age" className="block text-xs font-bold text-[#292B42] mb-1">
                      Age
                    </label>
                    <div className="relative">
                      <Calendar className="w-4 h-4 text-[#8C6D1F] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="reg-age"
                        type="number"
                        min="10"
                        max="115"
                        required
                        value={age}
                        onChange={(e) => {
                          setAge(e.target.value === '' ? '' : parseInt(e.target.value, 10));
                          if (fieldErrors.age) setFieldErrors((p) => ({ ...p, age: undefined }));
                        }}
                        className={`${inputBaseClass} pl-9 pr-3 py-2.5 ${
                          fieldErrors.age ? 'border-rose-400' : ''
                        }`}
                      />
                    </div>
                    {fieldErrors.age && (
                      <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.age}</p>
                    )}
                  </div>
                </div>

                {isMinor && (
                  <div className="p-3.5 rounded-2xl bg-[#FFF6E5] border border-[#FFE39A] space-y-2.5">
                    <div className="flex items-center gap-1.5 text-[#8C6D1F] font-bold text-xs">
                      <Shield className="w-3.5 h-3.5 text-[#F5C754]" />
                      <span>Guardian Consent Required (Under 18)</span>
                    </div>
                    <div>
                      <input
                        type="email"
                        required
                        placeholder="Parent or guardian email"
                        value={guardianEmail}
                        onChange={(e) => {
                          setGuardianEmail(e.target.value);
                          if (fieldErrors.guardianEmail) {
                            setFieldErrors((p) => ({ ...p, guardianEmail: undefined }));
                          }
                        }}
                        className="w-full px-3.5 py-2 bg-white border border-[#FFE39A] rounded-xl text-xs font-medium text-[#292B42] focus:outline-none focus:border-[#F5C754]"
                      />
                      {fieldErrors.guardianEmail && (
                        <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.guardianEmail}</p>
                      )}
                    </div>
                    <label className="flex items-start gap-2 text-xs text-[#525672] cursor-pointer font-medium">
                      <input
                        type="checkbox"
                        checked={guardianConsentGiven}
                        onChange={(e) => {
                          setGuardianConsentGiven(e.target.checked);
                          if (fieldErrors.guardianConsent) {
                            setFieldErrors((p) => ({ ...p, guardianConsent: undefined }));
                          }
                        }}
                        className="mt-0.5 rounded accent-[#F5C754] w-4 h-4 shrink-0"
                      />
                      <span>I have parent or legal guardian consent to join SPASHTA.</span>
                    </label>
                    {fieldErrors.guardianConsent && (
                      <p className="text-xs text-rose-600 font-semibold">{fieldErrors.guardianConsent}</p>
                    )}
                  </div>
                )}

                <div className="pt-1">
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] via-[#FFD770] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md hover:brightness-[0.99] active:scale-[0.99] disabled:opacity-60 transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
                  >
                    {isLoading ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <span>Create Account</span>
                        <ArrowRight className="w-4 h-4 stroke-[2.5]" />
                      </>
                    )}
                  </button>

                  {(fieldErrors.form || serviceDownNotice) && (
                    <p className="mt-2.5 text-xs text-rose-700 font-semibold text-center flex items-center justify-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span>{fieldErrors.form || serviceDownNotice}</span>
                    </p>
                  )}
                </div>
              </form>
            )}
          </div>
        )}

        {/* STEP 2 (SIGN UP): VERIFY EMAIL OWNERSHIP LINK */}
        {step === 'verify_email' && (
          <div className="space-y-4 text-center">
            <div className="w-12 h-12 bg-[#FFF4DF] border border-[#FFE39A] rounded-2xl mx-auto flex items-center justify-center">
              <Mail className="w-6 h-6 text-[#8C6D1F]" />
            </div>
            <div>
              <h2 className="text-lg font-black font-display text-[#292B42]">Verify Your Email</h2>
              <p className="text-xs text-[#525672] mt-1 leading-relaxed font-medium">
                Click the verification link sent to <strong className="text-[#292B42]">{email}</strong>, then continue to link Microsoft Authenticator.
              </p>
            </div>

            {successMessage && (
              <p className="text-xs text-emerald-700 font-semibold flex items-center justify-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>{successMessage}</span>
              </p>
            )}

            <div>
              <button
                type="button"
                onClick={handleConfirmEmailVerified}
                disabled={isLoading}
                className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
              >
                {isLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : "I've Verified My Email — Continue"}
              </button>
              {fieldErrors.form && (
                <p className="mt-2 text-xs text-rose-600 font-semibold">{fieldErrors.form}</p>
              )}
            </div>

            <div className="flex items-center justify-between text-xs pt-2 border-t border-[#FFE39A]/60 font-semibold text-[#525672]">
              <button type="button" onClick={resetToMainAuth} className="hover:text-[#292B42] hover:underline cursor-pointer">
                Back
              </button>
              <button
                type="button"
                disabled={isLoading}
                onClick={async () => {
                  clearFeedback();
                  try {
                    await resendEmailVerificationLink();
                    setSuccessMessage('Verification link re-sent.');
                  } catch (e: any) {
                    setFieldErrors({
                      form: sanitizeUiError(e?.message, 'Please wait a moment before requesting another link.'),
                    });
                  }
                }}
                className="text-[#8C6D1F] hover:underline cursor-pointer"
              >
                Re-send link
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: SEPARATE MICROSOFT AUTHENTICATOR QR SETUP SCREEN */}
        {step === 'totp_enroll' && (
          <div className="space-y-4">
            <div className="text-center">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FFF4DF] border border-[#FFE39A] text-[11px] font-bold text-[#8C6D1F] mb-1.5">
                <QrCode className="w-3.5 h-3.5" />
                <span>
                  {isLegacyMigrationFlow
                    ? 'Upgrade Account'
                    : isReenrollFlow
                    ? 'Re-link Authenticator'
                    : 'Set Up Authenticator'}
                </span>
                {enrollSecondsLeft > 0 && (
                  <span className="text-[#292B42]">• {formatTimer(enrollSecondsLeft)}</span>
                )}
              </div>
              <h2 className="text-lg font-black font-display text-[#292B42]">Scan with Microsoft Authenticator</h2>
              <p className="text-xs text-[#525672] mt-1 font-medium">
                Tap <strong>+ → Other account</strong> in Microsoft Authenticator and scan below.
              </p>
            </div>

            {qrCodeDataUrl && (
              <div className="flex flex-col items-center">
                <div className="p-3 bg-white border border-[#FFE39A] rounded-2xl shadow-sm">
                  <img
                    src={qrCodeDataUrl}
                    alt="Microsoft Authenticator QR Code"
                    className="w-40 h-40 rounded-lg"
                  />
                </div>
                {manualEntryKey && (
                  <div className="mt-2 text-center">
                    <button
                      type="button"
                      onClick={() => setShowManualKey((s) => !s)}
                      className="text-[11px] font-bold text-[#8C6D1F] hover:underline cursor-pointer"
                    >
                      {showManualKey ? 'Hide setup key' : "Can't scan? Enter setup key manually"}
                    </button>
                    {showManualKey && (
                      <div className="mt-1 px-3 py-1.5 rounded-xl bg-[#FFFDF9] border border-[#FFE39A] font-mono text-[11px] font-bold text-[#292B42] select-all break-all">
                        {manualEntryKey}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleVerifySetupCode} className="space-y-3.5" noValidate>
              <div>
                <label htmlFor="setup-totp" className="block text-xs font-bold text-[#292B42] mb-1.5 text-center">
                  Enter 6-digit code from Authenticator
                </label>
                <input
                  id="setup-totp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  maxLength={6}
                  placeholder="000000"
                  value={totpCode}
                  onChange={(e) => {
                    setTotpCode(e.target.value.replace(/\D/g, ''));
                    if (fieldErrors.code) setFieldErrors((p) => ({ ...p, code: undefined }));
                  }}
                  className={`${inputBaseClass} py-2.5 text-center tracking-[0.4em] font-mono text-lg font-bold ${
                    fieldErrors.code ? 'border-rose-400' : ''
                  }`}
                />
                {fieldErrors.code && (
                  <p className="mt-1.5 text-xs text-rose-600 font-semibold text-center">{fieldErrors.code}</p>
                )}
              </div>

              <div>
                <button
                  type="submit"
                  disabled={isLoading || totpCode.length !== 6}
                  className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md disabled:opacity-50 transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
                >
                  {isLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : 'Verify & Activate'}
                </button>
                {fieldErrors.form && (
                  <p className="mt-2 text-xs text-rose-600 font-semibold text-center">{fieldErrors.form}</p>
                )}
              </div>

              <div className="text-center">
                <button
                  type="button"
                  onClick={async () => {
                    if (activeIdToken) {
                      await fetch('/api/auth/totp/enroll/cancel', {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${activeIdToken}` },
                      }).catch(() => {});
                    }
                    resetToMainAuth();
                  }}
                  className="text-xs text-[#525672] hover:text-[#292B42] hover:underline font-semibold cursor-pointer"
                >
                  Cancel setup
                </button>
              </div>
            </form>
          </div>
        )}

        {/* STEP 4: MANDATORY ONE-TIME RECOVERY CODES */}
        {step === 'recovery_codes' && (
          <div className="space-y-4">
            <div className="text-center">
              <div className="w-11 h-11 bg-[#FFF4DF] border border-[#FFE39A] rounded-2xl mx-auto flex items-center justify-center mb-2">
                <KeyRound className="w-5 h-5 text-[#8C6D1F]" />
              </div>
              <h2 className="text-lg font-black font-display text-[#292B42]">Save Recovery Codes</h2>
              <p className="text-xs text-[#525672] mt-1 font-medium">
                Each code works once if you lose your phone. Keep them offline.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 p-3 rounded-2xl bg-[#FFFDF9] border border-[#FFE39A] font-mono text-xs font-bold text-[#292B42] text-center">
              {recoveryCodes.map((code, i) => (
                <div key={i} className="py-1.5 px-2 rounded-lg bg-[#FFF4DF]/70">
                  {code}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleCopyRecoveryCodes}
                className="py-2 px-3 rounded-xl bg-white hover:bg-[#FFFDF9] border border-[#FFE39A] text-xs font-bold text-[#292B42] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-[#8C6D1F]" />
                <span>{copiedCodes ? 'Copied!' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadRecoveryCodes}
                className="py-2 px-3 rounded-xl bg-white hover:bg-[#FFFDF9] border border-[#FFE39A] text-xs font-bold text-[#292B42] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#8C6D1F]" />
                <span>Download .TXT</span>
              </button>
            </div>

            <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-[#FFF6E5] border border-[#FFE39A] text-xs text-[#292B42] font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={savedCodesConfirmed}
                onChange={(e) => setSavedCodesConfirmed(e.target.checked)}
                className="mt-0.5 rounded accent-[#F5C754] w-4 h-4 shrink-0"
              />
              <span>I have stored these single-use recovery codes safely.</span>
            </label>

            <div>
              <button
                type="button"
                disabled={isLoading || !savedCodesConfirmed}
                onClick={handleFinishWithSavedRecoveryCodes}
                className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md disabled:opacity-50 transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
              >
                {isLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : 'Continue to SPASHTA →'}
              </button>
              {fieldErrors.form && (
                <p className="mt-2 text-xs text-rose-600 font-semibold text-center">{fieldErrors.form}</p>
              )}
              {successMessage && (
                <p className="mt-2 text-xs text-emerald-700 font-semibold text-center">{successMessage}</p>
              )}
            </div>
          </div>
        )}

        {/* RECOVERY CODE LOGIN */}
        {step === 'recovery_code_login' && (
          <form onSubmit={handleRecoveryCodeLogin} className="space-y-4" noValidate>
            <button
              type="button"
              onClick={resetToMainAuth}
              className="text-xs font-bold text-[#8C6D1F] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Log In
            </button>

            <div>
              <h2 className="text-lg font-black font-display text-[#292B42]">Log In with Recovery Code</h2>
              <p className="text-xs text-[#525672] mt-0.5 font-medium">
                Enter your email and one unused recovery code.
              </p>
            </div>

            <div>
              <label htmlFor="rc-email" className="block text-xs font-bold text-[#292B42] mb-1">
                Email Address
              </label>
              <input
                id="rc-email"
                type="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (fieldErrors.email) setFieldErrors((p) => ({ ...p, email: undefined }));
                }}
                placeholder="you@example.com"
                className={`${inputBaseClass} px-4 py-2.5`}
              />
              {fieldErrors.email && <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.email}</p>}
            </div>

            <div>
              <label htmlFor="rc-code" className="block text-xs font-bold text-[#292B42] mb-1">
                Recovery Code
              </label>
              <input
                id="rc-code"
                type="text"
                required
                value={recoveryCodeInput}
                onChange={(e) => {
                  setRecoveryCodeInput(e.target.value.toUpperCase());
                  if (fieldErrors.recoveryCode) setFieldErrors((p) => ({ ...p, recoveryCode: undefined }));
                }}
                placeholder="XXXX-XXXX-XXXX"
                className={`${inputBaseClass} px-4 py-2.5 font-mono text-center tracking-wider font-bold`}
              />
              {fieldErrors.recoveryCode && (
                <p className="mt-1 text-xs text-rose-600 font-semibold">{fieldErrors.recoveryCode}</p>
              )}
            </div>

            <div>
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
              >
                {isLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : 'Verify & Log In'}
              </button>
              {fieldErrors.form && (
                <p className="mt-2 text-xs text-rose-600 font-semibold text-center">{fieldErrors.form}</p>
              )}
              {successMessage && (
                <p className="mt-2 text-xs text-emerald-700 font-semibold text-center">{successMessage}</p>
              )}
            </div>
          </form>
        )}

        {/* LOST DEVICE / ACCOUNT RECOVERY */}
        {step === 'lost_device_recovery' && (
          <form onSubmit={handleLostDevicePasswordVerify} className="space-y-4" noValidate>
            <button
              type="button"
              onClick={resetToMainAuth}
              className="text-xs font-bold text-[#8C6D1F] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Log In
            </button>

            <div>
              <h2 className="text-lg font-black font-display text-[#292B42]">Recover Account</h2>
              <p className="text-xs text-[#525672] mt-0.5 font-medium">
                Verify your account password to link a new Authenticator device.
              </p>
            </div>

            <div>
              <label htmlFor="rec-email" className="block text-xs font-bold text-[#292B42] mb-1">
                Email Address
              </label>
              <input
                id="rec-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={`${inputBaseClass} px-4 py-2.5`}
              />
            </div>

            <div>
              <label htmlFor="rec-password" className="block text-xs font-bold text-[#292B42] mb-1">
                Account Password
              </label>
              <input
                id="rec-password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Your account password"
                className={`${inputBaseClass} px-4 py-2.5`}
              />
            </div>

            <div>
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 px-5 rounded-2xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] text-[#292B42] font-black text-sm shadow-sm hover:shadow-md transition flex items-center justify-center gap-2 cursor-pointer border border-[#F5C754]"
              >
                {isLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : 'Verify & Re-link Device'}
              </button>
              {fieldErrors.form && (
                <p className="mt-2 text-xs text-rose-600 font-semibold text-center">{fieldErrors.form}</p>
              )}
              {successMessage && (
                <p className="mt-2 text-xs text-emerald-700 font-semibold text-center">{successMessage}</p>
              )}
            </div>

            <div className="space-y-2 pt-2 border-t border-[#FFE39A]/60 text-center">
              <button
                type="button"
                disabled={isLoading}
                onClick={async () => {
                  clearFeedback();
                  if (!email.trim().includes('@')) {
                    setFieldErrors({ form: 'Enter your email address first.' });
                    return;
                  }
                  try {
                    await sendRecoveryPasswordReset(email.trim());
                    setSuccessMessage('Password reset email requested if an account exists.');
                  } catch (e: any) {
                    setFieldErrors({
                      form: sanitizeUiError(e?.message, 'Unable to send password reset email.'),
                    });
                  }
                }}
                className="block w-full text-xs font-bold text-[#8C6D1F] hover:underline cursor-pointer"
              >
                Forgot password? Send reset link
              </button>

              <button
                type="button"
                onClick={() => {
                  clearFeedback();
                  setStep('legacy_migration');
                }}
                className="block w-full text-[11px] font-semibold text-[#525672] hover:text-[#292B42] hover:underline cursor-pointer"
              >
                Existing Google or Email OTP account? Complete migration →
              </button>
            </div>
          </form>
        )}

        {/* LEGACY MIGRATION FLOW (For existing un-migrated accounts) */}
        {step === 'legacy_migration' && (
          <div className="space-y-4">
            <button
              type="button"
              onClick={resetToMainAuth}
              className="text-xs font-bold text-[#8C6D1F] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Log In
            </button>

            <div>
              <h2 className="text-lg font-black font-display text-[#292B42]">Upgrade Existing Account</h2>
              <p className="text-xs text-[#525672] mt-0.5 font-medium leading-relaxed">
                Keep your progress, Clarity Bricks, and My City while switching to Microsoft Authenticator.
              </p>
            </div>

            {fieldErrors.form && (
              <p className="text-xs text-rose-600 font-semibold">{fieldErrors.form}</p>
            )}
            {successMessage && (
              <p className="text-xs text-emerald-700 font-semibold">{successMessage}</p>
            )}

            <div className="p-3.5 rounded-2xl bg-[#FFFDF9] border border-[#FFE39A] space-y-2.5">
              <div className="text-xs font-bold text-[#292B42]">Existing Google Sign-In Account</div>
              <button
                type="button"
                disabled={isLoading}
                onClick={handleLegacyGoogleMigration}
                className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-[#FFF9EE] border border-[#FFE39A] text-xs font-bold text-[#292B42] cursor-pointer"
              >
                {isLoading ? <RefreshCw className="w-4 h-4 animate-spin mx-auto" /> : 'Verify Google & Enroll Authenticator'}
              </button>
            </div>

            <div className="p-3.5 rounded-2xl bg-[#FFFDF9] border border-[#FFE39A] space-y-2.5">
              <div className="text-xs font-bold text-[#292B42]">Existing Email OTP Account</div>
              {!migrationOtpSent ? (
                <form onSubmit={handleSendLegacyMigrationOtp} className="space-y-2">
                  <input
                    type="email"
                    required
                    value={migrationEmail}
                    onChange={(e) => setMigrationEmail(e.target.value)}
                    placeholder="Existing email address"
                    className="w-full px-3.5 py-2 bg-white border border-[#FFE39A] rounded-xl text-xs font-medium"
                  />
                  {fieldErrors.email && <p className="text-xs text-rose-600 font-semibold">{fieldErrors.email}</p>}
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full py-2 px-4 rounded-xl bg-[#FFF4DF] hover:bg-[#FFE39A] border border-[#F5C754] text-xs font-bold text-[#292B42] cursor-pointer"
                  >
                    Send One-Time Migration Code
                  </button>
                </form>
              ) : (
                <form onSubmit={handleVerifyLegacyMigrationOtp} className="space-y-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    value={migrationOtpCode}
                    onChange={(e) => setMigrationOtpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="6-digit migration code"
                    className="w-full py-2 text-center font-mono text-base font-bold bg-white border border-[#FFE39A] rounded-xl"
                  />
                  {fieldErrors.code && <p className="text-xs text-rose-600 font-semibold">{fieldErrors.code}</p>}
                  <button
                    type="submit"
                    disabled={isLoading || migrationOtpCode.length !== 6}
                    className="w-full py-2 px-4 rounded-xl bg-gradient-to-r from-[#FFE39A] to-[#F5C754] border border-[#F5C754] text-xs font-black text-[#292B42] cursor-pointer"
                  >
                    Verify &amp; Proceed to Setup
                  </button>
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
