/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  waitForPendingWrites,
  collection,
  doc,
  getDocs,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  writeBatch,
  serverTimestamp,
  Firestore,
} from 'firebase/firestore';
import {
  getAuth,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  updatePassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  signOut,
  User,
} from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';
import {
  Member,
  Contribution,
  Family,
  SettingsRates,
  NotificationLog,
  MasterReceipt,
  MasterReceiptStatus,
  ContributionType,
  ComplaintRecord,
  RoleAssignment,
  AppRoleType,
  LoginMethodType,
  UserPresenceRecord,
  DelegatedActivityCategory,
  DelegatedActivityRecord,
  PermissionKey,
} from './types';
import { initialSettings, initialMembers } from './data/initialData';
import { getMembers, saveMembers, addMembersBatch, addContributionsBatch, updateMember, isPendingStatus } from './utils/storage';
import { getEthiopianMonthName, buildPaymentTimestamps } from './utils/ethiopianCalendar';
import { generateLoginToken } from './utils/token';

// Initialize Firebase App
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

/**
 * Initialize Firestore with persistentLocalCache (Offline persistence & multi-tab auto-sync)
 * Uses experimentalForceLongPolling: true so WebChannel streams never stall for 10s behind
 * buffering proxies, VPNs, mobile networks, or sandboxed iframe environments.
 */
function createPersistentFirestoreInstance(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
        experimentalForceLongPolling: true,
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch (err) {
    try {
      return initializeFirestore(
        app,
        {
          localCache: persistentLocalCache(),
          experimentalForceLongPolling: true,
        },
        firebaseConfig.firestoreDatabaseId
      );
    } catch (e2) {
      console.warn('[Firestore] Falling back to standard getFirestore:', e2);
      return getFirestore(app, firebaseConfig.firestoreDatabaseId);
    }
  }
}

export const db: Firestore = createPersistentFirestoreInstance();

async function testConnection(isRetry = false): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (typeof window !== 'undefined' && !isRetry) {
      window.addEventListener('online', () => {
        void testConnection(true);
      }, { once: true });
    }
    return;
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      if (!isRetry) {
        setTimeout(() => {
          void testConnection(true);
        }, 2000);
        return;
      }
      if (typeof navigator === 'undefined' || navigator.onLine) {
        console.error('Please check your Firebase configuration (client is offline).');
      }
    }
  }
}
void testConnection();

// Initialize Firebase Auth
export const auth = getAuth(app);
export { onAuthStateChanged, signOut, signInWithEmailAndPassword, createUserWithEmailAndPassword, updatePassword };

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Google Auth Provider with Gmail scopes
const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('https://mail.google.com/');
googleProvider.addScope('https://www.googleapis.com/auth/gmail.send');
googleProvider.addScope('https://www.googleapis.com/auth/gmail.readonly');
googleProvider.addScope('https://www.googleapis.com/auth/gmail.compose');
googleProvider.addScope('https://www.googleapis.com/auth/gmail.modify');

let isSigningIn = false;
let cachedAccessToken: string | null = null;

export const initGoogleAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    cachedAccessToken = credential?.accessToken || null;
    return { user: result.user, accessToken: cachedAccessToken || '' };
  } catch (error: any) {
    console.error('Google Sign in error:', error);
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const logoutGoogle = async () => {
  const uid = auth.currentUser?.uid;
  if (uid) {
    try {
      await markUserPresenceOffline(uid);
    } catch {}
  }
  await signOut(auth);
  cachedAccessToken = null;
};

/**
 * Send an email using Gmail API with the user's active Google OAuth session
 */
export async function sendGmailMessage(
  to: string,
  subject: string,
  bodyText: string,
  htmlBody?: string
): Promise<any> {
  const token = await getAccessToken();
  if (!token) throw new Error('Gmail access token is missing. Please sign in with Google first.');

  const boundary = 'abarrus_mail_boundary_' + Date.now();
  const rawSubject = `=?utf-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=`;

  const messageParts = [
    `To: ${to}`,
    `Subject: ${rawSubject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 7bit',
    '',
    bodyText,
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 7bit',
    '',
    htmlBody || `<div style="font-family: sans-serif; line-height: 1.6;">${bodyText.replace(/\n/g, '<br/>')}</div>`,
    '',
    `--${boundary}--`,
  ];

  const rawMessage = messageParts.join('\r\n');
  const base64Encoded = btoa(unescape(encodeURIComponent(rawMessage)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: base64Encoded }),
  });

  if (!response.ok) {
    const errData = await response.json().catch(() => ({}));
    throw new Error(errData.error?.message || `Gmail API returned ${response.status}`);
  }

  return response.json();
}

// -------------------------------------------------------------
// FIRESTORE COLLECTIONS
// -------------------------------------------------------------
export const MEMBERS_COLLECTION = 'members';
export const CONTRIBUTIONS_COLLECTION = 'contributions';
export const FAMILIES_COLLECTION = 'families';
export const SETTINGS_COLLECTION = 'settings';
export const COMPLAINTS_COLLECTION = 'complaints';
export const RECEIPTS_COLLECTION = 'receipts';
export const TELEGRAM_USERS_COLLECTION = 'telegramUsers';
export const NOTIFICATION_LOGS_COLLECTION = 'notificationLogs';
export const MASTER_RECEIPTS_COLLECTION = 'masterReceipts';
export const ROLE_ASSIGNMENTS_COLLECTION = 'roleAssignments';
export const ROLE_MANAGERS_COLLECTION = 'roleManagers';
export const USER_PRESENCE_COLLECTION = 'user_presence';
export const DELEGATED_ACTIVITIES_COLLECTION = 'delegated_activities';

/**
 * 1. QUERY CODE USED FOR MEMBER LOGIN BY TOKEN OR ID OR PHONE
 * Look up a member by their unique secure loginToken, document ID, or phone number
 */
export async function getMemberByLoginToken(tokenOrId: string): Promise<Member | null> {
  if (!tokenOrId || typeof tokenOrId !== 'string' || !tokenOrId.trim()) {
    return null;
  }
  const clean = tokenOrId.trim();
  const cleanUpper = clean.toUpperCase();

  // A. Try matching by loginToken in Firestore
  try {
    const membersRef = collection(db, MEMBERS_COLLECTION);
    const qToken = query(membersRef, where('loginToken', '==', clean));
    const snapToken = await getDocs(qToken);
    if (!snapToken.empty) {
      const d = snapToken.docs[0];
      return { id: d.id, ...d.data() } as Member;
    }
  } catch (err) {
    console.warn('[Firestore] Query by loginToken notice:', err);
  }

  // B. Try direct document ID lookup in Firestore (e.g. MEM-001, MEM-030)
  try {
    const directDoc = await getDoc(doc(db, MEMBERS_COLLECTION, cleanUpper));
    if (directDoc.exists()) {
      return { id: directDoc.id, ...directDoc.data() } as Member;
    }
    if (clean !== cleanUpper) {
      const directDocRaw = await getDoc(doc(db, MEMBERS_COLLECTION, clean));
      if (directDocRaw.exists()) {
        return { id: directDocRaw.id, ...directDocRaw.data() } as Member;
      }
    }
  } catch (err) {
    console.warn('[Firestore] Query by doc ID notice:', err);
  }

  // C. Try matching by phone number in Firestore (supports global and local formats)
  try {
    const phoneMatch = await getMemberByPhone(clean);
    if (phoneMatch) {
      return phoneMatch;
    }
  } catch (err) {
    console.warn('[Firestore] Query by phone notice:', err);
  }

  // D. Fallback to local storage (instant offline & synchronous cache)
  try {
    const localMembers = getMembers();
    const localMatch = localMembers.find((m) => {
      if (m.loginToken && m.loginToken === clean) return true;
      if (m.id.toUpperCase() === cleanUpper) return true;
      if (m.phone) {
        const pClean = m.phone.replace(/[^0-9]/g, '');
        const qClean = clean.replace(/[^0-9]/g, '');
        if (m.phone === clean || (qClean.length >= 7 && pClean.endsWith(qClean))) return true;
      }
      return false;
    });
    if (localMatch) {
      return localMatch;
    }
  } catch (err) {
    console.warn('[LocalStorage] Fallback search notice:', err);
  }

  // E. Fallback to initial seed members
  const seedMatch = initialMembers.find((m) => {
    if (m.id.toUpperCase() === cleanUpper) return true;
    if (m.phone) {
      const pClean = m.phone.replace(/[^0-9]/g, '');
      const qClean = clean.replace(/[^0-9]/g, '');
      if (m.phone === clean || (qClean.length >= 7 && pClean.endsWith(qClean))) return true;
    }
    return false;
  });
  if (seedMatch) {
    return seedMatch;
  }

  return null;
}

/**
 * Validates whether a phone number matches local Ethiopian or global international format.
 * - Local Ethiopian: 10 digits starting with 09 or 07 (or 9 digits starting with 9 or 7)
 * - Global International: starts with '+' (E.164 format, 7 to 15 digits) or '00', or 9 to 15 digits
 */
export function isValidPhoneNumber(rawPhone: string): boolean {
  if (!rawPhone) return false;
  const trimmed = String(rawPhone).trim().replace(/[\s()\-.]/g, '');
  if (!trimmed) return false;

  // 1. Local Ethiopian 10 digits: 09... or 07...
  if (/^(09|07)\d{8}$/.test(trimmed)) return true;

  // 2. Ethiopian without leading 0 (9 digits: 9... or 7...)
  if (/^(9|7)\d{8}$/.test(trimmed)) return true;

  // 3. Ethiopian international with +251
  if (/^\+251(9|7)\d{8}$/.test(trimmed)) return true;

  // 4. Ethiopian international with 251
  if (/^251(9|7)\d{8}$/.test(trimmed)) return true;

  // 5. Global international format starting with '+' (ITU E.164: + followed by 7 to 15 digits)
  if (/^\+[1-9]\d{6,14}$/.test(trimmed)) return true;

  // 6. Global international starting with '00'
  if (/^00[1-9]\d{6,14}$/.test(trimmed)) return true;

  // 7. Standard digit sequence between 8 and 15 digits
  if (/^\d{8,15}$/.test(trimmed)) return true;

  return false;
}

/**
 * Normalize phone numbers with STRICT BACKWARD COMPATIBILITY:
 * - Local Ethiopian (09... or 07...): STRICTLY kept as "09..." / "07...". NEVER force-converted to +251...
 * - Ethiopian 9 digits (9... or 7...): prepends 0 -> "09..." / "07..."
 * - International starting with '+': keeps '+' followed by digits (e.g. +966501234567, +12025550123)
 * - International starting with '00': converts '00' to '+' (e.g. 00966... -> +966...)
 */
export function normalizePhoneNumber(rawPhone: string): string {
  if (!rawPhone) return '';
  const trimmed = String(rawPhone).trim().replace(/[\s()\-.]/g, '');
  if (!trimmed) return '';

  // 1. If it starts with '+', keep the '+' followed by digits
  if (trimmed.startsWith('+')) {
    const digitsOnly = trimmed.slice(1).replace(/\D/g, '');
    return '+' + digitsOnly;
  }

  // 2. If it starts with '00', convert to '+' international format
  if (trimmed.startsWith('00') && trimmed.length > 4) {
    const digitsOnly = trimmed.slice(2).replace(/\D/g, '');
    return '+' + digitsOnly;
  }

  // 3. Ethiopian 10-digit format (09... or 07...): STRICTLY preserve leading 09/07, DO NOT convert to +251
  if (trimmed.length === 10 && (trimmed.startsWith('09') || trimmed.startsWith('07'))) {
    return trimmed;
  }

  // 4. Ethiopian 9-digit format (9... or 7...): prepend 0 -> 09... / 07...
  if (trimmed.length === 9 && (trimmed.startsWith('9') || trimmed.startsWith('7'))) {
    return '0' + trimmed;
  }

  // 5. If it starts with 251 and has 12 digits (e.g. 251912345678)
  if (trimmed.startsWith('251') && trimmed.length === 12) {
    return '+' + trimmed;
  }

  // 6. Default clean string
  return trimmed;
}

/**
 * Creates dummy email from phone number (<cleanPhone>@abarrus.local).
 * - If user enters "0912345678", generates "0912345678@abarrus.local"
 * - If user enters "+966501234567", strips the "+" sign and generates "966501234567@abarrus.local"
 */
export function getDummyEmailFromPhone(phone: string): string {
  if (!phone) return '';
  const normalized = normalizePhoneNumber(phone);
  // Strip '+' sign, spaces, hyphens, and parentheses
  const clean = String(normalized)
    .trim()
    .replace(/^\+/, '')
    .replace(/[\s()\-.]/g, '');
  return `${clean}@abarrus.local`;
}

/**
 * Returns candidate search variations for smart phone lookup in Firestore.
 * Prioritizes the exact input typed by the user as candidate #1!
 */
export function getPhoneNumberVariations(phone: string): string[] {
  if (!phone) return [];
  const trimmed = String(phone).trim().replace(/[\s()\-.]/g, '');
  if (!trimmed) return [];

  const variations: string[] = [];
  const add = (v: string) => {
    if (v && !variations.includes(v)) {
      variations.push(v);
    }
  };

  // 1. Prioritize what the user typed (and normalized) as candidate #1
  const norm = normalizePhoneNumber(trimmed);
  add(trimmed);
  add(norm);

  // 2. Ethiopian variations
  // If user typed "09..." or "07..." (10 digits)
  if (trimmed.length === 10 && (trimmed.startsWith('09') || trimmed.startsWith('07'))) {
    const nine = trimmed.slice(1);
    add(`+251${nine}`);
    add(`251${nine}`);
    add(nine);
  }
  // If user typed "+2519..." or "+2517..."
  else if (trimmed.startsWith('+251') && trimmed.length >= 12) {
    const nine = trimmed.slice(4);
    add(`0${nine}`);
    add(`251${nine}`);
    add(nine);
  }
  // If user typed "2519..." or "2517..."
  else if (trimmed.startsWith('251') && trimmed.length === 12) {
    const nine = trimmed.slice(3);
    add(`+251${nine}`);
    add(`0${nine}`);
    add(nine);
  }
  // If user typed 9 digits "9..." or "7..."
  else if (trimmed.length === 9 && (trimmed.startsWith('9') || trimmed.startsWith('7'))) {
    add(`0${trimmed}`);
    add(`+251${trimmed}`);
    add(`251${trimmed}`);
  }
  // 3. Global International variations (e.g. +966..., 00966...)
  else if (trimmed.startsWith('+')) {
    const withoutPlus = trimmed.slice(1);
    add(withoutPlus);
    add(`00${withoutPlus}`);
  } else if (trimmed.startsWith('00')) {
    const without00 = trimmed.slice(2);
    add(`+${without00}`);
    add(without00);
  } else if (trimmed.length >= 10) {
    add(`+${trimmed}`);
  }

  return variations;
}

/**
 * Formats password for Firebase Auth.
 * Default password is the last 4 digits of the phone number.
 * To satisfy Firebase Auth's minimum 6-character requirement while keeping the user's password strictly 4 digits,
 * we pad with prefix `ab_` behind the scenes if length < 6.
 */
export function formatAuthPassword(enteredPassword?: string, phone?: string): string {
  let pass = (enteredPassword || '').trim();
  if (!pass && phone) {
    const digitsOnly = String(phone).replace(/\D/g, '');
    pass = digitsOnly.slice(-4) || '1234';
  }
  if (pass.length < 6) {
    return `ab_${pass}`;
  }
  return pass;
}

/**
 * Smart look up member in Firestore by phone number.
 * Searches with smart fallback across candidate variations:
 * - If user typed "0912345678", checks "0912345678" first
 * - If user typed "+251912345678", checks "+251912345678" first
 * - If not found, checks alternate format (09... vs +251...) before throwing not found error
 * - Supports any global international number (e.g. +966..., +1..., +44...)
 */
export async function getMemberByPhone(phone: string): Promise<Member | null> {
  const variations = getPhoneNumberVariations(phone);
  if (variations.length === 0) return null;

  try {
    const membersRef = collection(db, MEMBERS_COLLECTION);

    // 1. Check indexed query for each variation in priority order
    for (const candidate of variations) {
      const q1 = query(membersRef, where('phone', '==', candidate));
      const snap1 = await getDocs(q1);
      if (!snap1.empty) {
        const d = snap1.docs[0];
        const data = d.data() as any;
        return { ...data, id: d.id, phone: data.phone || candidate, phoneNumber: data.phoneNumber || candidate } as unknown as Member;
      }

      const q2 = query(membersRef, where('phoneNumber', '==', candidate));
      const snap2 = await getDocs(q2);
      if (!snap2.empty) {
        const d = snap2.docs[0];
        const data = d.data() as any;
        return { ...data, id: d.id, phone: data.phone || candidate, phoneNumber: data.phoneNumber || candidate } as unknown as Member;
      }
    }

    // 2. Secondary scan across all docs in case spaces/formatting in Firestore differed
    const allSnap = await getDocs(membersRef);
    for (const d of allSnap.docs) {
      const m = d.data() as any;
      const raw = m.phone || m.phoneNumber;
      if (!raw) continue;
      const rawTrimmed = String(raw).trim().replace(/[\s()\-.]/g, '');
      const rawNorm = normalizePhoneNumber(rawTrimmed);
      if (variations.includes(rawTrimmed) || variations.includes(rawNorm)) {
        return { ...m, id: d.id, phone: m.phone || rawNorm, phoneNumber: m.phoneNumber || rawNorm } as unknown as Member;
      }
    }
  } catch (err) {
    console.warn('[Firestore] Phone lookup notice:', err);
  }

  // 3. Fallback to local storage
  try {
    const localList = getMembers();
    const foundLocal = localList.find((m) => {
      const raw = m.phone || (m as any).phoneNumber;
      if (!raw) return false;
      const rawTrimmed = String(raw).trim().replace(/[\s()\-.]/g, '');
      const rawNorm = normalizePhoneNumber(rawTrimmed);
      return variations.includes(rawTrimmed) || variations.includes(rawNorm);
    });
    if (foundLocal) {
      return { ...foundLocal, phone: foundLocal.phone || variations[0], phoneNumber: (foundLocal as any).phoneNumber || variations[0] };
    }
  } catch {}

  // 4. Fallback to initial seed members
  const foundInit = initialMembers.find((m) => {
    const raw = m.phone || (m as any).phoneNumber;
    if (!raw) return false;
    const rawTrimmed = String(raw).trim().replace(/[\s()\-.]/g, '');
    const rawNorm = normalizePhoneNumber(rawTrimmed);
    return variations.includes(rawTrimmed) || variations.includes(rawNorm);
  });
  return foundInit ? { ...foundInit, phone: foundInit.phone || variations[0], phoneNumber: (foundInit as any).phoneNumber || variations[0] } : null;
}

/**
 * Map Firebase Auth UID to the member document in Firestore and persist phone number
 */
export async function mapAuthUidToMember(memberId: string, authUid: string, phone?: string): Promise<void> {
  const cleanPhone = phone ? normalizePhoneNumber(phone) : '';
  const path = `${MEMBERS_COLLECTION}/${memberId}`;

  try {
    const updatePayload: Record<string, any> = {
      authUid: authUid,
      updatedAt: new Date().toISOString(),
    };
    if (cleanPhone) {
      updatePayload.phone = String(cleanPhone);
      updatePayload.phoneNumber = String(cleanPhone);
    }
    // Use setDoc with merge: true to avoid 'No document to update' failure if doc doesn't exist yet
    await setDoc(doc(db, MEMBERS_COLLECTION, memberId), updatePayload, { merge: true });
    console.log(`[Firestore] Successfully saved phone ${cleanPhone} and authUid ${authUid} for member ${memberId}`);
  } catch (err) {
    console.error(`[Firestore Error mapping authUid/phone for member ${memberId}]:`, err);
    handleFirestoreError(err, OperationType.WRITE, path);
  }

  // Also keep local storage synchronized
  try {
    const localList = getMembers();
    const idx = localList.findIndex((m) => m.id === memberId);
    if (idx !== -1) {
      if (cleanPhone) {
        localList[idx].phone = cleanPhone;
      }
      localList[idx].authUid = authUid;
      saveMembers(localList);
    }
  } catch {}
}

/**
 * Look up member in Firestore by Firebase Auth UID or Phone (checks all variations)
 */
export async function getMemberByAuthUidOrPhone(authUid: string, phone?: string): Promise<Member | null> {
  const variations = phone ? getPhoneNumberVariations(phone) : [];

  try {
    const membersRef = collection(db, MEMBERS_COLLECTION);

    // 1. Try querying by authUid
    if (authUid) {
      const qUid = query(membersRef, where('authUid', '==', authUid));
      const snapUid = await getDocs(qUid);
      if (!snapUid.empty) {
        const d = snapUid.docs[0];
        const data = d.data();
        return { ...data, id: d.id } as unknown as Member;
      }
    }

    // 2. Try querying by candidate phone variations
    for (const candidate of variations) {
      const qPhone = query(membersRef, where('phone', '==', candidate));
      const snapPhone = await getDocs(qPhone);
      if (!snapPhone.empty) {
        const d = snapPhone.docs[0];
        return { ...d.data(), id: d.id } as unknown as Member;
      }

      const qPhone2 = query(membersRef, where('phoneNumber', '==', candidate));
      const snapPhone2 = await getDocs(qPhone2);
      if (!snapPhone2.empty) {
        const d = snapPhone2.docs[0];
        return { ...d.data(), id: d.id } as unknown as Member;
      }
    }

    // 3. Scan all docs if needed
    if (variations.length > 0) {
      const allSnap = await getDocs(membersRef);
      for (const d of allSnap.docs) {
        const m = d.data() as any;
        const raw = m.phone || m.phoneNumber;
        if (!raw) continue;
        const rawTrimmed = String(raw).trim().replace(/[\s()\-.]/g, '');
        const rawNorm = normalizePhoneNumber(rawTrimmed);
        if (variations.includes(rawTrimmed) || variations.includes(rawNorm)) {
          return { ...m, id: d.id } as unknown as Member;
        }
      }
    }
  } catch (err) {
    console.warn('[Firestore] Lookup by UID/Phone notice:', err);
  }

  // Fallback to local storage
  try {
    const localList = getMembers();
    if (authUid) {
      const foundByUid = localList.find((m) => m.authUid === authUid);
      if (foundByUid) return foundByUid;
    }
    if (variations.length > 0) {
      const foundByPhone = localList.find((m) => {
        const raw = m.phone || (m as any).phoneNumber;
        if (!raw) return false;
        const rawTrimmed = String(raw).trim().replace(/[\s()\-.]/g, '');
        const rawNorm = normalizePhoneNumber(rawTrimmed);
        return variations.includes(rawTrimmed) || variations.includes(rawNorm);
      });
      if (foundByPhone) return foundByPhone;
    }
  } catch {}

  // Fallback to initialMembers
  if (variations.length > 0) {
    const foundInit = initialMembers.find((m) => {
      const raw = m.phone || (m as any).phoneNumber;
      if (!raw) return false;
      const rawTrimmed = String(raw).trim().replace(/[\s()\-.]/g, '');
      const rawNorm = normalizePhoneNumber(rawTrimmed);
      return variations.includes(rawTrimmed) || variations.includes(rawNorm);
    });
    if (foundInit) return foundInit;
  }

  return null;
}

/**
 * Member Phone + Password Authentication (Auto-Register on first login)
 * - Verifies phone exists in Firestore members collection (checking variations)
 * - Uses dummy email <cleanPhone>@abarrus.local
 * - Default password is the last 4 digits of phone
 * - Supports global international numbers (e.g. +966...) as well as local Ethiopian (09...)
 * - Preserves existing "09..." format for backward compatibility
 */
export async function loginOrRegisterMemberWithPhone(
  phone: string,
  passwordInput?: string
): Promise<{ member: Member; user: User; isNewRegistration: boolean }> {
  const cleanPhone = normalizePhoneNumber(phone);
  if (!cleanPhone) {
    throw new Error('እባክዎ ትክክለኛ ስልክ ቁጥር ያስገቡ (Please enter a valid phone number)');
  }

  // 1. Verify that this phone number exists in the Firestore members collection (smart lookup)
  const member = await getMemberByPhone(cleanPhone);
  if (!member) {
    throw new Error(
      'ይህ ስልክ ቁጥር በማህበሩ አልተመዘገበም። እባክዎ አድሚኑን ያነጋግሩ። (This phone number is not registered in the association. Please contact the Admin.)'
    );
  }

  // Primary dummy email from typed phone (Requirement 3: strip '+' if present)
  const primaryDummyEmail = getDummyEmailFromPhone(cleanPhone);
  // Alternate dummy email from member's stored phone in Firestore (if different)
  const storedDummyEmail = member.phone ? getDummyEmailFromPhone(member.phone) : primaryDummyEmail;

  const digitsOnly = cleanPhone.replace(/\D/g, '');
  const defaultLast4 = digitsOnly.slice(-4) || '1234';
  const effectivePass = passwordInput && passwordInput.trim().length > 0 ? passwordInput.trim() : defaultLast4;
  const authPass = formatAuthPassword(effectivePass, cleanPhone);

  // 2. Try to Sign In with Firebase Auth
  // We try primary email first; if not found, we also check storedDummyEmail
  const emailsToTry = [primaryDummyEmail];
  if (storedDummyEmail && storedDummyEmail !== primaryDummyEmail) {
    emailsToTry.push(storedDummyEmail);
  }

  let lastSignInErr: any = null;
  for (const email of emailsToTry) {
    try {
      const userCredential = await signInWithEmailAndPassword(auth, email, authPass);
      try {
        await updateProfile(userCredential.user, { displayName: member.fullName });
      } catch {}

      // Preserve member's phone number as stored if already present, or use cleanPhone
      if (!member.phone) {
        member.phone = cleanPhone;
        (member as any).phoneNumber = cleanPhone;
      }
      member.authUid = userCredential.user.uid;
      await mapAuthUidToMember(member.id, userCredential.user.uid, member.phone || cleanPhone);
      await saveMemberToFirestore(member);
      return { member, user: userCredential.user, isNewRegistration: false };
    } catch (err: any) {
      lastSignInErr = err;
      const code = err?.code || '';
      // If wrong password on existing account, don't try alternate email, throw immediately
      if (code === 'auth/wrong-password') {
        throw new Error(
          'የይለፍ ቃል የተሳሳተ ነው። ነባሪ የይለፍ ቃልዎ የስልክ ቁጥርዎ የመጨረሻ 4 አሃዞች ናቸው። (Incorrect password. Your default password is the last 4 digits of your phone number.)'
        );
      }
    }
  }

  // 3. If account doesn't exist under either email, auto-register them
  const errCode = lastSignInErr?.code || '';
  if (
    errCode === 'auth/user-not-found' ||
    errCode === 'auth/invalid-credential' ||
    errCode === 'auth/invalid-email'
  ) {
    // Choose creation email: prefer primaryDummyEmail
    const createEmail = primaryDummyEmail;
    try {
      const createCredential = await createUserWithEmailAndPassword(auth, createEmail, authPass);
      try {
        await updateProfile(createCredential.user, { displayName: member.fullName });
      } catch {}

      if (!member.phone) {
        member.phone = cleanPhone;
        (member as any).phoneNumber = cleanPhone;
      }
      member.authUid = createCredential.user.uid;
      await mapAuthUidToMember(member.id, createCredential.user.uid, member.phone || cleanPhone);
      await saveMemberToFirestore(member);
      return { member, user: createCredential.user, isNewRegistration: true };
    } catch (createErr: any) {
      if (createErr?.code === 'auth/email-already-in-use') {
        throw new Error(
          'የይለፍ ቃል የተሳሳተ ነው። ነባሪ የይለፍ ቃልዎ የስልክ ቁጥርዎ የመጨረሻ 4 አሃዞች ናቸው። (Incorrect password. Your default password is the last 4 digits of your phone number.)'
        );
      }
      if (createErr?.code === 'auth/weak-password') {
        const strongPass = `abarrus_${defaultLast4}`;
        const retryCred = await createUserWithEmailAndPassword(auth, createEmail, strongPass);
        try {
          await updateProfile(retryCred.user, { displayName: member.fullName });
        } catch {}

        if (!member.phone) {
          member.phone = cleanPhone;
          (member as any).phoneNumber = cleanPhone;
        }
        member.authUid = retryCred.user.uid;
        await mapAuthUidToMember(member.id, retryCred.user.uid, member.phone || cleanPhone);
        await saveMemberToFirestore(member);
        return { member, user: retryCred.user, isNewRegistration: true };
      }
      throw createErr;
    }
  }

  if (errCode === 'auth/wrong-password') {
    throw new Error(
      'የይለፍ ቃል የተሳሳተ ነው። ነባሪ የይለፍ ቃልዎ የስልክ ቁጥርዎ የመጨረሻ 4 አሃዞች ናቸው። (Incorrect password. Your default password is the last 4 digits of your phone number.)'
    );
  }

  if (errCode === 'auth/too-many-requests') {
    throw new Error(
      'በጣም ብዙ ሙከራዎች ተደርገዋል። እባክዎ ትንሽ ቆይተው እንደገና ይሞክሩ። (Too many attempts. Please try again later.)'
    );
  }

  throw lastSignInErr;
}

/**
 * Update the current authenticated member's password in Firebase Auth.
 * If auth/requires-recent-login occurs, throws specific error so UI can prompt re-login.
 */
export async function updateCurrentMemberPassword(newPassword: string): Promise<{ success: boolean; message: string }> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('ተጠቃሚው አልገባም። እባክዎ አስቀድመው ይግቡ። (No authenticated user found. Please log in first.)');
  }

  if (!newPassword || newPassword.length < 6) {
    throw new Error('የይለፍ ቃል ቢያንስ 6 ፊደላት/ቁጥሮች መሆን አለበት። (Password must be at least 6 characters long.)');
  }

  try {
    await updatePassword(currentUser, newPassword);
    return { success: true, message: 'Password updated successfully!' };
  } catch (error: any) {
    console.error('[FirebaseAuth] updatePassword error:', error);
    if (error.code === 'auth/requires-recent-login') {
      throw new Error('auth/requires-recent-login');
    }
    throw error;
  }
}

/**
 * Save a complaint/inquiry directly to Firestore complaints collection
 */
export async function saveComplaintToFirestore(complaint: {
  id?: string;
  memberId: string;
  memberName: string;
  category: string;
  message: string;
  phone?: string;
}): Promise<string> {
  const cleanId = String(complaint.memberId || 'MEM').replace(/[^a-zA-Z0-9_-]/g, '_');
  const complaintId = (complaint.id && complaint.id.trim()) || `comp_${Date.now()}_${cleanId}`;
  const nowIso = new Date().toISOString();

  await safeClientFirestoreWrite(
    () =>
      setDoc(
        doc(db, COMPLAINTS_COLLECTION, complaintId),
        {
          id: complaintId,
          memberId: complaint.memberId,
          firstName: complaint.memberName,
          memberName: complaint.memberName,
          category: complaint.category,
          complaintText: `[${complaint.category}] ${complaint.message}`,
          phone: complaint.phone || '',
          status: 'open',
          isReadByAdmin: false,
          createdAt: nowIso,
          source: 'member_portal',
        },
        { merge: true }
      ),
    `saving complaint ${complaintId}`
  );

  return complaintId;
}

/**
 * Fetch all members live from Firestore (never from demo arrays or localStorage)
 */
export async function getMembersFromFirestore(): Promise<Member[]> {
  try {
    const snap = await getDocs(collection(db, MEMBERS_COLLECTION));
    return snap.docs.map((d) => {
      const data = d.data() as any;
      const rawPhone = data.phone || data.phoneNumber || '';
      const cleanPhone = normalizePhoneNumber(rawPhone);
      return {
        ...data,
        id: d.id,
        phone: cleanPhone || data.phone || '',
        phoneNumber: cleanPhone || data.phoneNumber || '',
      } as Member;
    });
  } catch (err) {
    console.error('Error reading members from Firestore:', err);
    return [];
  }
}

/**
 * Fetch all contributions live from Firestore
 */
export async function getContributionsFromFirestore(): Promise<Contribution[]> {
  try {
    const snap = await getDocs(collection(db, CONTRIBUTIONS_COLLECTION));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Contribution));
  } catch (err) {
    console.error('Error reading contributions from Firestore:', err);
    return [];
  }
}

/**
 * Fetch ONLY a specific member's contributions from Firestore
 */
export async function getMemberContributionsFromFirestore(memberId: string): Promise<Contribution[]> {
  try {
    const q = query(collection(db, CONTRIBUTIONS_COLLECTION), where('memberId', '==', memberId));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Contribution));
  } catch (err) {
    console.error(`Error reading contributions for member ${memberId}:`, err);
    return [];
  }
}

/**
 * Fetch all families live from Firestore
 */
export async function getFamiliesFromFirestore(): Promise<Family[]> {
  try {
    const snap = await getDocs(collection(db, FAMILIES_COLLECTION));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() } as Family));
  } catch (err) {
    console.error('Error reading families from Firestore:', err);
    return [];
  }
}

function normalizeLeaderEntry(raw: any, fallbackRoleTitle: string) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const resolvedName = String(obj.fullName || obj.name || '').trim();
  const resolvedPhone = String(obj.phoneNumber ?? obj.phone ?? '').trim();
  const resolvedTelegram = String(obj.telegramUsername ?? obj.telegram ?? '').trim();
  return {
    ...obj,
    name: resolvedName,
    fullName: resolvedName,
    memberId: obj.memberId ? String(obj.memberId) : '',
    phone: resolvedPhone,
    phoneNumber: resolvedPhone,
    telegram: resolvedTelegram,
    telegramUsername: resolvedTelegram,
    roleTitle: String(obj.roleTitle || fallbackRoleTitle),
  };
}

export function normalizeSettingsData(raw: any): SettingsRates {
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawLead = src.leadership && typeof src.leadership === 'object' ? src.leadership : {};
  const hasExplicitFlag = typeof src.gen6Rate200Fixed === 'boolean' ? src.gen6Rate200Fixed : false;
  const mergedGenPayment = {
    ...initialSettings.generationPayment,
    ...(src.generationPayment || {}),
  };
  if (!hasExplicitFlag && Number(mergedGenPayment[6]) === 250) {
    mergedGenPayment[6] = 200;
  }
  return {
    ...initialSettings,
    ...src,
    gen6Rate200Fixed: hasExplicitFlag || Object.keys(src).length === 0 ? true : false,
    generationPayment: mergedGenPayment,
    monthlyRate: {
      ...initialSettings.monthlyRate,
      ...(src.monthlyRate || {}),
    },
    spouseMonthlyRate: Number(src.spouseMonthlyRate ?? initialSettings.spouseMonthlyRate ?? 100),
    associationInfo: {
      ...initialSettings.associationInfo,
      ...(src.associationInfo || {}),
    },
    leadership: {
      executive: normalizeLeaderEntry(
        rawLead.executive || initialSettings.leadership.executive,
        'የማህበሩ ስራ አስፈፃሚ'
      ),
      secretary: normalizeLeaderEntry(
        rawLead.secretary || initialSettings.leadership.secretary,
        'የማህበሩ ጸሀፊ'
      ),
      financeOfficer: normalizeLeaderEntry(
        rawLead.financeOfficer || initialSettings.leadership.financeOfficer,
        'የማህበሩ ፋይናንስ ሀላፊ'
      ),
    },
    automationSettings: {
      ...initialSettings.automationSettings,
      ...(src.automationSettings || {}),
    },
  };
}

/**
 * Fetch association settings live from Firestore
 */
export async function getSettingsFromFirestore(): Promise<SettingsRates> {
  try {
    const docRef = doc(db, SETTINGS_COLLECTION, 'rates');
    const docSnap = await getDoc(docRef);
    if (docSnap.exists()) {
      const raw = docSnap.data();
      const normalized = normalizeSettingsData(raw);
      if (!raw?.gen6Rate200Fixed && Number(raw?.generationPayment?.[6]) === 250) {
        normalized.gen6Rate200Fixed = true;
        void safeClientFirestoreWrite(
          () =>
            setDoc(
              docRef,
              {
                generationPayment: {
                  ...normalized.generationPayment,
                  6: 200,
                },
                gen6Rate200Fixed: true,
              },
              { merge: true }
            ),
          'migrating generation 6 rate from 250 to 200'
        );
      }
      return normalized;
    }
  } catch (err) {
    console.error('Error reading settings from Firestore:', err);
  }
  return normalizeSettingsData(initialSettings);
}

/**
 * Real-time listener for association settings & leadership appointments in Firestore
 */
export function subscribeToSettings(
  onData: (settings: SettingsRates) => void,
  onError?: (err: Error) => void
): () => void {
  const docRef = doc(db, SETTINGS_COLLECTION, 'rates');
  return onSnapshot(
    docRef,
    { includeMetadataChanges: true },
    (docSnap) => {
      if (docSnap.metadata.fromCache && !docSnap.exists()) {
        return;
      }
      if (docSnap.exists()) {
        onData(normalizeSettingsData(docSnap.data()));
      }
    },
    (err) => {
      logSnapshotError(err, OperationType.GET, `${SETTINGS_COLLECTION}/rates`);
      if (onError) onError(err);
    }
  );
}

/**
 * Recursively sanitizes data before sending to Firestore by removing any `undefined` values.
 * Firestore strictly rejects documents containing `undefined` properties.
 */
export function sanitizeForFirestore<T>(data: T): T {
  if (data === null || data === undefined) {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  if (typeof data === 'object' && !(data instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) {
        cleaned[key] = sanitizeForFirestore(value);
      }
    }
    return cleaned as T;
  }
  return data;
}

/**
 * Helper to safely perform client Firestore writes with persistent local cache support and quota handling
 */
async function safeClientFirestoreWrite(operation: () => Promise<void>, actionDesc: string): Promise<boolean> {
  try {
    await operation();
    return true;
  } catch (err: any) {
    const isOffline = typeof navigator !== 'undefined' && !navigator.onLine;
    const isQuota =
      err?.code === 'resource-exhausted' ||
      err?.code === 8 ||
      String(err?.message || '').includes('RESOURCE_EXHAUSTED') ||
      String(err?.message || '').includes('Quota limit exceeded');

    if (isOffline) {
      console.info(
        `[Firestore Offline Cache] ${actionDesc} saved in local persistent cache. Auto-sync will complete when connected.`
      );
      return true;
    }

    if (isQuota) {
      console.warn(
        `[Firestore Quota Notice] Daily write quota reached during ${actionDesc}. Data is safely stored in local memory and will sync when quota resets.`
      );
    } else {
      console.error(`[Firestore Error during ${actionDesc}]:`, err);
    }
    return false;
  }
}

/**
 * Wait for all local offline writes to be committed to cloud Firestore
 */
export async function waitForPendingFirestoreWrites(): Promise<void> {
  try {
    await waitForPendingWrites(db);
  } catch (err) {
    console.info('[Firestore] waitForPendingWrites notice:', err);
  }
}

export type FirestoreSyncStatus = 'online' | 'offline' | 'syncing';

/**
 * Subscribe to network and Firestore sync state
 */
export function subscribeToSyncState(callback: (status: FirestoreSyncStatus) => void): () => void {
  let isListening = true;

  const checkSync = async () => {
    if (!isListening) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      callback('offline');
      return;
    }
    callback('syncing');
    try {
      await waitForPendingWrites(db);
      if (isListening) callback('online');
    } catch {
      if (isListening) callback('online');
    }
  };

  const handleOnline = () => {
    checkSync();
  };

  const handleOffline = () => {
    callback('offline');
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
  }

  checkSync();

  return () => {
    isListening = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    }
  };
}

/**
 * Save / Update a Member in Firestore with guaranteed unique loginToken
 */
export async function saveMemberToFirestore(member: Member): Promise<void> {
  const memberId = member.id;
  const token = member.loginToken || generateLoginToken();
  const rawPhone = member.phone || (member as any).phoneNumber || '';
  const cleanPhone = normalizePhoneNumber(String(rawPhone));
  const finalPhone = String(cleanPhone || rawPhone || '');
  const dataToSave: any = {
    ...member,
    loginToken: token,
    phone: finalPhone,
    phoneNumber: finalPhone,
    updatedAt: new Date().toISOString(),
  };
  const sanitized = sanitizeForFirestore(dataToSave);
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, MEMBERS_COLLECTION, memberId), sanitized, { merge: true }),
    `saving member ${memberId}`
  );

  // Sync local storage
  try {
    const localList = getMembers();
    const idx = localList.findIndex((m) => m.id === memberId);
    if (idx !== -1) {
      localList[idx] = { ...localList[idx], ...dataToSave };
      saveMembers(localList);
    }
  } catch {}
}

export interface BulkImportProgress {
  currentBatch: number;
  totalBatches: number;
  processedCount: number;
  totalCount: number;
  percentage: number;
}

export interface SkippedRecordInfo {
  rowNumber: number;
  memberId: string;
  fullName: string;
  phone: string;
  reason: string;
}

export interface BulkImportResult {
  addedCount: number;
  skippedCount: number;
  addedMembers: Member[];
  skippedRecords: SkippedRecordInfo[];
  summaryMessage: string;
}

/**
 * Upload all parsed records into the Firestore "members" collection using Firestore Batch Writes.
 * Handles more than 500 records by chunking into batches of 450 (below the 500 operation limit).
 * Validates Phone Numbers format (10 digits starting with 09) and guards against duplicate MemberIDs.
 */
export async function bulkImportMembersToFirestore(
  records: Array<{
    rowNumber?: number;
    id?: string;
    fullName?: string;
    phone?: string;
    generation?: number | string;
    familyId?: string;
    familyName?: string;
    isHead?: boolean;
    isMinor?: boolean;
    isSpouse?: boolean;
    telegram?: string;
    notes?: string;
    [key: string]: any;
  }>,
  onProgress?: (progress: BulkImportProgress) => void
): Promise<BulkImportResult> {
  const skippedRecords: SkippedRecordInfo[] = [];
  const validMembers: Member[] = [];

  // 1. Fetch existing members to guard against duplicate MemberIDs in Firestore
  let existingIdSet = new Set<string>();
  try {
    const existingFirestoreMembers = await getMembersFromFirestore();
    existingIdSet = new Set(existingFirestoreMembers.map((m) => m.id.toUpperCase().trim()));
  } catch (err) {
    console.warn('[BulkImport] Could not fetch existing members from Firestore, using local cache:', err);
    const local = getMembers();
    existingIdSet = new Set(local.map((m) => m.id.toUpperCase().trim()));
  }

  // Set to track duplicate IDs within the imported batch itself
  const seenBatchIds = new Set<string>();

  // 2. Validate every record before saving
  for (let idx = 0; idx < records.length; idx++) {
    const rec = records[idx];
    const rowNum = rec.rowNumber || idx + 1;
    const rawId = String(rec.id || '').trim();
    const rawName = String(rec.fullName || '').trim();
    const rawPhone = String(rec.phone || '').trim();

    // Check Member ID presence
    if (!rawId) {
      skippedRecords.push({
        rowNumber: rowNum,
        memberId: 'N/A',
        fullName: rawName || 'N/A',
        phone: rawPhone || 'N/A',
        reason: 'Missing Member ID (የአባል መለያ አልተገኘም)',
      });
      continue;
    }

    const normId = rawId.toUpperCase();

    // Check duplicate ID in database
    if (existingIdSet.has(normId)) {
      skippedRecords.push({
        rowNumber: rowNum,
        memberId: rawId,
        fullName: rawName || 'N/A',
        phone: rawPhone || 'N/A',
        reason: `Duplicate Member ID: '${rawId}' already exists in database (ቀድሞ በዳታቤዝ ውስጥ ያለ መለያ)`,
      });
      continue;
    }

    // Check duplicate ID within CSV
    if (seenBatchIds.has(normId)) {
      skippedRecords.push({
        rowNumber: rowNum,
        memberId: rawId,
        fullName: rawName || 'N/A',
        phone: rawPhone || 'N/A',
        reason: `Duplicate Member ID: '${rawId}' appears multiple times in file (በፋይሉ ውስጥ የተደገመ መለያ)`,
      });
      continue;
    }

    // Check Full Name
    if (!rawName) {
      skippedRecords.push({
        rowNumber: rowNum,
        memberId: rawId,
        fullName: 'N/A',
        phone: rawPhone || 'N/A',
        reason: 'Missing Full Name (የአባሉ ሙሉ ስም አልተሞላም)',
      });
      continue;
    }

    // Validate Phone Number: global format or Ethiopian (09...)
    const isValidPhone = isValidPhoneNumber(rawPhone);
    const cleanPhone = normalizePhoneNumber(rawPhone);

    if (!isValidPhone) {
      skippedRecords.push({
        rowNumber: rowNum,
        memberId: rawId,
        fullName: rawName,
        phone: rawPhone || 'N/A',
        reason: `Invalid Phone Number: '${rawPhone}'. Must be a valid phone number (09... or international e.g. +966...) (ትክክለኛ ስልክ ቁጥር መሆን አለበት)`,
      });
      continue;
    }

    // Valid record
    seenBatchIds.add(normId);

    const genNum = Number(rec.generation) || 4;
    const validGen = genNum === 3 || genNum === 4 || genNum === 5 || genNum === 6 ? genNum : 4;
    const familyId = String(rec.familyId || 'FA001').toUpperCase().trim();
    const familyName = String(rec.familyName || '').trim() || 'የአበሩስ ቤተሰብ';

    const validMember: Member = {
      id: rawId,
      fullName: rawName,
      phone: cleanPhone,
      phoneNumber: cleanPhone,
      generation: validGen as any,
      familyId,
      familyName,
      isHead: Boolean(rec.isHead),
      isMinor: Boolean(rec.isMinor),
      isSpouse: Boolean(rec.isSpouse),
      telegram: rec.telegram?.trim() || undefined,
      notes: rec.notes?.trim() || undefined,
      loginToken: generateLoginToken(),
      joinedDate: new Date().toISOString(),
    };

    validMembers.push(validMember);
  }

  // 3. Chunked Firestore Batch Writes (handles > 500 records smoothly)
  const BATCH_CHUNK_SIZE = 450;
  const totalBatches = Math.ceil(validMembers.length / BATCH_CHUNK_SIZE) || 1;
  let totalProcessed = 0;

  if (validMembers.length > 0) {
    for (let bIndex = 0; bIndex < totalBatches; bIndex++) {
      const chunk = validMembers.slice(bIndex * BATCH_CHUNK_SIZE, (bIndex + 1) * BATCH_CHUNK_SIZE);
      const batch = writeBatch(db);

      for (const m of chunk) {
        const docRef = doc(db, MEMBERS_COLLECTION, m.id);
        const sanitized = sanitizeForFirestore(m);
        batch.set(docRef, sanitized, { merge: true });
      }

      try {
        await batch.commit();
      } catch (batchErr: any) {
        console.error(`[Firestore Batch Write Error at chunk ${bIndex + 1}]:`, batchErr);
        handleFirestoreError(batchErr, OperationType.WRITE, MEMBERS_COLLECTION);
      }

      totalProcessed += chunk.length;

      if (onProgress) {
        onProgress({
          currentBatch: bIndex + 1,
          totalBatches,
          processedCount: totalProcessed,
          totalCount: validMembers.length,
          percentage: Math.round((totalProcessed / validMembers.length) * 100),
        });
      }
    }

    // 4. Update local storage cache
    addMembersBatch(validMembers);
  }

  const addedCount = validMembers.length;
  const skippedCount = skippedRecords.length;
  const summaryMessage = `${addedCount} records successfully added, ${skippedCount} records skipped (duplicates/errors).`;

  return {
    addedCount,
    skippedCount,
    addedMembers: validMembers,
    skippedRecords,
    summaryMessage,
  };
}

/**
 * Delete a Member from Firestore and clean up any associated contributions
 */
export async function deleteMemberFromFirestore(memberId: string): Promise<void> {
  const cleanId = String(memberId || '').trim();
  if (!cleanId) return;

  await safeClientFirestoreWrite(
    () => deleteDoc(doc(db, MEMBERS_COLLECTION, cleanId)),
    `deleting member ${cleanId}`
  );

  try {
    const q = query(collection(db, CONTRIBUTIONS_COLLECTION), where('memberId', '==', cleanId));
    const snap = await getDocs(q);
    for (const d of snap.docs) {
      await safeClientFirestoreWrite(
        () => deleteDoc(d.ref),
        `deleting contribution ${d.id} for deleted member ${cleanId}`
      );
    }
  } catch (err) {
    console.warn(`[Firestore] Could not clean up contributions for deleted member ${cleanId}:`, err);
  }
}

/**
 * Save a Contribution (Monthly or Birth/Generation) directly to Firestore
 * Strict ledger logic: saves explicit 'month' (1-12) and 'year' (e.g. 2018) along with 'ethiopianMonth' and 'ethiopianYear'.
 * When status is paid, strictly saves status: 'Paid'.
 */
export async function saveContributionToFirestore(contribution: Contribution): Promise<void> {
  const contribId = contribution.id;
  const m = Number(contribution.month ?? contribution.ethiopianMonth ?? 11);
  const y = Number(contribution.year ?? contribution.ethiopianYear ?? 2018);
  const rawStatus = String(contribution.status || '').trim();
  const lowerStatus = rawStatus.toLowerCase();

  let normalizedStatus: string = rawStatus || 'ያልተከፈለ';
  let statusAm = rawStatus || 'ያልተከፈለ';
  if (rawStatus === 'ተከፍሏል' || lowerStatus === 'paid' || lowerStatus === 'completed' || lowerStatus === 'approved') {
    normalizedStatus = 'Paid';
    statusAm = 'ተከፍሏል';
  } else if (isPendingStatus(rawStatus)) {
    normalizedStatus = 'Pending';
    statusAm = 'በመጠባበቅ ላይ (Pending)';
  } else if (rawStatus === 'ከፊል' || lowerStatus === 'partial') {
    normalizedStatus = 'ከፊል';
    statusAm = 'ከፊል';
  } else if (rawStatus === 'ያልተከፈለ' || lowerStatus === 'unpaid') {
    normalizedStatus = 'ያልተከፈለ';
    statusAm = 'ያልተከፈለ';
  }

  const ts = buildPaymentTimestamps();
  const hasPaidOrPending = normalizedStatus === 'Paid' || normalizedStatus === 'Pending' || normalizedStatus === 'ከፊል';
  const resolvedPaidAt = contribution.paidAt || (hasPaidOrPending ? ts.paidAt : '');
  const resolvedDatePaid =
    contribution.datePaid && /\d{1,2}:\d{2}/.test(contribution.datePaid)
      ? contribution.datePaid
      : hasPaidOrPending
      ? (contribution.datePaid ? `${contribution.datePaid} · ${ts.datePaid.split(',')[1]?.trim() || ts.datePaid}` : ts.datePaid)
      : (contribution.datePaid || '');

  const payload: any = {
    ...contribution,
    month: m,
    year: y,
    ethiopianMonth: m,
    ethiopianYear: y,
    status: normalizedStatus,
    statusAm,
    amount: Number(contribution.amount || 0),
    paidAmount: Number(contribution.paidAmount ?? (normalizedStatus === 'Paid' ? contribution.amount : 0) ?? 0),
    datePaid: resolvedDatePaid,
    paidAt: resolvedPaidAt,
    updatedAt: new Date().toISOString(),
  };

  const sanitized = sanitizeForFirestore(payload);
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, CONTRIBUTIONS_COLLECTION, contribId), sanitized, { merge: true }),
    `saving contribution ${contribId}`
  );
}

/**
 * Delete a Contribution from Firestore
 */
export async function deleteContributionFromFirestore(contributionId: string): Promise<void> {
  // 1. Delete from Firestore client SDK directly
  try {
    await safeClientFirestoreWrite(
      () => deleteDoc(doc(db, CONTRIBUTIONS_COLLECTION, contributionId)),
      `deleting contribution ${contributionId}`
    );
  } catch (clientErr) {
    console.warn('[Firestore] Client delete error:', clientErr);
  }

  // 2. Synchronize deletion with server endpoint if online
  if (typeof navigator === 'undefined' || navigator.onLine) {
    try {
      const res = await fetch(`/api/contributions/${encodeURIComponent(contributionId)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
        },
      });
      if (!res.ok) {
        console.warn(`[API] Server delete returned status ${res.status}`);
      }
    } catch (apiErr) {
      console.warn('[API] Delete contribution fetch notice (offline/local):', apiErr);
    }
  }
}

/**
 * Strict monthly collection query based on month (1-12), year (e.g. 2018), and status == "Paid"
 * CRITICAL: Filters by where("month", "==", selectedMonth), where("year", "==", selectedYear), and where("status", "==", "Paid")
 */
export async function queryMonthlyCollectionsFromFirestore(
  selectedMonth: number,
  selectedYear: number
): Promise<Contribution[]> {
  try {
    const collRef = collection(db, CONTRIBUTIONS_COLLECTION);
    // Strict requirement: where("month", "==", selectedMonth), where("year", "==", selectedYear), and where("status", "==", "Paid")
    const qPaid = query(
      collRef,
      where('month', '==', Number(selectedMonth)),
      where('year', '==', Number(selectedYear)),
      where('status', '==', 'Paid')
    );
    const snapPaid = await getDocs(qPaid);
    const resultsMap = new Map<string, Contribution>();
    snapPaid.docs.forEach((d) => {
      const data: any = d.data();
      const m = Number(data.month ?? data.ethiopianMonth ?? selectedMonth);
      const y = Number(data.year ?? data.ethiopianYear ?? selectedYear);
      resultsMap.set(d.id, {
        id: d.id,
        ...data,
        month: m,
        year: y,
        ethiopianMonth: m,
        ethiopianYear: y,
      } as Contribution);
    });

    // Also include any legacy records saved with ethiopianMonth or status == 'ተከፍሏል'
    try {
      const qLegacy = query(
        collRef,
        where('ethiopianMonth', '==', Number(selectedMonth)),
        where('ethiopianYear', '==', Number(selectedYear)),
        where('status', '==', 'ተከፍሏል')
      );
      const snapLegacy = await getDocs(qLegacy);
      snapLegacy.docs.forEach((d) => {
        if (!resultsMap.has(d.id)) {
          const data: any = d.data();
          const m = Number(data.month ?? data.ethiopianMonth ?? selectedMonth);
          const y = Number(data.year ?? data.ethiopianYear ?? selectedYear);
          resultsMap.set(d.id, {
            id: d.id,
            ...data,
            month: m,
            year: y,
            ethiopianMonth: m,
            ethiopianYear: y,
          } as Contribution);
        }
      });
    } catch {}

    return Array.from(resultsMap.values());
  } catch (err) {
    console.error(`Error querying monthly collections for ${selectedMonth}/${selectedYear}:`, err);
    return [];
  }
}

/**
 * Save Family to Firestore
 */
export async function saveFamilyToFirestore(family: Family): Promise<void> {
  const sanitized = sanitizeForFirestore(family);
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, FAMILIES_COLLECTION, family.id), sanitized, { merge: true }),
    `saving family ${family.id}`
  );
}

export interface PaymentSummaryEmailPayload {
  memberId: string;
  memberName: string;
  recipientEmail?: string;
  amount: number;
  month: number;
  monthName: string;
  year: number;
  type: string;
  paymentMethod: string;
  transactionRef: string;
  receiptNumber?: string;
  notes?: string;
}

/**
 * Log notification to Firestore collection 'notificationLogs'
 */
export async function logNotificationToFirestore(log: NotificationLog): Promise<void> {
  const sanitized = sanitizeForFirestore(log);
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, NOTIFICATION_LOGS_COLLECTION, log.id), sanitized, { merge: true }),
    `saving notification log ${log.id}`
  );
}

/**
 * Fetch all notification logs from Firestore
 */
export async function getNotificationLogsFromFirestore(): Promise<NotificationLog[]> {
  try {
    const snap = await getDocs(collection(db, NOTIFICATION_LOGS_COLLECTION));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() } as NotificationLog));
  } catch (err) {
    console.error('Error fetching notification logs:', err);
    return [];
  }
}

/**
 * Trigger an automated summary email when a member records a payment via the Portal,
 * utilizing the existing Firebase setup to store logs of these notifications.
 */
export async function triggerPaymentSummaryEmail(
  payload: PaymentSummaryEmailPayload
): Promise<{ success: boolean; logId: string; message: string }> {
  const logId = `NOTIF-${Date.now()}`;
  const nowIso = new Date().toISOString();
  const recipient = payload.recipientEmail || 'mesudnurga4830@gmail.com';
  const subject = `የክፍያ ማጠቃለያ ደረሰኝ (Payment Summary) - ${payload.memberName} (${payload.monthName} ${payload.year})`;

  try {
    const logEntry: NotificationLog = {
      id: logId,
      type: 'payment_summary_email',
      recipient,
      memberId: payload.memberId,
      memberName: payload.memberName,
      subject,
      amount: payload.amount,
      transactionRef: payload.transactionRef,
      status: 'sent',
      provider: 'firebase-automated-emailer',
      sentAt: nowIso,
      createdAt: nowIso,
      details: {
        type: payload.type,
        month: payload.month,
        monthName: payload.monthName,
        year: payload.year,
        paymentMethod: payload.paymentMethod,
        receiptNumber: payload.receiptNumber || `REC-${Date.now().toString().slice(-6)}`,
        notes: payload.notes || 'Recorded via Member Portal',
      },
    };

    // 1. Immediately store the notification log in Firestore collection 'notificationLogs'
    await logNotificationToFirestore(logEntry);
    console.log(`[Firestore NotificationLog] Logged automated payment summary email ${logId} for member ${payload.memberId}`);

    // 2. Trigger automated email via server notification dispatcher
    try {
      await fetch('/api/notifications/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          logId,
          recipient,
          subject,
        }),
      });
    } catch (apiErr) {
      console.warn('[Notification API Notice] Server notification route called; Firestore notification log secured.');
    }

    return {
      success: true,
      logId,
      message: `የክፍያ ማጠቃለያ ደረሰኝ ወደ ${recipient} ተልኮ በዳታቤዝ ተመዝግቧል`,
    };
  } catch (err: any) {
    console.error('[Notification Dispatch Error]:', err);
    return { success: false, logId, message: 'Notification logging partially complete.' };
  }
}

export interface ProxyPaymentNotificationPayload {
  payerId: string;
  payerName: string;
  payerPhone?: string;
  beneficiaryId: string;
  beneficiaryName: string;
  amount: number;
  month?: number;
  monthName?: string;
  year?: number;
  type: string;
  paymentMethod?: string;
  transactionRef?: string;
  receiptNumber?: string;
  status?: string;
}

/**
 * Sends a Telegram notification to the beneficiary and logs a note for the Admin Dashboard
 */
export async function triggerProxyPaymentNotification(
  payload: ProxyPaymentNotificationPayload
): Promise<{ success: boolean; logId: string; message: string }> {
  const logId = `NOTIF-PROXY-${Date.now()}`;
  const nowIso = new Date().toISOString();

  // 1. Immediately store notification log in Firestore collection 'notificationLogs'
  const logEntry: NotificationLog = {
    id: logId,
    type: 'payment_claim_alert',
    recipient: 'Admin Dashboard',
    memberId: payload.beneficiaryId,
    memberName: payload.beneficiaryName,
    subject: `[ተኪ ክፍያ] ${payload.payerName} ለ${payload.beneficiaryName} (${payload.amount} ብር)`,
    amount: payload.amount,
    transactionRef: payload.transactionRef,
    status: (payload.status as any) || 'Pending',
    provider: 'proxy-payment-dispatcher',
    sentAt: nowIso,
    createdAt: nowIso,
    details: {
      isProxyPayment: true,
      payerId: payload.payerId,
      payerName: payload.payerName,
      beneficiaryId: payload.beneficiaryId,
      beneficiaryName: payload.beneficiaryName,
      type: payload.type,
      monthName: payload.monthName,
      year: payload.year,
      receiptNumber: payload.receiptNumber,
    },
  };

  try {
    await logNotificationToFirestore(logEntry);
  } catch (e) {
    console.warn('[Firestore] Log proxy notification notice:', e);
  }

  // 2. Dispatch to server to deliver Telegram notification to beneficiary
  try {
    await fetch('/api/notifications/proxy-payment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (apiErr) {
    console.warn('[Notification API Notice] Server proxy notification route called.');
  }

  return {
    success: true,
    logId,
    message: `ለ${payload.beneficiaryName} የተከፈለ ተኪ ክፍያ ማሳወቂያ ተልኳል`,
  };
}

/**
 * Fetch all members sharing the same familyName (or familyId) from Firestore 'members' collection
 */
export async function getMembersByFamilyName(
  familyName: string,
  familyId?: string
): Promise<Member[]> {
  const cleanFamilyName = (familyName || '').trim();
  const cleanFamilyId = (familyId || '').trim();

  try {
    const membersRef = collection(db, MEMBERS_COLLECTION);
    let resultsMap = new Map<string, Member>();

    if (cleanFamilyName) {
      const qName = query(membersRef, where('familyName', '==', cleanFamilyName));
      const snapName = await getDocs(qName);
      snapName.forEach((docSnap) => {
        resultsMap.set(docSnap.id, { ...docSnap.data(), id: docSnap.id } as Member);
      });
    }

    if (cleanFamilyId) {
      const qId = query(membersRef, where('familyId', '==', cleanFamilyId));
      const snapId = await getDocs(qId);
      snapId.forEach((docSnap) => {
        resultsMap.set(docSnap.id, { ...docSnap.data(), id: docSnap.id } as Member);
      });
    }

    if (resultsMap.size > 0) {
      return Array.from(resultsMap.values());
    }
  } catch (err) {
    console.warn('[Firestore] Query members by familyName error:', err);
  }

  // Fallback to local cached storage
  try {
    const local = getMembers();
    return local.filter(
      (m) =>
        (cleanFamilyName && m.familyName === cleanFamilyName) ||
        (cleanFamilyId && m.familyId === cleanFamilyId)
    );
  } catch {
    return [];
  }
}

/**
 * Fetch all contributions for a given familyId from Firestore
 */
export async function getFamilyContributions(familyId: string): Promise<Contribution[]> {
  const cleanFamilyId = (familyId || '').trim();
  if (!cleanFamilyId) return [];

  try {
    const contribRef = collection(db, CONTRIBUTIONS_COLLECTION);
    const q = query(contribRef, where('familyId', '==', cleanFamilyId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      return snap.docs.map((d) => ({ ...d.data(), id: d.id } as Contribution));
    }
  } catch (err) {
    console.warn('[Firestore] Query family contributions error:', err);
  }

  try {
    const local = await getContributionsFromFirestore();
    return local.filter((c: Contribution) => c.familyId === cleanFamilyId);
  } catch {
    return [];
  }
}
export function subscribeToMemberContributions(
  memberId: string,
  onData: (contributions: Contribution[]) => void,
  onError?: (err: Error) => void
): () => void {
  const cleanId = String(memberId || '').trim();
  const q = query(
    collection(db, CONTRIBUTIONS_COLLECTION),
    where('memberId', '==', cleanId)
  );

  console.log('[DIAGNOSE 1] Logged-in member Firestore document ID:', cleanId);
  console.log(
    `[DIAGNOSE 2] Exact contributions query: collection="${CONTRIBUTIONS_COLLECTION}", field="memberId", filterValue="${cleanId}"`
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const docs = snapshot.docs.map((docSnap) => {
        const raw: any = docSnap.data();
        const m = Number(raw.month ?? raw.ethiopianMonth ?? 11);
        const y = Number(raw.year ?? raw.ethiopianYear ?? 2018);
        return {
          id: docSnap.id,
          ...raw,
          month: m,
          year: y,
          ethiopianMonth: m,
          ethiopianYear: y,
        };
      }) as Contribution[];

      console.log('[DIAGNOSE 3] Number of documents the query returned:', docs.length);
      console.log(
        '[DIAGNOSE 4] Sample contribution document (raw):',
        docs[0] || 'No contribution documents found for this member'
      );
      console.log(
        '[DIAGNOSE 5] Exact string value stored in "status" field:',
        docs[0]?.status ?? 'N/A'
      );

      onData(docs);
    },
    (err) => {
      console.error('[Firestore onSnapshot Error in subscribeToMemberContributions]:', err);
      if (onError) onError(err);
    }
  );
}

export interface SnapshotMetadataInfo {
  fromCache: boolean;
  hasPendingWrites: boolean;
  empty: boolean;
}

/**
 * Helper to log structured Firestore snapshot errors without crashing offline UI flows.
 */
function logSnapshotError(err: any, operationType: OperationType, path: string): void {
  const errInfo: FirestoreErrorInfo = {
    error: err instanceof Error ? err.message : String(err),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
}

/**
 * Real-time global listener for the 'members' collection in Firestore with cache/server metadata.
 * Uses { includeMetadataChanges: true } so consumers can distinguish an empty IndexedDB cache
 * snapshot (fromCache: true, empty: true) from an authoritative server snapshot (fromCache: false).
 */
export function subscribeToMembersWithMetadata(
  onData: (members: Member[], meta: SnapshotMetadataInfo) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, MEMBERS_COLLECTION),
    { includeMetadataChanges: true },
    (snapshot) => {
      const docs = snapshot.docs.map((d) => {
        const data = d.data() as any;
        const rawPhone = data.phone || data.phoneNumber || '';
        const cleanPhone = rawPhone ? normalizePhoneNumber(String(rawPhone)) : '';
        return {
          ...data,
          id: d.id,
          fullName: String(data.fullName || ''),
          familyId: String(data.familyId || ''),
          familyName: String(data.familyName || ''),
          generation: Number(data.generation || 4),
          phone: cleanPhone || data.phone || '',
          phoneNumber: cleanPhone || data.phoneNumber || '',
        } as Member;
      });

      onData(docs, {
        fromCache: snapshot.metadata.fromCache,
        hasPendingWrites: snapshot.metadata.hasPendingWrites,
        empty: snapshot.empty,
      });
    },
    (err) => {
      logSnapshotError(err, OperationType.LIST, MEMBERS_COLLECTION);
      if (onError) onError(err);
    }
  );
}

/**
 * Real-time global listener for the 'families' collection in Firestore with cache/server metadata.
 */
export function subscribeToFamiliesWithMetadata(
  onData: (families: Family[], meta: SnapshotMetadataInfo) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, FAMILIES_COLLECTION),
    { includeMetadataChanges: true },
    (snapshot) => {
      const docs = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as any),
      })) as Family[];

      onData(docs, {
        fromCache: snapshot.metadata.fromCache,
        hasPendingWrites: snapshot.metadata.hasPendingWrites,
        empty: snapshot.empty,
      });
    },
    (err) => {
      logSnapshotError(err, OperationType.LIST, FAMILIES_COLLECTION);
      if (onError) onError(err);
    }
  );
}

/**
 * Real-time global listener for the 'contributions' collection in Firestore.
 * Notifies callbacks whenever any document is added, modified, or deleted by an Admin or through an API call.
 * Uses { includeMetadataChanges: true } to expose fromCache / empty metadata.
 */
export function subscribeToAllContributions(
  onData: (contributions: Contribution[], meta?: SnapshotMetadataInfo) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, CONTRIBUTIONS_COLLECTION),
    { includeMetadataChanges: true },
    (snapshot) => {
      // Diagnostic change logging for status and amount updates
      snapshot.docChanges().forEach((change) => {
        const docData: any = change.doc.data();
        if (change.type === 'modified') {
          console.log(
            `[Firestore Real-time Update] Contribution modified: ${change.doc.id} (Status: "${docData.status}", Paid: ${docData.paidAmount} ETB)`
          );
        } else if (change.type === 'added') {
          console.log(`[Firestore Real-time Update] Contribution added: ${change.doc.id}`);
        } else if (change.type === 'removed') {
          console.log(`[Firestore Real-time Update] Contribution removed: ${change.doc.id}`);
        }
      });

      const docs = snapshot.docs.map((docSnap) => {
        const raw: any = docSnap.data();
        const m = Number(raw.ethiopianMonth ?? raw.month ?? raw.monthNumber ?? 11);
        const y = Number(raw.ethiopianYear ?? raw.year ?? 2018);
        const stLower = String(raw.status || '').trim().toLowerCase();
        const isPaidLike =
          stLower === 'ተከፍሏል' ||
          stLower === 'paid' ||
          stLower === 'completed' ||
          stLower === 'approved' ||
          stLower === 'ከፊል' ||
          stLower === 'partial';
        const resolvedPaidAmount =
          raw.paidAmount !== undefined && raw.paidAmount !== null
            ? Number(raw.paidAmount) || 0
            : isPaidLike
            ? Number(raw.amount || 0)
            : 0;
        return {
          id: docSnap.id,
          ...raw,
          memberId: String(raw.memberId || ''),
          memberName: String(raw.memberName || ''),
          familyId: String(raw.familyId || ''),
          familyName: String(raw.familyName || ''),
          generation: Number(raw.generation || 4),
          type: raw.type || 'ወርሃዊ',
          month: m,
          year: y,
          ethiopianMonth: m,
          ethiopianMonthName: raw.ethiopianMonthName || '',
          ethiopianYear: y,
          amount: Number(raw.amount || 0),
          paidAmount: resolvedPaidAmount,
          status: raw.status || 'ያልተከፈለ',
          paymentMethod: raw.paymentMethod || 'ቀጥታ',
          receiptNumber: raw.receiptNumber || '',
          transactionRef: raw.transactionRef || '',
          datePaid: raw.datePaid || '',
          paidAt: raw.paidAt || raw.updatedAt || '',
          recordedBy: raw.recordedBy || '',
          recordedByEmail: raw.recordedByEmail || '',
          approvedBy: raw.approvedBy || '',
          approvedAt: raw.approvedAt || '',
          intendedStatus: raw.intendedStatus,
          notes: raw.notes || '',
        } as Contribution;
      });

      onData(docs, {
        fromCache: snapshot.metadata.fromCache,
        hasPendingWrites: snapshot.metadata.hasPendingWrites,
        empty: snapshot.empty,
      });
    },
    (err) => {
      logSnapshotError(err, OperationType.LIST, CONTRIBUTIONS_COLLECTION);
      if (onError) onError(err);
    }
  );
}

/**
 * Robust Month-matching helper (STEP B & D)
 * Matches month, year, type, and status case-insensitively and type-flexibly.
 * CRITICAL: Checks Pending and explicit Unpaid BEFORE comparing paidAmount >= expectedRate.
 */
export function matchMonthContribution(
  contributions: Contribution[],
  targetMonth: number,
  targetYear: number,
  expectedRate: number = 0
): { status: 'paid' | 'partial' | 'pending' | 'unpaid'; contribution?: Contribution; paidAmount: number } {
  const match = contributions.find((c: any) => {
    // 1. Match type (Monthly, monthly, ወርሃዊ, or undefined if only monthly exists)
    const rawType = String(c.type || '').trim().toLowerCase();
    const isMonthlyType =
      !c.type ||
      rawType === 'ወርሃዊ' ||
      rawType === 'monthly' ||
      rawType.includes('month') ||
      rawType.includes('ወርሃዊ');

    if (!isMonthlyType) return false;

    // 2. Match month as Number
    const m = Number(c.ethiopianMonth ?? c.month ?? c.monthNumber ?? c.ethiopian_month);
    if (m !== targetMonth) return false;

    // 3. Match year as Number
    const y = Number(c.ethiopianYear ?? c.year ?? c.ethiopian_year);
    if (y !== targetYear) return false;

    return true;
  });

  if (!match) {
    return { status: 'unpaid', paidAmount: 0 };
  }

  // Determine status case-insensitively
  const rawStatus = String(match.status || '').trim().toLowerCase();
  const paidAmount = Number(match.paidAmount ?? match.amount ?? 0);

  if (isPendingStatus(rawStatus)) {
    return { status: 'pending', contribution: match, paidAmount };
  }

  if (rawStatus === 'ያልተከፈለ' || rawStatus === 'unpaid') {
    return { status: 'unpaid', contribution: match, paidAmount: 0 };
  }

  const isPaid =
    rawStatus === 'paid' ||
    rawStatus === 'ተከፍሏል' ||
    rawStatus === 'completed' ||
    rawStatus === 'approved' ||
    (expectedRate > 0 && paidAmount >= expectedRate);

  const isPartial =
    rawStatus === 'partial' ||
    rawStatus === 'ከፊል' ||
    (paidAmount > 0 && expectedRate > 0 && paidAmount < expectedRate);

  if (isPaid) {
    return { status: 'paid', contribution: match, paidAmount };
  }
  if (isPartial) {
    return { status: 'partial', contribution: match, paidAmount };
  }
  return { status: 'unpaid', contribution: match, paidAmount };
}

/**
 * Save Settings (including leadership appointments) to Firestore
 */
export async function saveSettingsToFirestore(settings: SettingsRates): Promise<void> {
  const normalized = normalizeSettingsData({ ...settings, gen6Rate200Fixed: true });
  normalized.gen6Rate200Fixed = true;
  const sanitized = sanitizeForFirestore(normalized);
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, SETTINGS_COLLECTION, 'rates'), sanitized, { merge: true }),
    'saving association settings rates'
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// BATCH PAYMENT / MASTER RECEIPT & WALLET CREDIT SYSTEM
// ═══════════════════════════════════════════════════════════════════════════════

export interface BatchAllocationItem {
  member: Member;
  type: ContributionType;
  ethiopianMonth: number;
  ethiopianYear: number;
  amount: number;
  notes?: string;
}

/**
 * Save or update a Master Receipt document in Firestore `masterReceipts`
 */
export async function saveMasterReceiptToFirestore(receipt: MasterReceipt): Promise<void> {
  const sanitized = sanitizeForFirestore({
    ...receipt,
    totalAmount: Number(receipt.totalAmount || 0),
    allocatedAmount: Number(receipt.allocatedAmount || 0),
    remainingBalance: Number(receipt.remainingBalance || 0),
    updatedAt: new Date().toISOString(),
  });

  await safeClientFirestoreWrite(
    () => setDoc(doc(db, MASTER_RECEIPTS_COLLECTION, receipt.id), sanitized, { merge: true }),
    `saving master receipt ${receipt.id}`
  );
}

/**
 * Fetch all Master Receipts from Firestore
 */
export async function getMasterReceiptsFromFirestore(): Promise<MasterReceipt[]> {
  try {
    const snap = await getDocs(collection(db, MASTER_RECEIPTS_COLLECTION));
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as MasterReceipt));
    return list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  } catch (err) {
    console.error('[Firestore Error] Failed to fetch masterReceipts:', err);
    return [];
  }
}

/**
 * Real-time onSnapshot listener for Master Receipts
 */
export function subscribeToMasterReceipts(
  onData: (receipts: MasterReceipt[]) => void,
  onError?: (err: any) => void
): () => void {
  const collRef = collection(db, MASTER_RECEIPTS_COLLECTION);
  return onSnapshot(
    collRef,
    (snapshot) => {
      const docs = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() } as MasterReceipt))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      onData(docs);
    },
    (err) => {
      console.error('[Firestore onSnapshot Error in subscribeToMasterReceipts]:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * Real-time onSnapshot listener for Member Complaints (sorted newest first)
 */
export function subscribeToComplaints(
  onData: (complaints: ComplaintRecord[]) => void,
  onError?: (err: any) => void,
  memberIdFilter?: string
): () => void {
  const collRef = collection(db, COMPLAINTS_COLLECTION);
  const qRef = memberIdFilter
    ? query(collRef, where('memberId', '==', memberIdFilter))
    : collRef;

  return onSnapshot(
    qRef,
    (snapshot) => {
      const docs = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() } as ComplaintRecord))
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      onData(docs);
    },
    (err) => {
      console.error('[Firestore onSnapshot Error in subscribeToComplaints]:', err);
      if (onError) onError(err);
    }
  );
}

/**
 * Save Admin reply to a complaint directly in Firestore for in-app viewing by the member
 */
export async function replyToComplaintInFirestore(
  complaintId: string,
  adminResponse: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  const path = `${COMPLAINTS_COLLECTION}/${complaintId}`;
  const payload: Record<string, any> = {
    adminResponse: adminResponse.trim(),
    status: 'Resolved',
    isReadByAdmin: true,
    readAt: nowIso,
    resolvedAt: nowIso,
    resolvedBy: 'Admin',
    updatedAt: nowIso,
  };

  try {
    await safeClientFirestoreWrite(
      () => setDoc(doc(db, COMPLAINTS_COLLECTION, complaintId), payload, { merge: true }),
      `replying to complaint ${complaintId}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Mark a single complaint notification as read by Admin in Firestore
 */
export async function markComplaintAsReadInFirestore(complaintId: string): Promise<void> {
  const cleanId = String(complaintId || '').trim();
  if (!cleanId) return;
  const nowIso = new Date().toISOString();
  const path = `${COMPLAINTS_COLLECTION}/${cleanId}`;

  try {
    await safeClientFirestoreWrite(
      () =>
        setDoc(
          doc(db, COMPLAINTS_COLLECTION, cleanId),
          { isReadByAdmin: true, readAt: nowIso, updatedAt: nowIso },
          { merge: true }
        ),
      `marking complaint ${cleanId} as read`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

/**
 * Mark all unread complaint notifications as read by Admin in batches
 */
export async function markAllComplaintsAsReadInFirestore(complaintIds: string[]): Promise<void> {
  const uniqueIds = Array.from(
    new Set(complaintIds.map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) return;

  const nowIso = new Date().toISOString();
  const CHUNK_SIZE = 450;

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      batch.set(
        doc(db, COMPLAINTS_COLLECTION, id),
        { isReadByAdmin: true, readAt: nowIso, updatedAt: nowIso },
        { merge: true }
      );
    });
    try {
      await safeClientFirestoreWrite(
        () => batch.commit(),
        `marking ${chunk.length} complaints as read`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, COMPLAINTS_COLLECTION);
    }
  }
}

/**
 * Permanently delete a single accidental or unnecessary complaint from Firestore
 */
export async function deleteComplaintFromFirestore(complaintId: string): Promise<void> {
  const cleanId = String(complaintId || '').trim();
  if (!cleanId) throw new Error('Missing complaintId');
  const path = `${COMPLAINTS_COLLECTION}/${cleanId}`;

  try {
    await safeClientFirestoreWrite(
      () => deleteDoc(doc(db, COMPLAINTS_COLLECTION, cleanId)),
      `deleting complaint ${cleanId}`
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

/**
 * Permanently delete multiple selected complaints in batches from Firestore
 */
export async function deleteComplaintsBatchFromFirestore(complaintIds: string[]): Promise<number> {
  const uniqueIds = Array.from(
    new Set(complaintIds.map((id) => String(id || '').trim()).filter(Boolean))
  );
  if (uniqueIds.length === 0) return 0;

  const CHUNK_SIZE = 450;
  let deletedCount = 0;

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    chunk.forEach((id) => {
      batch.delete(doc(db, COMPLAINTS_COLLECTION, id));
    });
    try {
      await safeClientFirestoreWrite(
        () => batch.commit(),
        `batch deleting ${chunk.length} complaints`
      );
      deletedCount += chunk.length;
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, COMPLAINTS_COLLECTION);
    }
  }

  return deletedCount;
}

/**
 * Update a member's walletBalance (Remaining Credit Balance) in Firestore and local storage
 */
export async function updateMemberWalletBalanceInFirestore(
  memberId: string,
  newBalance: number
): Promise<void> {
  const safeBalance = Math.max(0, Number(newBalance || 0));
  await safeClientFirestoreWrite(
    () =>
      setDoc(
        doc(db, MEMBERS_COLLECTION, memberId),
        {
          walletBalance: safeBalance,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      ),
    `updating walletBalance for ${memberId}`
  );

  try {
    updateMember(memberId, { walletBalance: safeBalance });
  } catch {}
}

/**
 * Approve a pending Master Receipt and credit its full amount to the payer's walletBalance
 */
export async function creditMasterReceiptToWalletInFirestore(
  receipt: MasterReceipt,
  currentPayerWalletBalance: number = 0,
  approvedBy: string = 'Master Admin'
): Promise<{ updatedReceipt: MasterReceipt; newWalletBalance: number }> {
  const alreadyCredited = Boolean(receipt.walletCredited);
  const depositAmount = Number(receipt.totalAmount || 0);
  const newWalletBalance = alreadyCredited
    ? Number(currentPayerWalletBalance || 0)
    : Number(currentPayerWalletBalance || 0) + depositAmount;

  const ts = buildPaymentTimestamps();
  const updatedReceipt: MasterReceipt = {
    ...receipt,
    walletCredited: true,
    status: receipt.remainingBalance <= 0 ? 'Fully Allocated' : 'Credited to Wallet',
    approvedBy,
    approvedAt: ts.datePaid,
    updatedAt: ts.paidAt,
  };

  await saveMasterReceiptToFirestore(updatedReceipt);
  if (!alreadyCredited) {
    await updateMemberWalletBalanceInFirestore(receipt.payerId, newWalletBalance);
  }

  return { updatedReceipt, newWalletBalance };
}

/**
 * Allocate funds from a Master Receipt across multiple members and contribution types.
 * Links every created child contribution with `masterReceiptId` & `masterReceiptNumber`,
 * updates `masterReceipt.allocatedAmount` and `masterReceipt.remainingBalance`,
 * and updates the payer member's `walletBalance` so any unallocated remainder stays on their account.
 * CRITICAL: When isMasterAdmin is false, child contributions are strictly saved as 'Pending' until Master Admin approves.
 */
export async function allocateBatchPaymentsInFirestore(params: {
  masterReceipt: MasterReceipt;
  payerCurrentWalletBalance: number;
  allocations: BatchAllocationItem[];
  finalizeRemainderToWallet?: boolean;
  isMasterAdmin?: boolean;
  recordedByName?: string;
  recordedByEmail?: string;
}): Promise<{
  updatedReceipt: MasterReceipt;
  createdContributions: Contribution[];
  newWalletBalance: number;
}> {
  const {
    masterReceipt,
    payerCurrentWalletBalance,
    allocations,
    finalizeRemainderToWallet = false,
    isMasterAdmin = false,
    recordedByName = isMasterAdmin ? 'Master Admin' : 'Staff / Delegated User',
    recordedByEmail = '',
  } = params;

  const batchTotal = allocations.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const currentRemaining = Number(masterReceipt.remainingBalance ?? masterReceipt.totalAmount ?? 0);

  if (batchTotal > currentRemaining) {
    throw new Error(
      `የተመደበው ጠቅላላ መጠን (${batchTotal.toLocaleString()} ብር) ካለው ቀሪ ሂሳብ (${currentRemaining.toLocaleString()} ብር) ይበልጣል።`
    );
  }

  const ts = buildPaymentTimestamps();
  const nowIso = ts.paidAt;
  const baseTs = Date.now();

  const createdContributions: Contribution[] = allocations.map((item, index) => {
    const isGen = item.type === 'ትውልድ';
    const mNum = isGen ? 0 : Number(item.ethiopianMonth || 1);
    const yNum = Number(item.ethiopianYear || 2018);
    const mName = isGen ? 'የትውልድ መዋጮ' : getEthiopianMonthName(mNum);
    const amt = Number(item.amount || 0);
    const contribId = `CON-BATCH-${baseTs}-${index + 1}`;

    return {
      id: contribId,
      memberId: item.member.id,
      memberName: item.member.fullName,
      familyId: item.member.familyId || masterReceipt.familyId || '',
      familyName: item.member.familyName || masterReceipt.familyName || '',
      generation: item.member.generation || 4,
      type: item.type,
      ethiopianMonth: mNum,
      ethiopianMonthName: mName,
      ethiopianYear: yNum,
      month: mNum,
      year: yNum,
      amount: amt,
      paidAmount: amt,
      status: isMasterAdmin ? 'ተከፍሏል' : 'Pending',
      intendedStatus: 'ተከፍሏል',
      paymentMethod: masterReceipt.paymentMethod,
      transactionRef: masterReceipt.transactionRef,
      datePaid: ts.datePaid,
      paidAt: ts.paidAt,
      recordedBy: `${recordedByName} (Batch Allocation)`,
      recordedByEmail: recordedByEmail || undefined,
      ...(isMasterAdmin ? { approvedBy: recordedByName, approvedAt: ts.datePaid } : {}),
      receiptNumber: `${masterReceipt.receiptNumber}-${index + 1}`,
      notes:
        item.notes?.trim() ||
        `በጅምላ ደረሰኝ (${masterReceipt.receiptNumber}) ከ${masterReceipt.payerName} ሂሳብ የተከፈለ`,
      payerId: masterReceipt.payerId,
      payerName: masterReceipt.payerName,
      beneficiaryId: item.member.id,
      beneficiaryName: item.member.fullName,
      isProxyPayment: item.member.id !== masterReceipt.payerId,
      slipPhoto: masterReceipt.slipPhoto || null,
      masterReceiptId: masterReceipt.id,
      masterReceiptNumber: masterReceipt.receiptNumber,
    };
  });

  const newAllocatedAmount = Number(masterReceipt.allocatedAmount || 0) + batchTotal;
  const newRemainingBalance = Math.max(0, Number(masterReceipt.totalAmount || 0) - newAllocatedAmount);

  let nextStatus: MasterReceiptStatus = 'Pending';
  if (isMasterAdmin) {
    nextStatus = 'Partially Allocated';
    if (newRemainingBalance <= 0) {
      nextStatus = 'Fully Allocated';
    } else if (finalizeRemainderToWallet) {
      nextStatus = 'Credited to Wallet';
    }
  } else if (masterReceipt.walletCredited) {
    nextStatus = newRemainingBalance <= 0 ? 'Fully Allocated' : 'Partially Allocated';
  }

  const updatedReceipt: MasterReceipt = {
    ...masterReceipt,
    allocatedAmount: newAllocatedAmount,
    remainingBalance: newRemainingBalance,
    allocationsCount: Number(masterReceipt.allocationsCount || 0) + createdContributions.length,
    walletCredited: isMasterAdmin ? true : Boolean(masterReceipt.walletCredited),
    status: nextStatus,
    ...(isMasterAdmin ? { approvedBy: recordedByName, approvedAt: ts.datePaid } : {}),
    updatedAt: nowIso,
  };

  // Only credit/update wallet if Master Admin or receipt was already walletCredited
  const baseWallet = Number(payerCurrentWalletBalance || 0);
  const newWalletBalance = isMasterAdmin
    ? masterReceipt.walletCredited
      ? Math.max(0, baseWallet - batchTotal)
      : Math.max(0, baseWallet + Number(masterReceipt.totalAmount || 0) - batchTotal)
    : masterReceipt.walletCredited
    ? Math.max(0, baseWallet - batchTotal)
    : baseWallet;

  // Persist atomically with writeBatch (works offline too with persistentLocalCache!)
  try {
    const batch = writeBatch(db);

    for (const c of createdContributions) {
      const payload = sanitizeForFirestore({
        ...c,
        status: isMasterAdmin ? 'Paid' : 'Pending',
        statusAm: isMasterAdmin ? 'ተከፍሏል' : 'በመጠባበቅ ላይ (Pending)',
        updatedAt: nowIso,
      });
      batch.set(doc(db, CONTRIBUTIONS_COLLECTION, c.id), payload, { merge: true });
    }

    batch.set(
      doc(db, MASTER_RECEIPTS_COLLECTION, updatedReceipt.id),
      sanitizeForFirestore(updatedReceipt),
      { merge: true }
    );

    if (isMasterAdmin || masterReceipt.walletCredited) {
      batch.set(
        doc(db, MEMBERS_COLLECTION, masterReceipt.payerId),
        {
          walletBalance: newWalletBalance,
          updatedAt: nowIso,
        },
        { merge: true }
      );
    }

    await safeClientFirestoreWrite(() => batch.commit(), `committing batch allocation ${masterReceipt.id}`);
  } catch (err) {
    console.error('[Batch Allocation Firestore Error]:', err);
    throw err;
  }

  // Sync local storage immediately
  try {
    if (createdContributions.length > 0) {
      addContributionsBatch(createdContributions);
    }
    if (isMasterAdmin || masterReceipt.walletCredited) {
      updateMember(masterReceipt.payerId, { walletBalance: newWalletBalance });
    }
  } catch {}

  return {
    updatedReceipt,
    createdContributions,
    newWalletBalance,
  };
}

/**
 * Delete a Master Receipt document from Firestore
 */
export async function deleteMasterReceiptFromFirestore(receiptId: string): Promise<void> {
  await safeClientFirestoreWrite(
    () => deleteDoc(doc(db, MASTER_RECEIPTS_COLLECTION, receiptId)),
    `deleting master receipt ${receiptId}`
  );
}

export interface WalletBulkPaymentItem {
  member: Member;
  amount: number;
  notes?: string;
}

/**
 * Pay Monthly or Generation contributions for multiple selected members directly from
 * a payer member's Credit Wallet (`walletBalance`) using an atomic Firestore writeBatch.
 * CRITICAL: When isMasterAdmin is false, child contributions are saved as 'Pending' until Master Admin approves.
 */
export async function paySelectedFromWalletInFirestore(params: {
  payer: Member;
  items: WalletBulkPaymentItem[];
  type: ContributionType;
  ethiopianMonth: number;
  ethiopianYear: number;
  linkedMasterReceipt?: MasterReceipt | null;
  isMasterAdmin?: boolean;
  recordedByName?: string;
  recordedByEmail?: string;
}): Promise<{
  createdContributions: Contribution[];
  newWalletBalance: number;
  updatedReceipt?: MasterReceipt;
}> {
  const {
    payer,
    items,
    type,
    ethiopianMonth,
    ethiopianYear,
    linkedMasterReceipt,
    isMasterAdmin = false,
    recordedByName = isMasterAdmin ? 'Master Admin' : 'Staff / Delegated User',
    recordedByEmail = '',
  } = params;

  const payableItems = items.filter((item) => Number(item.amount || 0) > 0);
  if (payableItems.length === 0) {
    throw new Error('ቢያንስ ከ0 ብር በላይ ክፍያ ያለው አንድ አባል መመረጥ አለበት።');
  }

  const totalDeduction = payableItems.reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const currentWallet = Number(payer.walletBalance || 0);

  if (totalDeduction > currentWallet) {
    throw new Error(
      `የ${payer.fullName} ቀሪ ሂሳብ (${currentWallet.toLocaleString()} ብር) ለጠቅላላ ክፍያው (${totalDeduction.toLocaleString()} ብር) በቂ አይደለም።`
    );
  }

  const ts = buildPaymentTimestamps();
  const nowIso = ts.paidAt;
  const baseTs = Date.now();
  const isGen = type === 'ትውልድ';
  const mNum = isGen ? 0 : Number(ethiopianMonth || 1);
  const yNum = Number(ethiopianYear || 2018);
  const mName = isGen ? 'የትውልድ መዋጮ' : getEthiopianMonthName(mNum);

  const canLinkMasterReceipt =
    Boolean(linkedMasterReceipt) &&
    Number(linkedMasterReceipt?.remainingBalance || 0) >= totalDeduction;

  const batchTxRef = canLinkMasterReceipt && linkedMasterReceipt
    ? linkedMasterReceipt.transactionRef || linkedMasterReceipt.receiptNumber
    : `WLT-${String(baseTs).slice(-6)}`;

  const createdContributions: Contribution[] = payableItems.map((item, idx) => {
    const amt = Number(item.amount || 0);
    const contribId = `CON-WLT-${baseTs}-${idx + 1}`;
    const receiptNo = canLinkMasterReceipt && linkedMasterReceipt
      ? `${linkedMasterReceipt.receiptNumber}-W${idx + 1}`
      : `WLT-RCPT-${String(baseTs).slice(-5)}-${idx + 1}`;

    return {
      id: contribId,
      memberId: item.member.id,
      memberName: item.member.fullName,
      familyId: item.member.familyId || payer.familyId || '',
      familyName: item.member.familyName || payer.familyName || '',
      generation: item.member.generation || 4,
      type,
      ethiopianMonth: mNum,
      ethiopianMonthName: mName,
      ethiopianYear: yNum,
      month: mNum,
      year: yNum,
      amount: amt,
      paidAmount: amt,
      status: isMasterAdmin ? 'ተከፍሏል' : 'Pending',
      intendedStatus: 'ተከፍሏል',
      paymentMethod: 'Credit Wallet (ቀሪ ሂሳብ)',
      transactionRef: batchTxRef,
      datePaid: ts.datePaid,
      paidAt: ts.paidAt,
      recordedBy: `${recordedByName} (Wallet Bulk Pay)`,
      recordedByEmail: recordedByEmail || undefined,
      ...(isMasterAdmin ? { approvedBy: recordedByName, approvedAt: ts.datePaid } : {}),
      receiptNumber: receiptNo,
      notes:
        item.notes?.trim() ||
        `ከ${payer.fullName} (${payer.id}) የCredit Wallet ቀሪ ሂሳብ የተከፈለ`,
      payerId: payer.id,
      payerName: payer.fullName,
      beneficiaryId: item.member.id,
      beneficiaryName: item.member.fullName,
      isProxyPayment: item.member.id !== payer.id,
      ...(canLinkMasterReceipt && linkedMasterReceipt
        ? {
            masterReceiptId: linkedMasterReceipt.id,
            masterReceiptNumber: linkedMasterReceipt.receiptNumber,
          }
        : {}),
    };
  });

  const newWalletBalance = Math.max(0, currentWallet - totalDeduction);

  let updatedReceipt: MasterReceipt | undefined;
  if (canLinkMasterReceipt && linkedMasterReceipt) {
    const newAllocated = Number(linkedMasterReceipt.allocatedAmount || 0) + totalDeduction;
    const newReceiptRemaining = Math.max(0, Number(linkedMasterReceipt.totalAmount || 0) - newAllocated);
    updatedReceipt = {
      ...linkedMasterReceipt,
      allocatedAmount: newAllocated,
      remainingBalance: newReceiptRemaining,
      allocationsCount: Number(linkedMasterReceipt.allocationsCount || 0) + createdContributions.length,
      walletCredited: true,
      status: newReceiptRemaining <= 0 ? 'Fully Allocated' : 'Partially Allocated',
      updatedAt: nowIso,
    };
  }

  const batch = writeBatch(db);

  for (const c of createdContributions) {
    const payload = sanitizeForFirestore({
      ...c,
      status: isMasterAdmin ? 'Paid' : 'Pending',
      statusAm: isMasterAdmin ? 'ተከፍሏል' : 'በመጠባበቅ ላይ (Pending)',
      updatedAt: nowIso,
    });
    batch.set(doc(db, CONTRIBUTIONS_COLLECTION, c.id), payload, { merge: true });
  }

  batch.set(
    doc(db, MEMBERS_COLLECTION, payer.id),
    {
      walletBalance: newWalletBalance,
      updatedAt: nowIso,
    },
    { merge: true }
  );

  if (updatedReceipt) {
    batch.set(
      doc(db, MASTER_RECEIPTS_COLLECTION, updatedReceipt.id),
      sanitizeForFirestore(updatedReceipt),
      { merge: true }
    );
  }

  await safeClientFirestoreWrite(
    () => batch.commit(),
    `paying ${createdContributions.length} members from wallet ${payer.id}`
  );

  try {
    addContributionsBatch(createdContributions);
    updateMember(payer.id, { walletBalance: newWalletBalance });
  } catch {}

  return {
    createdContributions,
    newWalletBalance,
    updatedReceipt,
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// ROLE MANAGEMENT & RBAC (Grant, Edit, Revoke, Restore, Real-Time Enforcement)
// ═══════════════════════════════════════════════════════════════════════════════

export function buildRoleAssignmentDocId(params: { memberId?: string; email?: string; phone?: string }): string {
  const cleanMemberId = String(params.memberId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (cleanMemberId) return cleanMemberId.slice(0, 128);

  const cleanEmail = String(params.email || '').trim().toLowerCase().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (cleanEmail) return `email_${cleanEmail}`.slice(0, 128);

  const cleanPhone = String(params.phone || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (cleanPhone) return `phone_${cleanPhone}`.slice(0, 128);

  return `role_${Date.now()}`;
}

export async function saveRoleAssignmentToFirestore(assignment: RoleAssignment): Promise<RoleAssignment> {
  const nowIso = new Date().toISOString();
  const cleanPhone = assignment.phone ? normalizePhoneNumber(assignment.phone) : '';
  const cleanEmail = assignment.email ? assignment.email.trim().toLowerCase() : '';
  const authMethod =
    assignment.authMethod === 'phone' || assignment.authMethod === 'email' || assignment.authMethod === 'both'
      ? assignment.authMethod
      : cleanPhone && cleanEmail
      ? 'both'
      : cleanEmail
      ? 'email'
      : 'phone';

  const derivedAuthEmail =
    (authMethod === 'phone' || authMethod === 'both') && cleanPhone
      ? getDummyEmailFromPhone(cleanPhone).toLowerCase()
      : cleanEmail;

  const docId =
    (assignment.id && /^[a-zA-Z0-9_-]+$/.test(assignment.id) ? assignment.id : '') ||
    buildRoleAssignmentDocId({
      memberId: assignment.memberId,
      email: cleanEmail,
      phone: cleanPhone,
    });

  // Never allow granting super_admin or manage_roles via delegated RoleAssignment records
  const safeRole = assignment.role === 'super_admin' ? 'co_admin' : assignment.role;
  const safePermissions = Array.isArray(assignment.permissions)
    ? assignment.permissions.filter((p) => p !== 'manage_roles')
    : [];

  const record: RoleAssignment = {
    ...assignment,
    id: docId,
    role: safeRole,
    permissions: safePermissions,
    authMethod,
    memberName: String(assignment.memberName || '').trim().slice(0, 120),
    phone: (authMethod === 'phone' || authMethod === 'both') && cleanPhone ? cleanPhone.slice(0, 40) : '',
    email: (authMethod === 'email' || authMethod === 'both') && cleanEmail ? cleanEmail.slice(0, 160) : '',
    authEmail: derivedAuthEmail ? derivedAuthEmail.slice(0, 160) : '',
    authUid: assignment.authUid ? String(assignment.authUid).trim().slice(0, 128) : '',
    grantedByEmail: String(assignment.grantedByEmail || auth.currentUser?.email || 'mesudnurga4830@gmail.com').trim().toLowerCase().slice(0, 160),
    grantedByName: String(assignment.grantedByName || 'Mesud Nurga').trim().slice(0, 120),
    grantedAt: assignment.grantedAt || nowIso,
    notes: assignment.notes ? String(assignment.notes).trim().slice(0, 500) : '',
    updatedAt: nowIso,
  };

  const sanitized = sanitizeForFirestore(record);
  const path = `${ROLE_ASSIGNMENTS_COLLECTION}/${docId}`;

  try {
    await setDoc(doc(db, ROLE_ASSIGNMENTS_COLLECTION, docId), sanitized, { merge: false });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }

  // Ensure any legacy delegated roleManagers entry is cleaned up (Super Admin only governs roles)
  if (record.authUid) {
    try {
      await deleteDoc(doc(db, ROLE_MANAGERS_COLLECTION, record.authUid));
    } catch {}
  }

  return record;
}

export async function revokeRoleAssignmentInFirestore(
  assignment: RoleAssignment,
  revokedByEmail?: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  const path = `${ROLE_ASSIGNMENTS_COLLECTION}/${assignment.id}`;
  const updated: RoleAssignment = {
    ...assignment,
    status: 'revoked',
    revokedAt: nowIso,
    revokedByEmail: String(revokedByEmail || auth.currentUser?.email || 'mesudnurga4830@gmail.com').trim().toLowerCase().slice(0, 160),
    updatedAt: nowIso,
  };

  try {
    await setDoc(doc(db, ROLE_ASSIGNMENTS_COLLECTION, assignment.id), sanitizeForFirestore(updated), { merge: false });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }

  if (assignment.authUid) {
    try {
      await deleteDoc(doc(db, ROLE_MANAGERS_COLLECTION, assignment.authUid));
    } catch {}
  }
}

export async function restoreRoleAssignmentInFirestore(assignment: RoleAssignment): Promise<void> {
  const nowIso = new Date().toISOString();
  const path = `${ROLE_ASSIGNMENTS_COLLECTION}/${assignment.id}`;
  const restorable: RoleAssignment = {
    ...assignment,
    permissions: (assignment.permissions || []).filter((p) => p !== 'manage_roles'),
    status: 'active',
    updatedAt: nowIso,
  };
  delete restorable.revokedAt;
  delete restorable.revokedByEmail;

  try {
    await setDoc(doc(db, ROLE_ASSIGNMENTS_COLLECTION, assignment.id), sanitizeForFirestore(restorable), { merge: false });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteRoleAssignmentFromFirestore(assignment: RoleAssignment): Promise<void> {
  const path = `${ROLE_ASSIGNMENTS_COLLECTION}/${assignment.id}`;
  try {
    await deleteDoc(doc(db, ROLE_ASSIGNMENTS_COLLECTION, assignment.id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }

  if (assignment.authUid) {
    try {
      await deleteDoc(doc(db, ROLE_MANAGERS_COLLECTION, assignment.authUid));
    } catch {}
  }
}

export function subscribeToAllRoleAssignments(
  onData: (assignments: RoleAssignment[]) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, ROLE_ASSIGNMENTS_COLLECTION),
    (snapshot) => {
      const list = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() } as RoleAssignment))
        .sort((a, b) => String(b.updatedAt || b.grantedAt || '').localeCompare(String(a.updatedAt || a.grantedAt || '')));
      onData(list);
    },
    (err) => {
      logSnapshotError(err, OperationType.LIST, ROLE_ASSIGNMENTS_COLLECTION);
      if (onError) onError(err);
    }
  );
}

export async function getMyRoleAssignmentsFromFirestore(user: User): Promise<RoleAssignment[]> {
  const results = new Map<string, RoleAssignment>();
  const coll = collection(db, ROLE_ASSIGNMENTS_COLLECTION);
  const cleanEmail = String(user.email || '').trim().toLowerCase();

  try {
    if (user.uid) {
      const snapUid = await getDocs(query(coll, where('authUid', '==', user.uid)));
      snapUid.forEach((d) => results.set(d.id, { id: d.id, ...d.data() } as RoleAssignment));
    }
  } catch {}

  try {
    if (cleanEmail) {
      const snapAuthEmail = await getDocs(query(coll, where('authEmail', '==', cleanEmail)));
      snapAuthEmail.forEach((d) => results.set(d.id, { id: d.id, ...d.data() } as RoleAssignment));
    }
  } catch {}

  try {
    if (cleanEmail && user.emailVerified) {
      const snapEmail = await getDocs(query(coll, where('email', '==', cleanEmail)));
      snapEmail.forEach((d) => results.set(d.id, { id: d.id, ...d.data() } as RoleAssignment));
    }
  } catch {}

  return Array.from(results.values());
}

export function subscribeToMyRoleAssignments(
  user: User,
  onData: (assignments: RoleAssignment[]) => void
): () => void {
  const coll = collection(db, ROLE_ASSIGNMENTS_COLLECTION);
  const cleanEmail = String(user.email || '').trim().toLowerCase();
  const buckets = new Map<string, Map<string, RoleAssignment>>();
  const unsubs: Array<() => void> = [];

  const emitMerged = () => {
    const merged = new Map<string, RoleAssignment>();
    buckets.forEach((bucketMap) => {
      bucketMap.forEach((val, key) => merged.set(key, val));
    });
    onData(Array.from(merged.values()));
  };

  if (user.uid) {
    unsubs.push(
      onSnapshot(
        query(coll, where('authUid', '==', user.uid)),
        (snap) => {
          const m = new Map<string, RoleAssignment>();
          snap.forEach((d) => m.set(d.id, { id: d.id, ...d.data() } as RoleAssignment));
          buckets.set('uid', m);
          emitMerged();
        },
        () => {}
      )
    );
  }

  if (cleanEmail) {
    unsubs.push(
      onSnapshot(
        query(coll, where('authEmail', '==', cleanEmail)),
        (snap) => {
          const m = new Map<string, RoleAssignment>();
          snap.forEach((d) => m.set(d.id, { id: d.id, ...d.data() } as RoleAssignment));
          buckets.set('authEmail', m);
          emitMerged();
        },
        () => {}
      )
    );
  }

  if (cleanEmail && user.emailVerified) {
    unsubs.push(
      onSnapshot(
        query(coll, where('email', '==', cleanEmail)),
        (snap) => {
          const m = new Map<string, RoleAssignment>();
          snap.forEach((d) => m.set(d.id, { id: d.id, ...d.data() } as RoleAssignment));
          buckets.set('email', m);
          emitMerged();
        },
        () => {}
      )
    );
  }

  return () => {
    unsubs.forEach((u) => u());
  };
}

// ═══════════════════════════════════════════════════════════════════════════════
// REAL-TIME USER PRESENCE & ACTIVITY MONITORING (user_presence collection)
// ═══════════════════════════════════════════════════════════════════════════════

export interface UpsertUserPresenceParams {
  userId: string;
  memberId?: string;
  fullName: string;
  phone?: string;
  email?: string;
  role: AppRoleType;
  roleLabel?: string;
  loginMethod: LoginMethodType;
  isOnline?: boolean;
}

function resolveTimestampMs(rawLastSeen: any, fallbackIso?: string): number {
  if (rawLastSeen && typeof rawLastSeen.toMillis === 'function') {
    return rawLastSeen.toMillis();
  }
  if (rawLastSeen && typeof rawLastSeen.seconds === 'number') {
    return rawLastSeen.seconds * 1000 + Math.floor((rawLastSeen.nanoseconds || 0) / 1e6);
  }
  if (rawLastSeen instanceof Date) {
    return rawLastSeen.getTime();
  }
  if (typeof rawLastSeen === 'number' && Number.isFinite(rawLastSeen)) {
    return rawLastSeen;
  }
  if (typeof rawLastSeen === 'string' && rawLastSeen.trim()) {
    const parsed = Date.parse(rawLastSeen);
    if (!Number.isNaN(parsed)) return parsed;
  }
  if (fallbackIso) {
    const parsedFallback = Date.parse(fallbackIso);
    if (!Number.isNaN(parsedFallback)) return parsedFallback;
  }
  return 0;
}

export async function upsertUserPresence(params: UpsertUserPresenceParams): Promise<void> {
  const currentUid = auth.currentUser?.uid;
  if (!params.userId || !currentUid || currentUid !== params.userId) return;

  const cleanUid = String(params.userId).trim().slice(0, 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanUid)) return;

  const cleanName = String(params.fullName || 'አባል / Member').trim().slice(0, 120) || 'Member';
  const cleanPhone = params.phone ? String(params.phone).trim().slice(0, 40) : '';
  const cleanEmail = params.email ? String(params.email).trim().toLowerCase().slice(0, 160) : '';
  const cleanMemberId = params.memberId ? String(params.memberId).trim().slice(0, 128) : '';
  const cleanRoleLabel = params.roleLabel ? String(params.roleLabel).trim().slice(0, 80) : '';
  const nowIso = new Date().toISOString();

  const payload: Record<string, any> = {
    userId: cleanUid,
    fullName: cleanName,
    role: params.role,
    loginMethod: params.loginMethod,
    isOnline: params.isOnline !== false,
    lastSeen: serverTimestamp(),
    updatedAt: nowIso,
  };

  if (cleanMemberId) payload.memberId = cleanMemberId;
  if (cleanPhone) payload.phone = cleanPhone;
  if (cleanEmail) payload.email = cleanEmail;
  if (cleanRoleLabel) payload.roleLabel = cleanRoleLabel;

  const path = `${USER_PRESENCE_COLLECTION}/${cleanUid}`;
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, USER_PRESENCE_COLLECTION, cleanUid), payload, { merge: false }),
    `updating user presence ${path}`
  );
}

export async function markUserPresenceOffline(userId: string): Promise<void> {
  const currentUid = auth.currentUser?.uid;
  if (!userId || !currentUid || currentUid !== userId) return;

  const cleanUid = String(userId).trim().slice(0, 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanUid)) return;

  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, USER_PRESENCE_COLLECTION, cleanUid), {
      isOnline: false,
      lastSeen: serverTimestamp(),
      updatedAt: nowIso,
    });
  } catch (err) {
    console.warn(`[Presence] markUserPresenceOffline notice for ${cleanUid}:`, err);
  }
}

export function sendOfflinePresenceKeepalive(userId: string, idToken: string | null): void {
  if (!userId || !idToken || typeof fetch === 'undefined') return;
  const cleanUid = String(userId).trim().slice(0, 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanUid)) return;

  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  const docName = `projects/${projectId}/databases/${databaseId}/documents/${USER_PRESENCE_COLLECTION}/${cleanUid}`;
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents:commit`;
  const nowIso = new Date().toISOString();

  try {
    void fetch(url, {
      method: 'POST',
      keepalive: true,
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields: {
                isOnline: { booleanValue: false },
                updatedAt: { stringValue: nowIso },
              },
            },
            updateMask: {
              fieldPaths: ['isOnline', 'updatedAt'],
            },
            updateTransforms: [
              {
                fieldPath: 'lastSeen',
                setToServerValue: 'REQUEST_TIME',
              },
            ],
          },
        ],
      }),
    }).catch(() => {});
  } catch {}
}

export function subscribeToUserPresence(
  onData: (users: UserPresenceRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, USER_PRESENCE_COLLECTION),
    { includeMetadataChanges: true },
    (snapshot) => {
      const list: UserPresenceRecord[] = snapshot.docs.map((d) => {
        const raw = d.data() as any;
        const lastSeenMs = resolveTimestampMs(raw.lastSeen, raw.updatedAt) || (snapshot.metadata.hasPendingWrites ? Date.now() : 0);
        return {
          userId: String(raw.userId || d.id),
          memberId: raw.memberId ? String(raw.memberId) : undefined,
          fullName: String(raw.fullName || 'ተጠቃሚ'),
          phone: raw.phone ? String(raw.phone) : undefined,
          email: raw.email ? String(raw.email) : undefined,
          role: (raw.role || 'member') as AppRoleType,
          roleLabel: raw.roleLabel ? String(raw.roleLabel) : undefined,
          loginMethod: (raw.loginMethod === 'google' ? 'google' : 'phone_pin') as LoginMethodType,
          isOnline: Boolean(raw.isOnline),
          lastSeenMs,
          updatedAt: raw.updatedAt ? String(raw.updatedAt) : undefined,
        };
      });

      list.sort((a, b) => {
        if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;
        return b.lastSeenMs - a.lastSeenMs;
      });

      onData(list);
    },
    (err) => {
      logSnapshotError(err, OperationType.LIST, USER_PRESENCE_COLLECTION);
      if (onError) onError(err);
    }
  );
}

// ═══════════════════════════════════════════════════════════════════════════════
// DELEGATED ROLE HOLDERS OVERALL ACTIVITIES AUDIT LOG (delegated_activities)
// ═══════════════════════════════════════════════════════════════════════════════

const ALLOWED_ACTIVITY_PERMISSION_KEYS = new Set<PermissionKey>([
  'manage_monthly_tracking',
  'manage_generation_tracking',
  'edit_member_contacts',
  'register_new_members',
  'view_dashboard',
  'record_payments',
  'manage_members',
  'view_payment_lists',
  'send_reminders',
  'manage_complaints',
  'manage_family_heads',
  'manage_settings',
  'manage_roles',
]);

export interface LogDelegatedActivityParams {
  actorUid: string;
  actorName: string;
  actorPhone?: string;
  actorEmail?: string;
  actorRole: AppRoleType;
  actorRoleLabel?: string;
  actorPermissions?: PermissionKey[];
  actionType: DelegatedActivityCategory;
  actionTitleAm: string;
  actionTitleEn?: string;
  summaryAm: string;
  summaryEn?: string;
  targetType?: 'member' | 'contribution' | 'family' | 'complaint' | 'reminder' | 'settings' | 'system';
  targetId?: string;
  targetName?: string;
  details?: string;
}

export async function logDelegatedActivity(params: LogDelegatedActivityParams): Promise<void> {
  const currentUid = auth.currentUser?.uid;
  if (!currentUid || !params.actorUid || currentUid !== params.actorUid) return;

  const cleanUid = String(params.actorUid).trim().slice(0, 128);
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanUid)) return;

  const activityId = `ACT_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const nowIso = new Date().toISOString();

  const cleanName = String(params.actorName || 'ተወካይ').trim().slice(0, 120) || 'Delegated User';
  const cleanTitleAm = String(params.actionTitleAm || 'እንቅስቃሴ').trim().slice(0, 160) || 'እንቅስቃሴ';
  const cleanSummaryAm = String(params.summaryAm || cleanTitleAm).trim().slice(0, 600) || cleanTitleAm;

  const payload: Record<string, any> = {
    id: activityId,
    actorUid: cleanUid,
    actorName: cleanName,
    actorRole: params.actorRole || 'secretary',
    actionType: params.actionType,
    actionTitleAm: cleanTitleAm,
    summaryAm: cleanSummaryAm,
    createdAt: serverTimestamp(),
    createdAtIso: nowIso,
  };

  const cleanPhone = params.actorPhone ? String(params.actorPhone).trim().slice(0, 40) : '';
  const cleanEmail = params.actorEmail ? String(params.actorEmail).trim().toLowerCase().slice(0, 160) : '';
  const cleanRoleLabel = params.actorRoleLabel ? String(params.actorRoleLabel).trim().slice(0, 100) : '';
  const cleanTitleEn = params.actionTitleEn ? String(params.actionTitleEn).trim().slice(0, 160) : '';
  const cleanSummaryEn = params.summaryEn ? String(params.summaryEn).trim().slice(0, 600) : '';
  const cleanTargetId = params.targetId ? String(params.targetId).trim().slice(0, 128) : '';
  const cleanTargetName = params.targetName ? String(params.targetName).trim().slice(0, 160) : '';
  const cleanDetails = params.details ? String(params.details).trim().slice(0, 1000) : '';

  if (cleanPhone) payload.actorPhone = cleanPhone;
  if (cleanEmail) payload.actorEmail = cleanEmail;
  if (cleanRoleLabel) payload.actorRoleLabel = cleanRoleLabel;
  if (Array.isArray(params.actorPermissions)) {
    const validPerms = Array.from(
      new Set(params.actorPermissions.filter((p) => ALLOWED_ACTIVITY_PERMISSION_KEYS.has(p)))
    ).slice(0, 20);
    if (validPerms.length > 0) {
      payload.actorPermissions = validPerms;
    }
  }
  if (cleanTitleEn) payload.actionTitleEn = cleanTitleEn;
  if (cleanSummaryEn) payload.summaryEn = cleanSummaryEn;
  if (params.targetType) payload.targetType = params.targetType;
  if (cleanTargetId) payload.targetId = cleanTargetId;
  if (cleanTargetName) payload.targetName = cleanTargetName;
  if (cleanDetails) payload.details = cleanDetails;

  const path = `${DELEGATED_ACTIVITIES_COLLECTION}/${activityId}`;
  await safeClientFirestoreWrite(
    () => setDoc(doc(db, DELEGATED_ACTIVITIES_COLLECTION, activityId), payload),
    `logging delegated activity ${path}`
  );
}

export function subscribeToDelegatedActivities(
  onData: (activities: DelegatedActivityRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, DELEGATED_ACTIVITIES_COLLECTION),
    { includeMetadataChanges: true },
    (snapshot) => {
      const list: DelegatedActivityRecord[] = snapshot.docs.map((d) => {
        const raw = d.data() as any;
        const createdAtMs =
          resolveTimestampMs(raw.createdAt, raw.createdAtIso) ||
          (snapshot.metadata.hasPendingWrites ? Date.now() : 0);
        return {
          id: String(raw.id || d.id),
          actorUid: String(raw.actorUid || ''),
          actorName: String(raw.actorName || 'ተወካይ'),
          actorPhone: raw.actorPhone ? String(raw.actorPhone) : undefined,
          actorEmail: raw.actorEmail ? String(raw.actorEmail) : undefined,
          actorRole: (raw.actorRole || 'secretary') as AppRoleType,
          actorRoleLabel: raw.actorRoleLabel ? String(raw.actorRoleLabel) : undefined,
          actorPermissions: Array.isArray(raw.actorPermissions)
            ? (raw.actorPermissions as PermissionKey[])
            : undefined,
          actionType: raw.actionType as DelegatedActivityCategory,
          actionTitleAm: String(raw.actionTitleAm || ''),
          actionTitleEn: raw.actionTitleEn ? String(raw.actionTitleEn) : undefined,
          summaryAm: String(raw.summaryAm || ''),
          summaryEn: raw.summaryEn ? String(raw.summaryEn) : undefined,
          targetType: raw.targetType || undefined,
          targetId: raw.targetId ? String(raw.targetId) : undefined,
          targetName: raw.targetName ? String(raw.targetName) : undefined,
          details: raw.details ? String(raw.details) : undefined,
          createdAtMs,
          createdAtIso: raw.createdAtIso
            ? String(raw.createdAtIso)
            : createdAtMs > 0
            ? new Date(createdAtMs).toISOString()
            : '',
        };
      });

      list.sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(list);
    },
    (err) => {
      logSnapshotError(err, OperationType.LIST, DELEGATED_ACTIVITIES_COLLECTION);
      if (onError) onError(err);
    }
  );
}

export async function deleteDelegatedActivityFromFirestore(activityId: string): Promise<void> {
  if (!activityId) return;
  const cleanId = String(activityId).trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) return;
  const path = `${DELEGATED_ACTIVITIES_COLLECTION}/${cleanId}`;
  await safeClientFirestoreWrite(
    () => deleteDoc(doc(db, DELEGATED_ACTIVITIES_COLLECTION, cleanId)),
    `deleting delegated activity ${path}`
  );
}
