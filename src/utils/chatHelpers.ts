import type { ChatMessage, CompanionMode } from '../types';

/**
 * Generates collision-resistant unique identifiers even under rapid bursts or retries.
 */
export function createUniqueId(prefix: string): string {
  const randomPart =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${randomPart}`;
}

/**
 * Normalizes hydrated messages after a page refresh so any interrupted in-flight request
 * surfaces honestly as failed/retryable rather than staying stuck in a spinner state.
 */
export function normalizeHydratedMessages(rawMessages: unknown[]): ChatMessage[] {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages
    .filter((m): m is ChatMessage => Boolean(m && typeof m === 'object' && typeof (m as any).id === 'string'))
    .map((m) => {
      if (m.sender === 'user' && (m.status === 'sending' || m.status === 'sent' || m.status === 'generating')) {
        return {
          ...m,
          status: 'failed' as const,
          error: true,
          errorMessage: m.errorMessage || 'Interrupted before a reply finished. Tap Retry to send again.',
        };
      }
      if (m.sender === 'user' && m.error && !m.status) {
        return { ...m, status: 'failed' as const };
      }
      if (!m.status && !m.error) {
        return { ...m, status: 'completed' as const };
      }
      return m;
    });
}

/**
 * Builds clean conversation history up to (but excluding) the target user message
 * and excluding failed, in-flight, or synthetic error items.
 */
export function buildApiHistoryForTurn(
  messages: ChatMessage[],
  targetUserMsgId: string,
  maxItems = 24
): Array<{ role: 'user' | 'model'; parts: string }> {
  const targetIdx = messages.findIndex((m) => m.id === targetUserMsgId);
  const preceding = targetIdx >= 0 ? messages.slice(0, targetIdx) : messages;

  return preceding
    .filter((m) => {
      if (!m || typeof m.text !== 'string' || !m.text.trim()) return false;
      if (m.error) return false;
      if (m.status && m.status !== 'completed') return false;
      return true;
    })
    .slice(-maxItems)
    .map((m) => ({
      role: m.sender === 'user' ? ('user' as const) : ('model' as const),
      parts: m.text.trim(),
    }));
}

/**
 * Updates a specific user message's status and inserts the companion reply right after it
 * without creating duplicates if the same requestId already settled.
 */
export function applyCompletedTurn(
  messages: ChatMessage[],
  userMsgId: string,
  botMsg: ChatMessage
): ChatMessage[] {
  if (botMsg.requestId && messages.some((m) => m.requestId === botMsg.requestId && m.sender === 'spashta')) {
    return messages;
  }

  const next: ChatMessage[] = [];
  let inserted = false;

  for (const m of messages) {
    if (m.id === userMsgId) {
      next.push({
        ...m,
        status: 'completed',
        error: false,
        errorMessage: undefined,
      });
      next.push(botMsg);
      inserted = true;
    } else {
      next.push(m);
    }
  }

  if (!inserted) {
    next.push(botMsg);
  }
  return next;
}

/**
 * Updates status/error metadata for a single message in a message list.
 */
export function updateMessageStatus(
  messages: ChatMessage[],
  messageId: string,
  patch: Partial<ChatMessage>
): ChatMessage[] {
  return messages.map((m) => (m.id === messageId ? { ...m, ...patch } : m));
}

/**
 * Merges Firestore completed messages with any unsent failed local messages for the same
 * conversation (e.g., after reloading while a request was pending or failed).
 */
export function mergePersistedAndFailedLocalMessages(
  firestoreMsgs: ChatMessage[],
  localMsgs: ChatMessage[],
  convId: string,
  fallbackWelcome?: ChatMessage
): ChatMessage[] {
  const normalizedRemote = normalizeHydratedMessages(firestoreMsgs);
  const byId = new Map<string, ChatMessage>();
  for (const m of normalizedRemote) {
    byId.set(m.id, m);
  }

  for (const local of normalizeHydratedMessages(localMsgs)) {
    if (
      local.sender === 'user' &&
      local.status === 'failed' &&
      (!local.conversationId || local.conversationId === convId) &&
      !byId.has(local.id)
    ) {
      byId.set(local.id, local);
    }
  }

  const merged = Array.from(byId.values()).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  if (merged.length === 0 && fallbackWelcome) {
    return [fallbackWelcome];
  }
  return merged;
}

/**
 * Returns true only for ultra-rapid duplicate UI triggers (e.g., accidental double-click/Enter
 * within 250ms), allowing intentional repeated messages typed/sent right after.
 */
export function isAccidentalBurstSubmit(
  lastSubmit: { text: string; at: number } | null,
  trimmedText: string,
  nowMs: number,
  windowMs = 250
): boolean {
  if (!lastSubmit) return false;
  return lastSubmit.text === trimmedText && nowMs - lastSubmit.at < windowMs;
}

export function getModeLabel(mode: CompanionMode): string {
  if (mode === 'soulmate') return 'Soulmate Mode';
  if (mode === 'guide' || mode === 'tutor') return 'Guide Mode';
  return 'Friend Mode';
}
