import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import confetti from 'canvas-confetti';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithCustomToken,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  updateProfile,
  signOut,
  User as FirebaseUser,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  getDocs,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  OperationType,
  handleFirestoreError,
} from '../firebase';
import {
  AppRoute,
  UserProfile,
  CompanionMode,
  HouseProject,
  HouseType,
  ConstructionStage,
  ChatMessage,
  MoodRecord,
  MoodType,
  WellbeingCheckinPrompt,
  CityAchievement,
  ConversationMeta,
} from '../types';
import { soundEngine, playBrickEarnedSound } from '../utils/soundEngine';
import {
  applyCompletedTurn,
  buildApiHistoryForTurn,
  createUniqueId,
  mergePersistedAndFailedLocalMessages,
  normalizeHydratedMessages,
  updateMessageStatus,
} from '../utils/chatHelpers';

export interface MigrationSignInOutcome {
  idToken: string;
  email: string;
  displayName: string;
  uid: string;
}

interface AppContextType {
  // Navigation
  currentRoute: AppRoute;
  navigateTo: (route: AppRoute) => void;
  goBack: () => void;
  navigationHistory: AppRoute[];

  // User & Auth
  user: UserProfile | null;
  firebaseUser: FirebaseUser | null;
  isAuthReady: boolean;
  setAuthFlowLocked: (locked: boolean) => void;
  signUpWithEmailPassword: (
    email: string,
    password: string,
    fullName: string
  ) => Promise<{ uid: string; email: string }>;
  resendEmailVerificationLink: () => Promise<void>;
  refreshAndCheckEmailVerified: () => Promise<{ emailVerified: boolean; idToken: string | null }>;
  signInWithPasswordForRecovery: (
    email: string,
    password: string
  ) => Promise<{ emailVerified: boolean; idToken: string; uid: string }>;
  sendRecoveryPasswordReset: (email: string) => Promise<void>;
  signInWithGoogleForMigration: () => Promise<MigrationSignInOutcome>;
  signInWithMigrationToken: (customToken: string) => Promise<string>;
  completeTotpSession: (
    customToken: string,
    fallbackProfile?: Partial<UserProfile>
  ) => Promise<void>;
  registerUser: (profile: Partial<UserProfile>) => Promise<void>;
  updateUserPreferences: (prefs: Partial<UserProfile['preferences']>) => void;
  logout: () => Promise<void>;
  resetToCleanSlate: () => void;

  // Memory & Consented Preferences
  rememberedContext: string[];
  addRememberedFact: (fact: string) => Promise<void>;
  removeRememberedFact: (index: number) => Promise<void>;
  clearRememberedContext: () => Promise<void>;
  toggleAutoMoodTracking: (enabled: boolean) => Promise<void>;
  setPreferredLanguage: (lang: string) => Promise<void>;

  // Companion Modes & Conversations
  companionMode: CompanionMode;
  setCompanionMode: (mode: CompanionMode) => void;
  conversations: Record<CompanionMode, ConversationMeta[]>;
  activeConversationId: Record<CompanionMode, string | null>;
  createConversation: (mode: CompanionMode, title?: string) => Promise<string>;
  switchConversation: (conversationId: string) => Promise<void>;
  deleteConversation: (conversationId: string) => Promise<void>;

  // Chat
  messages: ChatMessage[];
  sendMessage: (text: string) => Promise<void>;
  retryMessage: (messageId: string) => Promise<void>;
  retryLastMessage: () => Promise<void>;
  clearChat: () => void;
  isAiTyping: boolean;
  chatError: string | null;
  clearChatError: () => void;
  activeBrickCelebration: { reason: string } | null;
  clearBrickCelebration: () => void;

  // House Construction & City
  currentHouse: HouseProject | null;
  completedHouses: HouseProject[];
  selectHouseForConstruction: (houseType: HouseType, name: string) => void;
  totalBricksEarned: number;
  bricksUsedInCurrentHouse: number;

  // Mood History & Wellbeing
  moodRecords: MoodRecord[];
  addMoodRecord: (
    mood: MoodType,
    intensity: number,
    note?: string,
    tags?: string[],
    source?: MoodRecord['source'],
    confidence?: number,
    context?: string,
    mode?: CompanionMode
  ) => void;
  deleteMoodRecord: (moodId: string) => Promise<void>;
  wellbeingPrompt: WellbeingCheckinPrompt | null;
  handleWellbeingResponse: (response: 'im_okay' | 'need_talk' | 'take_break' | 'remind_later') => void;
  dismissWellbeingPrompt: () => void;

  // Spotify & Ambient Audio
  ambientType: 'cafe' | 'rain' | 'forest' | 'chimes' | 'none';
  setAmbientType: (type: 'cafe' | 'rain' | 'forest' | 'chimes' | 'none') => void;
  ambientVolume: number;
  setAmbientVolume: (vol: number) => void;
  isSpotifyConnected: boolean;
  toggleSpotifyConnect: () => void;
  spotifyUri: string;
  setSpotifyUri: (uri: string) => void;

  // Achievements
  achievements: CityAchievement[];
}

const AppContext = createContext<AppContextType | null>(null);

const STORAGE_KEY = 'spashta_clean_v4';

const STAGE_ORDER: ConstructionStage[] = [
  'foundation',
  'walls',
  'windows-doors',
  'roof',
  'interior',
  'landscaping',
  'completed',
];

function createWelcomeMessage(mode: CompanionMode = 'friend', userName = 'friend'): ChatMessage {
  const now = new Date();
  let text = "Hi there! I'm SPASHTA. Think of me as your calm corner of the world — somewhere you can talk freely, unpack messy thoughts, or just share what's on your mind today. How are you feeling right now? ✨";

  if (mode === 'friend') {
    text = `Hey ${userName !== 'friend' ? userName : 'there'}! Welcome to our cozy café corner ☕ Spill whatever's on your mind today — good, bad, or utterly chaotic. What's the latest?`;
  } else if (mode === 'soulmate') {
    text = `Welcome, ${userName !== 'friend' ? userName : 'gentle traveler'}. 💜 Take a deep, gentle breath and know you're completely safe here. What is your heart holding today?`;
  } else if (mode === 'tutor' || mode === 'guide') {
    text = `Greetings, ${userName !== 'friend' ? userName : 'scholar'}! 🎓 Welcome to your study sanctuary. Whether you're untangling code, mastering mathematics, or revising tricky concepts, let me know what we're learning today!`;
  }

  return {
    id: createUniqueId('msg_welcome'),
    sender: 'spashta',
    text,
    timestamp: now.toISOString(),
    formattedTime: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    mode,
    status: 'completed',
    reactions: ['✨', '💛'],
  };
}

interface ChatQueueJob {
  requestId: string;
  userMsgId: string;
  convId: string;
  mode: CompanionMode;
  text: string;
  userName: string;
  isMinor: boolean;
  rememberedContext: string[];
  preferredLanguage: string;
  houseName: string;
  houseStage: string;
  totalBricksEarnedSnapshot: number;
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [currentRoute, setCurrentRoute] = useState<AppRoute>('welcome');
  const [navHistory, setNavHistory] = useState<AppRoute[]>(['welcome']);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);

  const firestoreUserReadyRef = useRef<string | null>(null);
  // Prevents premature auto-redirect while user is mid-signup, enrolling TOTP, or saving recovery codes
  const authFlowLockRef = useRef<boolean>(false);
  const setAuthFlowLocked = (locked: boolean) => {
    authFlowLockRef.current = locked;
  };

  // User Profile
  const [user, setUser] = useState<UserProfile | null>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_user');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        return null;
      }
    }
    return null;
  });

  // Companion Mode (Default: friend)
  const [companionMode, setCompanionModeState] = useState<CompanionMode>('friend');
  const companionModeRef = useRef<CompanionMode>(companionMode);
  companionModeRef.current = companionMode;

  // Conversations state grouped by mode
  const [conversations, setConversations] = useState<Record<CompanionMode, ConversationMeta[]>>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_convs');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    return {
      friend: [],
      soulmate: [],
      tutor: [],
      guide: [],
    };
  });

  const [activeConversationId, setActiveConversationId] = useState<Record<CompanionMode, string | null>>({
    friend: null,
    soulmate: null,
    tutor: null,
    guide: null,
  });

  // Messages in current view
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_chat');
    if (saved) {
      try {
        const parsed = normalizeHydratedMessages(JSON.parse(saved));
        if (parsed.length > 0) return parsed;
      } catch {
        // fallback
      }
    }
    return [createWelcomeMessage('friend')];
  });

  const [pendingConvCounts, setPendingConvCounts] = useState<Record<string, number>>({});
  const [chatError, setChatError] = useState<string | null>(null);
  const [lastFailedMessage, setLastFailedMessage] = useState<string | null>(null);
  const [lastFailedMessageId, setLastFailedMessageId] = useState<string | null>(null);
  const [activeBrickCelebration, setActiveBrickCelebration] = useState<{ reason: string } | null>(null);

  const messagesRef = useRef<ChatMessage[]>(messages);
  messagesRef.current = messages;
  const activeConversationIdRef = useRef<Record<CompanionMode, string | null>>(activeConversationId);
  activeConversationIdRef.current = activeConversationId;
  const conversationsRef = useRef<Record<CompanionMode, ConversationMeta[]>>(conversations);
  conversationsRef.current = conversations;
  const conversationCacheRef = useRef<Record<string, ChatMessage[]>>({});
  const sendQueueRef = useRef<ChatQueueJob[]>([]);
  const activeJobMsgIdsRef = useRef<Set<string>>(new Set());
  const isProcessingQueueRef = useRef<boolean>(false);

  const activeViewConvId = activeConversationId[companionMode];
  const isAiTyping = activeViewConvId
    ? (pendingConvCounts[activeViewConvId] || 0) > 0
    : Object.values(pendingConvCounts).some((count) => count > 0);

  const [totalBricksEarned, setTotalBricksEarned] = useState<number>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_bricks');
    return saved ? parseInt(saved, 10) : 0;
  });

  const [currentHouse, setCurrentHouse] = useState<HouseProject | null>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_house');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    const now = new Date();
    return {
      id: 'house_' + now.getTime(),
      houseType: 'cozy-cottage',
      name: 'Cozy Cottage of Calm',
      bricksUsed: 0,
      totalBricksRequired: 12,
      stage: 'foundation',
      percentage: 0,
      startedAt: now.toISOString(),
      reflectionLog: [],
    };
  });

  const [completedHouses, setCompletedHouses] = useState<HouseProject[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_city');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    return [];
  });

  const [moodRecords, setMoodRecords] = useState<MoodRecord[]>(() => {
    const saved = localStorage.getItem(STORAGE_KEY + '_moods');
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch {
        // fallback
      }
    }
    return [];
  });

  const [wellbeingPrompt, setWellbeingPrompt] = useState<WellbeingCheckinPrompt | null>(null);

  const [ambientType, setAmbientTypeState] = useState<'cafe' | 'rain' | 'forest' | 'chimes' | 'none'>('none');
  const [ambientVolume, setAmbientVolumeState] = useState<number>(0.4);
  const [isSpotifyConnected, setIsSpotifyConnected] = useState<boolean>(true);
  const [spotifyUri, setSpotifyUri] = useState<string>('37i9dQZF1DX8CwbKo0ScvJ');

  const [achievements] = useState<CityAchievement[]>(() => {
    return [
      {
        id: 'ach_arrival',
        title: 'Arrival in Fairytale Land',
        description: 'Began your journey towards clarity in SPASHTA.',
        iconName: 'Sparkles',
        unlockedAt: new Date().toLocaleDateString(),
      },
    ];
  });

  // Load user workspace from Firestore
  async function loadUserWorkspaceFromFirestore(uid: string): Promise<boolean> {
    const userDocPath = `users/${uid}`;
    let userSnap;
    try {
      userSnap = await getDoc(doc(db, 'users', uid));
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, userDocPath);
    }

    if (!userSnap.exists()) {
      firestoreUserReadyRef.current = null;
      return false;
    }

    firestoreUserReadyRef.current = uid;
    const data = userSnap.data();
    const loadedProfile: UserProfile = {
      id: data.uid || uid,
      fullName: data.fullName || 'Traveler',
      email: data.email || '',
      age: Number(data.age || 21),
      isMinor: Boolean(data.isMinor),
      guardianEmail: data.guardianEmail,
      guardianConsentGiven: Boolean(data.guardianConsentGiven),
      isEmailVerified: Boolean(data.isEmailVerified),
      joinedAt: data.joinedAt || new Date().toISOString(),
      preferences: {
        ambientSoundEnabled: Boolean(data.preferences?.ambientSoundEnabled),
        ambientSoundType: data.preferences?.ambientSoundType || 'none',
        ambientVolume: Number(data.preferences?.ambientVolume ?? 0.4),
        reducedMotion: Boolean(data.preferences?.reducedMotion),
        guardianWellbeingCheckin: Boolean(data.preferences?.guardianWellbeingCheckin),
        autoMoodTrackingEnabled: data.preferences?.autoMoodTrackingEnabled ?? true,
        rememberedContext: Array.isArray(data.preferences?.rememberedContext)
          ? data.preferences.rememberedContext
          : [],
        preferredLanguage:
          typeof data.preferences?.preferredLanguage === 'string'
            ? data.preferences.preferredLanguage
            : 'auto',
      },
    };
    setUser(loadedProfile);
    if (typeof data.totalBricksEarned === 'number') {
      setTotalBricksEarned(data.totalBricksEarned);
    }

    // Load Houses
    try {
      const housesSnap = await getDocs(
        query(collection(db, 'users', uid, 'houses'), where('userId', '==', uid))
      );
      const allHouses: HouseProject[] = [];
      housesSnap.forEach((d) => {
        const h = d.data();
        allHouses.push({
          id: h.id,
          houseType: h.houseType,
          name: h.name,
          bricksUsed: h.bricksUsed,
          totalBricksRequired: h.totalBricksRequired,
          stage: h.stage,
          percentage: h.percentage,
          startedAt: h.startedAt,
          completedAt: h.completedAt,
          reflectionLog: Array.isArray(h.reflectionLog) ? h.reflectionLog : [],
        });
      });
      allHouses.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      const completed = allHouses.filter((h) => h.stage === 'completed');
      const active = [...allHouses].reverse().find((h) => h.stage !== 'completed');
      setCompletedHouses(completed);
      if (active) {
        setCurrentHouse(active);
      } else if (completed.length > 0) {
        setCurrentHouse(completed[completed.length - 1]);
      } else {
        setCurrentHouse(null);
      }
    } catch {
      // non-fatal
    }

    // Load Conversations
    try {
      const convsSnap = await getDocs(
        query(collection(db, 'users', uid, 'conversations'), where('userId', '==', uid))
      );
      const grouped: Record<CompanionMode, ConversationMeta[]> = {
        friend: [],
        soulmate: [],
        tutor: [],
        guide: [],
      };

      convsSnap.forEach((d) => {
        const c = d.data() as ConversationMeta;
        const m = c.mode || 'friend';
        if (grouped[m]) {
          grouped[m].push(c);
        }
      });

      // Sort conversations by updatedAt desc
      for (const m of Object.keys(grouped) as CompanionMode[]) {
        grouped[m].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      }

      setConversations(grouped);

      // Set active conversations
      const newActive: Record<CompanionMode, string | null> = {
        friend: grouped.friend[0]?.id || null,
        soulmate: grouped.soulmate[0]?.id || null,
        tutor: grouped.tutor[0]?.id || grouped.guide[0]?.id || null,
        guide: grouped.guide[0]?.id || null,
      };
      setActiveConversationId(newActive);

      // Load active conversation messages for companionMode
      const activeMode = companionModeRef.current;
      const activeId = newActive[activeMode];
      if (activeId) {
        await loadConversationMessages(uid, activeId);
      } else {
        // Fallback to legacy messages subcollection
        const msgsSnap = await getDocs(
          query(collection(db, 'users', uid, 'messages'), where('userId', '==', uid))
        );
        const loadedMsgs: ChatMessage[] = [];
        msgsSnap.forEach((d) => {
          const m = d.data() as ChatMessage;
          if (m.mode === activeMode || (!m.mode && activeMode === 'friend')) {
            loadedMsgs.push(m);
          }
        });
        loadedMsgs.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        if (loadedMsgs.length > 0) {
          setMessages(loadedMsgs);
        } else {
          setMessages([createWelcomeMessage(activeMode, loadedProfile.fullName)]);
        }
      }
    } catch {
      // non-fatal
    }

    // Load Moods
    try {
      const moodsSnap = await getDocs(
        query(collection(db, 'users', uid, 'moods'), where('userId', '==', uid))
      );
      const loadedMoods: MoodRecord[] = [];
      moodsSnap.forEach((d) => {
        const mr = d.data();
        loadedMoods.push({
          id: mr.id,
          timestamp: mr.timestamp,
          dateStr: mr.dateStr,
          mood: mr.mood,
          intensity: mr.intensity,
          note: mr.note,
          source: mr.source,
          tags: Array.isArray(mr.tags) ? mr.tags : [],
        });
      });
      loadedMoods.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      setMoodRecords(loadedMoods);
    } catch {
      // non-fatal
    }

    return true;
  }

  async function loadConversationMessages(uid: string, convId: string) {
    try {
      const msgsSnap = await getDocs(
        query(
          collection(db, 'users', uid, 'conversations', convId, 'messages'),
          where('userId', '==', uid)
        )
      );
      const msgs: ChatMessage[] = [];
      msgsSnap.forEach((d) => msgs.push(d.data() as ChatMessage));
      msgs.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

      const localPool = [
        ...(conversationCacheRef.current[convId] || []),
        ...messagesRef.current.filter((m) => !m.conversationId || m.conversationId === convId),
      ];
      const merged = mergePersistedAndFailedLocalMessages(
        msgs,
        localPool,
        convId,
        createWelcomeMessage(companionModeRef.current, user?.fullName)
      );

      // Preserve any actively queued or in-flight user messages for this conversation
      const mergedIds = new Set(merged.map((m) => m.id));
      for (const local of localPool) {
        if (
          activeJobMsgIdsRef.current.has(local.id) &&
          !mergedIds.has(local.id)
        ) {
          merged.push(local);
          mergedIds.add(local.id);
        }
      }
      merged.sort((a, b) => a.timestamp.localeCompare(b.timestamp));

      conversationCacheRef.current[convId] = merged;
      const currentlyViewedId = activeConversationIdRef.current[companionModeRef.current];
      if (!currentlyViewedId || currentlyViewedId === convId) {
        messagesRef.current = merged;
        setMessages(merged);
      }
    } catch (err) {
      console.warn('Could not load conversation messages:', err);
    }
  }

  // Firebase Auth listener — strictly checks email verification AND TOTP enrollment before entering workspace
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (fbUser) {
        if (authFlowLockRef.current) {
          setIsAuthReady(true);
          return;
        }
        try {
          if (!fbUser.emailVerified) {
            firestoreUserReadyRef.current = null;
            setIsAuthReady(true);
            return;
          }

          const idToken = await fbUser.getIdToken();
          const statusRes = await fetch('/api/auth/session-status', {
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (!statusRes.ok) {
            firestoreUserReadyRef.current = null;
            setIsAuthReady(true);
            return;
          }
          const sessionStatus = await statusRes.json().catch(() => ({}));
          if (!sessionStatus.totpEnabled) {
            firestoreUserReadyRef.current = null;
            setIsAuthReady(true);
            return;
          }

          const exists = await loadUserWorkspaceFromFirestore(fbUser.uid);
          if (exists) {
            setCurrentRoute((prev) => (prev === 'welcome' ? 'dashboard' : prev));
          }
        } catch (err) {
          console.error('Failed loading Firebase workspace:', err);
        }
      } else {
        firestoreUserReadyRef.current = null;
      }
      setIsAuthReady(true);
    });
    return () => unsubscribe();
  }, []);

  // LocalStorage mirrors
  useEffect(() => {
    if (user) localStorage.setItem(STORAGE_KEY + '_user', JSON.stringify(user));
  }, [user]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY + '_chat', JSON.stringify(messages));
  }, [messages]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY + '_convs', JSON.stringify(conversations));
  }, [conversations]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY + '_bricks', totalBricksEarned.toString());
  }, [totalBricksEarned]);

  useEffect(() => {
    if (currentHouse) localStorage.setItem(STORAGE_KEY + '_house', JSON.stringify(currentHouse));
  }, [currentHouse]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY + '_city', JSON.stringify(completedHouses));
  }, [completedHouses]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY + '_moods', JSON.stringify(moodRecords));
  }, [moodRecords]);

  // Firestore Persist Helpers
  async function persistUserDoc(profile: UserProfile, bricksCount: number) {
    const fbUser = auth.currentUser;
    const uid = fbUser?.uid || profile.id;
    const path = `users/${uid}`;
    const payload: Record<string, unknown> = {
      uid,
      fullName: profile.fullName.slice(0, 100),
      email: profile.email.slice(0, 200),
      age: profile.age,
      isMinor: profile.isMinor,
      isEmailVerified: true,
      totalBricksEarned: bricksCount,
      joinedAt: profile.joinedAt,
      updatedAt: new Date().toISOString(),
      preferences: profile.preferences,
    };
    if (profile.guardianEmail) {
      payload.guardianEmail = profile.guardianEmail.slice(0, 200);
    }
    if (typeof profile.guardianConsentGiven === 'boolean') {
      payload.guardianConsentGiven = profile.guardianConsentGiven;
    }

    try {
      await setDoc(doc(db, 'users', uid), payload);
      firestoreUserReadyRef.current = uid;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }

  async function persistHouseDoc(house: HouseProject, isNew = false) {
    const fbUser = auth.currentUser;
    if (!fbUser || firestoreUserReadyRef.current !== fbUser.uid) return;
    const uid = fbUser.uid;
    const path = `users/${uid}/houses/${house.id}`;
    try {
      if (isNew) {
        await setDoc(doc(db, 'users', uid, 'houses', house.id), {
          id: house.id,
          userId: uid,
          houseType: house.houseType,
          name: house.name.slice(0, 120),
          bricksUsed: house.bricksUsed,
          totalBricksRequired: house.totalBricksRequired,
          stage: house.stage,
          percentage: house.percentage,
          startedAt: house.startedAt,
          reflectionLog: house.reflectionLog.slice(-50),
          ...(house.completedAt ? { completedAt: house.completedAt } : {}),
        });
      } else {
        await updateDoc(doc(db, 'users', uid, 'houses', house.id), {
          bricksUsed: house.bricksUsed,
          stage: house.stage,
          percentage: house.percentage,
          reflectionLog: house.reflectionLog.slice(-50),
          ...(house.completedAt ? { completedAt: house.completedAt } : {}),
        });
      }
    } catch (err) {
      handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
    }
  }

  async function persistConversationDoc(conv: ConversationMeta) {
    const fbUser = auth.currentUser;
    if (!fbUser || firestoreUserReadyRef.current !== fbUser.uid) return;
    const uid = fbUser.uid;
    const path = `users/${uid}/conversations/${conv.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'conversations', conv.id), {
        id: conv.id,
        userId: uid,
        mode: conv.mode,
        title: conv.title.slice(0, 120),
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        messageCount: conv.messageCount || 1,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  async function persistMessageDoc(msg: ChatMessage, convId?: string) {
    const fbUser = auth.currentUser;
    if (!fbUser || firestoreUserReadyRef.current !== fbUser.uid) return;
    const uid = fbUser.uid;

    const payload: Record<string, unknown> = {
      id: msg.id,
      userId: uid,
      sender: msg.sender,
      text: msg.text.slice(0, 4000),
      timestamp: msg.timestamp,
      formattedTime: msg.formattedTime,
      mode: msg.mode,
      ...(convId ? { conversationId: convId } : {}),
      ...(msg.reactions && msg.reactions.length > 0 ? { reactions: msg.reactions.slice(0, 10) } : {}),
      ...(msg.brickAwarded ? { brickAwarded: msg.brickAwarded } : {}),
    };

    try {
      if (convId) {
        await setDoc(doc(db, 'users', uid, 'conversations', convId, 'messages', msg.id), payload);
        await updateDoc(doc(db, 'users', uid, 'conversations', convId), {
          updatedAt: new Date().toISOString(),
        }).catch(() => {});
      } else {
        await setDoc(doc(db, 'users', uid, 'messages', msg.id), payload);
      }
    } catch (err) {
      console.warn('Could not persist message doc:', err);
    }
  }

  async function persistMoodDoc(record: MoodRecord) {
    const fbUser = auth.currentUser;
    if (!fbUser || firestoreUserReadyRef.current !== fbUser.uid) return;
    const uid = fbUser.uid;
    const path = `users/${uid}/moods/${record.id}`;
    try {
      await setDoc(doc(db, 'users', uid, 'moods', record.id), {
        id: record.id,
        userId: uid,
        timestamp: record.timestamp,
        dateStr: record.dateStr,
        mood: record.mood,
        intensity: record.intensity,
        source: record.source,
        tags: record.tags.slice(0, 10),
        ...(typeof record.confidence === 'number' ? { confidence: record.confidence } : {}),
        ...(record.context ? { context: record.context.slice(0, 500) } : {}),
        ...(record.mode ? { mode: record.mode } : {}),
        ...(record.note ? { note: record.note.slice(0, 1000) } : {}),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, path);
    }
  }

  // Clean slate reset
  const resetToCleanSlate = () => {
    localStorage.clear();
    const welcomeMsg = createWelcomeMessage(companionMode, user?.fullName);
    setMessages([welcomeMsg]);
    setMoodRecords([]);
    setCompletedHouses([]);
    setTotalBricksEarned(0);
    const now = new Date();
    const freshHouse: HouseProject = {
      id: 'house_' + now.getTime(),
      houseType: 'cozy-cottage',
      name: 'Cozy Cottage of Calm',
      bricksUsed: 0,
      totalBricksRequired: 12,
      stage: 'foundation',
      percentage: 0,
      startedAt: now.toISOString(),
      reflectionLog: [],
    };
    setCurrentHouse(freshHouse);

    const fbUser = auth.currentUser;
    if (fbUser && firestoreUserReadyRef.current === fbUser.uid) {
      updateDoc(doc(db, 'users', fbUser.uid), {
        totalBricksEarned: 0,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
    }
  };

  // Navigation handlers
  const navigateTo = (route: AppRoute) => {
    setCurrentRoute(route);
    setNavHistory((prev) => [...prev, route]);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goBack = () => {
    if (navHistory.length > 1) {
      const newStack = [...navHistory];
      newStack.pop();
      const prev = newStack[newStack.length - 1];
      setNavHistory(newStack);
      setCurrentRoute(prev);
    } else {
      setCurrentRoute(user ? 'dashboard' : 'welcome');
    }
  };

  // Step 1: Firebase Email/Password Registration + Built-in Email Verification Link
  const signUpWithEmailPassword = async (
    email: string,
    password: string,
    fullName: string
  ): Promise<{ uid: string; email: string }> => {
    authFlowLockRef.current = true;
    const cred = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
    if (fullName.trim()) {
      await updateProfile(cred.user, { displayName: fullName.trim() });
    }
    await sendEmailVerification(cred.user);
    return {
      uid: cred.user.uid,
      email: cred.user.email || email.trim().toLowerCase(),
    };
  };

  const resendEmailVerificationLink = async () => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      throw new Error('No pending registration session found. Please enter your details again.');
    }
    await sendEmailVerification(fbUser);
  };

  const refreshAndCheckEmailVerified = async (): Promise<{
    emailVerified: boolean;
    idToken: string | null;
  }> => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      throw new Error('Session expired. Please register or sign in again.');
    }
    await fbUser.reload();
    const refreshedUser = auth.currentUser;
    if (!refreshedUser || !refreshedUser.emailVerified) {
      return { emailVerified: false, idToken: null };
    }
    const idToken = await refreshedUser.getIdToken(true);
    return { emailVerified: true, idToken };
  };

  const signInWithPasswordForRecovery = async (
    email: string,
    password: string
  ): Promise<{ emailVerified: boolean; idToken: string; uid: string }> => {
    authFlowLockRef.current = true;
    const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
    await cred.user.reload();
    const idToken = await cred.user.getIdToken(true);
    return {
      emailVerified: cred.user.emailVerified,
      idToken,
      uid: cred.user.uid,
    };
  };

  const sendRecoveryPasswordReset = async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim().toLowerCase());
  };

  // Temporary Legacy Migration Sign-In (ONLY inside dedicated migration flow for existing un-migrated Google users)
  const signInWithGoogleForMigration = async (): Promise<MigrationSignInOutcome> => {
    authFlowLockRef.current = true;
    const cred = await signInWithPopup(auth, googleProvider);
    const fbUser = cred.user;
    const idToken = await fbUser.getIdToken(true);
    return {
      idToken,
      email: fbUser.email || '',
      displayName: fbUser.displayName || 'Traveler',
      uid: fbUser.uid,
    };
  };

  const signInWithMigrationToken = async (customToken: string): Promise<string> => {
    authFlowLockRef.current = true;
    const cred = await signInWithCustomToken(auth, customToken);
    return cred.user.getIdToken(true);
  };

  // Complete authenticated Firebase session strictly via verified backend Custom Token (zero fallback bypass)
  const completeTotpSession = async (
    customToken: string,
    fallbackProfile?: Partial<UserProfile>
  ) => {
    if (!customToken) {
      throw new Error('Authentication service is temporarily unavailable. Please try again later.');
    }
    authFlowLockRef.current = true;
    try {
      const cred = await signInWithCustomToken(auth, customToken);
      const fbUser = cred.user;
      setFirebaseUser(fbUser);

      // Clear any previous user's in-memory workspace state when switching accounts
      if (user && user.id !== fbUser.uid) {
        setUser(null);
        setMessages([createWelcomeMessage('friend')]);
        setConversations({ friend: [], soulmate: [], tutor: [], guide: [] });
        setActiveConversationId({ friend: null, soulmate: null, tutor: null, guide: null });
        setTotalBricksEarned(0);
        setCurrentHouse(null);
        setCompletedHouses([]);
        setMoodRecords([]);
      }

      const exists = await loadUserWorkspaceFromFirestore(fbUser.uid);
      if (!exists) {
        await registerUser(
          fallbackProfile || {
            id: fbUser.uid,
            fullName: fbUser.displayName || 'Traveler',
            email: fbUser.email || '',
            age: 21,
            isEmailVerified: true,
          }
        );
      } else {
        navigateTo('dashboard');
      }
    } finally {
      authFlowLockRef.current = false;
    }
  };

  // Register User
  const registerUser = async (profile: Partial<UserProfile>) => {
    const fbUser = auth.currentUser;
    const uid = fbUser?.uid || profile.id || 'user_' + Date.now();
    const fullProfile: UserProfile = {
      id: uid,
      fullName: profile.fullName || fbUser?.displayName || 'Traveler',
      email: profile.email || fbUser?.email || '',
      age: profile.age || 21,
      isMinor: (profile.age || 21) < 18,
      guardianEmail: profile.guardianEmail,
      guardianConsentGiven: profile.guardianConsentGiven || false,
      isEmailVerified: true,
      joinedAt: new Date().toISOString(),
      preferences: {
        ambientSoundEnabled: false,
        ambientSoundType: 'none',
        ambientVolume: 0.4,
        reducedMotion: false,
        guardianWellbeingCheckin: false,
        ...profile.preferences,
      },
    };
    setUser(fullProfile);

    if (fbUser) {
      await persistUserDoc(fullProfile, totalBricksEarned);
      if (currentHouse) {
        await persistHouseDoc(currentHouse, true);
      }
    }

    navigateTo('choose-house');
  };

  const updateUserPreferences = (prefs: Partial<UserProfile['preferences']>) => {
    if (!user) return;
    const updatedUser: UserProfile = {
      ...user,
      preferences: {
        ...user.preferences,
        ...prefs,
      },
    };
    setUser(updatedUser);

    const fbUser = auth.currentUser;
    if (fbUser && firestoreUserReadyRef.current === fbUser.uid) {
      updateDoc(doc(db, 'users', fbUser.uid), {
        preferences: updatedUser.preferences,
        updatedAt: new Date().toISOString(),
      }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${fbUser.uid}`));
    }
  };

  const logout = async () => {
    authFlowLockRef.current = false;
    sendQueueRef.current = [];
    activeJobMsgIdsRef.current.clear();
    conversationCacheRef.current = {};
    isProcessingQueueRef.current = false;
    setPendingConvCounts({});
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
    firestoreUserReadyRef.current = null;
    setUser(null);
    setFirebaseUser(null);
    const freshWelcome = [createWelcomeMessage('friend')];
    messagesRef.current = freshWelcome;
    setMessages(freshWelcome);
    setConversations({ friend: [], soulmate: [], tutor: [], guide: [] });
    const emptyActive = { friend: null, soulmate: null, tutor: null, guide: null };
    activeConversationIdRef.current = emptyActive;
    setActiveConversationId(emptyActive);
    setTotalBricksEarned(0);
    setCurrentHouse(null);
    setCompletedHouses([]);
    setMoodRecords([]);
    setActiveBrickCelebration(null);
    setWellbeingPrompt(null);
    setChatError(null);
    setLastFailedMessage(null);
    setLastFailedMessageId(null);

    // Completely clear all user-specific storage keys
    localStorage.removeItem(STORAGE_KEY + '_user');
    localStorage.removeItem(STORAGE_KEY + '_chat');
    localStorage.removeItem(STORAGE_KEY + '_convs');
    localStorage.removeItem(STORAGE_KEY + '_bricks');
    localStorage.removeItem(STORAGE_KEY + '_house');
    localStorage.removeItem(STORAGE_KEY + '_city');
    localStorage.removeItem(STORAGE_KEY + '_moods');

    navigateTo('welcome');
  };

  // Audio Controls
  const setAmbientType = (type: 'cafe' | 'rain' | 'forest' | 'chimes' | 'none') => {
    setAmbientTypeState(type);
    if (type === 'none') {
      soundEngine.stopAmbient();
    } else {
      soundEngine.playAmbient(type);
    }
  };

  const setAmbientVolume = (vol: number) => {
    setAmbientVolumeState(vol);
    soundEngine.setVolume(vol);
  };

  const toggleSpotifyConnect = () => {
    setIsSpotifyConnected((prev) => !prev);
  };

  // Mode switching & Conversation Management
  const setCompanionMode = async (mode: CompanionMode) => {
    // Minor Safety: Soulmate Mode forbidden under 18
    if (user?.isMinor && mode === 'soulmate') {
      setChatError('Soulmate Mode is strictly reserved for users 18+. As a minor, your safety comes first.');
      return;
    }

    const previousMode = companionModeRef.current;
    companionModeRef.current = mode;
    setCompanionModeState(mode);

    // TOPIC PRESERVATION:
    // If the active chat already contains user messages (ongoing conversation),
    // PRESERVE the context across mode switches so switching modes mid-chat doesn't reset!
    const hasUserMessage = messagesRef.current.some((m) => m.sender === 'user');
    if (hasUserMessage) {
      const currentActiveId =
        activeConversationIdRef.current[previousMode] || activeConversationIdRef.current[mode];
      if (currentActiveId) {
        activeConversationIdRef.current = {
          ...activeConversationIdRef.current,
          [mode]: currentActiveId,
        };
        setActiveConversationId((prev) => ({ ...prev, [mode]: currentActiveId }));
        const uid = auth.currentUser?.uid || user?.id;
        if (uid && auth.currentUser) {
          updateDoc(doc(db, 'users', uid, 'conversations', currentActiveId), {
            mode,
            updatedAt: new Date().toISOString(),
          }).catch(() => {});
        }
      }
      return;
    }

    // Check if we have an active conversation for this mode
    const currentActiveId = activeConversationIdRef.current[mode];
    const uid = auth.currentUser?.uid || user?.id;

    if (currentActiveId && uid) {
      await loadConversationMessages(uid, currentActiveId);
    } else if (currentActiveId && conversationCacheRef.current[currentActiveId]) {
      const cached = conversationCacheRef.current[currentActiveId];
      messagesRef.current = cached;
      setMessages(cached);
    } else {
      const modeConvs = conversationsRef.current[mode] || [];
      if (modeConvs.length > 0 && uid) {
        const topConv = modeConvs[0];
        activeConversationIdRef.current = { ...activeConversationIdRef.current, [mode]: topConv.id };
        setActiveConversationId((prev) => ({ ...prev, [mode]: topConv.id }));
        await loadConversationMessages(uid, topConv.id);
      } else {
        // Start fresh initial conversation for this mode
        const welcome = createWelcomeMessage(mode, user?.fullName);
        messagesRef.current = [welcome];
        setMessages([welcome]);
      }
    }
  };

  const createConversation = async (mode: CompanionMode, customTitle?: string): Promise<string> => {
    const uid = auth.currentUser?.uid || user?.id || 'traveler';
    const convId = createUniqueId('conv');
    const modeNames = {
      friend: 'Café Banter',
      soulmate: 'Heartfelt Sanctuary',
      tutor: 'Study Mentorship',
      guide: 'Mentorship & Guidance',
    };
    const title = customTitle || `${modeNames[mode]} #${(conversationsRef.current[mode]?.length || 0) + 1}`;

    const newConv: ConversationMeta = {
      id: convId,
      userId: uid,
      mode,
      title,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messageCount: 1,
    };

    const nextConvs = {
      ...conversationsRef.current,
      [mode]: [newConv, ...(conversationsRef.current[mode] || [])],
    };
    conversationsRef.current = nextConvs;
    setConversations(nextConvs);

    activeConversationIdRef.current = { ...activeConversationIdRef.current, [mode]: convId };
    setActiveConversationId((prev) => ({ ...prev, [mode]: convId }));

    const welcomeMsg = createWelcomeMessage(mode, user?.fullName);
    welcomeMsg.conversationId = convId;
    conversationCacheRef.current[convId] = [welcomeMsg];
    messagesRef.current = [welcomeMsg];
    setMessages([welcomeMsg]);

    await persistConversationDoc(newConv);
    await persistMessageDoc(welcomeMsg, convId);

    return convId;
  };

  const switchConversation = async (convId: string) => {
    const uid = auth.currentUser?.uid || user?.id;
    const prevActiveId = activeConversationIdRef.current[companionModeRef.current];
    if (prevActiveId) {
      conversationCacheRef.current[prevActiveId] = messagesRef.current;
    }

    activeConversationIdRef.current = {
      ...activeConversationIdRef.current,
      [companionModeRef.current]: convId,
    };
    setActiveConversationId((prev) => ({ ...prev, [companionModeRef.current]: convId }));

    if (conversationCacheRef.current[convId]) {
      const cached = conversationCacheRef.current[convId];
      messagesRef.current = cached;
      setMessages(cached);
    }
    if (uid) {
      await loadConversationMessages(uid, convId);
    }
  };

  const deleteConversation = async (convId: string) => {
    const uid = auth.currentUser?.uid || user?.id;
    const remaining = (conversations[companionMode] || []).filter((c) => c.id !== convId);

    setConversations((prev) => ({
      ...prev,
      [companionMode]: remaining,
    }));

    if (activeConversationId[companionMode] === convId) {
      const nextActive = remaining[0]?.id || null;
      setActiveConversationId((prev) => ({ ...prev, [companionMode]: nextActive }));
      if (nextActive && uid) {
        await loadConversationMessages(uid, nextActive);
      } else {
        setMessages([createWelcomeMessage(companionMode, user?.fullName)]);
      }
    }

    if (uid && auth.currentUser) {
      try {
        await deleteDoc(doc(db, 'users', uid, 'conversations', convId));
      } catch (err) {
        console.warn('Could not delete conversation doc:', err);
      }
    }
  };

  // House selection
  const selectHouseForConstruction = (houseType: HouseType, name: string) => {
    const newProject: HouseProject = {
      id: 'house_' + Date.now(),
      houseType,
      name,
      bricksUsed: 0,
      totalBricksRequired: 12,
      stage: 'foundation',
      percentage: 0,
      startedAt: new Date().toISOString(),
      reflectionLog: [],
    };
    setCurrentHouse(newProject);
    persistHouseDoc(newProject, true).catch(() => {});
    navigateTo('dashboard');
  };

  // Award Clarity Brick
  const awardClarityBrick = (reason: string) => {
    const nextTotal = totalBricksEarned + 1;
    setTotalBricksEarned(nextTotal);
    playBrickEarnedSound();
    setActiveBrickCelebration({ reason });

    const fbUser = auth.currentUser;
    if (fbUser && firestoreUserReadyRef.current === fbUser.uid) {
      updateDoc(doc(db, 'users', fbUser.uid), {
        totalBricksEarned: nextTotal,
        updatedAt: new Date().toISOString(),
      }).catch((err) => handleFirestoreError(err, OperationType.UPDATE, `users/${fbUser.uid}`));
    }

    if (currentHouse && currentHouse.stage !== 'completed') {
      const newBricksUsed = currentHouse.bricksUsed + 1;
      const totalReq = currentHouse.totalBricksRequired || 12;
      const newPercentage = Math.min(100, Math.round((newBricksUsed / totalReq) * 100));

      const stageIndex = Math.min(
        STAGE_ORDER.length - 1,
        Math.floor((newBricksUsed / totalReq) * (STAGE_ORDER.length - 1))
      );
      const newStage = STAGE_ORDER[stageIndex];
      const isNowCompleted = newBricksUsed >= totalReq;

      const updatedHouse: HouseProject = {
        ...currentHouse,
        bricksUsed: newBricksUsed,
        percentage: newPercentage,
        stage: isNowCompleted ? 'completed' : newStage,
        completedAt: isNowCompleted ? new Date().toISOString() : undefined,
        reflectionLog: [...currentHouse.reflectionLog, reason].slice(-50),
      };

      setCurrentHouse(updatedHouse);
      persistHouseDoc(updatedHouse, false).catch(() => {});

      if (isNowCompleted) {
        confetti({
          particleCount: 160,
          spread: 100,
          origin: { y: 0.6 },
          colors: ['#FDE047', '#E9D5FF', '#A5F3FC', '#F472B6', '#FBBF24'],
        });
        setCompletedHouses((prev) => [...prev, updatedHouse]);
      }
    }
  };

  const clearBrickCelebration = () => {
    setActiveBrickCelebration(null);
  };

  // Memory & Consented Preferences Helpers
  const rememberedContext = user?.preferences?.rememberedContext || [];

  const addRememberedFact = async (fact: string) => {
    if (!fact.trim() || !user) return;
    const existing = user.preferences.rememberedContext || [];
    if (existing.includes(fact.trim())) return;
    const updated = [...existing, fact.trim()].slice(-30);
    updateUserPreferences({ rememberedContext: updated });
  };

  const removeRememberedFact = async (index: number) => {
    if (!user) return;
    const existing = user.preferences.rememberedContext || [];
    const updated = existing.filter((_, i) => i !== index);
    updateUserPreferences({ rememberedContext: updated });
  };

  const clearRememberedContext = async () => {
    if (!user) return;
    updateUserPreferences({ rememberedContext: [] });
  };

  const toggleAutoMoodTracking = async (enabled: boolean) => {
    if (!user) return;
    updateUserPreferences({ autoMoodTrackingEnabled: enabled });
  };

  const setPreferredLanguage = async (lang: string) => {
    if (!user) return;
    updateUserPreferences({ preferredLanguage: lang });
  };

  const deleteMoodRecord = async (moodId: string) => {
    setMoodRecords((prev) => prev.filter((m) => m.id !== moodId));
    const uid = auth.currentUser?.uid || user?.id;
    if (uid && auth.currentUser) {
      deleteDoc(doc(db, 'users', uid, 'moods', moodId)).catch(() => {});
    }
  };

  // Helpers for isolated, sequential chat queue & persistence
  const updateConversationMessages = (
    convId: string,
    updater: (prev: ChatMessage[]) => ChatMessage[]
  ) => {
    const currentViewConvId = activeConversationIdRef.current[companionModeRef.current];
    const baseList =
      currentViewConvId === convId || !currentViewConvId
        ? messagesRef.current
        : conversationCacheRef.current[convId] || [];
    const nextList = updater(baseList);
    conversationCacheRef.current[convId] = nextList;

    if (activeConversationIdRef.current[companionModeRef.current] === convId || !currentViewConvId) {
      messagesRef.current = nextList;
      setMessages(nextList);
    }
  };

  const adjustPendingConvCount = (convId: string, delta: number) => {
    setPendingConvCounts((prev) => {
      const nextCount = Math.max(0, (prev[convId] || 0) + delta);
      if (nextCount === 0) {
        const { [convId]: _removed, ...rest } = prev;
        return rest;
      }
      return { ...prev, [convId]: nextCount };
    });
  };

  const ensureActiveConversationForMode = (mode: CompanionMode): string => {
    const existingId = activeConversationIdRef.current[mode];
    if (existingId) {
      if (!conversationCacheRef.current[existingId]) {
        conversationCacheRef.current[existingId] = messagesRef.current;
      }
      return existingId;
    }

    const uid = auth.currentUser?.uid || user?.id || 'traveler';
    const convId = createUniqueId('conv');
    const modeNames = {
      friend: 'Café Banter',
      soulmate: 'Heartfelt Sanctuary',
      tutor: 'Study Mentorship',
      guide: 'Mentorship & Guidance',
    };
    const title = `${modeNames[mode]} #${(conversationsRef.current[mode]?.length || 0) + 1}`;
    const newConv: ConversationMeta = {
      id: convId,
      userId: uid,
      mode,
      title,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messageCount: messagesRef.current.length || 1,
    };

    const nextConvs = {
      ...conversationsRef.current,
      [mode]: [newConv, ...(conversationsRef.current[mode] || [])],
    };
    conversationsRef.current = nextConvs;
    setConversations(nextConvs);

    activeConversationIdRef.current = {
      ...activeConversationIdRef.current,
      [mode]: convId,
    };
    setActiveConversationId((prev) => ({ ...prev, [mode]: convId }));

    const taggedInitial = messagesRef.current.map((m) =>
      m.conversationId ? m : { ...m, conversationId: convId }
    );
    conversationCacheRef.current[convId] = taggedInitial;
    messagesRef.current = taggedInitial;
    setMessages(taggedInitial);

    persistConversationDoc(newConv).catch(() => {});
    return convId;
  };

  const processSendQueue = async () => {
    if (isProcessingQueueRef.current) return;
    isProcessingQueueRef.current = true;

    try {
      while (sendQueueRef.current.length > 0) {
        const job = sendQueueRef.current.shift()!;
        const targetConvId = job.convId;

        updateConversationMessages(targetConvId, (prev) =>
          updateMessageStatus(prev, job.userMsgId, {
            status: 'generating',
            error: false,
            errorMessage: undefined,
          })
        );

        try {
          const convMessages =
            conversationCacheRef.current[targetConvId] || messagesRef.current;
          const historyPayload = buildApiHistoryForTurn(convMessages, job.userMsgId, 24);

          const requestBody = JSON.stringify({
            message: job.text,
            history: historyPayload,
            mode: job.mode,
            userName: job.userName,
            isMinor: job.isMinor,
            rememberedContext: job.rememberedContext,
            preferredLanguage: job.preferredLanguage,
            houseName: job.houseName,
            houseStage: job.houseStage,
            totalBricksEarned: job.totalBricksEarnedSnapshot,
          });

          const postChatOnce = async (forceRefreshToken = false) => {
            const headers: Record<string, string> = { 'Content-Type': 'application/json' };
            if (auth.currentUser) {
              try {
                const idToken = await auth.currentUser.getIdToken(forceRefreshToken);
                headers['Authorization'] = `Bearer ${idToken}`;
              } catch {
                // ignore token read failure; backend validates when present
              }
            }
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 65_000);
            try {
              const response = await fetch('/api/chat', {
                method: 'POST',
                headers,
                body: requestBody,
                signal: controller.signal,
              });
              const rawBody = await response.text();
              let parsed: any = {};
              try {
                parsed = rawBody ? JSON.parse(rawBody) : {};
              } catch {
                parsed = {};
              }
              return { res: response, data: parsed };
            } finally {
              clearTimeout(timeoutId);
            }
          };

          let { res, data } = await postChatOnce(false);
          if (res.status === 401 && auth.currentUser) {
            ({ res, data } = await postChatOnce(true));
          }

          if (!res.ok || !data || typeof data.reply !== 'string' || !data.reply.trim()) {
            const friendlyError =
              res.status === 401
                ? 'Your session expired. Please sign in again.'
                : res.status === 403 && data?.isMinorRestricted
                ? data.error || 'Soulmate Mode is strictly reserved for users 18+.'
                : res.status === 429 && typeof data?.error === 'string'
                ? data.error
                : "Spashy couldn't connect right now. Please try again.";

            updateConversationMessages(targetConvId, (prev) =>
              updateMessageStatus(prev, job.userMsgId, {
                status: 'failed',
                error: true,
                errorMessage: friendlyError,
              })
            );
            setChatError(friendlyError);
            setLastFailedMessage(job.text);
            setLastFailedMessageId(job.userMsgId);
            continue;
          }

          const replyTime = new Date();
          const botMsg: ChatMessage = {
            id: createUniqueId('bot'),
            requestId: job.requestId,
            conversationId: targetConvId,
            sender: 'spashta',
            text: data.reply.trim(),
            timestamp: replyTime.toISOString(),
            formattedTime: replyTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            mode: job.mode,
            status: 'completed',
            brickAwarded: data.earnedBrick
              ? { reason: data.brickReason || 'You found a moment of genuine clarity!' }
              : undefined,
          };

          let completedUserMsg: ChatMessage | undefined;
          updateConversationMessages(targetConvId, (prev) => {
            const updated = applyCompletedTurn(prev, job.userMsgId, botMsg);
            completedUserMsg = updated.find((m) => m.id === job.userMsgId);
            return updated;
          });

          if (completedUserMsg) {
            persistMessageDoc(completedUserMsg, targetConvId).catch(() => {});
          }
          persistMessageDoc(botMsg, targetConvId).catch(() => {});

          if (data.earnedBrick) {
            awardClarityBrick(data.brickReason || 'Earned through thoughtful reflection.');
          }

          if (data.detectedMood && user?.preferences?.autoMoodTrackingEnabled !== false) {
            addMoodRecord(
              data.detectedMood as MoodType,
              3,
              data.moodContext || `Reflected in ${job.mode} mode`,
              ['chat_reflection'],
              'ai_inferred',
              typeof data.moodConfidence === 'number' ? data.moodConfidence : 0.8,
              data.moodContext || undefined,
              job.mode
            );
          }

          if (data.wellbeingConcern) {
            setWellbeingPrompt({
              id: createUniqueId('wellbeing'),
              triggeredAt: new Date().toISOString(),
              reason: 'I noticed things felt a little heavy just now. Just checking in on you gently.',
              status: 'pending',
            });
          }
        } catch {
          const friendlyError = "Spashy couldn't connect right now. Please try again.";
          updateConversationMessages(targetConvId, (prev) =>
            updateMessageStatus(prev, job.userMsgId, {
              status: 'failed',
              error: true,
              errorMessage: friendlyError,
            })
          );
          setChatError(friendlyError);
          setLastFailedMessage(job.text);
          setLastFailedMessageId(job.userMsgId);
        } finally {
          activeJobMsgIdsRef.current.delete(job.userMsgId);
          adjustPendingConvCount(targetConvId, -1);
        }
      }
    } finally {
      isProcessingQueueRef.current = false;
      if (sendQueueRef.current.length > 0) {
        void processSendQueue();
      }
    }
  };

  // Chat message sending (queued sequentially so rapid & repeated sends never collide)
  const sendMessage = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;

    setChatError(null);
    setLastFailedMessage(null);
    setLastFailedMessageId(null);

    const activeMode = companionModeRef.current;
    const targetConvId = ensureActiveConversationForMode(activeMode);
    const requestId = createUniqueId('req');
    const userMsgId = createUniqueId('usr');
    const now = new Date();

    const userMsg: ChatMessage = {
      id: userMsgId,
      requestId,
      conversationId: targetConvId,
      sender: 'user',
      text: trimmed,
      timestamp: now.toISOString(),
      formattedTime: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      mode: activeMode,
      status: 'sending',
    };

    activeJobMsgIdsRef.current.add(userMsgId);
    adjustPendingConvCount(targetConvId, 1);
    updateConversationMessages(targetConvId, (prev) => [...prev, userMsg]);

    sendQueueRef.current.push({
      requestId,
      userMsgId,
      convId: targetConvId,
      mode: activeMode,
      text: trimmed,
      userName: user?.fullName || 'friend',
      isMinor: !!user?.isMinor,
      rememberedContext: user?.preferences?.rememberedContext || [],
      preferredLanguage: user?.preferences?.preferredLanguage || 'auto',
      houseName: currentHouse?.name || 'Dream Sanctuary',
      houseStage: currentHouse?.stage || 'foundation',
      totalBricksEarnedSnapshot: totalBricksEarned,
    });

    await processSendQueue();
  };

  const retryMessage = async (messageId: string) => {
    if (activeJobMsgIdsRef.current.has(messageId)) return;

    const currentViewConvId = activeConversationIdRef.current[companionModeRef.current];
    const targetMsg =
      messagesRef.current.find((m) => m.id === messageId && m.sender === 'user') ||
      (currentViewConvId
        ? conversationCacheRef.current[currentViewConvId]?.find(
            (m) => m.id === messageId && m.sender === 'user'
          )
        : undefined);

    if (!targetMsg || targetMsg.status !== 'failed') return;

    const retryMode = targetMsg.mode || companionModeRef.current;
    const targetConvId = targetMsg.conversationId || ensureActiveConversationForMode(retryMode);
    const requestId = createUniqueId('req');

    setChatError(null);
    setLastFailedMessage(null);
    setLastFailedMessageId(null);

    activeJobMsgIdsRef.current.add(targetMsg.id);
    adjustPendingConvCount(targetConvId, 1);
    updateConversationMessages(targetConvId, (prev) =>
      updateMessageStatus(prev, targetMsg.id, {
        requestId,
        status: 'sending',
        error: false,
        errorMessage: undefined,
      })
    );

    sendQueueRef.current.push({
      requestId,
      userMsgId: targetMsg.id,
      convId: targetConvId,
      mode: retryMode,
      text: targetMsg.text.trim(),
      userName: user?.fullName || 'friend',
      isMinor: !!user?.isMinor,
      rememberedContext: user?.preferences?.rememberedContext || [],
      preferredLanguage: user?.preferences?.preferredLanguage || 'auto',
      houseName: currentHouse?.name || 'Dream Sanctuary',
      houseStage: currentHouse?.stage || 'foundation',
      totalBricksEarnedSnapshot: totalBricksEarned,
    });

    await processSendQueue();
  };

  const retryLastMessage = async () => {
    const failedCandidate =
      (lastFailedMessageId &&
        messagesRef.current.find((m) => m.id === lastFailedMessageId && m.status === 'failed')) ||
      [...messagesRef.current].reverse().find((m) => m.sender === 'user' && m.status === 'failed');

    if (failedCandidate) {
      await retryMessage(failedCandidate.id);
      return;
    }

    if (lastFailedMessage) {
      const retryText = lastFailedMessage;
      setMessages((prev) => prev.filter((m) => !m.error));
      setLastFailedMessage(null);
      setChatError(null);
      await sendMessage(retryText);
    }
  };

  const clearChatError = () => {
    setChatError(null);
    setLastFailedMessage(null);
    setLastFailedMessageId(null);
  };

  const clearChat = () => {
    const activeConvId = activeConversationIdRef.current[companionModeRef.current];
    if (activeConvId) {
      sendQueueRef.current = sendQueueRef.current.filter((job) => {
        const drop = job.convId === activeConvId;
        if (drop) activeJobMsgIdsRef.current.delete(job.userMsgId);
        return !drop;
      });
      setPendingConvCounts((prev) => {
        const { [activeConvId]: _removed, ...rest } = prev;
        return rest;
      });
    }

    const freshWelcome = [createWelcomeMessage(companionModeRef.current, user?.fullName)];
    if (activeConvId) {
      conversationCacheRef.current[activeConvId] = freshWelcome;
    }
    messagesRef.current = freshWelcome;
    setMessages(freshWelcome);
    setChatError(null);
    setLastFailedMessage(null);
    setLastFailedMessageId(null);

    const fbUser = auth.currentUser;
    if (fbUser && firestoreUserReadyRef.current === fbUser.uid && activeConvId) {
      getDocs(
        query(
          collection(db, 'users', fbUser.uid, 'conversations', activeConvId, 'messages'),
          where('userId', '==', fbUser.uid)
        )
      )
        .then((snap) => {
          if (snap.empty) return;
          const batch = writeBatch(db);
          snap.forEach((d) => batch.delete(d.ref));
          return batch.commit();
        })
        .catch(() => {});
    }
  };

  // Mood Records
  const addMoodRecord = (
    mood: MoodType,
    intensity: number,
    note?: string,
    tags: string[] = [],
    source: MoodRecord['source'] = 'self_checkin',
    confidence?: number,
    context?: string,
    mode: CompanionMode = companionMode
  ) => {
    const newRecord: MoodRecord = {
      id: createUniqueId('mood'),
      timestamp: new Date().toISOString(),
      dateStr: new Date().toISOString().slice(0, 10),
      mood,
      intensity,
      note,
      source,
      confidence,
      context,
      mode,
      tags,
    };
    setMoodRecords((prev) => [...prev, newRecord]);
    persistMoodDoc(newRecord).catch(() => {});

    const recentNegative = moodRecords
      .slice(-4)
      .filter((m) => m.mood === 'overwhelmed' || m.mood === 'anxious' || m.mood === 'tired');
    if (recentNegative.length >= 3 && !wellbeingPrompt) {
      setWellbeingPrompt({
        id: 'wellbeing_pattern_' + Date.now(),
        triggeredAt: new Date().toISOString(),
        reason: "You've been navigating some heavy waves recently. Would you like to pause and check in?",
        status: 'pending',
      });
    }
  };

  const handleWellbeingResponse = (response: 'im_okay' | 'need_talk' | 'take_break' | 'remind_later') => {
    if (wellbeingPrompt) {
      setWellbeingPrompt({
        ...wellbeingPrompt,
        status: 'responded',
        response,
      });

      if (response === 'need_talk') {
        navigateTo('chat');
        const msg: ChatMessage = {
          id: 'wellbeing_followup_' + Date.now(),
          sender: 'spashta',
          text: "I'm right here with you. Take all the time you need. What's sitting most heavily on your shoulders right now?",
          timestamp: new Date().toISOString(),
          formattedTime: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          mode: 'friend',
        };
        setMessages((prev) => [...prev, msg]);
        persistMessageDoc(msg).catch(() => {});
      } else if (response === 'take_break') {
        setAmbientType('chimes');
      }

      setTimeout(() => setWellbeingPrompt(null), 2500);
    }
  };

  const dismissWellbeingPrompt = () => {
    setWellbeingPrompt(null);
  };

  return (
    <AppContext.Provider
      value={{
        currentRoute,
        navigateTo,
        goBack,
        navigationHistory: navHistory,
        user,
        firebaseUser,
        isAuthReady,
        setAuthFlowLocked,
        signUpWithEmailPassword,
        resendEmailVerificationLink,
        refreshAndCheckEmailVerified,
        signInWithPasswordForRecovery,
        sendRecoveryPasswordReset,
        signInWithGoogleForMigration,
        signInWithMigrationToken,
        completeTotpSession,
        registerUser,
        updateUserPreferences,
        logout,
        resetToCleanSlate,
        rememberedContext,
        addRememberedFact,
        removeRememberedFact,
        clearRememberedContext,
        toggleAutoMoodTracking,
        setPreferredLanguage,
        companionMode,
        setCompanionMode,
        conversations,
        activeConversationId,
        createConversation,
        switchConversation,
        deleteConversation,
        messages,
        sendMessage,
        retryMessage,
        retryLastMessage,
        clearChat,
        isAiTyping,
        chatError,
        clearChatError,
        activeBrickCelebration,
        clearBrickCelebration,
        currentHouse,
        completedHouses,
        selectHouseForConstruction,
        totalBricksEarned,
        bricksUsedInCurrentHouse: currentHouse?.bricksUsed || 0,
        moodRecords,
        addMoodRecord,
        deleteMoodRecord,
        wellbeingPrompt,
        handleWellbeingResponse,
        dismissWellbeingPrompt,
        ambientType,
        setAmbientType,
        ambientVolume,
        setAmbientVolume,
        isSpotifyConnected,
        toggleSpotifyConnect,
        spotifyUri,
        setSpotifyUri,
        achievements,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
