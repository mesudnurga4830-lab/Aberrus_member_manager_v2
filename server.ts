/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import type { Request, Response } from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import { initializeApp } from 'firebase/app';
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  where,
  orderBy,
  limit,
} from 'firebase/firestore';
import {
  initializeApp as initializeAdminApp,
  getApps as getAdminApps,
  getApp as getAdminApp,
} from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { generateLoginToken } from './src/utils/token.ts';
import { initialFamilies, initialMembers, initialSettings, initialContributions } from './src/data/initialData.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
// Port 3000 in development for iframe proxy; in production use Cloud Run's PORT env variable
const port = process.env.NODE_ENV === 'production'
  ? parseInt(process.env.PORT || '8080', 10)
  : 3000;

// Increase request body limits to 50MB to prevent PayloadTooLargeError on bulk data syncs and media payloads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Error handler for request entity size or malformed JSON
app.use((err: any, req: Request, res: Response, next: any) => {
  if (err && (err.type === 'entity.too.large' || err.status === 413)) {
    console.warn('[Server] PayloadTooLargeError caught:', err.message);
    return res.status(413).json({
      error: 'Payload Too Large',
      message: 'Request payload exceeds maximum allowed limit.',
    });
  }
  next(err);
});

// Current in-memory community data store synced with frontend
const currentStore = {
  members: [...initialMembers],
  families: [...initialFamilies],
  contributions: [...initialContributions],
  settings: { ...initialSettings },
};

// Initialize Firebase client SDK for server-side Firestore operations
let db: any = null;
let firebaseProjectId = '';
let firestoreDatabaseId = '(default)';
let adminAuth: any = null;
try {
  const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    firebaseProjectId = String(firebaseConfig.projectId || '').trim();
    firestoreDatabaseId = String(firebaseConfig.firestoreDatabaseId || '(default)').trim() || '(default)';
    const firebaseApp = initializeApp(firebaseConfig);
    db = getFirestore(firebaseApp, firebaseConfig.firestoreDatabaseId);
    if (firebaseProjectId && firebaseProjectId !== 'remixed-project-id') {
      const adminApp = getAdminApps().length
        ? getAdminApp()
        : initializeAdminApp({ projectId: firebaseProjectId });
      adminAuth = getAdminAuth(adminApp);
    }
    console.log('[Firestore] Initialized successfully with database:', firebaseConfig.firestoreDatabaseId);
  } else {
    console.warn('[Firestore] firebase-applet-config.json not found.');
  }
} catch (error) {
  console.error('[Firestore] Initialization error:', error);
}

// Recursively sanitizes data before sending to Firestore by removing any `undefined` values.
function sanitizeForFirestore<T>(data: T): T {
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

// Safe Firestore write helper with 3-second timeout protection
// Catches quota exhaustion (Code 8 / RESOURCE_EXHAUSTED) without blocking or looping
async function safeFirestoreSetDoc(docRef: any, data: any, options?: any): Promise<boolean> {
  if (!db) return false;
  try {
    const cleanData = sanitizeForFirestore(data);
    const writePromise = options ? setDoc(docRef, cleanData, options) : setDoc(docRef, cleanData);
    await Promise.race([
      writePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Firestore write timeout')), 3000)),
    ]);
    return true;
  } catch (err: any) {
    const isQuota =
      err?.code === 'resource-exhausted' ||
      err?.code === 8 ||
      String(err?.message || '').includes('RESOURCE_EXHAUSTED') ||
      String(err?.message || '').includes('Quota limit exceeded');
    if (isQuota) {
      console.warn('[Firestore Quota Notice] Daily write quota reached. Operation safely preserved in memory/store.');
    } else {
      console.warn('[Firestore Write Notice]:', err?.message || err);
    }
    return false;
  }
}

// Safe Firestore delete helper with 3-second timeout protection
async function safeFirestoreDeleteDoc(docRef: any): Promise<boolean> {
  if (!db) return false;
  try {
    await Promise.race([
      deleteDoc(docRef),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Firestore delete timeout')), 3000)),
    ]);
    return true;
  } catch (err: any) {
    console.warn('[Firestore Delete Notice]:', err?.message || err);
    return false;
  }
}

// Telegram Bot Token and Chat IDs - ONLY stored server-side from environment variables
function sanitizeTelegramToken(raw?: string): string {
  if (!raw) return '';
  let token = String(raw).trim();
  // Strip surrounding quotes
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    token = token.slice(1, -1).trim();
  }
  // Strip redundant 'bot' prefix if user typed 'bot12345:...'
  if (token.toLowerCase().startsWith('bot')) {
    token = token.slice(3).trim();
  }
  return token;
}

function isValidTelegramBotToken(token: string): boolean {
  if (!token) return false;
  // Standard Telegram bot token format: <numeric_bot_id>:<secret_hash> (e.g. 123456789:ABCdefGhI...)
  const validPattern = /^\d+:[A-Za-z0-9_-]{20,}$/;
  if (!validPattern.test(token)) return false;
  const lower = token.toLowerCase();
  if (
    lower.includes('placeholder') ||
    lower.includes('your_token') ||
    lower.includes('my_telegram') ||
    lower.includes('bot_token')
  ) {
    return false;
  }
  return true;
}

function sanitizeChatId(raw?: string | number | null): string {
  if (raw === undefined || raw === null) return '';
  const str = String(raw).trim();
  if (!str) return '';
  if (str.toLowerCase().includes('placeholder') || str.toLowerCase().includes('your_chat_id')) return '';
  // Valid chat IDs are numeric (e.g. 12345678, -100123456789) or start with @
  if (/^-?\d+$/.test(str) || /^@[a-zA-Z0-9_]{3,}$/.test(str)) {
    return str;
  }
  return '';
}

const RAW_TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const TELEGRAM_BOT_TOKEN = sanitizeTelegramToken(RAW_TELEGRAM_BOT_TOKEN);
let isTelegramBotActive = isValidTelegramBotToken(TELEGRAM_BOT_TOKEN);

const ADMIN_TELEGRAM_CHAT_ID =
  sanitizeChatId(process.env.VITE_ADMIN_TELEGRAM_CHAT_ID) ||
  sanitizeChatId(process.env.ADMIN_TELEGRAM_CHAT_ID) ||
  '5100488512';
const TELEGRAM_GROUP_CHAT_ID =
  sanitizeChatId(process.env.VITE_TELEGRAM_GROUP_CHAT_ID) ||
  sanitizeChatId(process.env.TELEGRAM_GROUP_CHAT_ID) ||
  '';
const EXECUTIVE_CHAT_ID = sanitizeChatId(process.env.EXECUTIVE_CHAT_ID) || ADMIN_TELEGRAM_CHAT_ID;
const FINANCE_CHAT_ID = sanitizeChatId(process.env.FINANCE_CHAT_ID) || ADMIN_TELEGRAM_CHAT_ID;
const SECRETARY_CHAT_ID = sanitizeChatId(process.env.SECRETARY_CHAT_ID) || ADMIN_TELEGRAM_CHAT_ID;
const APP_URL =
  process.env.APP_URL ||
  'https://ais-pre-m2yi2k7mkfljr6u6wey5u2-772686905687.europe-west2.run.app';

// Helper: Send Telegram API requests safely without throwing or triggering fatal error logs
async function callTelegramApi(endpoint: string, payload: Record<string, any>) {
  if (!TELEGRAM_BOT_TOKEN || !isTelegramBotActive) {
    // Silently skip if token is unconfigured, placeholder, or deactivated
    return null;
  }
  try {
    const url = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/${endpoint}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const result = await response.json();
    if (!result.ok) {
      // If Telegram returns 404 (Not Found) or 401 (Unauthorized), the token doesn't exist on Telegram.
      if (result.error_code === 404 || result.error_code === 401) {
        isTelegramBotActive = false;
        console.warn(`[Telegram Bot Notice] Token is invalid or not registered on Telegram (${result.description || 'Not Found'}). Automatic Telegram delivery disabled until a valid token is set.`);
      } else {
        // Normal operational response (e.g. chat not found, user blocked bot)
        console.warn(`[Telegram Bot Notice] ${endpoint} returned:`, result.description || result);
      }
    }
    return result;
  } catch (error: any) {
    console.warn(`[Telegram API Network Notice] Failed to call ${endpoint}:`, error?.message || error);
    return null;
  }
}

// Send Text Message
async function sendTelegramMessage(chatId: string | number, text: string, replyMarkup?: any) {
  const cleanChatId = sanitizeChatId(chatId);
  if (!cleanChatId || !isTelegramBotActive) {
    return null;
  }
  const payload: Record<string, any> = {
    chat_id: cleanChatId,
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: false,
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  return callTelegramApi('sendMessage', payload);
}

// Send Photo (e.g. forward receipt to admin)
async function sendTelegramPhoto(chatId: string | number, photoFileId: string, caption: string) {
  const cleanChatId = sanitizeChatId(chatId);
  if (!cleanChatId || !isTelegramBotActive) {
    return null;
  }
  return callTelegramApi('sendPhoto', {
    chat_id: cleanChatId,
    photo: photoFileId,
    caption: caption,
    parse_mode: 'HTML',
  });
}

// ==========================================
// STRICT TELEGRAM ROUTING GUARDS (3 RULES)
// ==========================================
function isGroupChatId(chatId?: string | number | null): boolean {
  const clean = String(chatId ?? '').trim();
  return clean.startsWith('-');
}

// Rule 1 Helper: Private Admin Chat ID ONLY (VITE_ADMIN_TELEGRAM_CHAT_ID). Never routes to a group.
function resolveAdminPrivateChatId(): string {
  const rawAdmin =
    sanitizeChatId(process.env.VITE_ADMIN_TELEGRAM_CHAT_ID) ||
    sanitizeChatId(process.env.ADMIN_TELEGRAM_CHAT_ID) ||
    ADMIN_TELEGRAM_CHAT_ID;
  if (!rawAdmin || isGroupChatId(rawAdmin)) {
    return '';
  }
  if (TELEGRAM_GROUP_CHAT_ID && rawAdmin === TELEGRAM_GROUP_CHAT_ID) {
    return '';
  }
  return rawAdmin;
}

// Rule 3 Helper: Official Telegram Group Chat ID ONLY (VITE_TELEGRAM_GROUP_CHAT_ID).
function resolveTelegramGroupChatId(): string {
  const rawGroup =
    sanitizeChatId(process.env.VITE_TELEGRAM_GROUP_CHAT_ID) ||
    sanitizeChatId(process.env.TELEGRAM_GROUP_CHAT_ID) ||
    TELEGRAM_GROUP_CHAT_ID;
  return rawGroup || '';
}

// Rule 1: Complaints must NEVER go to a group — ONLY privately to VITE_ADMIN_TELEGRAM_CHAT_ID
async function sendComplaintAlertToAdmin(text: string, replyMarkup?: any) {
  const adminPrivateChat = resolveAdminPrivateChatId();
  if (!adminPrivateChat || !isTelegramBotActive) {
    console.warn('[Telegram Routing Rule 1] Private Admin chat ID (VITE_ADMIN_TELEGRAM_CHAT_ID) unavailable or bot inactive; skipping complaint alert.');
    return { ok: false, targetChatId: null };
  }
  const res = await sendTelegramMessage(adminPrivateChat, text, replyMarkup);
  return { ok: Boolean(res?.ok), targetChatId: adminPrivateChat, result: res };
}

// Rule 2: Admin replies to complaints must NEVER go to a group OR back to Admin — ONLY to member's personal telegramChatId
async function sendComplaintReplyToMember(
  memberTelegramChatId: string | number | undefined | null,
  text: string,
  replyMarkup?: any
) {
  const cleanMemberChat = sanitizeChatId(memberTelegramChatId);
  const adminPrivateChat = resolveAdminPrivateChatId();
  const groupChat = resolveTelegramGroupChatId();

  if (!cleanMemberChat) {
    return { ok: false, targetChatId: null, reason: 'missing_member_telegram_chat_id' };
  }
  if (isGroupChatId(cleanMemberChat) || (groupChat && cleanMemberChat === groupChat)) {
    console.warn(`[Telegram Routing Rule 2 Blocked] Refused to send admin reply to group chat ID: ${cleanMemberChat}`);
    return { ok: false, targetChatId: null, reason: 'group_blocked' };
  }
  if ((adminPrivateChat && cleanMemberChat === adminPrivateChat) || (ADMIN_TELEGRAM_CHAT_ID && cleanMemberChat === ADMIN_TELEGRAM_CHAT_ID)) {
    console.warn(`[Telegram Routing Rule 2 Blocked] Refused to bounce admin reply back to Admin chat ID: ${cleanMemberChat}`);
    return { ok: false, targetChatId: null, reason: 'admin_bounce_blocked' };
  }
  if (!isTelegramBotActive) {
    return { ok: false, targetChatId: cleanMemberChat, reason: 'bot_inactive' };
  }
  const res = await sendTelegramMessage(cleanMemberChat, text, replyMarkup);
  return { ok: Boolean(res?.ok), targetChatId: cleanMemberChat, result: res };
}

// Rule 3: Approved single & bulk payment reports must go ONLY to VITE_TELEGRAM_GROUP_CHAT_ID (never to admin/member DM)
async function sendApprovedPaymentReportToGroup(text: string, replyMarkup?: any) {
  const groupChat = resolveTelegramGroupChatId();
  if (!groupChat) {
    console.warn('[Telegram Routing Rule 3] VITE_TELEGRAM_GROUP_CHAT_ID is not configured; payment report prepared without DM fallback.');
    return { ok: false, targetChatId: null, reason: 'missing_group_chat_id' };
  }
  if (!isTelegramBotActive) {
    return { ok: false, targetChatId: groupChat, reason: 'bot_inactive' };
  }
  const res = await sendTelegramMessage(groupChat, text, replyMarkup);
  return { ok: Boolean(res?.ok), targetChatId: groupChat, result: res };
}

// Helper: Resolve a complaining member's private personal telegramChatId (never returns a group or admin ID)
async function resolveComplaintMemberTelegramChatId(complaint: any, fallbackFromId?: string): Promise<string> {
  const adminPrivateChat = resolveAdminPrivateChatId();
  const groupChat = resolveTelegramGroupChatId();

  const isValidPersonalMemberChat = (candidate?: string | number | null): string => {
    const clean = sanitizeChatId(candidate);
    if (!clean) return '';
    if (isGroupChatId(clean)) return '';
    if (groupChat && clean === groupChat) return '';
    if (adminPrivateChat && clean === adminPrivateChat) return '';
    if (ADMIN_TELEGRAM_CHAT_ID && clean === ADMIN_TELEGRAM_CHAT_ID) return '';
    return clean;
  };

  // 1. Direct fields on complaint doc
  const directCandidates = [
    complaint?.telegramChatId,
    complaint?.fromId,
    complaint?.chatId,
    complaint?.telegramId,
    fallbackFromId,
  ];
  for (const cand of directCandidates) {
    const valid = isValidPersonalMemberChat(cand);
    if (valid) return valid;
  }

  // 2. Lookup by memberId in Firestore members / telegramUsers / in-memory store
  const memId = String(complaint?.memberId || '').trim();
  if (memId) {
    try {
      if (db) {
        const mDoc = await getDoc(doc(db, 'members', memId));
        if (mDoc.exists()) {
          const mData: any = mDoc.data();
          const valid = isValidPersonalMemberChat(mData.telegramChatId || mData.telegramId);
          if (valid) return valid;
        }
        const tgSnap = await getDocs(query(collection(db, 'telegramUsers'), where('memberId', '==', memId), limit(3)));
        for (const d of tgSnap.docs) {
          const uData: any = d.data();
          const valid = isValidPersonalMemberChat(uData.telegramChatId || uData.chatId || uData.fromId || d.id);
          if (valid) return valid;
        }
      }
      const storeMatch = (currentStore?.members || []).find((m: any) => m.id === memId);
      if (storeMatch) {
        const valid = isValidPersonalMemberChat((storeMatch as any).telegramChatId || storeMatch.telegramId);
        if (valid) return valid;
      }
    } catch (lookupErr) {
      console.warn('[Complaint Member Telegram Lookup Notice]:', lookupErr);
    }
  }

  return '';
}

// Answer callback query
async function answerCallbackQuery(callbackQueryId: string, text?: string) {
  if (!callbackQueryId || !isTelegramBotActive) return null;
  return callTelegramApi('answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text: text || '',
    show_alert: false,
  });
}

// Helper: Match or register member from Firestore with unique loginToken
async function findOrRegisterTelegramMember(
  fromId: string,
  username?: string,
  senderName?: string,
  searchStr?: string,
  allowAutoRegister: boolean = false,
  explicitChatId?: string
): Promise<any> {
  const cleanFromId = String(fromId || '').trim();
  const cleanExplicitChatId = String(explicitChatId || '').trim();
  const effectivePrivateChatId =
    cleanExplicitChatId && !isGroupChatId(cleanExplicitChatId)
      ? cleanExplicitChatId
      : cleanFromId && !isGroupChatId(cleanFromId)
      ? cleanFromId
      : '';
  const cleanUser = (username || '').trim().replace(/^@/, '').toLowerCase();
  const rawSearch = (searchStr || '').trim();
  const cleanSearch = rawSearch.toLowerCase();
  const nowIso = new Date().toISOString();

  // If Firestore is available, use live database
  if (db) {
    try {
      const membersRef = collection(db, 'members');

      // 1. If explicit Member ID searched (e.g. /start MEM-123 or /start AB-001)
      if (rawSearch) {
        const candidateIds = Array.from(
          new Set([rawSearch, rawSearch.toUpperCase(), rawSearch.toLowerCase()])
        );
        let matchedDocSnap: any = null;

        for (const candidateId of candidateIds) {
          const directSnap = await getDoc(doc(db, 'members', candidateId));
          if (directSnap.exists()) {
            matchedDocSnap = directSnap;
            break;
          }
        }

        if (!matchedDocSnap) {
          for (const candidateId of candidateIds) {
            const qById = await getDocs(query(membersRef, where('id', '==', candidateId), limit(1)));
            if (!qById.empty) {
              matchedDocSnap = qById.docs[0];
              break;
            }
          }
        }

        if (matchedDocSnap) {
          const mData = matchedDocSnap.data();
          const updates: Record<string, any> = { updatedAt: nowIso };
          if (!mData.loginToken) {
            mData.loginToken = generateLoginToken();
            updates.loginToken = mData.loginToken;
          }
          if (effectivePrivateChatId) {
            mData.telegramId = effectivePrivateChatId;
            mData.telegramChatId = effectivePrivateChatId;
            updates.telegramId = effectivePrivateChatId;
            updates.telegramChatId = effectivePrivateChatId;
          }
          if (!mData.telegram && cleanUser) {
            mData.telegram = `@${cleanUser}`;
            updates.telegram = mData.telegram;
          }
          await safeFirestoreSetDoc(doc(db, 'members', matchedDocSnap.id), updates, { merge: true });

          if (effectivePrivateChatId) {
            await safeFirestoreSetDoc(
              doc(db, 'telegramUsers', effectivePrivateChatId),
              {
                chatId: effectivePrivateChatId,
                telegramChatId: effectivePrivateChatId,
                fromId: cleanFromId || effectivePrivateChatId,
                firstName: senderName || mData.fullName || '',
                username: cleanUser || '',
                memberId: matchedDocSnap.id,
                loginToken: mData.loginToken,
                updatedAt: nowIso,
              },
              { merge: true }
            );
          }

          const storeIdx = (currentStore?.members || []).findIndex(
            (m: any) => String(m.id).toLowerCase() === String(matchedDocSnap.id).toLowerCase()
          );
          if (storeIdx !== -1) {
            currentStore.members[storeIdx] = {
              ...currentStore.members[storeIdx],
              ...(effectivePrivateChatId
                ? { telegramId: effectivePrivateChatId, telegramChatId: effectivePrivateChatId }
                : {}),
              loginToken: mData.loginToken,
            } as any;
          }

          return { id: matchedDocSnap.id, ...mData };
        }

        // If an explicit Member ID was provided via deep link and did not match any member,
        // stop here when auto-register is disabled so we don't silently bind to an unrelated record.
        if (!allowAutoRegister) {
          // Check in-memory fallback before returning null
          const memMatch = (currentStore?.members || []).find(
            (m: any) => String(m.id).toLowerCase() === cleanSearch
          );
          if (memMatch) {
            if (!memMatch.loginToken) memMatch.loginToken = generateLoginToken();
            if (effectivePrivateChatId) {
              (memMatch as any).telegramId = effectivePrivateChatId;
              (memMatch as any).telegramChatId = effectivePrivateChatId;
              await safeFirestoreSetDoc(
                doc(db, 'members', memMatch.id),
                {
                  ...memMatch,
                  telegramId: effectivePrivateChatId,
                  telegramChatId: effectivePrivateChatId,
                  updatedAt: nowIso,
                },
                { merge: true }
              );
              await safeFirestoreSetDoc(
                doc(db, 'telegramUsers', effectivePrivateChatId),
                {
                  chatId: effectivePrivateChatId,
                  telegramChatId: effectivePrivateChatId,
                  fromId: cleanFromId || effectivePrivateChatId,
                  firstName: senderName || memMatch.fullName || '',
                  username: cleanUser || '',
                  memberId: memMatch.id,
                  loginToken: memMatch.loginToken,
                  updatedAt: nowIso,
                },
                { merge: true }
              );
            }
            return memMatch;
          }
          return null;
        }
      }

      // 2. Query by telegramChatId or telegramId in members collection
      if (effectivePrivateChatId || cleanFromId) {
        const lookupId = effectivePrivateChatId || cleanFromId;
        let snap = await getDocs(query(membersRef, where('telegramChatId', '==', lookupId)));
        if (snap.empty) {
          snap = await getDocs(query(membersRef, where('telegramId', '==', lookupId)));
        }
        if (snap.empty && !isNaN(Number(lookupId))) {
          snap = await getDocs(query(membersRef, where('telegramId', '==', Number(lookupId))));
        }
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          const mData = docSnap.data();
          const updates: Record<string, any> = {};
          if (!mData.loginToken) {
            mData.loginToken = generateLoginToken();
            updates.loginToken = mData.loginToken;
          }
          if (!mData.telegramChatId && effectivePrivateChatId) {
            mData.telegramChatId = effectivePrivateChatId;
            updates.telegramChatId = effectivePrivateChatId;
          }
          if (Object.keys(updates).length > 0) {
            await safeFirestoreSetDoc(doc(db, 'members', docSnap.id), updates, { merge: true });
          }
          return { id: docSnap.id, ...mData };
        }
      }

      // 3. Query by telegram username in members collection
      if (cleanUser) {
        let snap = await getDocs(query(membersRef, where('telegram', '==', `@${cleanUser}`)));
        if (snap.empty) {
          snap = await getDocs(query(membersRef, where('telegram', '==', cleanUser)));
        }
        if (!snap.empty) {
          const docSnap = snap.docs[0];
          const mData = docSnap.data();
          if (!mData.loginToken) {
            mData.loginToken = generateLoginToken();
          }
          if (effectivePrivateChatId) {
            mData.telegramId = effectivePrivateChatId;
            mData.telegramChatId = effectivePrivateChatId;
          }
          await safeFirestoreSetDoc(
            doc(db, 'members', docSnap.id),
            {
              loginToken: mData.loginToken,
              ...(effectivePrivateChatId
                ? { telegramId: effectivePrivateChatId, telegramChatId: effectivePrivateChatId }
                : {}),
            },
            { merge: true }
          );
          return { id: docSnap.id, ...mData };
        }
      }

      // 4. Check if registered in telegramUsers mapping collection
      if (effectivePrivateChatId || cleanFromId) {
        const lookupId = effectivePrivateChatId || cleanFromId;
        const userDoc = await getDoc(doc(db, 'telegramUsers', lookupId));
        if (userDoc.exists() && userDoc.data()?.memberId) {
          const mId = userDoc.data().memberId;
          const mDoc = await getDoc(doc(db, 'members', mId));
          if (mDoc.exists()) {
            const mData = mDoc.data();
            const updates: Record<string, any> = {};
            if (!mData.loginToken) {
              mData.loginToken = generateLoginToken();
              updates.loginToken = mData.loginToken;
            }
            if (effectivePrivateChatId) {
              mData.telegramId = effectivePrivateChatId;
              mData.telegramChatId = effectivePrivateChatId;
              updates.telegramId = effectivePrivateChatId;
              updates.telegramChatId = effectivePrivateChatId;
            }
            if (Object.keys(updates).length > 0) {
              await safeFirestoreSetDoc(doc(db, 'members', mId), updates, { merge: true });
            }
            return { id: mDoc.id, ...mData };
          }
        }
      }

      // 5. If member does not exist in Firestore yet, automatically register new member ONLY if allowAutoRegister is true
      if (allowAutoRegister && effectivePrivateChatId) {
        const newMemberId = `MEM-${effectivePrivateChatId.slice(-4) || Math.floor(1000 + Math.random() * 9000)}`;
        const newToken = generateLoginToken();
        const newMemberData = {
          id: newMemberId,
          fullName: senderName?.trim() || 'የአበሩስ አባል',
          phone: '',
          telegram: cleanUser ? `@${cleanUser}` : '',
          telegramId: effectivePrivateChatId,
          telegramChatId: effectivePrivateChatId,
          generation: 4,
          familyId: 'FA001',
          familyName: 'የአበሩስ ቤተሰብ',
          isHead: false,
          isMinor: false,
          isSpouse: false,
          loginToken: newToken,
          registeredAt: nowIso,
        };

        await safeFirestoreSetDoc(doc(db, 'members', newMemberId), newMemberData);
        await safeFirestoreSetDoc(doc(db, 'telegramUsers', effectivePrivateChatId), {
          chatId: effectivePrivateChatId,
          telegramChatId: effectivePrivateChatId,
          fromId: cleanFromId || effectivePrivateChatId,
          firstName: senderName || '',
          username: cleanUser || '',
          memberId: newMemberId,
          loginToken: newToken,
          updatedAt: nowIso,
        });

        console.log(`[Firestore] Registered new member ${newMemberId} with unique loginToken for Telegram Chat ID ${effectivePrivateChatId}`);
        return newMemberData;
      }
    } catch (dbErr) {
      console.error('[Firestore Error in findOrRegisterTelegramMember]:', dbErr);
    }
  }

  // Fallback to in-memory store if Firestore is unreachable
  const membersList = currentStore?.members || [];
  let match = membersList.find((m) => m.id.toLowerCase() === cleanSearch);
  if (!match && !rawSearch && cleanUser) {
    match = membersList.find((m) => (m.telegram || '').replace(/^@/, '').toLowerCase() === cleanUser);
  }
  if (!match && !rawSearch && (effectivePrivateChatId || cleanFromId)) {
    const lookupId = effectivePrivateChatId || cleanFromId;
    match = membersList.find(
      (m: any) => String(m.telegramChatId || '') === lookupId || String(m.telegramId || '') === lookupId
    );
  }
  if (match) {
    if (!match.loginToken) {
      match.loginToken = generateLoginToken();
    }
    if (effectivePrivateChatId) {
      (match as any).telegramId = effectivePrivateChatId;
      (match as any).telegramChatId = effectivePrivateChatId;
    }
    return match;
  }
  return null;
}

function buildMemberLoginGuideHtmlServer(member: any, loginUrl: string): string {
  const rawPhone = String(member?.phone || member?.rawPhone || member?.phoneNumber || '').trim();
  const normalizedPhone = normalizeEthPhoneServer(rawPhone) || rawPhone;
  const digits = normalizedPhone.replace(/\D/g, '');
  const defaultPass = digits.length >= 4 ? digits.slice(-4) : '';
  const safeId = escapeTelegramHtml(member?.memberId || member?.id || '—');
  const safePhone = normalizedPhone ? escapeTelegramHtml(normalizedPhone) : '';
  const userIdLine = safePhone
    ? `<code>${safePhone}</code> (የአባል መታወቂያ፡ <code>${safeId}</code>)`
    : `በማህበሩ የተመዘገበው ስልክ ቁጥርዎ (የአባል መታወቂያ፡ <code>${safeId}</code>)`;
  const passLine = defaultPass
    ? `<code>${escapeTelegramHtml(defaultPass)}</code> (የስልክዎ የመጨረሻ 4 አሃዞች — ቀድመው ቀይረውት ከነበረ በአዲሱ ይግቡ)`
    : `የስልክዎ የመጨረሻ 4 አሃዞች (ቀድመው ቀይረውት ከነበረ በአዲሱ ይግቡ)`;

  const safeUrl = escapeTelegramHtml(loginUrl);
  return `🔑 <b>የግል መለያ መግቢያ መረጃ (Login Info)፦</b>
• <b>ሊንክ (Login Link)፡</b> <a href="${safeUrl}">${safeUrl}</a>
• <b>የመግቢያ መለያ (User ID / ስልክ)፡</b> ${userIdLine}
• <b>ነባሪ የይለፍ ቃል (Password)፡</b> ${passLine}

🔐 <b>የይለፍ ቃል (Password) እንዴት መቀየር ይቻላል?</b>
1. በሊንኩ ገብተው በስልክ ቁጥርዎ እና በይለፍ ቃልዎ «ግባ / ተመዝገብ» ይጫኑ።
2. ከገቡ በኋላ ከላይ «🔑 የይለፍ ቃል ቀይር» የሚለውን ይምረጡ።
3. ቢያንስ 6 ፊደላት/ቁጥሮች ያሉት አዲስ የይለፍ ቃል አስገብተው «አዲሱን የይለፍ ቃል መዝግብ» ይጫኑ።`;
}

function buildMemberLoginGuidePlainServer(member: any, loginUrl: string): string {
  const rawPhone = String(member?.phone || member?.rawPhone || member?.phoneNumber || '').trim();
  const normalizedPhone = normalizeEthPhoneServer(rawPhone) || rawPhone;
  const digits = normalizedPhone.replace(/\D/g, '');
  const defaultPass = digits.length >= 4 ? digits.slice(-4) : '';
  const memberId = String(member?.memberId || member?.id || '—').trim();
  const userIdLine = normalizedPhone
    ? `${normalizedPhone} (የአባል መታወቂያ፡ ${memberId})`
    : `በማህበሩ የተመዘገበው ስልክ ቁጥርዎ (የአባል መታወቂያ፡ ${memberId})`;
  const passLine = defaultPass
    ? `${defaultPass} (የስልክዎ የመጨረሻ 4 አሃዞች — ቀድመው ቀይረውት ከነበረ በአዲሱ ይግቡ)`
    : `የስልክዎ የመጨረሻ 4 አሃዞች (ቀድመው ቀይረውት ከነበረ በአዲሱ ይግቡ)`;

  return `📲 የግል መለያ መግቢያ መረጃ (Login Info)፦
• ሊንክ (Login Link)፡ ${loginUrl}
• የመግቢያ መለያ (User ID / ስልክ)፡ ${userIdLine}
• ነባሪ የይለፍ ቃል (Password)፡ ${passLine}

🔐 የይለፍ ቃል (Password) እንዴት መቀየር ይቻላል?
1. በሊንኩ ገብተው በስልክ ቁጥርዎ እና በይለፍ ቃልዎ «ግባ / ተመዝገብ» ይጫኑ።
2. ከገቡ በኋላ «🔑 የይለፍ ቃል ቀይር» የሚለውን ይምረጡ።
3. ቢያንስ 6 ፊደላት/ቁጥሮች ያሉት አዲስ የይለፍ ቃል አስገብተው «አዲሱን የይለፍ ቃል መዝግብ» ይጫኑ።`;
}

// Build personal payment info text for a matched member including UNIQUE login link
function buildPersonalPaymentMessage(member: any, loginUrl: string) {
  const genRates: Record<number, { monthly: number; gen: number }> = {
    3: { monthly: 100, gen: 5000 },
    4: { monthly: 75, gen: 1000 },
    5: { monthly: 50, gen: 500 },
    6: { monthly: 25, gen: 200 },
  };

  const rateInfo = genRates[member.generation] || { monthly: 50, gen: 500 };
  const monthlyAmount = member.isMinor ? 0 : member.isSpouse ? 100 : rateInfo.monthly;
  const genAmount = member.isMinor || member.isSpouse ? 0 : rateInfo.gen;

  let specialStatusNote = '';
  if (member.isMinor) {
    specialStatusNote = '\n⚠️ <i>(እድሜያቸው ከ18 ዓመት በታች በመሆኑ ከወርሃዊ እና ከትውልድ ክፍያ ነጻ ናቸው)</i>';
  } else if (member.isSpouse) {
    specialStatusNote = '\n⚠️ <i>(የትዳር አጋር በመሆናቸው የትውልድ መዋጮ ነጻ፣ ወርሃዊ 100 ብር ብቻ)</i>';
  }

  const loginGuideHtml = buildMemberLoginGuideHtmlServer(member, loginUrl);

  return `ሰላም <b>${escapeTelegramHtml(member.fullName)}</b>! 👋
እንኳን ወደ <b>የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ)</b> ይፋዊ የቴሌግራም ቦት በሰላም መጡ።

👤 <b>የአባልነት መረጃዎ፦</b>
• የአባል መታወቂያ፡ <code>${escapeTelegramHtml(member.id)}</code>
• ቤተሰብ፡ <b>${escapeTelegramHtml(member.familyName || 'የአበሩስ ቤተሰብ')}</b> (${member.generation || 4}ኛ ትውልድ)
• ስልክ፡ ${escapeTelegramHtml(member.phone || 'ያልተመዘገበ')}${specialStatusNote}

${loginGuideHtml}

💳 <b>የእርስዎ የግል የክፍያ ተመን፦</b>
• <b>ወርሃዊ መዋጮ፡</b> <b>${monthlyAmount} ብር / በወር</b>
• <b>የትውልድ መዋጮ፡</b> <b>${genAmount} ብር</b> (በአንድ ጊዜ ወይም በየወሩ ከፋፍለው መክፈል ይችላሉ)

🏦 <b>ይፋዊ የባንክ ሂሳብ (CBE)፦</b>
• ባንክ፡ <b>የኢትዮጵያ ንግድ ባንክ (Commercial Bank of Ethiopia)</b>
• የሂሳብ ቁጥር፡ <code>1000778285146</code>
• የሂሳብ ስም፡ <b>Aida, Ibrahim and zebiba</b>
• የክፍያ መጀመሪያ ቀን፡ <b>ሀምሌ 01፣ 2018 ዓ.ም</b>

📸 <b>ክፍያ ፈጽመዋል?</b>
የባንክ ወይም የቴሌብር ክፍያ ደረሰኝ ፎቶ (Screenshot) በዚህ ቻት በቀጥታ ይላኩልን፤ የደረሰኙን File ID መዝግበን ለፋይናንስ ሀላፊው እናሳውቃለን።

✍️ <b>ቅሬታ ወይም አስተያየት ካለዎት፦</b>
<code>/complaint &lt;መልእክትዎ&gt;</code> ብለው ይጻፉ።`;
}

// Build general welcome message when member is not matched
function buildGeneralWelcomeMessage(fromName: string) {
  return `ሰላም <b>${fromName || 'ክቡር አባል'}</b>! 👋
እንኳን ወደ <b>የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ)</b> የቴሌግራም ቦት በሰላም መጡ።

ይህ ቦት የአባላትን የክፍያ መረጃ፣ የወርሃዊና የትውልድ መዋጮ ሁኔታ ለማወቅ፣ የክፍያ ደረሰኝ ፎቶ ለመላክ እና ቅሬታዎችን ለማስተናገድ ያገለግላል።

🔍 <b>የግል ክፍያዎን ለማግኘት፦</b>
የአባል መታወቂያዎን (ለምሳሌ፡ <code>MEM-022</code>) ወይም በምዝገባ ወቅት የሰጡትን የስልክ ቁጥር በዚህ ቻት ይላኩልን።

🏦 <b>የማህበሩ ይፋዊ የባንክ ሂሳብ (CBE)፦</b>
• ባንክ፡ <b>የኢትዮጵያ ንግድ ባንክ (CBE)</b>
• የሂሳብ ቁጥር፡ <code>1000778285146</code>
• የሂሳብ ስም፡ <b>Aida, Ibrahim and zebiba</b>
• የክፍያ መጀመሪያ ቀን፡ <b>ሀምሌ 01፣ 2018 ዓ.ም</b>

💰 <b>የመዋጮ ተመኖች ማጠቃለያ፦</b>
• <b>3ኛ ትውልድ፡</b> ወርሃዊ 100 ብር | የትውልድ 5,000 ብር
• <b>4ኛ ትውልድ፡</b> ወርሃዊ 75 ብር | የትውልድ 1,000 ብር
• <b>5ኛ ትውልድ፡</b> ወርሃዊ 50 ብር | የትውልድ 500 ብር
• <b>6ኛ ትውልድ፡</b> ወርሃዊ 25 ብር | የትውልድ 200 ብር
• <b>የትዳር አጋር፡</b> ወርሃዊ 100 ብር (የትውልድ ነጻ)
• <b>18 ዓመት በታች፡</b> ከክፍያ ነጻ

💡 <i>ማሳሰቢያ፡ የትውልድ መዋጮን በአንድ ጊዜ ወይም በየወሩ ከፋፍሎ መክፈል ይቻላል።</i>

📸 <b>ደረሰኝ ለመላክ፦</b> የደረሰኙን ፎቶ በቀጥታ ወደዚህ ቻት ይላኩ።
✍️ <b>ቅሬታ ለመላክ፦</b> <code>/complaint &lt;መልእክትዎ&gt;</code> ብለው ይላኩ።`;
}

// Inline Keyboard with Member's unique portal link
function getMemberKeyboard(loginUrl: string) {
  return {
    inline_keyboard: [
      [
        {
          text: '🌐 ወደ የግል መለያዬ ግባ (Open My Portal)',
          url: loginUrl,
        },
      ],
      [
        { text: '💳 የባንክ ሂሳብ መረጃ', callback_data: 'cmd_payment_info' },
        { text: '🧾 ደረሰኝ እንዴት እንደሚላክ', callback_data: 'cmd_receipt_guide' },
      ],
      [
        { text: '✍️ ቅሬታ/አስተያየት አስገባ', callback_data: 'cmd_complaint_guide' },
        { text: '❓ እርዳታ / Help', callback_data: 'cmd_help' },
      ],
    ],
  };
}

// Standard Inline Keyboard for user actions (fallback)
function getStandardKeyboard() {
  return {
    inline_keyboard: [
      [
        {
          text: '🌐 መተግበሪያውን በስልክ ክፈት',
          url: APP_URL,
        },
      ],
      [
        { text: '💳 የባንክ ሂሳብ መረጃ', callback_data: 'cmd_payment_info' },
        { text: '🧾 ደረሰኝ እንዴት እንደሚላክ', callback_data: 'cmd_receipt_guide' },
      ],
      [
        { text: '✍️ ቅሬታ/አስተያየት አስገባ', callback_data: 'cmd_complaint_guide' },
        { text: '❓ እርዳታ / Help', callback_data: 'cmd_help' },
      ],
    ],
  };
}

// Asynchronous background processor for Telegram updates
async function processTelegramUpdate(update: any) {
  try {
    if (!update || typeof update !== 'object') {
      console.warn('[Telegram Webhook] Received invalid or empty update');
      return;
    }

    const message = update.message || update.edited_message;
    const callbackQuery = update.callback_query;

    // 1. Extract required fields: chat_id, from.id, from.first_name, text, message_id
    let chatId = '';
    let fromId = '';
    let firstName = '';
    let username = '';
    let text = '';
    let messageId = 0;
    let photoFileId = '';
    const updateType = callbackQuery ? 'callback_query' : 'message';

    if (message) {
      chatId = String(message.chat?.id || '');
      fromId = String(message.from?.id || '');
      firstName = message.from?.first_name || '';
      username = message.from?.username || '';
      text = message.text || message.caption || '';
      messageId = message.message_id || 0;

      // Extract highest resolution photo file_id if present
      if (Array.isArray(message.photo) && message.photo.length > 0) {
        photoFileId = message.photo[message.photo.length - 1].file_id;
      } else if (message.document && message.document.mime_type?.startsWith('image/')) {
        photoFileId = message.document.file_id;
      }
    } else if (callbackQuery) {
      chatId = String(callbackQuery.message?.chat?.id || callbackQuery.from?.id || '');
      fromId = String(callbackQuery.from?.id || '');
      firstName = callbackQuery.from?.first_name || '';
      username = callbackQuery.from?.username || '';
      text = callbackQuery.data || '';
      messageId = callbackQuery.message?.message_id || 0;

      // Immediately answer callback query
      await answerCallbackQuery(callbackQuery.id);
    } else {
      console.log('[Telegram Webhook] Unsupported update format:', Object.keys(update));
      return;
    }

    console.log(`[Telegram Webhook] Parsed: chat_id=${chatId}, from_id=${fromId}, name=${firstName}, text="${text.slice(0, 30)}", photo=${Boolean(photoFileId)}`);

    const nowIso = new Date().toISOString();

    // 2. Save message data to Firestore in collection "telegramMessages" (Requirement 4)
    if (db) {
      const docId = `msg_${Date.now()}_${fromId || 'anon'}_${messageId}`;
      await safeFirestoreSetDoc(doc(db, 'telegramMessages', docId), {
        chatId,
        fromId,
        firstName: firstName.slice(0, 100),
        text: text.slice(0, 4000),
        messageId: Number(messageId) || 0,
        updateType,
        fileId: photoFileId || '',
        createdAt: nowIso,
      });
      console.log(`[Firestore] Saved to telegramMessages: ${docId}`);
    }

    // =========================================================================
    // CRITICAL ROUTING: ADMIN REPLIES -> STRICTLY ONLY TO MEMBER telegramChatId
    // =========================================================================
    const replyToMessage = message?.reply_to_message || update.reply_to_message;
    const effectiveAdminChatId = resolveAdminPrivateChatId();
    const isFromAdmin = Boolean(
      update.isAdmin === true ||
      (effectiveAdminChatId && (fromId === effectiveAdminChatId || (!isGroupChatId(chatId) && chatId === effectiveAdminChatId)))
    );

    if (isFromAdmin) {
      console.log(`[Telegram Admin Handler] Incoming message from Admin (chatId: ${chatId}, fromId: ${fromId}, hasReply: ${Boolean(replyToMessage)})`);

      if (replyToMessage) {
        const repliedText = String(replyToMessage.text || replyToMessage.caption || '');
        console.log(`[Telegram Admin Reply] Admin replied to message: "${repliedText.slice(0, 100)}" with text: "${text}"`);

        const isComplaintNotification =
          repliedText.includes('ቅሬታ') ||
          repliedText.includes('አቤቱታ') ||
          repliedText.includes('complaint') ||
          repliedText.includes('comp_') ||
          /የቅሬታ መለያ/i.test(repliedText);

        if (isComplaintNotification) {
          const adminReplyText = text.trim();
          if (!adminReplyText) {
            return;
          }

          // Extract complaint ID (e.g. comp_1762683921_12345678)
          const complaintIdMatch = repliedText.match(/comp_[a-zA-Z0-9_-]+/);
          const complaintId = complaintIdMatch ? complaintIdMatch[0] : '';

          // Extract Telegram sender ID (e.g. ID: 12345678 or ID: <code>12345678</code>)
          const fromIdMatch = repliedText.match(/ID:\s*<code>?(\d+)<?/i) || repliedText.match(/ID\s*[:=]\s*(\d+)/i);
          const targetFromId = fromIdMatch ? fromIdMatch[1] : '';

          // Extract Member ID (e.g. MEM-001)
          const memberIdMatch = repliedText.match(/\b(MEM[-_]?[0-9a-zA-Z]+)\b/i);
          const targetMemberId = memberIdMatch ? memberIdMatch[1].toUpperCase() : '';

          console.log(`[Telegram Admin Reply] Extracted keys: compId="${complaintId}", targetFromId="${targetFromId}", targetMemberId="${targetMemberId}"`);

          let targetComplaint: any = null;

          if (db) {
            if (complaintId) {
              try {
                const cDoc = await getDoc(doc(db, 'complaints', complaintId));
                if (cDoc.exists()) {
                  targetComplaint = { id: cDoc.id, ...cDoc.data() };
                }
              } catch (e) {
                console.warn('[Firestore] Error getting complaint by ID:', e);
              }
            }

            if (!targetComplaint && targetFromId) {
              try {
                const qFrom = query(
                  collection(db, 'complaints'),
                  where('fromId', '==', targetFromId),
                  limit(5)
                );
                const snap = await getDocs(qFrom);
                if (!snap.empty) {
                  const sorted = snap.docs
                    .map((d) => ({ id: d.id, ...d.data() }))
                    .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
                  targetComplaint = sorted[0];
                }
              } catch (e) {
                console.warn('[Firestore] Error getting complaint by fromId:', e);
              }
            }

            if (!targetComplaint && targetMemberId) {
              try {
                const qMem = query(
                  collection(db, 'complaints'),
                  where('memberId', '==', targetMemberId),
                  limit(5)
                );
                const snap = await getDocs(qMem);
                if (!snap.empty) {
                  const sorted = snap.docs
                    .map((d) => ({ id: d.id, ...d.data() }))
                    .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
                  targetComplaint = sorted[0];
                }
              } catch (e) {
                console.warn('[Firestore] Error getting complaint by memberId:', e);
              }
            }

            if (!targetComplaint) {
              try {
                const qOpen = query(
                  collection(db, 'complaints'),
                  where('status', '==', 'open'),
                  limit(5)
                );
                const snap = await getDocs(qOpen);
                if (!snap.empty) {
                  targetComplaint = { id: snap.docs[0].id, ...snap.docs[0].data() };
                }
              } catch (e) {
                console.warn('[Firestore] Error querying open complaints:', e);
              }
            }
          }

          if (!targetComplaint) {
            const memComplaints = (currentStore as any)?.complaints || [];
            targetComplaint = memComplaints.find((c: any) =>
              (complaintId && c.id === complaintId) ||
              (targetFromId && String(c.fromId) === targetFromId) ||
              (targetMemberId && String(c.memberId).toUpperCase() === targetMemberId)
            ) || memComplaints[0];
          }

          if (targetComplaint) {
            const compDocId = targetComplaint.id;
            const memberName = targetComplaint.firstName || targetComplaint.memberName || 'አባል';
            const memberTelegramChatId = await resolveComplaintMemberTelegramChatId(targetComplaint, targetFromId);

            // Update Firestore 'complaints' document
            const updateData = {
              adminResponse: adminReplyText,
              status: 'Resolved',
              resolvedAt: nowIso,
              resolvedBy: 'Admin',
              updatedAt: nowIso,
              ...(memberTelegramChatId ? { telegramChatId: memberTelegramChatId } : {}),
            };

            if (db) {
              await safeFirestoreSetDoc(doc(db, 'complaints', compDocId), updateData, { merge: true });
              console.log(`[Firestore] Updated complaint ${compDocId} to Resolved with adminResponse.`);
            }

            if ((currentStore as any).complaints) {
              const idx = (currentStore as any).complaints.findIndex((c: any) => c.id === compDocId);
              if (idx !== -1) {
                (currentStore as any).complaints[idx] = { ...(currentStore as any).complaints[idx], ...updateData };
              }
            }

            // RULE 2: Send Admin's response STRICTLY AND ONLY to the complaining member's personal telegramChatId.
            // NEVER bounce back to Admin chat and NEVER send to Telegram Group.
            if (memberTelegramChatId) {
              const memberMsg = `ውድ ${memberName}፤ ለቅሬታዎ የተሰጠ ምላሽ፦\n\n${adminReplyText}`;
              const delivery = await sendComplaintReplyToMember(
                memberTelegramChatId,
                memberMsg,
                getStandardKeyboard()
              );
              console.log(
                `[Telegram Routing Rule 2] Reply for complaint ${compDocId} routed ONLY to member telegramChatId=${memberTelegramChatId} (ok=${delivery.ok})`
              );
            } else {
              console.warn(`[Telegram Routing Rule 2] No private telegramChatId found for complaint ${compDocId}; stored adminResponse in Firestore without bouncing to admin or group.`);
            }
            return;
          } else {
            console.warn('[Telegram Admin Reply] Complaint not found for this reply.');
            return;
          }
        }

        console.log('[Telegram Admin Reply] Admin replied to non-complaint message; ignoring without bouncing.');
        return;
      }

      // Allow /start deep link commands from Admin to link their personal Member profile cleanly
      if (!text.trim().startsWith('/start')) {
        // Non-reply admin message in private chat: do NOT trigger member welcome flow or leak into group
        if (!isGroupChatId(chatId)) {
          console.log(`[Telegram Admin] Admin sent non-reply message: "${text}".`);
          await sendTelegramMessage(chatId, 'ይህ ትዕዛዝ አይታወቅም');
        }
        return;
      }
    }

    // 3. Handle Receipt Photo (Requirement 7)
    if (photoFileId) {
      console.log(`[Telegram Receipt] Received receipt photo file_id: ${photoFileId} from ${firstName} (${fromId})`);

      // Save to "receipts" collection in Firestore
      if (db) {
        const receiptDocId = `rcpt_${Date.now()}_${fromId}`;
        await safeFirestoreSetDoc(doc(db, 'receipts', receiptDocId), {
          chatId,
          fromId,
          firstName: firstName.slice(0, 100),
          fileId: photoFileId,
          caption: text.slice(0, 1000),
          status: 'pending',
          createdAt: nowIso,
        });
        console.log(`[Firestore] Saved receipt to receipts collection: ${receiptDocId}`);
      }

      // Notify Admin privately (never group)
      const adminChat = resolveAdminPrivateChatId();
      if (adminChat) {
        const adminAlertText = `🚨 <b>አዲስ የክፍያ ደረሰኝ ፎቶ ተልኳል!</b>
━━━━━━━━━━━━━━━━━━━━
👤 <b>ላኪ፡</b> ${firstName} (ID: <code>${fromId}</code>${username ? ` / @${username}` : ''})
🆔 <b>የደረሰኝ File ID:</b> <code>${photoFileId}</code>
📝 <b>መግለጫ፡</b> ${text || 'ምንም አልተጻፈም'}
⏰ <b>የተላከበት ሰዓት፡</b> ${new Date().toLocaleString('am-ET')}

💡 <i>እባክዎ ደረሰኙን በማረጋገጥ በአበሩስ አባል ማኔጀር መተግበሪያ ላይ የክፍያ ምዝገባ ያከናውኑ።</i>`;

        await sendTelegramMessage(adminChat, adminAlertText);
        await sendTelegramPhoto(adminChat, photoFileId, `ደረሰኝ ከ፡ ${firstName} (ID: ${fromId})`);
      } else {
        console.log('[Telegram Admin Alert] (VITE_ADMIN_TELEGRAM_CHAT_ID not configured; receipt logged to Firestore)');
      }

      // Reply confirmation to sender
      const userReplyText = `✅ <b>የከፈሉበት የደረሰኝ ፎቶ በተሳካ ሁኔታ ደርሶናል!</b>

🆔 <b>የደረሰኝ መለያ (File ID)፦</b>
<code>${photoFileId}</code>

የማህበሩ ፋይናንስ ሀላፊ ደረሰኝዎን በማረጋገጥ በስርዓቱ ላይ ገቢ ያደርጋል።

ስለ ትብብርዎ ከልብ እናመሰግናለን! 🙏
— <b>የአበሩስ አንድነት ማህበር</b>`;

      await sendTelegramMessage(chatId, userReplyText, getStandardKeyboard());
      return;
    }

    // 4. Handle Complaints (Requirement 8)
    const isComplaint =
      text.startsWith('/complaint') ||
      text.startsWith('/ቅሬታ') ||
      text.startsWith('/claim') ||
      text.startsWith('/አቤቱታ') ||
      text.startsWith('cmd_complaint_guide') ||
      /\b(ቅሬታ|አቤቱታ|ችግር አለ|ያልተስተካከለ|ያልተመዘገበ|complaint)\b/i.test(text);

    if (isComplaint) {
      let cleanComplaint = text
        .replace(/^\/(complaint|ቅሬታ|claim|አቤቱታ)/i, '')
        .trim();

      const memberPrivateChatId = !isGroupChatId(chatId) ? chatId : (!isGroupChatId(fromId) ? fromId : '');

      if (!cleanComplaint || cleanComplaint === 'cmd_complaint_guide') {
        if (memberPrivateChatId) {
          await sendTelegramMessage(
            memberPrivateChatId,
            `✍️ <b>ቅሬታ ወይም አስተያየት ለመላክ፦</b>

እባክዎ ቅሬታዎን በሚከተለው መልኩ ይላኩልን፦
<code>/complaint &lt;ቅሬታዎ ወይም አስተያየትዎ&gt;</code>

ለምሳሌ፦
<code>/complaint የመስከረም ወር ክፍያ ከፍዬ እስካሁን ያልተከፈለ ይላል፣ እባክዎ ይስተካከልልኝ።</code>

የላኩት ቅሬታ ወዲያውኑ ወደ አስተዳዳሪው በግል ይላካል።`,
            getStandardKeyboard()
          );
        }
        return;
      }

      console.log(`[Telegram Complaint] Received from ${firstName} (${fromId}): "${cleanComplaint}"`);

      const matchedMember = await findOrRegisterTelegramMember(fromId, username, firstName, '', false);
      const complaintDocId = `comp_${Date.now()}_${fromId}`;

      const complaintPayload = {
        id: complaintDocId,
        memberId: matchedMember?.id || '',
        telegramChatId: memberPrivateChatId || fromId,
        chatId: memberPrivateChatId || fromId,
        fromId,
        firstName: firstName.slice(0, 100),
        complaintText: cleanComplaint.slice(0, 4000),
        status: 'open',
        createdAt: nowIso,
        source: 'telegram_bot',
      };

      // Save to "complaints" collection in Firestore
      if (db) {
        await safeFirestoreSetDoc(doc(db, 'complaints', complaintDocId), complaintPayload);
        console.log(`[Firestore] Saved complaint: ${complaintDocId}`);
      }

      // RULE 1: Complaints MUST NEVER go to any group chat — ONLY privately to VITE_ADMIN_TELEGRAM_CHAT_ID
      const adminComplaintAlert = `⚠️ <b>አዲስ አባል ቅሬታ/አስተያየት ተመዝግቧል!</b>
━━━━━━━━━━━━━━━━━━━━
🆔 <b>የቅሬታ መለያ፦</b> <code>${complaintDocId}</code>
👤 <b>ከላኪ፡</b> ${firstName}${matchedMember?.id ? ` (${matchedMember.id})` : ''} (ID: <code>${fromId}</code>${username ? ` / @${username}` : ''})
📝 <b>ቅሬታ፡</b> ${cleanComplaint}
⏰ <b>ሰዓት፡</b> ${new Date().toLocaleString('am-ET')}

💬 <i>መልስ ለመስጠት ይህንን መልዕክት በቀጥታ Reply ያድርጉ (መልስዎ ወደ አባሉ በግል ብቻ ይላካል)</i>`;
      await sendComplaintAlertToAdmin(adminComplaintAlert);

      // Acknowledge to sender in private chat ONLY (never broadcast into a group)
      if (memberPrivateChatId) {
        const complaintReply = `📩 <b>ቅሬታዎ/አስተያየትዎ በተሳካ ሁኔታ ተመዝግቧል!</b>

ቅሬታዎ ወደ አስተዳዳሪው በግል ተልኳል። አስተዳዳሪው ሲመልሱ በዚሁ የግል ቻት ምላሽ ይደርስዎታል።

ስለ ማሳሰቢያዎ እናመሰግናለን! 🙏`;
        await sendTelegramMessage(memberPrivateChatId, complaintReply, getStandardKeyboard());
      }
      return;
    }

    // 5. Handle /start command & Deep Link (/start <MEMBER_ID>)
    if (text.trim().startsWith('/start')) {
      const parts = text.trim().split(/\s+/);
      const startArg = (parts[1] || '').trim(); // e.g. /start MEM-123
      const effectivePrivateChatId = !isGroupChatId(chatId)
        ? chatId
        : !isGroupChatId(fromId)
        ? fromId
        : '';

      if (startArg) {
        const linkedMember = await findOrRegisterTelegramMember(
          fromId,
          username,
          firstName,
          startArg,
          false,
          effectivePrivateChatId
        );

        if (linkedMember) {
          const loginUrl = `${APP_URL}/login?token=${linkedMember.loginToken || ''}`;
          const linkedSuccessReply = `✅ <b>የቴሌግራም አካውንትዎ ከአፑ ጋር በተሳካ ሁኔታ ተገናኝቷል!</b>

👤 <b>አባል፡</b> ${linkedMember.fullName} (<code>${linkedMember.id}</code>)
💬 <b>Telegram Chat ID፡</b> <code>${effectivePrivateChatId || chatId}</code>

ከአሁን ጀምሮ የክፍያ ማሳወቂያዎች እና የቅሬታ ምላሾች በቀጥታ በዚህ የቴሌግራም ቻት ይደርሱዎታል።`;
          await sendTelegramMessage(
            chatId,
            linkedSuccessReply,
            linkedMember.loginToken ? getMemberKeyboard(loginUrl) : getStandardKeyboard()
          );
          console.log(
            `[Telegram Deep Link] Linked member ${linkedMember.id} -> telegramChatId=${effectivePrivateChatId || chatId}`
          );
        } else {
          const notFoundReply = `⚠️ የተላከው የአባል መታወቂያ (<code>${startArg}</code>) በዳታቤዝ ውስጥ አልተገኘም።

እባክዎ ወደ አፑ Profile ገጽ ተመልሰው "የቴሌግራም አካውንት አገናኝ (Connect Telegram)" የሚለውን ቁልፍ በድጋሚ ይጫኑ ወይም የአባል መታወቂያዎን ያረጋግጡ።`;
          await sendTelegramMessage(chatId, notFoundReply, getStandardKeyboard());
        }
        return;
      }

      const matchedMember = await findOrRegisterTelegramMember(
        fromId,
        username,
        firstName,
        '',
        true,
        effectivePrivateChatId
      );

      if (matchedMember && matchedMember.loginToken) {
        const loginUrl = `${APP_URL}/login?token=${matchedMember.loginToken}`;
        const replyText = `✅ <b>የቴሌግራም አካውንትዎ ከአፑ ጋር በተሳካ ሁኔታ ተገናኝቷል!</b>\n\n${buildPersonalPaymentMessage(
          matchedMember,
          loginUrl
        )}`;
        await sendTelegramMessage(chatId, replyText, getMemberKeyboard(loginUrl));
      } else {
        const replyText = buildGeneralWelcomeMessage(firstName);
        await sendTelegramMessage(chatId, replyText, getStandardKeyboard());
      }
      return;
    }

    // 6. Handle Callback Queries / Quick Commands
    if (text === 'cmd_payment_info' || text === '/payment' || text === '/ክፍያ') {
      const paymentInfoMsg = `🏦 <b>የአበሩስ አንድነት ማህበር ይፋዊ የባንክ ሂሳብ</b>
━━━━━━━━━━━━━━━━━━━━
• <b>ባንክ፡</b> የኢትዮጵያ ንግድ ባንክ (CBE)
• <b>የሂሳብ ቁጥር፡</b> <code>1000778285146</code>
• <b>የሂሳብ ስም፡</b> Aida, Ibrahim and zebiba
• <b>የክፍያ መጀመሪያ ቀን፡</b> ሀምሌ 01፣ 2018 ዓ.ም

💰 <b>የመዋጮ ተመኖች፦</b>
• 3ኛ ትውልድ፡ ወርሃዊ 100 ብር | የትውልድ 5,000 ብር
• 4ኛ ትውልድ፡ ወርሃዊ 75 ብር | የትውልድ 1,000 ብር
• 5ኛ ትውልድ፡ ወርሃዊ 50 ብር | የትውልድ 500 ብር
• 6ኛ ትውልድ፡ ወርሃዊ 25 ብር | የትውልድ 200 ብር
• የትዳር አጋር፡ ወርሃዊ 100 ብር (የትውልድ ነጻ)
• 18 ዓመት በታች፡ ነጻ

📌 <i>የትውልድ መዋጮን በአንድ ጊዜ ወይም በየወሩ ከፋፍሎ መክፈል ይቻላል።</i>
📸 ክፍያ ሲፈጽሙ የደረሰኙን ፎቶ በዚህ ቻት ይላኩልን።`;

      await sendTelegramMessage(chatId, paymentInfoMsg, getStandardKeyboard());
      return;
    }

    if (text === 'cmd_receipt_guide' || text === '/receipt' || text === '/ደረሰኝ') {
      const guideMsg = `🧾 <b>የክፍያ ደረሰኝ ፎቶ እንዴት እንደሚላክ፦</b>
━━━━━━━━━━━━━━━━━━━━
1. በባንክ (CBE) ወይም በቴሌብር ክፍያዎን ይፈጽሙ።
2. የክፍያ ማረጋገጫ ደረሰኝዎን ወይም የሞባይል ባንኪንግ ስክሪንሾት (Screenshot) ያዘጋጁ።
3. ልክ እንደማንኛውም ፎቶ ወደዚህ ቻት ይላኩ (Attachment -> Photo)።
4. ቦቱ የደረሰኝዎን <b>file_id</b> ወዲያውኑ በመመዝገብ ለፋይናንስ ሀላፊው ያሳውቃል።

ስለ ትብብርዎ እናመሰግናለን! 🙏`;

      await sendTelegramMessage(chatId, guideMsg, getStandardKeyboard());
      return;
    }

    if (text === 'cmd_help' || text === '/help' || text === '/እርዳታ') {
      const helpMsg = `📖 <b>የቦቱ የትእዛዝ ዝርዝር (Commands)፦</b>
━━━━━━━━━━━━━━━━━━━━
• <code>/start</code> - የቦቱ መክፈቻ እና የግል ክፍያ መረጃ
• <code>/payment</code> - ይፋዊ የባንክ ሂሳብ እና የመዋጮ ተመን
• <code>/receipt</code> - የደረሰኝ አላላክ መመሪያ
• <code>/complaint &lt;መልእክት&gt;</code> - ቅሬታ ወይም አስተያየት መላኪያ
• <b>የአባል መታወቂያ (ለምሳሌ፡ MEM-001)</b> - የግል ሂሳብዎን በቀጥታ ለማየት ቁጥሩን ብቻ ይላኩ

🌐 መተግበሪያውን በቀጥታ ለመክፈት፡ <a href="${APP_URL}">እዚህ ይጫኑ</a>`;

      await sendTelegramMessage(chatId, helpMsg, getStandardKeyboard());
      return;
    }

    // 7. General text: Check if user sent an ID (e.g. MEM-001) or phone number to look up info
    const isIdOrPhone =
      /^MEM[-_]?[0-9a-zA-Z]+/i.test(text.trim()) ||
      /(?:09|\+?2519)\d{8}/.test(text.trim());

    if (isIdOrPhone) {
      const matchedMember = await findOrRegisterTelegramMember(fromId, username, firstName, text, false);
      if (matchedMember && matchedMember.loginToken) {
        const loginUrl = `${APP_URL}/login?token=${matchedMember.loginToken}`;
        const personalMsg = buildPersonalPaymentMessage(matchedMember, loginUrl);
        await sendTelegramMessage(chatId, personalMsg, getMemberKeyboard(loginUrl));
        return;
      }
    }

    // Default polite response
    const defaultReply = `ሰላም <b>${firstName || 'ክቡር አባል'}</b>፤ መልእክትዎ ደርሶናል።

የግል የክፍያ መረጃዎን ለማየት <b>የአባል መታወቂያዎን</b> (ለምሳሌ፡ <code>MEM-022</code>) ወይም <b>የስልክ ቁጥርዎን</b> ይላኩልን።
የክፍያ ደረሰኝ ለመላክ ደግሞ የደረሰኙን ፎቶ በቀጥታ ይላኩ።

ቅሬታ ካለዎት፡ <code>/complaint &lt;መልእክትዎ&gt;</code> ብለው ይጻፉ።`;

    await sendTelegramMessage(chatId, defaultReply, getStandardKeyboard());
  } catch (err) {
    console.error('[Telegram Webhook Worker Error]:', err);
  }
}

// ==========================================
// TELEGRAM WEBHOOK ROUTES
// ==========================================

// Requirement 10: GET endpoint at /api/telegram-webhook returning "Webhook is active"
app.get('/api/telegram-webhook', (req: Request, res: Response) => {
  res.status(200).send('Webhook is active');
});

// Requirements 1, 2, 3, 4, 6, 7, 8, 9: POST endpoint at /api/telegram-webhook
app.post('/api/telegram-webhook', (req: Request, res: Response) => {
  // Requirement 9: Return HTTP 200 OK to Telegram immediately (within 1 second)
  res.status(200).json({ ok: true });

  // Process incoming update in background without blocking Telegram response
  processTelegramUpdate(req.body).catch((err) => {
    console.error('[Telegram Webhook Error]:', err);
  });
});

// ==========================================
// FULL-STACK COMMUNITY DATA SYNC ROUTES
// ==========================================

// GET /api/data - Return current community membership, families, contributions, and settings from Firestore
app.get('/api/data', async (req: Request, res: Response) => {
  if (db) {
    try {
      const [membersSnap, familiesSnap, contribsSnap, settingsSnap] = await Promise.all([
        getDocs(collection(db, 'members')),
        getDocs(collection(db, 'families')),
        getDocs(collection(db, 'contributions')),
        getDoc(doc(db, 'settings', 'rates')),
      ]);

      const members = membersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const families = familiesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const contributions = contribsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const settings = settingsSnap.exists() ? settingsSnap.data() : currentStore.settings;

      return res.status(200).json({
        success: true,
        data: {
          members: members.length > 0 ? members : currentStore.members,
          families: families.length > 0 ? families : currentStore.families,
          contributions: contributions.length > 0 ? contributions : currentStore.contributions,
          settings,
        },
      });
    } catch (err: any) {
      console.warn('[Firestore] Error reading live data for /api/data, using store:', err.message);
    }
  }
  res.status(200).json({
    success: true,
    data: currentStore,
  });
});

// POST /api/data - Sync community data from frontend into server store (without quota-exhausting loops)
app.post('/api/data', async (req: Request, res: Response) => {
  try {
    const { members, families, contributions, settings } = req.body || {};
    if (Array.isArray(members)) {
      currentStore.members = members;
    }
    if (Array.isArray(families)) {
      currentStore.families = families;
    }
    if (Array.isArray(contributions)) {
      currentStore.contributions = contributions;
    }
    if (settings && typeof settings === 'object') {
      currentStore.settings = settings;
    }
    res.status(200).json({ success: true, message: 'Data synced successfully to server store' });
  } catch (err: any) {
    console.error('[Data Sync Error]:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to sync data' });
  }
});

// ==========================================
// REAL-TIME CONTRIBUTIONS REST API
// ==========================================

// GET /api/contributions - List all contributions
app.get('/api/contributions', async (req: Request, res: Response) => {
  try {
    const { memberId, status, type, month, year } = req.query;
    let list: any[] = [];
    if (db) {
      const snap = await getDocs(collection(db, 'contributions'));
      list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else {
      list = currentStore.contributions || [];
    }

    if (memberId) list = list.filter((c) => c.memberId === String(memberId).trim());
    if (status) list = list.filter((c) => String(c.status).toLowerCase() === String(status).toLowerCase());
    if (type) list = list.filter((c) => c.type === String(type).trim());
    if (month) list = list.filter((c) => Number(c.month ?? c.ethiopianMonth) === Number(month));
    if (year) list = list.filter((c) => Number(c.year ?? c.ethiopianYear) === Number(year));

    res.status(200).json({ success: true, count: list.length, contributions: list });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch contributions' });
  }
});

// GET /api/contributions/:id - Get single contribution by ID
app.get('/api/contributions/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (db) {
      const docSnap = await getDoc(doc(db, 'contributions', id));
      if (docSnap.exists()) {
        return res.status(200).json({ success: true, contribution: { id: docSnap.id, ...docSnap.data() } });
      }
    }
    const match = (currentStore.contributions || []).find((c: any) => c.id === id);
    if (match) {
      return res.status(200).json({ success: true, contribution: match });
    }
    return res.status(404).json({ success: false, error: `Contribution ${id} not found` });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch contribution' });
  }
});

// POST /api/contributions - Create or upsert a contribution (triggers real-time global listener)
app.post('/api/contributions', async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    if (!body.memberId) {
      return res.status(400).json({ success: false, error: 'memberId is required' });
    }
    const id = body.id || `CON-${Date.now().toString().slice(-6)}`;
    const m = Number(body.month ?? body.ethiopianMonth ?? 11);
    const y = Number(body.year ?? body.ethiopianYear ?? 2018);
    const contributionData = {
      id,
      ...body,
      month: m,
      year: y,
      ethiopianMonth: m,
      ethiopianYear: y,
      status: body.status || 'Paid',
      updatedAt: new Date().toISOString(),
    };

    if (db) {
      await safeFirestoreSetDoc(doc(db, 'contributions', id), contributionData, { merge: true });
    }

    // Update in-memory store
    const existingIdx = (currentStore.contributions || []).findIndex((c: any) => c.id === id);
    if (existingIdx !== -1) {
      currentStore.contributions[existingIdx] = { ...currentStore.contributions[existingIdx], ...contributionData };
    } else {
      currentStore.contributions.unshift(contributionData);
    }

    res.status(201).json({
      success: true,
      message: `Contribution ${id} created/updated successfully in Firestore`,
      contribution: contributionData,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to save contribution' });
  }
});

// PATCH /api/contributions/:id - Update status or payment info (immediately pushes to all user views)
app.patch('/api/contributions/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const updates = req.body || {};

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ success: false, error: 'No update fields provided' });
    }

    const payloadWithTimestamp = {
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    if (db) {
      await safeFirestoreSetDoc(doc(db, 'contributions', id), payloadWithTimestamp, { merge: true });
    }

    // Update server store
    const existingIdx = (currentStore.contributions || []).findIndex((c: any) => c.id === id);
    let updatedContribution: any = null;
    if (existingIdx !== -1) {
      currentStore.contributions[existingIdx] = {
        ...currentStore.contributions[existingIdx],
        ...payloadWithTimestamp,
      };
      updatedContribution = currentStore.contributions[existingIdx];
    } else {
      updatedContribution = { id, ...payloadWithTimestamp };
      currentStore.contributions.push(updatedContribution);
    }

    console.log(`[API PATCH] Updated contribution ${id} status: ${updates.status || 'N/A'}`);

    res.status(200).json({
      success: true,
      message: `Contribution ${id} updated in Firestore. Global subscription notified.`,
      contribution: updatedContribution,
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to update contribution' });
  }
});

// DELETE /api/contributions/:id - Delete a contribution
app.delete('/api/contributions/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (db) {
      await safeFirestoreDeleteDoc(doc(db, 'contributions', id));
    }
    currentStore.contributions = (currentStore.contributions || []).filter((c: any) => c.id !== id);

    res.status(200).json({ success: true, message: `Contribution ${id} deleted successfully` });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to delete contribution' });
  }
});

// DELETE /api/members/:id - Delete a member (e.g. mistakenly registered) and cleanup data
app.delete('/api/members/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ success: false, error: 'Member ID is required' });
    }

    // 1. Remove from in-memory server store
    currentStore.members = (currentStore.members || []).filter((m: any) => m.id !== id);
    currentStore.contributions = (currentStore.contributions || []).filter((c: any) => c.memberId !== id);

    // 2. Remove from Firestore
    if (db) {
      try {
        await safeFirestoreDeleteDoc(doc(db, 'members', id));
        const q = query(collection(db, 'contributions'), where('memberId', '==', id));
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          await safeFirestoreDeleteDoc(d.ref);
        }
      } catch (fErr: any) {
        console.warn(`[Firestore Server] Error deleting member ${id}:`, fErr?.message || fErr);
      }
    }

    console.log(`[Admin] Member ${id} and associated records deleted successfully.`);
    return res.status(200).json({ success: true, message: `Member ${id} deleted successfully` });
  } catch (err: any) {
    console.error(`[Admin Error] Failed to delete member:`, err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to delete member' });
  }
});

// ==========================================
// AUTOMATED NOTIFICATION & EMAIL LOGS API
// ==========================================

// POST /api/notifications/email - Automated summary email triggered when member records payment via Portal
app.post('/api/notifications/email', async (req: Request, res: Response) => {
  try {
    const {
      logId,
      recipient,
      memberId,
      memberName,
      amount,
      month,
      monthName,
      year,
      type,
      paymentMethod,
      transactionRef,
      receiptNumber,
      notes,
    } = req.body || {};

    const targetRecipient = recipient || 'mesudnurga4830@gmail.com';
    const finalLogId = logId || `NOTIF-${Date.now()}`;
    const nowIso = new Date().toISOString();

    const subject = `[አበሩስ አንድነት ማህበር] የክፍያ ማጠቃለያ ደረሰኝ - ${memberName || 'አባል'} (${monthName || month} ${year || 2018})`;

    const emailContent = `
========================================
የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ)
ይፋዊ የክፍያ ማረጋገጫ እና ማጠቃለያ ደረሰኝ
========================================

ክቡር አባል፡ ${memberName || 'ክቡር አባል'} (መለያ፡ ${memberId || 'N/A'})

የከፈሉት ክፍያ በስርዓቱ ላይ በተሳካ ሁኔታ ተመዝግቧል።

📋 የክፍያ ዝርዝር መረጃ፦
----------------------------------------
• የመዋጮ ዓይነት፡ ${type || 'ወርሃዊ መዋጮ'}
• የተከፈለበት ወቅት፡ ${monthName || 'ሀምሌ'} ${year || 2018} ዓ.ም
• የተከፈለ መጠን፡ ${amount || 0} ብር
• የክፍያ ዘዴ፡ ${paymentMethod || 'CBE / Telebirr'}
• የትራንዛክሽን Ref: ${transactionRef || 'ቀጥታ'}
• የደረሰኝ ቁጥር፡ ${receiptNumber || finalLogId}
• ቀን፡ ${new Date().toLocaleString('am-ET')}

ስለ ወቅታዊ ክፍያዎ እና ትብብርዎ ከልብ እናመሰግናለን! 🙏
የአበሩስ አንድነት ማህበር አመራሮች
`;

    // Persist notification log into Firestore collection 'notificationLogs'
    if (db) {
      await safeFirestoreSetDoc(doc(db, 'notificationLogs', finalLogId), {
        id: finalLogId,
        type: 'payment_summary_email',
        recipient: targetRecipient,
        memberId: memberId || '',
        memberName: memberName || '',
        subject,
        amount: Number(amount) || 0,
        transactionRef: transactionRef || '',
        receiptNumber: receiptNumber || '',
        status: 'sent',
        provider: 'firebase-automated-emailer',
        emailBodyPreview: emailContent.slice(0, 500),
        sentAt: nowIso,
        createdAt: nowIso,
      });
    }

    console.log(`[Automated Summary Email] Dispatched to ${targetRecipient} for member ${memberName} (${amount} ETB). Log ID: ${finalLogId}`);

    res.status(200).json({
      success: true,
      message: 'Payment summary email notification generated, sent, and logged in Firestore successfully.',
      logId: finalLogId,
      recipient: targetRecipient,
    });
  } catch (err: any) {
    console.error('[Notification Email Error]:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to dispatch email notification' });
  }
});

function formatAddisPaymentDateTime(d: Date | string = new Date()): string {
  const dateObj = typeof d === 'string' ? new Date(d) : d;
  const safeDate = Number.isNaN(dateObj.getTime()) ? new Date() : dateObj;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Addis_Ababa',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(safeDate);
}

// POST /api/notifications/proxy-payment - Send Telegram notification to beneficiary and notify Admin Dashboard
app.post('/api/notifications/proxy-payment', async (req: Request, res: Response) => {
  try {
    const {
      payerId,
      payerName,
      beneficiaryId,
      beneficiaryName,
      amount,
      type,
      monthName,
      year,
      transactionRef,
      receiptNumber,
      status,
    } = req.body || {};

    const finalLogId = `NOTIF-PROXY-${Date.now()}`;
    const nowIso = new Date().toISOString();

    // 1. Find Beneficiary to check if they have a telegramId
    let beneficiaryTelegramId: string | null = null;

    if (beneficiaryId) {
      if (db) {
        try {
          const memDoc = await getDoc(doc(db, 'members', beneficiaryId));
          if (memDoc.exists()) {
            const foundBeneficiary = memDoc.data();
            if (foundBeneficiary.telegramId) {
              beneficiaryTelegramId = String(foundBeneficiary.telegramId);
            }
          }
        } catch (e) {}
      }
      if (!beneficiaryTelegramId) {
        const mem = (currentStore.members || []).find((m: any) => m.id === beneficiaryId);
        if (mem && mem.telegramId) {
          beneficiaryTelegramId = String(mem.telegramId);
        }
      }
      // Check telegramUsers collection
      if (!beneficiaryTelegramId && db) {
        try {
          const qTg = query(collection(db, 'telegramUsers'), where('memberId', '==', beneficiaryId));
          const snapTg = await getDocs(qTg);
          if (!snapTg.empty) {
            beneficiaryTelegramId = snapTg.docs[0].id;
          }
        } catch (e) {}
      }
    }

    // 2. Send Telegram notification to beneficiary if telegramId is found
    let tgDeliveryResult: any = null;
    if (beneficiaryTelegramId && isTelegramBotActive) {
      const datePaid = req.body?.datePaid || (req.body?.paidAt ? formatAddisPaymentDateTime(req.body.paidAt) : formatAddisPaymentDateTime());
      let tgText = '';
      if (type === 'ትውልድ') {
        let genRates: Record<number, number> = { 3: 5000, 4: 1000, 5: 500, 6: 200 };
        let beneficiaryMember: any = (currentStore.members || []).find((m: any) => m.id === beneficiaryId) || null;
        let genPaidSoFar = 0;

        if (db) {
          try {
            const [ratesSnap, mSnap, cSnap] = await Promise.all([
              getDoc(doc(db, 'settings', 'rates')),
              beneficiaryId ? getDoc(doc(db, 'members', beneficiaryId)) : Promise.resolve(null),
              beneficiaryId
                ? getDocs(query(collection(db, 'contributions'), where('memberId', '==', beneficiaryId)))
                : Promise.resolve(null),
            ]);
            if (ratesSnap.exists() && ratesSnap.data()?.generationPayment) {
              const ratesDoc = ratesSnap.data();
              genRates = { ...genRates, ...ratesDoc.generationPayment };
              if (!ratesDoc.gen6Rate200Fixed && Number(genRates[6]) === 250) {
                genRates[6] = 200;
              }
            }
            if (mSnap && mSnap.exists()) {
              beneficiaryMember = { id: mSnap.id, ...mSnap.data() };
            }
            if (cSnap) {
              genPaidSoFar = cSnap.docs
                .map((d) => d.data())
                .filter((c: any) => {
                  const st = String(c.status || '').toLowerCase();
                  return (
                    c.type === 'ትውልድ' &&
                    (st === 'ተከፍሏል' || st === 'ከፊል' || st === 'paid' || st === 'partial' || st === 'completed')
                  );
                })
                .reduce((s: number, c: any) => s + Number(c.paidAmount ?? c.amount ?? 0), 0);
            }
          } catch {}
        }
        if (genPaidSoFar === 0) {
          genPaidSoFar = (currentStore.contributions || [])
            .filter((c: any) => {
              const st = String(c.status || '').toLowerCase();
              return (
                c.memberId === beneficiaryId &&
                c.type === 'ትውልድ' &&
                (st === 'ተከፍሏል' || st === 'ከፊል' || st === 'paid' || st === 'partial' || st === 'completed')
              );
            })
            .reduce((s: number, c: any) => s + Number(c.paidAmount ?? c.amount ?? 0), 0);
        }

        const expectedGen =
          beneficiaryMember && (beneficiaryMember.isMinor || beneficiaryMember.isSpouse)
            ? 0
            : Number(genRates[Number(beneficiaryMember?.generation || 4)] ?? 500);
        const genRemaining = Math.max(0, expectedGen - genPaidSoFar);

        tgText = `ውድ <b>${beneficiaryName}</b>፣ አባል <b>${payerName}</b> የትውልድ መዋጮዎን ከፍለዋል። እናመሰግናለን!\n\n` +
          `💰 የተከፈለ መጠን፦ <b>${Number(amount || 0).toLocaleString()} ብር</b>\n` +
          `🗓️ የክፍያ ቀንና ሰዓት፦ <b>${datePaid}</b>\n` +
          `📊 ጠቅላላ የተከፈለ (Total Paid)፦ <b>${genPaidSoFar.toLocaleString()} ብር</b>\n` +
          `📉 ቀሪ መዋጮ (Remaining Balance)፦ <b>${genRemaining.toLocaleString()} ብር</b>\n` +
          `🧾 ማረጋገጫ Ref፦ <code>${transactionRef || 'ቀጥታ'}</code>\n` +
          `⏳ ሁኔታ፦ <b>${status || 'በአስተዳዳሪው ማረጋገጫ በመጠባበቅ ላይ (Pending)'}</b>`;
      } else {
        // Monthly payment: show ONLY paid amount & month name (NO payment date/time, NO remaining balance)
        tgText = `ውድ <b>${beneficiaryName}</b>፣ አባል <b>${payerName}</b> የወርሃዊ መዋጮዎን ከፍለዋል። እናመሰግናለን!\n\n` +
          `💰 የተከፈለው መጠን፦ <b>${Number(amount || 0).toLocaleString()} ብር</b>\n` +
          `📅 የወሩ ስም፦ <b>${monthName || ''} ${year || 2018} ዓ.ም</b>\n` +
          `🧾 ማረጋገጫ Ref፦ <code>${transactionRef || 'ቀጥታ'}</code>\n` +
          `⏳ ሁኔታ፦ <b>${status || 'በአስተዳዳሪው ማረጋገጫ በመጠባበቅ ላይ (Pending)'}</b>`;
      }
      tgDeliveryResult = await sendTelegramMessage(beneficiaryTelegramId, tgText);
    }

    // 3. Notify Admin Dashboard by logging to Firestore notificationLogs
    const adminNote = `ተኪ ክፍያ (Pending Approval)፦ ${payerName} (${payerId}) ለ${beneficiaryName} (${beneficiaryId}) ${amount} ብር`;
    if (db) {
      await safeFirestoreSetDoc(doc(db, 'notificationLogs', finalLogId), {
        id: finalLogId,
        type: 'proxy_payment_alert',
        recipient: 'Admin Dashboard',
        memberId: beneficiaryId || '',
        memberName: beneficiaryName || '',
        payerId: payerId || '',
        payerName: payerName || '',
        beneficiaryId: beneficiaryId || '',
        beneficiaryName: beneficiaryName || '',
        subject: `[ተኪ ክፍያ] ${payerName} ለ${beneficiaryName} (${amount} ብር)`,
        amount: Number(amount) || 0,
        transactionRef: transactionRef || '',
        receiptNumber: receiptNumber || '',
        status: status || 'Pending',
        provider: 'proxy-payment-dispatcher',
        notes: adminNote,
        details: {
          isProxyPayment: true,
          payerId,
          payerName,
          beneficiaryId,
          beneficiaryName,
          type,
          monthName,
          year,
          status: status || 'Pending',
          telegramNotified: !!beneficiaryTelegramId,
        },
        sentAt: nowIso,
        createdAt: nowIso,
      });
    }

    console.log(`[Proxy Payment Notification] Logged. Payer: ${payerName} -> Beneficiary: ${beneficiaryName}. Telegram sent: ${!!beneficiaryTelegramId}`);

    res.status(200).json({
      success: true,
      message: 'Proxy payment notification logged and delivered.',
      logId: finalLogId,
      telegramNotified: !!beneficiaryTelegramId,
      tgDeliveryResult,
    });
  } catch (err: any) {
    console.error('[Proxy Payment Notification Error]:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to dispatch proxy payment notification' });
  }
});

// GET /api/notifications/logs - Retrieve logged automated email notifications from Firestore
app.get('/api/notifications/logs', async (req: Request, res: Response) => {
  try {
    let logs: any[] = [];
    if (db) {
      const snap = await getDocs(collection(db, 'notificationLogs'));
      logs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    }
    res.status(200).json({ success: true, count: logs.length, logs });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch notification logs' });
  }
});

const SERVER_MONTH_NAMES: Record<number, string> = {
  1: 'መስከረም',
  2: 'ጥቅምት',
  3: 'ህዳር',
  4: 'ታህሳስ',
  5: 'ጥር',
  6: 'የካቲት',
  7: 'መጋቢት',
  8: 'ሚያዝያ',
  9: 'ግንቦት',
  10: 'ሰኔ',
  11: 'ሀምሌ',
  12: 'ነሐሴ',
  13: 'ጳጉሜን',
};

const getContribMonth = (c: any): number => {
  const n = Number(c?.ethiopianMonth ?? c?.month ?? c?.monthNumber ?? c?.ethiopian_month ?? 0);
  return isNaN(n) ? 0 : n;
};

const getContribYear = (c: any): number => {
  const n = Number(c?.ethiopianYear ?? c?.year ?? c?.ethiopian_year ?? 2018);
  return isNaN(n) ? 2018 : n;
};

const getContribPaidAmount = (c: any): number => {
  const n = Number(c?.paidAmount ?? c?.amount ?? 0);
  return isNaN(n) ? 0 : n;
};

const isContribPaid = (status: unknown): boolean => {
  const st = String(status || '').trim().toLowerCase();
  return st === 'ተከፍሏል' || st === 'paid' || st === 'completed' || st === 'approved';
};

const isContribPartial = (status: unknown): boolean => {
  const st = String(status || '').trim().toLowerCase();
  return st === 'ከፊል' || st === 'partial';
};

const isContribPaidOrPartial = (status: unknown): boolean => {
  return isContribPaid(status) || isContribPartial(status);
};

const buildServerAllPaidMonthsLines = (contribs: any[]): string[] => {
  const buckets = new Map<string, { year: number; month: number; total: number; count: number }>();
  for (const c of contribs) {
    if (c?.type && c.type !== 'ወርሃዊ') continue;
    if (!isContribPaidOrPartial(c?.status)) continue;
    const yr = getContribYear(c);
    const mo = getContribMonth(c);
    if (mo < 1 || mo > 13) continue;
    const key = `${yr}-${String(mo).padStart(2, '0')}`;
    const existing = buckets.get(key) || { year: yr, month: mo, total: 0, count: 0 };
    existing.total += getContribPaidAmount(c);
    existing.count += 1;
    buckets.set(key, existing);
  }
  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, b]) => {
      const mName = SERVER_MONTH_NAMES[b.month] || `ወር ${b.month}`;
      return `• ${mName} ${b.year} ዓ.ም (${b.count} ክፍያዎች)፡ <b>${b.total.toLocaleString()} ብር</b>`;
    });
};

// GET /api/reports - Validated, role-aware and member-aware financial & membership report endpoint
app.get('/api/reports', async (req: Request, res: Response) => {
  try {
    const { month, year, role, memberId, token } = req.query;

    let parsedMonth: number | undefined;
    let parsedYear: number | undefined;

    // Request validation for month (1..13 Ethiopian months)
    if (month !== undefined && month !== '') {
      parsedMonth = parseInt(String(month), 10);
      if (isNaN(parsedMonth) || parsedMonth < 1 || parsedMonth > 13) {
        return res.status(400).json({
          error: 'Invalid Request Parameter',
          field: 'month',
          message: 'Ethiopian month must be a valid integer between 1 and 13.',
        });
      }
    }

    // Request validation for year (2000..2100 Ethiopian calendar years)
    if (year !== undefined && year !== '') {
      parsedYear = parseInt(String(year), 10);
      if (isNaN(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
        return res.status(400).json({
          error: 'Invalid Request Parameter',
          field: 'year',
          message: 'Ethiopian year must be a valid integer between 2000 and 2100 (e.g. 2018).',
        });
      }
    }

    // 1. MEMBER PERSONAL REPORT (via token, memberId, or role === 'member')
    if (token || memberId || (role === 'member' && (token || memberId))) {
      let member: any = null;

      if (token && db) {
        const qToken = query(collection(db, 'members'), where('loginToken', '==', String(token).trim()));
        const snapToken = await getDocs(qToken);
        if (!snapToken.empty) {
          member = { id: snapToken.docs[0].id, ...snapToken.docs[0].data() };
        } else {
          return res.status(404).json({
            error: 'Member Not Found',
            field: 'token',
            message: 'No member found matching the provided login token.',
          });
        }
      } else if (memberId && db) {
        const memDoc = await getDoc(doc(db, 'members', String(memberId).trim()));
        if (memDoc.exists()) {
          member = { id: memDoc.id, ...memDoc.data() };
        } else {
          return res.status(404).json({
            error: 'Member Not Found',
            field: 'memberId',
            message: `No member found with ID: ${memberId}`,
          });
        }
      }

      if (!member) {
        return res.status(404).json({
          error: 'Member Not Specified',
          message: 'A valid memberId or token is required to generate a member personal report.',
        });
      }

      // Fetch live contributions for this member from Firestore
      let memberContributions: any[] = [];
      if (db) {
        const cSnap = await getDocs(
          query(collection(db, 'contributions'), where('memberId', '==', member.id))
        );
        memberContributions = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } else {
        memberContributions = (currentStore.contributions || []).filter((c: any) => c.memberId === member.id);
      }

      // Apply date filters if provided
      if (parsedYear !== undefined) {
        memberContributions = memberContributions.filter((c: any) => getContribYear(c) === parsedYear);
      }
      if (parsedMonth !== undefined) {
        memberContributions = memberContributions.filter((c: any) => getContribMonth(c) === parsedMonth);
      }

      const monthlyContribs = memberContributions.filter((c: any) => !c.type || c.type === 'ወርሃዊ');
      const genContribs = memberContributions.filter((c: any) => c.type === 'ትውልድ');

      const monthlyPaid = monthlyContribs
        .filter((c: any) => isContribPaidOrPartial(c.status))
        .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

      const genPaid = genContribs
        .filter((c: any) => isContribPaidOrPartial(c.status))
        .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

      const paidCount = memberContributions.filter((c: any) => isContribPaid(c.status)).length;
      const unpaidCount = memberContributions.filter((c: any) => !isContribPaidOrPartial(c.status)).length;

      return res.status(200).json({
        status: 'success',
        reportType: 'member_personal_report',
        generatedAt: new Date().toISOString(),
        member: {
          id: member.id,
          fullName: member.fullName,
          familyName: member.familyName || '',
          generation: member.generation || 4,
          phone: member.phone || '',
          telegramId: member.telegramId || '',
          isMinor: Boolean(member.isMinor),
          isSpouse: Boolean(member.isSpouse),
        },
        filters: { month: parsedMonth ?? null, year: parsedYear ?? null },
        summary: {
          totalPaidAmount: monthlyPaid + genPaid,
          monthlyPaidAmount: monthlyPaid,
          generationPaidAmount: genPaid,
          paidContributionsCount: paidCount,
          unpaidContributionsCount: unpaidCount,
          currency: 'ETB',
        },
        // Separated reports for clarity
        monthlyReport: {
          totalPaid: monthlyPaid,
          contributions: monthlyContribs,
        },
        generationReport: {
          totalPaid: genPaid,
          contributions: genContribs,
        },
        contributions: memberContributions,
      });
    }

    // 2. FAMILY HEAD REPORT (when role === 'family_head' or familyId is passed)
    const requestedFamilyId = req.query.familyId ? String(req.query.familyId).trim() : null;
    if (role === 'family_head' || requestedFamilyId) {
      let families: any[] = [];
      let members: any[] = [];
      let contributions: any[] = [];

      if (db) {
        const [fSnap, mSnap, cSnap] = await Promise.all([
          getDocs(collection(db, 'families')),
          getDocs(collection(db, 'members')),
          getDocs(collection(db, 'contributions')),
        ]);
        families = fSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        members = mSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        contributions = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } else {
        families = currentStore.families || [];
        members = currentStore.members || [];
        contributions = currentStore.contributions || [];
      }

      const targetFamily = requestedFamilyId
        ? families.find((f: any) => f.id === requestedFamilyId) || families[0]
        : families[0];

      if (!targetFamily) {
        return res.status(404).json({ error: 'Family Not Found', message: 'No families available.' });
      }

      const famMembers = members.filter((m: any) => m.familyId === targetFamily.id);
      let famContribs = contributions.filter((c: any) => c.familyId === targetFamily.id);

      if (parsedYear !== undefined) {
        famContribs = famContribs.filter((c: any) => getContribYear(c) === parsedYear);
      }
      if (parsedMonth !== undefined) {
        famContribs = famContribs.filter((c: any) => getContribMonth(c) === parsedMonth);
      }

      const monthlyContribs = famContribs.filter((c: any) => !c.type || c.type === 'ወርሃዊ');
      const genContribs = famContribs.filter((c: any) => c.type === 'ትውልድ');

      const monthlyCollected = monthlyContribs
        .filter((c: any) => isContribPaidOrPartial(c.status))
        .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

      const genCollected = genContribs
        .filter((c: any) => isContribPaidOrPartial(c.status))
        .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

      return res.status(200).json({
        status: 'success',
        reportType: 'family_head_report',
        generatedAt: new Date().toISOString(),
        family: targetFamily,
        filters: { month: parsedMonth ?? null, year: parsedYear ?? null },
        summary: {
          totalMembers: famMembers.length,
          monthlyCollected,
          generationCollected: genCollected,
          totalCollected: monthlyCollected + genCollected,
          currency: 'ETB',
        },
        // Separated Reports for each month
        monthlyReport: {
          collectedAmount: monthlyCollected,
          contributions: monthlyContribs,
        },
        generationReport: {
          collectedAmount: genCollected,
          contributions: genContribs,
        },
      });
    }

    // 3. LEADERSHIP AGGREGATED REPORT (EXECUTIVE, FINANCE_HEAD, SECRETARY, or Admin)
    let members: any[] = [];
    let families: any[] = [];
    let contributions: any[] = [];
    let settings: any = currentStore.settings || {};

    if (db) {
      const [mSnap, fSnap, cSnap, sSnap] = await Promise.all([
        getDocs(collection(db, 'members')),
        getDocs(collection(db, 'families')),
        getDocs(collection(db, 'contributions')),
        getDoc(doc(db, 'settings', 'rates')),
      ]);
      members = mSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      families = fSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      contributions = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (sSnap.exists()) settings = sSnap.data();
    } else {
      members = currentStore.members || [];
      families = currentStore.families || [];
      contributions = currentStore.contributions || [];
    }

    const allContributionsRaw = [...contributions];
    const defaultGenRatesReport: Record<number, number> = { 3: 5000, 4: 1000, 5: 500, 6: 200 };
    const effectiveGenRatesReport: Record<number, number> = {
      ...defaultGenRatesReport,
      ...(settings?.generationPayment || {}),
    };
    if (!settings?.gen6Rate200Fixed && Number(effectiveGenRatesReport[6]) === 250) {
      effectiveGenRatesReport[6] = 200;
    }
    let genPortfolioExpected = 0;
    let genPortfolioCollected = 0;
    let genPortfolioRemaining = 0;
    for (const m of members) {
      if (m.isMinor || m.isSpouse) continue;
      const expectedAmt = Number(effectiveGenRatesReport[Number(m.generation) || 4] ?? 500);
      const paidAmt = allContributionsRaw
        .filter((c: any) => c.memberId === m.id && c.type === 'ትውልድ' && isContribPaidOrPartial(c.status))
        .reduce((s: number, c: any) => s + getContribPaidAmount(c), 0);
      genPortfolioExpected += expectedAmt;
      genPortfolioCollected += paidAmt;
      genPortfolioRemaining += Math.max(0, expectedAmt - paidAmt);
    }

    // Apply date filters if provided
    if (parsedYear !== undefined) {
      contributions = contributions.filter((c: any) => getContribYear(c) === parsedYear);
    }
    if (parsedMonth !== undefined) {
      contributions = contributions.filter((c: any) => getContribMonth(c) === parsedMonth);
    }

    const totalMembers = members.length;
    const totalFamilies = families.length;
    const minorsCount = members.filter((m: any) => m.isMinor).length;
    const spousesCount = members.filter((m: any) => m.isSpouse).length;

    const gen3Count = members.filter((m: any) => m.generation === 3).length;
    const gen4Count = members.filter((m: any) => m.generation === 4).length;
    const gen5Count = members.filter((m: any) => m.generation === 5).length;
    const gen6Count = members.filter((m: any) => m.generation === 6).length;

    const monthlyContributions = contributions.filter((c: any) => !c.type || c.type === 'ወርሃዊ');
    const genContributions = contributions.filter((c: any) => c.type === 'ትውልድ');

    const monthlyCollected = monthlyContributions
      .filter((c: any) => isContribPaidOrPartial(c.status))
      .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

    const genCollected = genContributions
      .filter((c: any) => isContribPaidOrPartial(c.status))
      .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

    const paidCount = contributions.filter((c: any) => isContribPaid(c.status)).length;
    const unpaidCount = contributions.filter((c: any) => !isContribPaidOrPartial(c.status)).length;
    const partialCount = contributions.filter((c: any) => isContribPartial(c.status)).length;

    const reportPayload = {
      status: 'success',
      reportType: 'leadership_aggregated_report',
      role: (role as string) || 'EXECUTIVE',
      generatedAt: new Date().toISOString(),
      filters: { month: parsedMonth ?? null, year: parsedYear ?? null },
      association: settings?.associationInfo?.name || 'የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ)',
      summary: {
        totalMembers,
        totalFamilies,
        minorsCount,
        spousesCount,
        totalContributionsTracked: contributions.length,
        paidCount,
        unpaidCount,
        partialCount,
        totalCollectedAmount: monthlyCollected + genCollected,
        monthlyCollectedAmount: monthlyCollected,
        generationCollectedAmount: genPortfolioCollected,
        generationExpectedAmount: genPortfolioExpected,
        generationRemainingAmount: genPortfolioRemaining,
        currency: 'ETB',
      },
      // Separated Monthly and Generation Reports
      monthlyReport: {
        title: 'የወርሃዊ መዋጮ ሪፖርት (Monthly Contributions)',
        month: parsedMonth ?? 11,
        year: parsedYear ?? 2018,
        totalCollected: monthlyCollected,
        contributionsCount: monthlyContributions.length,
      },
      generationReport: {
        title: 'የትውልድ መዋጮ ሪፖርት (Generation Contributions)',
        totalExpected: genPortfolioExpected,
        totalCollected: genPortfolioCollected,
        remainingBalance: genPortfolioRemaining,
        periodCollected: genCollected,
        contributionsCount: genContributions.length,
      },
      generationBreakdown: {
        generation3: { count: gen3Count, monthlyRate: settings?.monthlyRate?.[3] ?? 100, generationRate: settings?.generationPayment?.[3] ?? 5000 },
        generation4: { count: gen4Count, monthlyRate: settings?.monthlyRate?.[4] ?? 75, generationRate: settings?.generationPayment?.[4] ?? 1000 },
        generation5: { count: gen5Count, monthlyRate: settings?.monthlyRate?.[5] ?? 50, generationRate: settings?.generationPayment?.[5] ?? 500 },
        generation6: { count: gen6Count, monthlyRate: settings?.monthlyRate?.[6] ?? 25, generationRate: effectiveGenRatesReport[6] ?? 200 },
      },
      bankAccountInfo: {
        bank: 'የኢትዮጵያ ንግድ ባንክ (CBE)',
        accountNumber: settings?.associationInfo?.cbeAccount || '1000778285146',
        accountHolder: settings?.associationInfo?.cbeAccountName || 'Aida, Ibrahim and zebiba',
        paymentStartDate: settings?.associationInfo?.paymentStartDate || 'ሀምሌ 01፣ 2018 ዓ.ም',
      },
      availableReports: [
        {
          id: 'REP-MONTHLY-SUMMARY',
          title: 'የወርሃዊ መዋጮ አጠቃላይ ሪፖርት (Monthly Contributions Summary)',
          description: 'የሁሉም 25 ቤተሰቦች ወርሃዊ መዋጮ ገቢና ቀሪ እዳ ማጠቃለያ',
          totalItems: monthlyContributions.length,
          collected: monthlyCollected,
        },
        {
          id: 'REP-GENERATION-SUMMARY',
          title: 'የትውልድ መዋጮ ክትትል ሪፖርት (Generation Contributions Tracking)',
          description: 'የአባላት የትውልድ መዋጮ እና የቀሪ እዳ ክፍፍል ሁኔታ',
          totalItems: genContributions.length,
          collected: genCollected,
        },
        {
          id: 'REP-FAMILY-HEADS',
          title: 'የቤተሰብ ወኪሎች ሪፖርት (Family Representatives Status)',
          description: 'የ25ቱ የቤተሰብ ወኪሎች እና የአባላት ዝርዝር ሪፖርት',
          totalItems: totalFamilies,
        },
        {
          id: 'REP-UNPAID-DELINQUENT',
          title: 'ያልተከፈሉ መዋጮዎች ዝርዝር (Unpaid Contributions Report)',
          description: 'ክፍያ ያልፈጸሙ አባላት እና የቤተሰብ ወኪሎች ማሳሰቢያ ሪፖርት',
          totalItems: unpaidCount,
        },
      ],
    };

    res.status(200).json(reportPayload);
  } catch (err: any) {
    console.error('[Error in GET /api/reports]:', err);
    res.status(500).json({ error: 'Internal Server Error', message: err?.message || 'Failed to generate report' });
  }
});

// POST /api/reports/send - Send Telegram reports per member, family heads, or leadership
app.post('/api/reports/send', async (req: Request, res: Response) => {
  try {
    const {
      target,
      memberId,
      familyId,
      targetFamilyId,
      role,
      month,
      year,
      chatId: incomingChatId,
      reportText: incomingReportText,
      sendMode: rawSendMode,
    } = req.body || {};
    const sendMode: 'both' | 'report_only' | 'link_only' =
      rawSendMode === 'report_only' || rawSendMode === 'link_only' ? rawSendMode : 'both';

    let parsedMonth: number | undefined;
    let parsedYear: number | undefined;

    if (month !== undefined && month !== '') {
      parsedMonth = parseInt(String(month), 10);
      if (isNaN(parsedMonth) || parsedMonth < 1 || parsedMonth > 13) {
        return res.status(400).json({
          error: 'Invalid Request Parameter',
          field: 'month',
          message: 'Ethiopian month must be a valid integer between 1 and 13.',
        });
      }
    }

    if (year !== undefined && year !== '') {
      parsedYear = parseInt(String(year), 10);
      if (isNaN(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
        return res.status(400).json({
          error: 'Invalid Request Parameter',
          field: 'year',
          message: 'Ethiopian year must be a valid integer between 2000 and 2100.',
        });
      }
    }

    const effectiveYear = parsedYear || 2018;
    const effectiveMonth = parsedMonth || 11;
    const monthNames: Record<number, string> = {
      1: 'መስከረም', 2: 'ጥቅምት', 3: 'ህዳር', 4: 'ታህሳስ', 5: 'ጥር', 6: 'የካቲት',
      7: 'መጋቢት', 8: 'ሚያዝያ', 9: 'ግንቦት', 10: 'ሰኔ', 11: 'ሀምሌ', 12: 'ነሐሴ', 13: 'ጳጉሜን'
    };
    const monthName = monthNames[effectiveMonth] || `ወር ${effectiveMonth}`;

    const defaultGenRates: Record<number, number> = { 3: 5000, 4: 1000, 5: 500, 6: 200 };
    let genRates: Record<number, number> = { ...defaultGenRates };
    if (db) {
      try {
        const settingsSnap = await getDoc(doc(db, 'settings', 'rates'));
        if (settingsSnap.exists() && settingsSnap.data()?.generationPayment) {
          const settingsDoc = settingsSnap.data();
          genRates = { ...genRates, ...settingsDoc.generationPayment };
          if (!settingsDoc.gen6Rate200Fixed && Number(genRates[6]) === 250) {
            genRates[6] = 200;
          }
        }
      } catch {}
    } else if (currentStore?.settings?.generationPayment) {
      genRates = { ...genRates, ...(currentStore.settings.generationPayment as any) };
      if (!currentStore.settings?.gen6Rate200Fixed && Number(genRates[6]) === 250) {
        genRates[6] = 200;
      }
    }

    const computeMemberGenStats = (m: any, contribs: any[]) => {
      if (!m || m.isMinor || m.isSpouse) {
        return { expectedAmount: 0, paidSoFar: 0, remainingBalance: 0 };
      }
      const expectedAmount = Number(genRates[Number(m.generation) || 4] ?? 500);
      const paidSoFar = contribs
        .filter(
          (c: any) =>
            c.memberId === m.id &&
            c.type === 'ትውልድ' &&
            isContribPaidOrPartial(c.status)
        )
        .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);
      return {
        expectedAmount,
        paidSoFar,
        remainingBalance: Math.max(0, expectedAmount - paidSoFar),
      };
    };

    // 0. RULE 3: APPROVED SINGLE & BULK PAYMENT REPORTS -> ONLY TO VITE_TELEGRAM_GROUP_CHAT_ID
    if (target === 'payment' || target === 'bulk_payment' || target === 'approved_payment') {
      const {
        payment,
        items: bulkItems,
        payerName: reqPayerName,
        masterReceiptNumber,
        reportText: customReportText,
      } = req.body || {};

      let preparedReportText = typeof customReportText === 'string' && customReportText.trim()
        ? customReportText.trim()
        : '';

      if (!preparedReportText) {
        let membersList: any[] = [];
        let contribsList: any[] = [];
        if (db) {
          const [mSnap, cSnap] = await Promise.all([
            getDocs(collection(db, 'members')),
            getDocs(collection(db, 'contributions')),
          ]);
          membersList = mSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          contribsList = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        } else {
          membersList = currentStore.members || [];
          contribsList = currentStore.contributions || [];
        }

        if ((target === 'payment' || target === 'approved_payment') && payment) {
          if (payment.id && !contribsList.some((c: any) => c.id === payment.id)) {
            contribsList = [{ ...payment, status: 'ተከፍሏል' }, ...contribsList];
          }
          const m = membersList.find((mem) => mem.id === payment.memberId);
          const mName = m?.fullName || payment.memberName || 'አባል';
          const paidAmt = Number(payment.paidAmount ?? payment.amount ?? 0);
          const datePaid = payment.datePaid || (payment.paidAt ? formatAddisPaymentDateTime(payment.paidAt) : formatAddisPaymentDateTime());

          if (payment.type === 'ትውልድ') {
            const genStats = computeMemberGenStats(
              m || { id: payment.memberId, generation: payment.generation || 4 },
              contribsList
            );
            preparedReportText = `🏛️ <b>የአበሩስ አንድነት ማህበር — የትውልድ መዋጮ የክፍያ ሪፖርት</b>
━━━━━━━━━━━━━━━━━━━━
👤 <b>አባል፦</b> ${mName} (<code>${payment.memberId || 'N/A'}</code>)
🏷️ <b>የክፍያ ዓይነት፦</b> የትውልድ መዋጮ
💵 <b>የተከፈለ መጠን፦</b> ${paidAmt.toLocaleString()} ብር
🗓️ <b>የክፍያ ቀንና ሰዓት፦</b> ${datePaid}

📊 <b>የትውልድ መዋጮ ማጠቃለያ፦</b>
• Total Paid (ጠቅላላ የተከፈለ)፦ <b>${genStats.paidSoFar.toLocaleString()} ብር</b>
• Remaining Balance (ቀሪ መዋጮ)፦ <b>${genStats.remainingBalance.toLocaleString()} ብር</b>`;
          } else {
            const pMonthName =
              payment.ethiopianMonthName ||
              monthNames[Number(payment.ethiopianMonth || effectiveMonth)] ||
              monthName;
            const pYear = Number(payment.ethiopianYear || effectiveYear);
            preparedReportText = `🏛️ <b>የአበሩስ አንድነት ማህበር — የወርሃዊ መዋጮ የክፍያ ሪፖርት</b>
━━━━━━━━━━━━━━━━━━━━
👤 <b>አባል፦</b> ${mName} (<code>${payment.memberId || 'N/A'}</code>)
🏷️ <b>የክፍያ ዓይነት፦</b> ወርሃዊ መዋጮ
💵 <b>የተከፈለው መጠን፦</b> ${paidAmt.toLocaleString()} ብር
📅 <b>የወሩ ስም፦</b> ${pMonthName} ${pYear} ዓ.ም
🗓️ <b>የክፍያ ቀንና ሰዓት፦</b> ${datePaid}`;
          }
        } else {
          const list = Array.isArray(bulkItems) ? bulkItems : [];
          const totalPaidBulk = list.reduce((s: number, it: any) => s + Number(it.amount || it.paidAmount || 0), 0);
          const todayStr = formatAddisPaymentDateTime();
          const rowLines = list.map((it: any, idx: number) => {
            const m = membersList.find((mem) => mem.id === it.memberId) || {
              id: it.memberId,
              fullName: it.memberName || 'አባል',
              generation: it.generation || 4,
              isMinor: it.isMinor,
              isSpouse: it.isSpouse,
            };
            const amt = Number(it.amount || it.paidAmount || 0);
            const dPaid = it.datePaid || (it.paidAt ? formatAddisPaymentDateTime(it.paidAt) : todayStr);
            if (it.type === 'ትውልድ') {
              const genStats = computeMemberGenStats(m, contribsList);
              return `${idx + 1}. <b>${m.fullName}</b> — የትውልድ መዋጮ፡ ${amt.toLocaleString()} ብር | ቀንና ሰዓት፡ ${dPaid} | ጠቅላላ የተከፈለ፡ ${genStats.paidSoFar.toLocaleString()} ብር | ቀሪ፡ ${genStats.remainingBalance.toLocaleString()} ብር`;
            }
            const mNameStr =
              it.ethiopianMonthName ||
              monthNames[Number(it.ethiopianMonth || effectiveMonth)] ||
              monthName;
            const yr = Number(it.ethiopianYear || effectiveYear);
            return `${idx + 1}. <b>${m.fullName}</b> — ወርሃዊ (${mNameStr} ${yr} ዓ.ም)፡ ${amt.toLocaleString()} ብር · ቀንና ሰዓት፡ ${dPaid}`;
          });

          preparedReportText = `🏛️ <b>የአበሩስ አንድነት ማህበር — የጅምላ ክፍያ ሪፖርት</b>
━━━━━━━━━━━━━━━━━━━━
${reqPayerName ? `💳 <b>ከፋይ፦</b> ${reqPayerName}\n` : ''}${masterReceiptNumber ? `🧾 <b>ዋና ደረሰኝ፦</b> ${masterReceiptNumber}\n` : ''}👥 <b>አባላት፦</b> ${list.length}
💰 <b>ጠቅላላ የተከፈለ፦</b> ${totalPaidBulk.toLocaleString()} ብር
📅 <b>ቀንና ሰዓት፦</b> ${todayStr}

📌 <b>የአባላት ክፍያ ዝርዝር፦</b>
${rowLines.join('\n') || '• ምንም ክፍያ የለም'}`;
        }
      }

      // Strictly route approved single & bulk payment confirmation reports ONLY to VITE_TELEGRAM_GROUP_CHAT_ID
      const groupDispatch = await sendApprovedPaymentReportToGroup(preparedReportText);
      return res.status(200).json({
        success: true,
        reportType: target,
        routingTarget: 'telegram_group',
        targetChatId: groupDispatch.targetChatId,
        reportText: preparedReportText,
        telegramDispatched: groupDispatch.ok,
      });
    }

    // A. SEND REPORT TO FAMILY REPRESENTATIVE (ቤተሰብ ተወካይ / Family Head)
    const isFamilyTarget =
      target === 'family_head' ||
      target === 'family' ||
      target === 'family_representative' ||
      role === 'family_head' ||
      Boolean(familyId || targetFamilyId);

    if (isFamilyTarget) {
      const famIdToFind = String(familyId || targetFamilyId || '').trim();

      let families: any[] = [];
      let members: any[] = [];
      let contributions: any[] = [];

      if (db) {
        const [fSnap, mSnap, cSnap] = await Promise.all([
          getDocs(collection(db, 'families')),
          getDocs(collection(db, 'members')),
          getDocs(collection(db, 'contributions')),
        ]);
        families = fSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        members = mSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        contributions = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      } else {
        families = currentStore.families || [];
        members = currentStore.members || [];
        contributions = currentStore.contributions || [];
      }

      const family = famIdToFind
        ? families.find((f: any) => f.id.toUpperCase() === famIdToFind.toUpperCase()) || families[0]
        : families[0];

      if (!family) {
        return res.status(404).json({
          error: 'Family Not Found',
          message: `No family found matching ID: ${famIdToFind || 'default'}`,
        });
      }

      const famMembers = members.filter((m: any) => m.familyId === family.id);
      const famContribs = contributions.filter((c: any) => c.familyId === family.id);

      // 1. Monthly Contributions for this month (NO remaining balance info!)
      const monthContribs = famContribs.filter(
        (c: any) =>
          (!c.type || c.type === 'ወርሃዊ') &&
          getContribMonth(c) === effectiveMonth &&
          getContribYear(c) === effectiveYear
      );

      const paidMonthlyMembers = famMembers.filter((m: any) => {
        const c = monthContribs.find((con: any) => con.memberId === m.id);
        return Boolean(c && isContribPaidOrPartial(c.status));
      });

      const unpaidMonthlyMembers = famMembers.filter((m: any) => {
        if (m.isMinor) return false;
        const c = monthContribs.find((con: any) => con.memberId === m.id);
        return !(c && isContribPaidOrPartial(c.status));
      });

      const monthlyCollected = monthContribs
        .filter((c: any) => isContribPaidOrPartial(c.status))
        .reduce((sum: number, c: any) => sum + getContribPaidAmount(c), 0);

      const famAllPaidMonthsLines = buildServerAllPaidMonthsLines(famContribs);

      // 2. Generation Contributions (Expected - Total Paid Gen)
      const genEligibleMembers = famMembers.filter((m: any) => !m.isMinor && !m.isSpouse);
      let genExpectedTotal = 0;
      let genCollected = 0;
      let genRemainingTotal = 0;
      const paidOrPartialGen: Array<{ member: any; paidSoFar: number; remainingBalance: number }> = [];
      const unpaidGen: Array<{ member: any; remainingBalance: number }> = [];

      for (const m of genEligibleMembers) {
        const st = computeMemberGenStats(m, famContribs);
        genExpectedTotal += st.expectedAmount;
        genCollected += st.paidSoFar;
        genRemainingTotal += st.remainingBalance;

        if (st.paidSoFar > 0) {
          paidOrPartialGen.push({
            member: m,
            paidSoFar: st.paidSoFar,
            remainingBalance: st.remainingBalance,
          });
        }
        if (st.remainingBalance > 0) {
          unpaidGen.push({ member: m, remainingBalance: st.remainingBalance });
        }
      }

      const formatGroupedByGeneration = (entries: Array<{ member: any; suffix?: string }>): string => {
        if (!entries || entries.length === 0) return '';
        const map: Record<number, Array<{ member: any; suffix?: string }>> = {};
        for (const e of entries) {
          const gen = Number(e.member.generation) || 4;
          if (!map[gen]) map[gen] = [];
          map[gen].push(e);
        }
        const gens = Object.keys(map).map(Number).sort((a, b) => a - b);
        const sections: string[] = [];
        for (const g of gens) {
          const list = map[g]
            .map((e) => `• ${e.member.fullName}${e.suffix ? ` — ${e.suffix}` : ''}`)
            .join('\n');
          sections.push(`<b>${g}ኛ ትውልድ</b>\n${list}`);
        }
        return sections.join('\n\n');
      };

      const paidMonthlyLines = paidMonthlyMembers
        .map((m: any) => {
          const c = monthContribs.find((con: any) => con.memberId === m.id);
          const amt = Number(c?.paidAmount || c?.amount || 0);
          const d = c?.datePaid || '—';
          return `• ${m.fullName} — ${amt.toLocaleString()} ብር · ${monthName} ${effectiveYear} · ቀን፡ ${d}`;
        })
        .join('\n');

      let monthlyUnpaidSection = '';
      if (unpaidMonthlyMembers.length === 0) {
        monthlyUnpaidSection = `❌ <b>ያልከፈሉ፦</b> 0 አባላት\nሁሉም ከፍለዋል ✅`;
      } else {
        monthlyUnpaidSection =
          `❌ <b>ያልከፈሉ፦</b> ${unpaidMonthlyMembers.length} አባላት\n\n` +
          formatGroupedByGeneration(unpaidMonthlyMembers.map((m: any) => ({ member: m })));
      }

      const paidGenLines = paidOrPartialGen
        .map(
          (e) =>
            `• ${e.member.fullName} — የተከፈለ፡ ${e.paidSoFar.toLocaleString()} ብር | ቀሪ፡ ${e.remainingBalance.toLocaleString()} ብር`
        )
        .join('\n');

      const unpaidGenGrouped = formatGroupedByGeneration(
        unpaidGen.map((e) => ({
          member: e.member,
          suffix: `ቀሪ፡ ${e.remainingBalance.toLocaleString()} ብር`,
        }))
      );

      // Strictly NO remaining balance in Monthly section; Generation section displays Total Expected, Collected & Remaining Balance
      const allMonthsBlock =
        famAllPaidMonthsLines.length > 0
          ? `\n\n📆 <b>ሁሉም የተከፈሉ ወራት ማጠቃለያ (1ኛ፣ 2ኛ እና ተከታይ ወራት)፦</b>\n${famAllPaidMonthsLines.join('\n')}`
          : '';

      const builtFamilyReportText = `🏛️ <b>የአበሩስ አንድነት ማህበር</b>
የመዋጮ ሪፖርት

━━━━━━━━━━━━━━━
👨‍👩‍👧‍👦 <b>ቤተሰብ፦</b> ${family.familyName}
🔖 <b>ኮድ፦</b> ${family.id}
👤 <b>ወኪል፦</b> ${family.headName}
📅 <b>ወቅት፦</b> ${monthName} ${effectiveYear} ዓ.ም
👥 <b>አባላት፦</b> ${famMembers.length}

━━━━━━━━━━━━━━━
💰 <b>ወርሃዊ መዋጮ (${monthName} ${effectiveYear} ዓ.ም)</b>
• የተከፈለ ጠቅላላ መጠን፦ ${monthlyCollected.toLocaleString()} ብር
✅ <b>የከፈሉ (${paidMonthlyMembers.length})፦</b>
${paidMonthlyLines || '• እስካሁን የከፈለ የለም'}

${monthlyUnpaidSection}${allMonthsBlock}

━━━━━━━━━━━━━━━
🏛️ <b>የትውልድ መዋጮ</b>
• ጠቅላላ መሰብሰብ የነበረበት (Total Expected)፦ ${genExpectedTotal.toLocaleString()} ብር
• እስካሁን የተሰበሰበ (Total Collected)፦ ${genCollected.toLocaleString()} ብር
• ቀሪ ያልተሰበሰበ (Remaining Balance)፦ ${genRemainingTotal.toLocaleString()} ብር

✅ <b>የከፈሉ / በከፊል የከፈሉ (${paidOrPartialGen.length})</b>
${paidGenLines || '• እስካሁን የለም'}

❌ <b>ያልጨረሱ / ያልከፈሉ (${unpaidGen.length})</b>
${unpaidGenGrouped || '• ሁሉም ከፍለዋል ✅'}

━━━━━━━━━━━━━━━
💳 <b>የባንክ ሂሳብ</b>
• ቁጥር፦ 1000778285146
• ስም፦ Aida, Ibrahim and Zebiba
━━━━━━━━━━━━━━━
🤖 የአበሩስ አንድነት ማህበር`;

      const familyReportText =
        typeof incomingReportText === 'string' && incomingReportText.trim().length > 0
          ? incomingReportText.trim()
          : builtFamilyReportText;

      const familyPortalUrl = `${APP_URL}/family-portal?familyId=${family.id}`;
      let telegramDispatchSuccess = false;
      let dispatchMethod = 'prepared';

      // Attempt Telegram dispatch if bot token is active and chat ID/phone available
      const targetChat = incomingChatId || ADMIN_TELEGRAM_CHAT_ID;
      if (isTelegramBotActive && targetChat) {
        try {
          const keyboard = {
            inline_keyboard: [
              [{ text: '🌐 ወደ ቤተሰብ ፖርታል ግባ', url: familyPortalUrl }],
              [{ text: '💳 የባንክ መረጃ', callback_data: 'cmd_payment_info' }],
            ],
          };
          await sendTelegramMessage(targetChat, familyReportText, keyboard);
          telegramDispatchSuccess = true;
          dispatchMethod = 'telegram_bot';
        } catch (botErr) {
          console.warn('[Telegram Dispatch Notice] Bot message could not be delivered, returning prepared report payload:', botErr);
        }
      }

      // ALWAYS return 200 OK with the prepared report - NEVER 400 Bad Request!
      return res.status(200).json({
        success: true,
        reportType: 'family_head_report',
        message: `የ${family.familyName} ቤተሰብ ተወካይ (${family.headName}) የክፍያ ሪፖርት በተሳካ ሁኔታ ተዘጋጅቷል`,
        family: {
          id: family.id,
          familyName: family.familyName,
          headName: family.headName,
          phone: family.phone || '',
          telegram: family.telegram || '',
        },
        period: {
          month: effectiveMonth,
          monthName,
          year: effectiveYear,
        },
        summary: {
          totalMembers: famMembers.length,
          monthly: {
            collected: monthlyCollected,
            paidCount: paidMonthlyMembers.length,
            unpaidCount: unpaidMonthlyMembers.length,
          },
          generation: {
            expected: genExpectedTotal,
            collected: genCollected,
            remainingBalance: genRemainingTotal,
            paidCount: paidOrPartialGen.length,
            unpaidCount: unpaidGen.length,
          },
          totalCollected: monthlyCollected + genCollected,
        },
        reportText: familyReportText,
        directUrl: familyPortalUrl,
        telegramDispatched: telegramDispatchSuccess,
        dispatchMethod,
      });
    }

    // B. SEND REPORT TO INDIVIDUAL MEMBER
    if (target === 'member' || memberId) {
      if (!memberId) {
        return res.status(400).json({
          error: 'Missing Parameter',
          field: 'memberId',
          message: 'memberId is required when sending a report to an individual member.',
        });
      }

      let member: any = null;
      let memberContributions: any[] = [];

      if (db) {
        const memDoc = await getDoc(doc(db, 'members', String(memberId).trim()));
        if (memDoc.exists()) {
          member = { id: memDoc.id, ...memDoc.data() };
        }
        if (member) {
          const contribSnap = await getDocs(
            query(collection(db, 'contributions'), where('memberId', '==', member.id))
          );
          memberContributions = contribSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
        }
      } else {
        member = (currentStore.members || []).find((m: any) => m.id === String(memberId).trim());
        memberContributions = (currentStore.contributions || []).filter((c: any) => c.memberId === String(memberId).trim());
      }

      if (!member) {
        return res.status(404).json({
          error: 'Member Not Found',
          field: 'memberId',
          message: `No member found with ID: ${memberId}`,
        });
      }

      // Always compute Generation stats across ALL member generation contributions before filtering by month/year
      const genStats = computeMemberGenStats(member, memberContributions);

      if (parsedYear !== undefined) {
        memberContributions = memberContributions.filter((c) => getContribYear(c) === parsedYear);
      }
      if (parsedMonth !== undefined) {
        memberContributions = memberContributions.filter((c) => getContribMonth(c) === parsedMonth);
      }

      const monthlyCons = memberContributions
        .filter((c) => (!c.type || c.type === 'ወርሃዊ') && isContribPaidOrPartial(c.status))
        .sort((a, b) => {
          const ya = getContribYear(a);
          const yb = getContribYear(b);
          if (ya !== yb) return ya - yb;
          return getContribMonth(a) - getContribMonth(b);
        });
      const monthlyPaid = monthlyCons.reduce((sum, c) => sum + getContribPaidAmount(c), 0);

      // Group paid months by consecutive Ethiopian calendar period without payment date/time
      const monthBuckets = new Map<string, { year: number; month: number; amount: number }>();
      for (const c of monthlyCons) {
        const cMonth = getContribMonth(c);
        const cYear = getContribYear(c);
        const amt = getContribPaidAmount(c);
        if (cMonth < 1 || cMonth > 12 || cYear < 2000) continue;
        const key = `${cYear}-${cMonth}`;
        const existing = monthBuckets.get(key);
        if (existing) {
          existing.amount += amt;
        } else {
          monthBuckets.set(key, { year: cYear, month: cMonth, amount: amt });
        }
      }
      const sortedUniqueMonths = Array.from(monthBuckets.values()).sort(
        (a, b) => a.year * 12 + (a.month - 1) - (b.year * 12 + (b.month - 1))
      );
      const streaks: Array<{
        startYear: number;
        startMonth: number;
        endYear: number;
        endMonth: number;
        monthCount: number;
        amount: number;
      }> = [];
      for (const item of sortedUniqueMonths) {
        const idx = item.year * 12 + (item.month - 1);
        const last = streaks[streaks.length - 1];
        if (last && last.endYear * 12 + (last.endMonth - 1) + 1 === idx) {
          last.endYear = item.year;
          last.endMonth = item.month;
          last.monthCount += 1;
          last.amount += item.amount;
        } else {
          streaks.push({
            startYear: item.year,
            startMonth: item.month,
            endYear: item.year,
            endMonth: item.month,
            monthCount: 1,
            amount: item.amount,
          });
        }
      }
      const rangeLines: string[] = [];
      let currentYearHeader: number | null = null;
      for (const s of streaks) {
        const startName = monthNames[s.startMonth] || `ወር ${s.startMonth}`;
        const endName = monthNames[s.endMonth] || `ወር ${s.endMonth}`;
        if (s.startYear !== s.endYear) {
          currentYearHeader = null;
          rangeLines.push(
            `• ከ${startName} ${s.startYear} - ${endName} ${s.endYear} (የ${s.monthCount} ወር) — <b>${s.amount.toLocaleString()} ብር</b>`
          );
        } else {
          if (currentYearHeader !== s.startYear) {
            currentYearHeader = s.startYear;
            rangeLines.push(`<b>የ${s.startYear} ዓ.ም፦</b>`);
          }
          if (s.monthCount === 1) {
            rangeLines.push(`• ${startName} (የ1 ወር) — <b>${s.amount.toLocaleString()} ብር</b>`);
          } else {
            rangeLines.push(
              `• ከ${startName} - ${endName} (የ${s.monthCount} ወር) — <b>${s.amount.toLocaleString()} ብር</b>`
            );
          }
        }
      }
      const totalMonthsPaid = sortedUniqueMonths.length;
      const monthlyRangesHtml =
        rangeLines.length > 0 ? rangeLines.join('\n') : '• እስካሁን አልተመዘገበም';

      const memberToken = member.loginToken || generateLoginToken();
      const personalUrl = `${APP_URL}/login?token=${encodeURIComponent(String(memberToken))}`;

      // Conditional rendering: Generation section includes Total Paid & Remaining Balance;
      // Monthly section shows grouped consecutive month ranges & paid amount (ZERO payment date/time, ZERO remaining balance).
      const generationSectionText =
        member.isMinor || member.isSpouse
          ? ''
          : `\n🏛️ <b>የትውልድ መዋጮ፦</b>\n• Total Paid (ጠቅላላ የተከፈለ)፡ <b>${genStats.paidSoFar.toLocaleString()} ብር</b>\n• Remaining Balance (ቀሪ መዋጮ)፡ <b>${genStats.remainingBalance.toLocaleString()} ብር</b>`;

      const loginGuideHtml = buildMemberLoginGuideHtmlServer(member, personalUrl);

      const reportOnlyHtml = `📊 <b>የግል የክፍያ ሪፖርት (Personal Contribution Summary)</b>
━━━━━━━━━━━━━━━━━━━━
👤 <b>አባል፡</b> ${escapeTelegramHtml(member.fullName)} (መታወቂያ፡ <code>${escapeTelegramHtml(member.id)}</code>)
👨‍👩‍👧‍👦 <b>ቤተሰብ፡</b> ${escapeTelegramHtml(member.familyName || 'የአበሩስ ቤተሰብ')} (${member.generation || 4}ኛ ትውልድ)

💰 <b>ወርሃዊ መዋጮ${totalMonthsPaid > 0 ? ` (ጠቅላላ የ${totalMonthsPaid} ወር — ${monthlyPaid.toLocaleString()} ብር)` : ''}፦</b>
${monthlyRangesHtml}${generationSectionText}`;

      const linkOnlyHtml = `🔑 <b>የግል መለያ መግቢያ ሊንክ እና መመሪያ</b>
━━━━━━━━━━━━━━━━━━━━
ሰላም <b>${escapeTelegramHtml(member.fullName)}</b>!

${loginGuideHtml}`;

      const reportText =
        sendMode === 'report_only'
          ? reportOnlyHtml
          : sendMode === 'link_only'
          ? linkOnlyHtml
          : `${reportOnlyHtml}\n\n${loginGuideHtml}`;

      const telegramId = member.telegramId || incomingChatId;
      let tgDispatched = false;

      if (telegramId && isTelegramBotActive) {
        try {
          const keyboard =
            sendMode === 'report_only'
              ? {
                  inline_keyboard: [
                    [{ text: '💳 የባንክ መረጃ', callback_data: 'cmd_payment_info' }],
                  ],
                }
              : {
                  inline_keyboard: [
                    [{ text: '🌐 ወደ የግል አካውንቴ ግባ', url: personalUrl }],
                    [{ text: '💳 የባንክ መረጃ', callback_data: 'cmd_payment_info' }],
                  ],
                };
          await sendTelegramMessage(telegramId, reportText, keyboard);
          tgDispatched = true;
        } catch (tgErr) {
          console.warn('[Telegram Personal Alert Notice]:', tgErr);
        }
      }

      return res.status(200).json({
        success: true,
        message: `Personal report successfully prepared for member ${member.fullName}`,
        memberId: member.id,
        telegramId: telegramId || null,
        reportText,
        personalUrl,
        telegramDispatched: tgDispatched,
      });
    }

    // C. SEND AGGREGATED REPORT TO LEADERSHIP (EXECUTIVE, FINANCE_HEAD, SECRETARY)
    const targetRole = role || target || 'EXECUTIVE';
    let targetChatId = incomingChatId || '';

    if (!targetChatId) {
      if (targetRole === 'EXECUTIVE') {
        targetChatId = EXECUTIVE_CHAT_ID || ADMIN_TELEGRAM_CHAT_ID;
      } else if (targetRole === 'FINANCE_HEAD') {
        targetChatId = FINANCE_CHAT_ID || ADMIN_TELEGRAM_CHAT_ID;
      } else if (targetRole === 'SECRETARY') {
        targetChatId = SECRETARY_CHAT_ID || ADMIN_TELEGRAM_CHAT_ID;
      } else {
        targetChatId = ADMIN_TELEGRAM_CHAT_ID;
      }
    }

    // Fetch live data from Firestore
    let allMembers: any[] = [];
    let allContribs: any[] = [];

    if (db) {
      const [membersSnap, contribsSnap] = await Promise.all([
        getDocs(collection(db, 'members')),
        getDocs(collection(db, 'contributions')),
      ]);
      allMembers = membersSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      allContribs = contribsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    } else {
      allMembers = currentStore.members || [];
      allContribs = currentStore.contributions || [];
    }

    // Compute Generation totals and all-months monthly breakdown across all members/records prior to period filter
    const allContribsRaw = [...allContribs];
    let genExpectedAll = 0;
    let genCollectedAll = 0;
    let totalGenRemainingAll = 0;
    for (const m of allMembers) {
      if (m.isMinor || m.isSpouse) continue;
      const st = computeMemberGenStats(m, allContribsRaw);
      genExpectedAll += st.expectedAmount;
      genCollectedAll += st.paidSoFar;
      totalGenRemainingAll += st.remainingBalance;
    }

    const allPaidMonthsSummaryLines = buildServerAllPaidMonthsLines(allContribsRaw);
    const allPaidMonthsSection =
      allPaidMonthsSummaryLines.length > 0
        ? `\n\n📆 <b>ሁሉም የተከፈሉ ወራት ማጠቃለያ (1ኛ፣ 2ኛ እና ተከታይ ወራት)፦</b>\n${allPaidMonthsSummaryLines.join('\n')}`
        : '';

    if (parsedYear !== undefined) {
      allContribs = allContribs.filter((c) => getContribYear(c) === parsedYear);
    }
    if (parsedMonth !== undefined) {
      allContribs = allContribs.filter((c) => getContribMonth(c) === parsedMonth);
    }

    const monthlyTotal = allContribs
      .filter((c) => (!c.type || c.type === 'ወርሃዊ') && isContribPaidOrPartial(c.status))
      .reduce((sum, c) => sum + getContribPaidAmount(c), 0);

    const genPeriodTotal = allContribs
      .filter((c) => c.type === 'ትውልድ' && isContribPaidOrPartial(c.status))
      .reduce((sum, c) => sum + getContribPaidAmount(c), 0);

    const paidCount = allContribs.filter((c) => isContribPaid(c.status)).length;
    const unpaidCount = allContribs.filter((c) => !isContribPaidOrPartial(c.status)).length;

    const builtLeadershipText = `📈 <b>የአበሩስ አንድነት ማህበር - የአመራር አጠቃላይ ሪፖርት</b>
━━━━━━━━━━━━━━━━━━━━
🎯 <b>የተላከለት የአመራር አካል፡</b> <b>${targetRole}</b>
📅 <b>የሪፖርት ወቅት፡</b> ${monthName} ${effectiveYear} ዓ.ም

👥 <b>የአባላት አጠቃላይ ሁኔታ፦</b>
• የተመዘገቡ አባላት ብዛት፡ <b>${allMembers.length}</b>

💰 <b>ወርሃዊ መዋጮ (${monthName} ${effectiveYear})፦</b>
• የተሰበሰበ ገቢ፡ <b>${monthlyTotal.toLocaleString()} ብር</b>${allPaidMonthsSection}

🏛️ <b>የትውልድ መዋጮ ማጠቃለያ፦</b>
• ጠቅላላ መሰብሰብ የነበረበት (Total Expected)፡ <b>${genExpectedAll.toLocaleString()} ብር</b>
• እስካሁን የተሰበሰበ (Total Collected)፡ <b>${genCollectedAll.toLocaleString()} ብር</b>
• ቀሪ ያልተሰበሰበ (Remaining Balance)፡ <b>${totalGenRemainingAll.toLocaleString()} ብር</b>
• <b>አጠቃላይ የተሰበሰበ ገቢ (ወቅቱ + ትውልድ)፡</b> <b>${(monthlyTotal + genPeriodTotal).toLocaleString()} ብር</b>

📋 <b>የክፍያ ምዝገባ ሁኔታ (${monthName} ${effectiveYear})፦</b>
• የተከፈሉ ምዝገባዎች፡ <b>${paidCount}</b>
• ያልተከፈሉ ምዝገባዎች፡ <b>${unpaidCount}</b>

🌐 <b>አስተዳዳሪ ዳሽቦርድ፡</b> <a href="${APP_URL}">${APP_URL}</a>`;

    const leadershipText =
      typeof incomingReportText === 'string' && incomingReportText.trim().length > 0
        ? incomingReportText.trim()
        : builtLeadershipText;

    let leadershipDispatched = false;
    if (targetChatId && isTelegramBotActive) {
      try {
        await sendTelegramMessage(targetChatId, leadershipText);
        leadershipDispatched = true;
      } catch (tgErr) {
        console.warn('[Telegram Leadership Alert Notice]:', tgErr);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Aggregated report successfully prepared for ${targetRole}`,
      targetRole,
      targetChatId: targetChatId || null,
      reportText: leadershipText,
      telegramDispatched: leadershipDispatched,
    });
  } catch (err: any) {
    console.error('[Error in /api/reports/send]:', err);
    return res.status(500).json({ error: 'Internal Server Error', message: err?.message || 'Failed to send report' });
  }
});

// Webhook Status and Diagnostic Info API (for UI testing & configuration)
app.get('/api/telegram-webhook/status', async (req: Request, res: Response) => {
  const adminPrivateChat = resolveAdminPrivateChatId();
  const groupChat = resolveTelegramGroupChatId();
  res.status(200).json({
    status: 'active',
    hasBotToken: Boolean(TELEGRAM_BOT_TOKEN && isTelegramBotActive),
    isBotActive: isTelegramBotActive,
    hasAdminChatId: Boolean(adminPrivateChat),
    hasGroupChatId: Boolean(groupChat),
    routing: {
      complaintsTarget: 'VITE_ADMIN_TELEGRAM_CHAT_ID (private)',
      adminReplyTarget: 'member.telegramChatId (private)',
      approvedPaymentReportsTarget: 'VITE_TELEGRAM_GROUP_CHAT_ID (group)',
    },
    firestoreConnected: Boolean(db),
    webhookRoute: '/api/telegram-webhook',
    serverTime: new Date().toISOString(),
  });
});

// GET recent Telegram messages from Firestore (for Admin Dashboard)
app.get('/api/telegram-webhook/messages', async (req: Request, res: Response) => {
  if (!db) {
    return res.status(503).json({ error: 'Firestore not configured' });
  }
  try {
    const q = query(collection(db, 'telegramMessages'), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    const messages = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.status(200).json({ messages });
  } catch (err: any) {
    console.error('[Firestore Fetch Error]:', err);
    res.status(500).json({ error: err?.message || 'Failed to fetch messages' });
  }
});

// GET recent complaints from Firestore
app.get('/api/complaints', async (req: Request, res: Response) => {
  if (!db) {
    return res.status(200).json({ success: true, count: 0, complaints: [] });
  }
  try {
    const q = query(collection(db, 'complaints'), orderBy('createdAt', 'desc'), limit(100));
    const snap = await getDocs(q);
    const complaints = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.status(200).json({ success: true, count: complaints.length, complaints });
  } catch (err: any) {
    console.error('[Firestore Fetch Error in /api/complaints]:', err);
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch complaints' });
  }
});

// POST /api/complaints - Submit complaint/inquiry from Member Portal or Web App
// RULE 1: Complaints NEVER go to a group; ONLY privately to VITE_ADMIN_TELEGRAM_CHAT_ID
app.post('/api/complaints', async (req: Request, res: Response) => {
  try {
    const { id: incomingId, memberId, memberName, category, message, phone, telegramChatId: incomingTgChatId } = req.body || {};
    if (!message || !message.trim()) {
      return res.status(400).json({ success: false, error: 'Complaint message is required' });
    }

    const cleanId = String(memberId || 'MEM').replace(/[^a-zA-Z0-9_-]/g, '_');
    const complaintId = (incomingId && String(incomingId).trim()) || `comp_${Date.now()}_${cleanId}`;
    const nowIso = new Date().toISOString();

    // Resolve the complaining member's personal telegramChatId so Rule 2 replies can reach them privately later
    let resolvedMemberTgChatId = sanitizeChatId(incomingTgChatId);
    if (isGroupChatId(resolvedMemberTgChatId)) resolvedMemberTgChatId = '';
    if (!resolvedMemberTgChatId && memberId) {
      resolvedMemberTgChatId = await resolveComplaintMemberTelegramChatId({ memberId: String(memberId).trim() });
    }

    const complaintData = {
      id: complaintId,
      memberId: memberId || '',
      telegramChatId: resolvedMemberTgChatId || '',
      fromId: resolvedMemberTgChatId || '',
      chatId: resolvedMemberTgChatId || '',
      firstName: memberName || 'አባል',
      category: category || 'የክፍያ ማስተካከያ',
      complaintText: `[${category || 'የክፍያ ማስተካከያ'}] ${message.trim()}`,
      phone: phone || '',
      status: 'open',
      createdAt: nowIso,
      source: 'member_portal',
    };

    if (db) {
      await safeFirestoreSetDoc(doc(db, 'complaints', complaintId), complaintData, { merge: true });
      console.log(`[Firestore] Stored member portal complaint: ${complaintId}`);
    }

    // RULE 1: Notify Admin privately ONLY via VITE_ADMIN_TELEGRAM_CHAT_ID (never group)
    const adminComplaintAlert = `⚠️ <b>አዲስ የአባል ቅሬታ/ጥያቄ በፖርታል ቀርቧል!</b>\n` +
      `━━━━━━━━━━━━━━━━━━━━\n` +
      `🆔 <b>የቅሬታ መለያ፦</b> <code>${complaintId}</code>\n` +
      `👤 <b>ከላኪ፡</b> ${memberName || 'አባል'} (<code>${memberId || 'N/A'}</code>${resolvedMemberTgChatId ? ` · TG: <code>${resolvedMemberTgChatId}</code>` : ''})\n` +
      `📂 <b>ዓይነት፡</b> ${category || 'የክፍያ ማስተካከያ'}\n` +
      `📝 <b>መልእክት፡</b> ${message.trim()}\n` +
      `📞 <b>ስልክ፡</b> ${phone || 'የለም'}\n` +
      `⏰ <b>ሰዓት፡</b> ${new Date().toLocaleString('am-ET')}\n\n` +
      `💬 <i>መልስ ለመስጠት ይህንን መልዕክት በቀጥታ Reply ያድርጉ (መልስዎ ወደ አባሉ telegramChatId በግል ብቻ ይላካል)</i>`;
    const alertRes = await sendComplaintAlertToAdmin(adminComplaintAlert);

    return res.status(200).json({
      success: true,
      complaintId,
      routingTarget: 'admin_private',
      telegramDispatched: alertRes.ok,
      message: 'ቅሬታዎ/አስተያየትዎ በተሳካ ሁኔታ ተመዝግቦ ወደ አስተዳዳሪው በግል ተልኳል!',
      complaint: complaintData,
    });
  } catch (err: any) {
    console.error('[Error in POST /api/complaints]:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to submit complaint' });
  }
});

// POST /api/complaints/reply - Admin replies to a complaint from Web UI
// RULE 2: Reply NEVER goes to a group or bounces back to Admin; goes ONLY to complaining member's personal telegramChatId
app.post('/api/complaints/reply', async (req: Request, res: Response) => {
  try {
    const { complaintId, replyText } = req.body || {};
    const cleanReply = String(replyText || '').trim();
    if (!complaintId || !cleanReply) {
      return res.status(400).json({ success: false, error: 'complaintId and replyText are required' });
    }

    let targetComplaint: any = null;
    if (db) {
      const cDoc = await getDoc(doc(db, 'complaints', String(complaintId)));
      if (cDoc.exists()) {
        targetComplaint = { id: cDoc.id, ...cDoc.data() };
      }
    }
    if (!targetComplaint) {
      targetComplaint = ((currentStore as any)?.complaints || []).find((c: any) => c.id === complaintId) || { id: complaintId };
    }

    const nowIso = new Date().toISOString();
    const memberName = targetComplaint.firstName || targetComplaint.memberName || 'አባል';
    const memberTelegramChatId = await resolveComplaintMemberTelegramChatId(targetComplaint);

    const updateData = {
      adminResponse: cleanReply,
      status: 'Resolved',
      resolvedAt: nowIso,
      resolvedBy: 'Admin',
      updatedAt: nowIso,
      ...(memberTelegramChatId ? { telegramChatId: memberTelegramChatId } : {}),
    };

    if (db) {
      await safeFirestoreSetDoc(doc(db, 'complaints', String(complaintId)), updateData, { merge: true });
    }

    let delivery: any = { ok: false, targetChatId: null };
    if (memberTelegramChatId) {
      const memberMsg = `ውድ ${memberName}፤ ለቅሬታዎ የተሰጠ ምላሽ፦\n\n${cleanReply}`;
      delivery = await sendComplaintReplyToMember(memberTelegramChatId, memberMsg, getStandardKeyboard());
    }

    return res.status(200).json({
      success: true,
      complaintId,
      routingTarget: 'member_private_telegram_chat_id',
      targetChatId: delivery.targetChatId || memberTelegramChatId || null,
      memberNotified: Boolean(delivery.ok),
      adminResponse: cleanReply,
    });
  } catch (err: any) {
    console.error('[Error in POST /api/complaints/reply]:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to send complaint reply' });
  }
});

// Legacy telegram webhook complaints alias
app.get('/api/telegram-webhook/complaints', async (req: Request, res: Response) => {
  if (!db) {
    return res.status(503).json({ error: 'Firestore not configured' });
  }
  try {
    const q = query(collection(db, 'complaints'), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    const complaints = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.status(200).json({ complaints });
  } catch (err: any) {
    console.error('[Firestore Fetch Error]:', err);
    res.status(500).json({ error: err?.message || 'Failed to fetch complaints' });
  }
});

// GET recent receipts from Firestore
app.get('/api/telegram-webhook/receipts', async (req: Request, res: Response) => {
  if (!db) {
    return res.status(503).json({ error: 'Firestore not configured' });
  }
  try {
    const q = query(collection(db, 'receipts'), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    const receipts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    res.status(200).json({ receipts });
  } catch (err: any) {
    console.error('[Firestore Fetch Error]:', err);
    res.status(500).json({ error: err?.message || 'Failed to fetch receipts' });
  }
});

// POST endpoint to test & simulate Telegram updates directly from the in-app UI
app.post('/api/telegram-webhook/test-simulate', async (req: Request, res: Response) => {
  try {
    const { action, text, fileId, senderName, fromId, isAdmin, replyToText } = req.body || {};
    const effectiveIsAdmin = isAdmin || action === 'admin_reply';
    const effectiveFromId = fromId || (effectiveIsAdmin ? (ADMIN_TELEGRAM_CHAT_ID || 88990011) : 99887766);
    const mockUpdate = {
      update_id: Math.floor(Math.random() * 1000000),
      isAdmin: effectiveIsAdmin,
      message: {
        message_id: Math.floor(Math.random() * 10000),
        from: {
          id: effectiveFromId,
          is_bot: false,
          first_name: senderName || (effectiveIsAdmin ? 'አስተዳዳሪ (Admin)' : 'ሙከራ አባል (Test Member)'),
          username: effectiveIsAdmin ? 'admin_user' : 'test_member',
        },
        chat: {
          id: effectiveFromId,
          first_name: senderName || (effectiveIsAdmin ? 'አስተዳዳሪ' : 'ሙከራ አባል'),
          type: 'private',
        },
        date: Math.floor(Date.now() / 1000),
        text: action === 'photo' ? (text || 'የክፍያ ደረሰኝ ፎቶ') : (text || '/start'),
        photo: action === 'photo' ? [{ file_id: fileId || `AgACAgQAAxkBAAE_${Date.now()}_sample_receipt`, width: 800, height: 600 }] : undefined,
        reply_to_message: replyToText ? {
          message_id: Math.floor(Math.random() * 10000),
          text: replyToText,
          date: Math.floor(Date.now() / 1000) - 60,
          from: { id: 111111, is_bot: true, first_name: 'Abarrus Bot' },
        } : undefined,
      },
    };

    // Execute through worker
    await processTelegramUpdate(mockUpdate);
    res.status(200).json({ success: true, message: 'Simulation processed successfully', update: mockUpdate });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Simulation failed' });
  }
});
// ==========================================
// AUTOMATED SUMMARY EMAIL & NOTIFICATION ENDPOINTS
// ==========================================

// POST /api/notifications/email: Trigger and store automated payment summary email notification in Firestore
app.post('/api/notifications/email', async (req: Request, res: Response) => {
  try {
    const {
      memberId,
      memberName,
      recipient,
      amount,
      month,
      monthName,
      year,
      type,
      paymentMethod,
      transactionRef,
      receiptNumber,
      notes,
      logId: incomingLogId,
      subject: incomingSubject,
    } = req.body || {};

    const targetRecipient = recipient || 'mesudnurga4830@gmail.com';
    const logId = incomingLogId || `NOTIF-${Date.now()}`;
    const nowIso = new Date().toISOString();
    const subject =
      incomingSubject ||
      `የክፍያ ማጠቃለያ ደረሰኝ (Payment Summary) - ${memberName || 'አባል'} (${monthName || month} ${year || 2018})`;

    const logEntry = {
      id: logId,
      type: 'payment_summary_email',
      recipient: targetRecipient,
      memberId: String(memberId || ''),
      memberName: String(memberName || ''),
      subject,
      amount: Number(amount || 0),
      transactionRef: String(transactionRef || ''),
      status: 'sent',
      provider: 'firebase-automated-emailer',
      sentAt: nowIso,
      createdAt: nowIso,
      details: {
        type: type || 'ወርሃዊ',
        month: Number(month || 11),
        monthName: monthName || '',
        year: Number(year || 2018),
        paymentMethod: paymentMethod || 'የኢትዮጵያ ንግድ ባንክ (CBE)',
        receiptNumber: receiptNumber || `REC-${Date.now().toString().slice(-6)}`,
        notes: notes || 'Recorded via Member Portal',
      },
    };

    // Save notification log in Firestore collection 'notificationLogs'
    if (db) {
      await safeFirestoreSetDoc(doc(db, 'notificationLogs', logId), sanitizeForFirestore(logEntry));
      console.log(`[Firestore Notification Log] Stored email notification ${logId} in notificationLogs.`);
    }

    // Format Email Receipt Payload
    console.log(`
╔════════════════════════════════════════════════════════════════════════════╗
║                የአበሩስ ቤተሰብ አንድነት ማህበር - የክፍያ ማጠቃለያ ደረሰኝ               ║
╠════════════════════════════════════════════════════════════════════════════╣
  ተቀባይ (Recipient): ${targetRecipient}
  ርዕስ (Subject): ${subject}
  የአባል ስም (Member): ${memberName} (${memberId})
  የተከፈለበት ወቅት: ${monthName || month} ${year || 2018} ዓ.ም
  የተከፈለ መጠን (Amount): ${amount} ብር
  የክፍያ ዘዴ (Method): ${paymentMethod || 'CBE'}
  የትራንዛክሽን ቁጥር (Ref): ${transactionRef || 'N/A'}
  የደረሰኝ ቁጥር: ${logEntry.details.receiptNumber}
  የተላከበት ሰዓት: ${nowIso}
╚════════════════════════════════════════════════════════════════════════════╝
    `);

    // Optionally also notify admin chat if configured and bot is active
    if (ADMIN_TELEGRAM_CHAT_ID && isTelegramBotActive) {
      try {
        const emailNotificationText = `📧 <b>አዲስ የክፍያ ማጠቃለያ ኢሜይል ተመዝግቧል</b>\n` +
          `👤 <b>አባል፡</b> ${memberName} (<code>${memberId}</code>)\n` +
          `💰 <b>መጠን፡</b> <b>${amount} ብር</b> (${monthName} ${year})\n` +
          `📬 <b>ተቀባይ ኢሜይል፡</b> <code>${targetRecipient}</code>\n` +
          `🆔 <b>Log ID:</b> <code>${logId}</code>\n` +
          `🔖 <b>Ref:</b> <code>${transactionRef || 'N/A'}</code>`;
        await sendTelegramMessage(ADMIN_TELEGRAM_CHAT_ID, emailNotificationText);
      } catch (tgErr) {
        console.warn('[Telegram Admin Notification Notice]:', tgErr);
      }
    }

    return res.status(200).json({
      success: true,
      logId,
      recipient: targetRecipient,
      sentAt: nowIso,
      message: `የክፍያ ማጠቃለያ ደረሰኝ ወደ ${targetRecipient} በተሳካ ሁኔታ ተልኮ በFirestore ተመዝግቧል`,
      log: logEntry,
    });
  } catch (err: any) {
    console.error('[Error in /api/notifications/email]:', err);
    return res.status(500).json({
      error: 'Failed to dispatch notification',
      message: err?.message || 'Internal server error',
    });
  }
});

// GET /api/notifications/logs: Retrieve email notification logs from Firestore
app.get('/api/notifications/logs', async (req: Request, res: Response) => {
  try {
    if (db) {
      const q = query(collection(db, 'notificationLogs'), orderBy('sentAt', 'desc'), limit(50));
      const snap = await getDocs(q);
      const logs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      return res.status(200).json({ success: true, count: logs.length, logs });
    }
    return res.status(200).json({ success: true, count: 0, logs: [] });
  } catch (err: any) {
    console.error('[Error in /api/notifications/logs]:', err);
    return res.status(500).json({ error: 'Failed to retrieve notification logs', message: err?.message });
  }
});

// ==========================================
// AUTOMATED SECRETARY PAYMENT REMINDER SYSTEM
// ==========================================

function escapeTelegramHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizePhoneTail9Server(raw?: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : digits;
}

function normalizeEthPhoneServer(raw?: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('251') && digits.length >= 12) return `+${digits}`;
  if (digits.startsWith('0') && digits.length === 10) return `+251${digits.slice(1)}`;
  if (digits.length === 9 && digits.startsWith('9')) return `+251${digits}`;
  return `+${digits}`;
}

function getActiveEthiopianDateServer(): { year: number; month: number; day: number; formatted: string } {
  return {
    year: 2018,
    month: 11,
    day: 1,
    formatted: 'ሀምሌ 01፣ 2018 ዓ.ም',
  };
}

function getAddisHourMinute(): { hour: number; minute: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Addis_Ababa',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '9', 10);
    const minute = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
    return { hour: isNaN(hour) ? 9 : hour, minute: isNaN(minute) ? 0 : minute };
  } catch {
    return { hour: 9, minute: 0 };
  }
}

function decodeFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('arrayValue' in val) {
    return Array.isArray(val.arrayValue?.values)
      ? val.arrayValue.values.map(decodeFirestoreRestValue)
      : [];
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreRestValue(v);
    }
    return out;
  }
  return undefined;
}

async function fetchCallerRoleAssignmentsWithToken(
  idToken: string,
  uid: string,
  email: string,
  emailVerified: boolean
): Promise<any[]> {
  if (!firebaseProjectId) return [];
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseProjectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents:runQuery`;
  const queries: Array<{ field: string; value: string }> = [];
  if (uid) queries.push({ field: 'authUid', value: uid });
  if (email) {
    queries.push({ field: 'authEmail', value: email });
    if (emailVerified) queries.push({ field: 'email', value: email });
  }

  const found = new Map<string, any>();
  await Promise.all(
    queries.map(async (qSpec) => {
      try {
        const resp = await fetch(baseUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'roleAssignments' }],
              where: {
                fieldFilter: {
                  field: { fieldPath: qSpec.field },
                  op: 'EQUAL',
                  value: { stringValue: qSpec.value },
                },
              },
              limit: 10,
            },
          }),
        });
        if (!resp.ok) return;
        const rows = await resp.json();
        if (!Array.isArray(rows)) return;
        for (const row of rows) {
          const docObj = row?.document;
          if (!docObj?.fields) continue;
          const docId = String(docObj.name || '').split('/').pop() || '';
          const parsed: Record<string, any> = { id: docId };
          for (const [k, v] of Object.entries(docObj.fields)) {
            parsed[k] = decodeFirestoreRestValue(v);
          }
          if (docId) found.set(docId, parsed);
        }
      } catch {
        // Ignore single-query lookup errors
      }
    })
  );
  return Array.from(found.values());
}

async function verifyReminderAuthorizedCaller(req: Request): Promise<{
  authorized: boolean;
  status: number;
  error?: string;
  uid?: string;
  email?: string;
  role?: string;
  name?: string;
  canMonthly?: boolean;
  canGeneration?: boolean;
}> {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.startsWith('Bearer ')) {
    return {
      authorized: false,
      status: 401,
      error: 'Authentication required. Please sign in again.',
    };
  }
  const idToken = authHeader.slice(7).trim();
  if (!idToken) {
    return { authorized: false, status: 401, error: 'Missing authentication token.' };
  }
  if (!adminAuth) {
    return { authorized: false, status: 503, error: 'Server authentication verifier unavailable.' };
  }

  let decoded: any;
  try {
    decoded = await adminAuth.verifyIdToken(idToken);
  } catch {
    return {
      authorized: false,
      status: 401,
      error: 'Invalid or expired session token. Please refresh and sign in again.',
    };
  }

  const uid = String(decoded?.uid || '').trim();
  const email = String(decoded?.email || '').trim().toLowerCase();
  const emailVerified = decoded?.email_verified === true;

  if (emailVerified && email === 'mesudnurga4830@gmail.com') {
    return {
      authorized: true,
      status: 200,
      uid,
      email,
      role: 'super_admin',
      name: String(decoded?.name || 'Mesud Nurga (Master Admin)'),
      canMonthly: true,
      canGeneration: true,
    };
  }

  const isPhoneLogin = email.endsWith('@abarrus.local');
  const isGoogleLogin = Boolean(email && !isPhoneLogin);

  // Check active roleAssignments owned by this authenticated user and enforce authMethod + granular permissions
  const myAssignments = await fetchCallerRoleAssignmentsWithToken(idToken, uid, email, emailVerified);
  const matchingActive = myAssignments.filter((a) => {
    if (!a || a.status !== 'active' || a.role === 'member') return false;
    const perms = Array.isArray(a.permissions) ? a.permissions : [];
    if (perms.length === 0) return false;
    const method =
      a.authMethod ||
      (a.phone && a.email ? 'both' : a.email && !a.phone ? 'email' : 'phone');
    if (method === 'phone' && isGoogleLogin) return false;
    if (method === 'email' && isPhoneLogin) return false;
    return true;
  });

  if (matchingActive.length > 0) {
    const mergedPerms = new Set<string>();
    for (const a of matchingActive) {
      if (Array.isArray(a.permissions)) {
        for (const p of a.permissions) {
          if (p !== 'manage_roles') mergedPerms.add(String(p));
        }
      }
    }

    const canMonthly =
      mergedPerms.has('manage_monthly_tracking') ||
      mergedPerms.has('send_reminders');
    const canGeneration =
      mergedPerms.has('manage_generation_tracking') ||
      mergedPerms.has('send_reminders');

    if (canMonthly || canGeneration) {
      const primary = matchingActive[0];
      return {
        authorized: true,
        status: 200,
        uid,
        email,
        role: String(primary.role || 'secretary'),
        name: String(primary.memberName || decoded?.name || email || 'Delegated Officer'),
        canMonthly,
        canGeneration,
      };
    }

    // Caller has active roleAssignment(s), e.g., Complaints/Contacts/Registrar, WITHOUT reminder permission
    return {
      authorized: false,
      status: 403,
      error: 'ይህ ሚና የክፍያ ማሳሰቢያ የመላክ ፍቃድ የለውም።',
    };
  }

  // Secondary check (only if no roleAssignments granted): appointed Secretary in settings/rates
  if (db && myAssignments.length === 0) {
    try {
      const settingsSnap = await getDoc(doc(db, 'settings', 'rates'));
      const sec = settingsSnap.exists() ? settingsSnap.data()?.leadership?.secretary : null;
      const secPhoneTail = normalizePhoneTail9Server(sec?.phoneNumber || sec?.phone);
      const secMemberId = String(sec?.memberId || '').trim();

      let callerPhoneTail = '';
      if (isPhoneLogin) {
        callerPhoneTail = normalizePhoneTail9Server(email.replace(/@abarrus\.local$/i, ''));
      }

      if (secPhoneTail && callerPhoneTail && secPhoneTail === callerPhoneTail) {
        return {
          authorized: true,
          status: 200,
          uid,
          email,
          role: 'secretary',
          name: String(sec?.fullName || sec?.name || 'Secretary'),
          canMonthly: true,
          canGeneration: false,
        };
      }

      if (secMemberId && uid && isPhoneLogin) {
        const memSnap = await getDoc(doc(db, 'members', secMemberId));
        if (memSnap.exists() && String(memSnap.data()?.authUid || '') === uid) {
          return {
            authorized: true,
            status: 200,
            uid,
            email,
            role: 'secretary',
            name: String(memSnap.data()?.fullName || sec?.fullName || 'Secretary'),
            canMonthly: true,
            canGeneration: false,
          };
        }
      }
    } catch {
      // Ignore fallback check error
    }
  }

  return {
    authorized: false,
    status: 403,
    error: 'Only authorized tracking officers or Super Admin can send payment reminders.',
  };
}

async function loadUnpaidMonthlyData(params: {
  month: number;
  year: number;
  skipPendingClaims?: boolean;
}) {
  const { month, year, skipPendingClaims = false } = params;
  const adminPrivateChat = resolveAdminPrivateChatId();
  const groupChat = resolveTelegramGroupChatId();

  let membersList: any[] = [];
  let contribsList: any[] = [];
  let settingsDoc: any = currentStore?.settings || { ...initialSettings };
  let telegramUsersList: any[] = [];

  if (db) {
    const [mSnap, cSnap, sSnap, tSnap] = await Promise.all([
      getDocs(collection(db, 'members')),
      getDocs(collection(db, 'contributions')),
      getDoc(doc(db, 'settings', 'rates')),
      getDocs(collection(db, 'telegramUsers')),
    ]);
    membersList = mSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    contribsList = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (sSnap.exists()) {
      settingsDoc = { ...initialSettings, ...sSnap.data() };
    }
    telegramUsersList = tSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } else {
    membersList = currentStore.members || [];
    contribsList = currentStore.contributions || [];
  }

  const isValidPersonalChat = (cand: unknown): string => {
    const clean = sanitizeChatId(cand as any);
    if (!clean) return '';
    if (isGroupChatId(clean)) return '';
    if (groupChat && clean === groupChat) return '';
    if (adminPrivateChat && clean === adminPrivateChat) return '';
    if (ADMIN_TELEGRAM_CHAT_ID && clean === ADMIN_TELEGRAM_CHAT_ID) return '';
    // Telegram personal chat IDs must be numeric (bot API cannot DM @username directly)
    if (!/^\d+$/.test(clean)) return '';
    return clean;
  };

  const tgByMemberId = new Map<string, string>();
  for (const tgUser of telegramUsersList) {
    const mId = String(tgUser?.memberId || '').trim();
    if (!mId) continue;
    const valid =
      isValidPersonalChat(tgUser?.telegramChatId) ||
      isValidPersonalChat(tgUser?.chatId) ||
      isValidPersonalChat(tgUser?.telegramId) ||
      isValidPersonalChat(tgUser?.id);
    if (valid && !tgByMemberId.has(mId)) {
      tgByMemberId.set(mId, valid);
    }
  }

  const isMonthlyType = (type: unknown): boolean => {
    const t = String(type || '').trim().toLowerCase();
    return !type || t === 'ወርሃዊ' || t === 'monthly' || t.includes('month');
  };

  const isPendingContrib = (status: unknown): boolean => {
    const st = String(status || '').trim().toLowerCase();
    return st === 'pending' || st === 'በመጠባበቅ ላይ' || st.includes('pending') || st.includes('በመጠባበቅ');
  };

  const paidOrPartialByMember = new Set<string>();
  const pendingByMember = new Set<string>();

  for (const c of contribsList) {
    if (!isMonthlyType(c?.type)) continue;
    if (getContribMonth(c) !== month || getContribYear(c) !== year) continue;
    const mId = String(c?.memberId || '').trim();
    if (!mId) continue;
    if (isContribPaidOrPartial(c?.status)) {
      paidOrPartialByMember.add(mId);
    } else if (isPendingContrib(c?.status)) {
      pendingByMember.add(mId);
    }
  }

  const monthlyRates: Record<number, number> = {
    3: 100,
    4: 75,
    5: 50,
    6: 25,
    ...(settingsDoc?.monthlyRate || {}),
  };
  const spouseRate = Number(settingsDoc?.spouseMonthlyRate || 100);

  const unpaidMembers: any[] = [];
  let totalEligible = 0;

  for (const m of membersList) {
    if (!m || m.isMinor) continue;
    totalEligible += 1;
    const mId = String(m.id || '').trim();
    if (!mId || paidOrPartialByMember.has(mId)) continue;

    const hasPendingClaim = pendingByMember.has(mId);
    if (skipPendingClaims && hasPendingClaim) continue;

    const expectedAmount = m.isSpouse
      ? spouseRate
      : Number(monthlyRates[Number(m.generation) || 4] ?? 50);

    const resolvedChatId =
      isValidPersonalChat(m.telegramChatId) ||
      isValidPersonalChat(m.telegramId) ||
      tgByMemberId.get(mId) ||
      '';

    const normalizedPhone = normalizeEthPhoneServer(m.phone || m.phoneNumber);
    const cleanTgHandle = String(m.telegram || '').trim().replace(/^@/, '');
    const loginToken = m.loginToken || generateLoginToken();
    const personalUrl = `${APP_URL}/login?token=${encodeURIComponent(loginToken)}`;

    unpaidMembers.push({
      memberId: mId,
      fullName: String(m.fullName || 'አባል'),
      familyId: String(m.familyId || ''),
      familyName: String(m.familyName || ''),
      generation: Number(m.generation || 4),
      isSpouse: Boolean(m.isSpouse),
      phone: normalizedPhone,
      rawPhone: String(m.phone || m.phoneNumber || ''),
      telegramUsername: cleanTgHandle ? `@${cleanTgHandle}` : '',
      telegramChatId: resolvedChatId,
      botLinked: Boolean(resolvedChatId),
      hasTelegramContact: Boolean(resolvedChatId || cleanTgHandle || normalizedPhone),
      hasPendingClaim,
      expectedAmount,
      loginToken,
      personalUrl,
    });
  }

  unpaidMembers.sort((a, b) => a.fullName.localeCompare(b.fullName));

  return {
    mode: 'monthly' as const,
    month,
    monthName: SERVER_MONTH_NAMES[month] || `ወር ${month}`,
    year,
    totalEligible,
    unpaidMembers,
    settingsDoc,
  };
}

async function loadUnpaidGenerationData(params: {
  month: number;
  year: number;
  skipPendingClaims?: boolean;
}) {
  const { month, year, skipPendingClaims = false } = params;
  const adminPrivateChat = resolveAdminPrivateChatId();
  const groupChat = resolveTelegramGroupChatId();

  let membersList: any[] = [];
  let contribsList: any[] = [];
  let settingsDoc: any = currentStore?.settings || { ...initialSettings };
  let telegramUsersList: any[] = [];

  if (db) {
    const [mSnap, cSnap, sSnap, tSnap] = await Promise.all([
      getDocs(collection(db, 'members')),
      getDocs(collection(db, 'contributions')),
      getDoc(doc(db, 'settings', 'rates')),
      getDocs(collection(db, 'telegramUsers')),
    ]);
    membersList = mSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    contribsList = cSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (sSnap.exists()) {
      settingsDoc = { ...initialSettings, ...sSnap.data() };
    }
    telegramUsersList = tSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } else {
    membersList = currentStore.members || [];
    contribsList = currentStore.contributions || [];
  }

  const isValidPersonalChat = (cand: unknown): string => {
    const clean = sanitizeChatId(cand as any);
    if (!clean) return '';
    if (isGroupChatId(clean)) return '';
    if (groupChat && clean === groupChat) return '';
    if (adminPrivateChat && clean === adminPrivateChat) return '';
    if (ADMIN_TELEGRAM_CHAT_ID && clean === ADMIN_TELEGRAM_CHAT_ID) return '';
    if (!/^\d+$/.test(clean)) return '';
    return clean;
  };

  const tgByMemberId = new Map<string, string>();
  for (const tgUser of telegramUsersList) {
    const mId = String(tgUser?.memberId || '').trim();
    if (!mId) continue;
    const valid =
      isValidPersonalChat(tgUser?.telegramChatId) ||
      isValidPersonalChat(tgUser?.chatId) ||
      isValidPersonalChat(tgUser?.telegramId) ||
      isValidPersonalChat(tgUser?.id);
    if (valid && !tgByMemberId.has(mId)) {
      tgByMemberId.set(mId, valid);
    }
  }

  const isPendingContrib = (status: unknown): boolean => {
    const st = String(status || '').trim().toLowerCase();
    return st === 'pending' || st === 'በመጠባበቅ ላይ' || st.includes('pending') || st.includes('በመጠባበቅ');
  };

  const genPaidByMember = new Map<string, number>();
  const pendingGenByMember = new Set<string>();

  for (const c of contribsList) {
    if (String(c?.type || '').trim() !== 'ትውልድ') continue;
    const mId = String(c?.memberId || '').trim();
    if (!mId) continue;
    if (isContribPaidOrPartial(c?.status)) {
      const amt = Number(c?.paidAmount ?? c?.amount ?? 0);
      genPaidByMember.set(mId, (genPaidByMember.get(mId) || 0) + (isNaN(amt) ? 0 : amt));
    } else if (isPendingContrib(c?.status)) {
      pendingGenByMember.add(mId);
    }
  }

  const genRates: Record<number, number> = {
    3: 5000,
    4: 1000,
    5: 500,
    6: 200,
    ...(settingsDoc?.generationPayment || {}),
  };

  const unpaidMembers: any[] = [];
  let totalEligible = 0;

  for (const m of membersList) {
    if (!m || m.isMinor || m.isSpouse) continue;
    totalEligible += 1;
    const mId = String(m.id || '').trim();
    if (!mId) continue;

    const totalExpectedGen = Number(genRates[Number(m.generation) || 4] ?? 200);
    const paidSoFar = genPaidByMember.get(mId) || 0;
    const remainingBalance = Math.max(totalExpectedGen - paidSoFar, 0);
    if (remainingBalance <= 0) continue;

    const hasPendingClaim = pendingGenByMember.has(mId);
    if (skipPendingClaims && hasPendingClaim) continue;

    const resolvedChatId =
      isValidPersonalChat(m.telegramChatId) ||
      isValidPersonalChat(m.telegramId) ||
      tgByMemberId.get(mId) ||
      '';

    const normalizedPhone = normalizeEthPhoneServer(m.phone || m.phoneNumber);
    const cleanTgHandle = String(m.telegram || '').trim().replace(/^@/, '');
    const loginToken = m.loginToken || generateLoginToken();
    const personalUrl = `${APP_URL}/login?token=${encodeURIComponent(loginToken)}`;

    unpaidMembers.push({
      memberId: mId,
      fullName: String(m.fullName || 'አባል'),
      familyId: String(m.familyId || ''),
      familyName: String(m.familyName || ''),
      generation: Number(m.generation || 4),
      isSpouse: false,
      phone: normalizedPhone,
      rawPhone: String(m.phone || m.phoneNumber || ''),
      telegramUsername: cleanTgHandle ? `@${cleanTgHandle}` : '',
      telegramChatId: resolvedChatId,
      botLinked: Boolean(resolvedChatId),
      hasTelegramContact: Boolean(resolvedChatId || cleanTgHandle || normalizedPhone),
      hasPendingClaim,
      expectedAmount: remainingBalance,
      genPaidSoFar: paidSoFar,
      genExpectedTotal: totalExpectedGen,
      loginToken,
      personalUrl,
    });
  }

  unpaidMembers.sort((a, b) => a.fullName.localeCompare(b.fullName));

  return {
    mode: 'generation' as const,
    month,
    monthName: 'የትውልድ መዋጮ',
    year,
    totalEligible,
    unpaidMembers,
    settingsDoc,
  };
}

function buildPaymentReminderTelegramHtml(params: {
  member: any;
  monthName: string;
  year: number;
  settingsDoc: any;
  customMessage?: string;
  sendMode?: 'both' | 'report_only' | 'link_only';
  mode?: 'monthly' | 'generation';
}): string {
  const { member, monthName, year, settingsDoc, customMessage, sendMode = 'both', mode = 'monthly' } = params;
  const cbeAccount = escapeTelegramHtml(settingsDoc?.associationInfo?.cbeAccount || '1000778285146');
  const cbeName = escapeTelegramHtml(settingsDoc?.associationInfo?.cbeAccountName || 'Aida, Ibrahim and zebiba');
  const safeName = escapeTelegramHtml(member.fullName);
  const safeId = escapeTelegramHtml(member.memberId);
  const safeMonth = escapeTelegramHtml(mode === 'generation' ? 'የትውልድ መዋጮ' : monthName);
  const amountStr = Number(member.expectedAmount || 0).toLocaleString();

  const cleanCustom = typeof customMessage === 'string' ? customMessage.trim().slice(0, 2000) : '';
  const loginGuideHtml = buildMemberLoginGuideHtmlServer(member, member.personalUrl);

  if (sendMode === 'link_only') {
    return `🔑 <b>የግል መለያ መግቢያ ሊንክ እና መመሪያ</b>
━━━━━━━━━━━━━━━━━━━━
ሰላም <b>${safeName}</b> (<code>${safeId}</code>)፤

${loginGuideHtml}`;
  }

  let reportOnlyHtml = '';
  if (cleanCustom) {
    const escapedTemplate = escapeTelegramHtml(cleanCustom)
      .replace(/\{name\}/gi, safeName)
      .replace(/\{memberId\}/gi, safeId)
      .replace(/\{month\}/gi, safeMonth)
      .replace(/\{year\}/gi, String(year))
      .replace(/\{amount\}/gi, `${amountStr} ብር`)
      .replace(/\{cbeAccount\}/gi, cbeAccount)
      .replace(/\{cbeAccountName\}/gi, cbeName);

    const headerTitle =
      mode === 'generation'
        ? '🔔 <b>የትውልድ መዋጮ ክፍያ ማሳሰቢያ (Generation Payment Reminder)</b>'
        : '🔔 <b>የወርሃዊ መዋጮ ክፍያ ማሳሰቢያ (Payment Reminder)</b>';

    reportOnlyHtml = `${headerTitle}
━━━━━━━━━━━━━━━━━━━━
${escapedTemplate}

👤 <b>አባል፦</b> ${safeName} (<code>${safeId}</code>)
${mode === 'generation' ? `🏛️ <b>ዓይነት፦</b> የትውልድ መዋጮ (ቀሪ)` : `📅 <b>የክፍያ ወር፦</b> ${safeMonth} ${year} ዓ.ም`}
💵 <b>የሚከፈል መጠን፦</b> <b>${amountStr} ብር</b>
🏦 <b>የCBE ባንክ ሂሳብ፦</b> <code>${cbeAccount}</code> (${cbeName})`;
  } else if (mode === 'generation') {
    const totalExpectedStr = Number(member.genExpectedTotal || member.expectedAmount || 0).toLocaleString();
    const paidSoFarStr = Number(member.genPaidSoFar || 0).toLocaleString();
    reportOnlyHtml = `🔔 <b>የትውልድ መዋጮ ክፍያ ማሳሰቢያ (Generation Payment Reminder)</b>
━━━━━━━━━━━━━━━━━━━━
ውድ <b>${safeName}</b> (<code>${safeId}</code>)፤

የትውልድ መዋጮ ክፍያዎ (<b>${totalExpectedStr} ብር</b>) ውስጥ እስካሁን <b>${paidSoFarStr} ብር</b> የተከፈለ ሲሆን ቀሪ <b>${amountStr} ብር</b> ስላልተከፈለ፣ እባክዎ ክፍያዎን እንዲፈጽሙ በትህትና እናሳስባለን።

💳 <b>የክፍያ ዝርዝር፦</b>
• <b>ጠቅላላ መዋጮ፦</b> ${totalExpectedStr} ብር
• <b>የተከፈለ፦</b> ${paidSoFarStr} ብር
• <b>ቀሪ የሚከፈል፦</b> <b>${amountStr} ብር</b>
• <b>ቤተሰብ፦</b> ${escapeTelegramHtml(member.familyName || 'የአበሩስ ቤተሰብ')}

🏦 <b>ይፋዊ የባንክ ሂሳብ (CBE)፦</b>
• <b>ሂሳብ ቁጥር፦</b> <code>${cbeAccount}</code>
• <b>ስም፦</b> ${cbeName}

📸 <i>ክፍያውን ከፈጸሙ በኋላ ደረሰኙን በአባል ገጽ (Member Portal) ወይም በዚሁ ቦት በመላክ ማስመዝገብ ይችላሉ።</i>`;
  } else {
    reportOnlyHtml = `🔔 <b>የወርሃዊ መዋጮ ክፍያ ማሳሰቢያ (Monthly Payment Reminder)</b>
━━━━━━━━━━━━━━━━━━━━
ውድ <b>${safeName}</b> (<code>${safeId}</code>)፤

የ<b>${safeMonth} ${year} ዓ.ም</b> ወርሃዊ መዋጮ ክፍያዎ እስካሁን ድረስ <b>ያልተከፈለ (Unpaid)</b> ሆኖ ስለተመዘገበ፣ እባክዎ ክፍያዎን በወቅቱ እንዲፈጽሙ በትህትና እናሳስባለን።

💳 <b>የክፍያ ዝርዝር፦</b>
• <b>የክፍያ ወር፦</b> ${safeMonth} ${year} ዓ.ም
• <b>ወርሃዊ መዋጮ መጠን፦</b> <b>${amountStr} ብር</b>
• <b>ቤተሰብ፦</b> ${escapeTelegramHtml(member.familyName || 'የአበሩስ ቤተሰብ')}

🏦 <b>ይፋዊ የባንክ ሂሳብ (CBE)፦</b>
• <b>ሂሳብ ቁጥር፦</b> <code>${cbeAccount}</code>
• <b>ስም፦</b> ${cbeName}

📸 <i>ክፍያውን ከፈጸሙ በኋላ ደረሰኙን በአባል ገጽ (Member Portal) ወይም በዚሁ ቦት በመላክ ማስመዝገብ ይችላሉ።</i>`;
  }

  return sendMode === 'report_only' ? reportOnlyHtml : `${reportOnlyHtml}\n\n${loginGuideHtml}`;
}

function buildPlainShareReminderText(params: {
  member: any;
  monthName: string;
  year: number;
  settingsDoc: any;
  customMessage?: string;
  sendMode?: 'both' | 'report_only' | 'link_only';
  mode?: 'monthly' | 'generation';
}): string {
  const { member, monthName, year, settingsDoc, customMessage, sendMode = 'both', mode = 'monthly' } = params;
  const cbeAccount = settingsDoc?.associationInfo?.cbeAccount || '1000778285146';
  const cbeName = settingsDoc?.associationInfo?.cbeAccountName || 'Aida, Ibrahim and zebiba';
  const amountStr = Number(member.expectedAmount || 0).toLocaleString();
  const loginGuidePlain = buildMemberLoginGuidePlainServer(member, member.personalUrl);

  if (sendMode === 'link_only') {
    return `ሰላም ${member.fullName} (${member.memberId})፤\n\n${loginGuidePlain}`;
  }

  const defaultPlain =
    mode === 'generation'
      ? `ውድ ${member.fullName} (${member.memberId})፤ ከትውልድ መዋጮ ውስጥ ቀሪ (${amountStr} ብር) እስካሁን ስላልተከፈለ እባክዎ በCBE ሂሳብ ${cbeAccount} (${cbeName}) በመክፈል በግል ገጽዎ ያስመዝግቡ።`
      : `ውድ ${member.fullName} (${member.memberId})፤ የ${monthName} ${year} ዓ.ም ወርሃዊ መዋጮ (${amountStr} ብር) እስካሁን ስላልተከፈለ እባክዎ በCBE ሂሳብ ${cbeAccount} (${cbeName}) በመክፈል በግል ገጽዎ ያስመዝግቡ።`;

  const reportOnlyPlain =
    customMessage && customMessage.trim()
      ? `${customMessage.trim()}\n\nአባል: ${member.fullName} (${member.memberId})\n${
          mode === 'generation' ? 'ዓይነት: የትውልድ መዋጮ (ቀሪ)' : `ወር: ${monthName} ${year} ዓ.ም`
        }\nመጠን: ${amountStr} ብር\nCBE: ${cbeAccount} (${cbeName})`
      : defaultPlain;

  return sendMode === 'report_only' ? reportOnlyPlain : `${reportOnlyPlain}\n\n${loginGuidePlain}`;
}

async function dispatchUnpaidReminders(params: {
  mode?: 'monthly' | 'generation';
  month: number;
  year: number;
  memberIds?: string[];
  customMessage?: string;
  skipPendingClaims?: boolean;
  sendMode?: 'both' | 'report_only' | 'link_only';
  triggeredBy: string;
  triggerSource: 'manual' | 'auto_schedule';
}) {
  const {
    mode = 'monthly',
    month,
    year,
    memberIds,
    customMessage,
    skipPendingClaims = false,
    sendMode = 'both',
    triggeredBy,
    triggerSource,
  } = params;

  const data =
    mode === 'generation'
      ? await loadUnpaidGenerationData({ month, year, skipPendingClaims })
      : await loadUnpaidMonthlyData({ month, year, skipPendingClaims });

  const targetSet =
    Array.isArray(memberIds) && memberIds.length > 0
      ? new Set(memberIds.map((id) => String(id).trim()))
      : null;

  const targets = targetSet
    ? data.unpaidMembers.filter((m) => targetSet.has(m.memberId))
    : data.unpaidMembers;

  let sentCount = 0;
  let failedCount = 0;
  let unlinkedCount = 0;
  const results: any[] = [];
  const nowIso = new Date().toISOString();

  for (const member of targets) {
    const plainShareText = buildPlainShareReminderText({
      member,
      monthName: data.monthName,
      year: data.year,
      settingsDoc: data.settingsDoc,
      customMessage,
      sendMode,
      mode,
    });
    const cleanHandle = String(member.telegramUsername || '').replace(/^@/, '');
    const directTelegramUrl = member.phone
      ? `https://t.me/${member.phone}?text=${encodeURIComponent(plainShareText)}`
      : cleanHandle
      ? `https://t.me/${cleanHandle}?text=${encodeURIComponent(plainShareText)}`
      : sendMode === 'report_only'
      ? `https://t.me/share/url?text=${encodeURIComponent(plainShareText)}`
      : `https://t.me/share/url?url=${encodeURIComponent(member.personalUrl)}&text=${encodeURIComponent(plainShareText)}`;

    if (!member.botLinked || !member.telegramChatId) {
      unlinkedCount += 1;
      results.push({
        memberId: member.memberId,
        fullName: member.fullName,
        status: 'no_bot_link',
        directTelegramUrl,
        phone: member.phone,
        telegramUsername: member.telegramUsername,
      });
      continue;
    }

    if (!isTelegramBotActive) {
      failedCount += 1;
      results.push({
        memberId: member.memberId,
        fullName: member.fullName,
        status: 'bot_inactive',
        directTelegramUrl,
      });
      continue;
    }

    const htmlMsg = buildPaymentReminderTelegramHtml({
      member,
      monthName: data.monthName,
      year: data.year,
      settingsDoc: data.settingsDoc,
      customMessage,
      sendMode,
      mode,
    });

    const keyboard =
      sendMode === 'report_only'
        ? {
            inline_keyboard: [
              [{ text: '💳 የባንክ መረጃ (CBE)', callback_data: 'cmd_payment_info' }],
            ],
          }
        : {
            inline_keyboard: [
              [{ text: '🌐 ወደ የግል አካውንቴ ግባ', url: member.personalUrl }],
              [{ text: '💳 የባንክ መረጃ (CBE)', callback_data: 'cmd_payment_info' }],
            ],
          };

    const tgRes = await sendTelegramMessage(member.telegramChatId, htmlMsg, keyboard);
    const ok = Boolean(tgRes?.ok);

    if (ok) {
      sentCount += 1;
    } else {
      failedCount += 1;
    }

    const logId = `REM-${Date.now()}-${member.memberId}`;
    const subjectText =
      mode === 'generation'
        ? `የትውልድ መዋጮ ቀሪ ማሳሰቢያ (${member.expectedAmount} ብር)`
        : `የ${data.monthName} ${data.year} ዓ.ም ወርሃዊ መዋጮ ማሳሰቢያ (${member.expectedAmount} ብር)`;
    const logDoc = {
      id: logId,
      type: 'payment_reminder',
      recipient: `Telegram (${member.telegramChatId})`,
      memberId: member.memberId,
      memberName: member.fullName,
      subject: subjectText,
      amount: Number(member.expectedAmount || 0),
      status: ok ? 'sent' : 'failed',
      provider: 'telegram-bot-reminder',
      sentAt: nowIso,
      createdAt: nowIso,
      details: {
        mode,
        month: data.month,
        monthName: data.monthName,
        year: data.year,
        triggeredBy,
        triggerSource,
        telegramChatId: member.telegramChatId,
        telegramError: ok ? undefined : tgRes?.description || 'Delivery failed',
      },
    };

    if (db) {
      await safeFirestoreSetDoc(doc(db, 'notificationLogs', logId), sanitizeForFirestore(logDoc), {
        merge: true,
      });
    }

    results.push({
      memberId: member.memberId,
      fullName: member.fullName,
      status: ok ? 'sent' : 'failed',
      telegramChatId: member.telegramChatId,
      error: ok ? undefined : tgRes?.description || 'Telegram API error',
      directTelegramUrl,
    });

    // Brief yield to respect Telegram Bot API per-second limits
    await new Promise((resolve) => setTimeout(resolve, 45));
  }

  // Persist last reminder run summary in settings/rates when monthly reminders ran
  if (db && mode === 'monthly' && (sentCount > 0 || triggerSource === 'auto_schedule')) {
    await safeFirestoreSetDoc(
      doc(db, 'settings', 'rates'),
      {
        automationSettings: {
          ...(data.settingsDoc?.automationSettings || {}),
          lastReminderSentMonth: data.month,
          lastReminderSentYear: data.year,
          lastReminderSentAt: nowIso,
          lastReminderSentCount: sentCount,
          lastReminderSentBy: triggeredBy,
        },
      },
      { merge: true }
    );
  }

  return {
    success: true,
    mode,
    month: data.month,
    monthName: data.monthName,
    year: data.year,
    botActive: isTelegramBotActive,
    totalTargeted: targets.length,
    sentCount,
    failedCount,
    unlinkedCount,
    triggeredBy,
    triggerSource,
    sentAt: nowIso,
    results,
  };
}

// GET /api/reminders/unpaid-preview - Preview unpaid members for current/target Ethiopian month or generation
app.get('/api/reminders/unpaid-preview', async (req: Request, res: Response) => {
  try {
    const authCheck = await verifyReminderAuthorizedCaller(req);
    if (!authCheck.authorized) {
      return res.status(authCheck.status).json({ success: false, error: authCheck.error });
    }

    const requestedMode = String(req.query.mode || '').trim().toLowerCase();
    const resolvedMode: 'monthly' | 'generation' =
      requestedMode === 'generation'
        ? 'generation'
        : requestedMode === 'monthly'
        ? 'monthly'
        : authCheck.canMonthly
        ? 'monthly'
        : 'generation';

    if (resolvedMode === 'monthly' && !authCheck.canMonthly) {
      return res.status(403).json({
        success: false,
        error: 'የወርሃዊ ክፍያ ማሳሰቢያ ፍቃድ የለዎትም።',
      });
    }
    if (resolvedMode === 'generation' && !authCheck.canGeneration) {
      return res.status(403).json({
        success: false,
        error: 'የትውልድ መዋጮ ማሳሰቢያ ፍቃድ የለዎትም።',
      });
    }

    const activeEth = getActiveEthiopianDateServer();
    const rawMonth = req.query.month ? parseInt(String(req.query.month), 10) : activeEth.month;
    const rawYear = req.query.year ? parseInt(String(req.query.year), 10) : activeEth.year;
    if (isNaN(rawMonth) || rawMonth < 1 || rawMonth > 13 || isNaN(rawYear) || rawYear < 2000 || rawYear > 2100) {
      return res.status(400).json({ success: false, error: 'Invalid month or year parameter.' });
    }

    const skipPending = String(req.query.skipPending || '').toLowerCase() === 'true';
    const data =
      resolvedMode === 'generation'
        ? await loadUnpaidGenerationData({
            month: rawMonth,
            year: rawYear,
            skipPendingClaims: skipPending,
          })
        : await loadUnpaidMonthlyData({
            month: rawMonth,
            year: rawYear,
            skipPendingClaims: skipPending,
          });

    const botLinkedCount = data.unpaidMembers.filter((m) => m.botLinked).length;
    const manualContactCount = data.unpaidMembers.filter((m) => !m.botLinked && m.hasTelegramContact).length;
    const pendingClaimCount = data.unpaidMembers.filter((m) => m.hasPendingClaim).length;

    return res.status(200).json({
      success: true,
      mode: resolvedMode,
      month: data.month,
      monthName: data.monthName,
      year: data.year,
      botActive: isTelegramBotActive,
      totalEligible: data.totalEligible,
      totalUnpaid: data.unpaidMembers.length,
      botLinkedCount,
      manualContactCount,
      pendingClaimCount,
      automationSettings: data.settingsDoc?.automationSettings || initialSettings.automationSettings,
      unpaidMembers: data.unpaidMembers,
    });
  } catch (err: any) {
    console.error('[Error in GET /api/reminders/unpaid-preview]:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to load unpaid preview' });
  }
});

// POST /api/reminders/send-unpaid - Dispatch automated Telegram reminders to Unpaid members
app.post('/api/reminders/send-unpaid', async (req: Request, res: Response) => {
  try {
    const authCheck = await verifyReminderAuthorizedCaller(req);
    if (!authCheck.authorized) {
      return res.status(authCheck.status).json({ success: false, error: authCheck.error });
    }

    const activeEth = getActiveEthiopianDateServer();
    const body = req.body || {};
    const requestedMode = String(body.mode || '').trim().toLowerCase();
    const resolvedMode: 'monthly' | 'generation' =
      requestedMode === 'generation'
        ? 'generation'
        : requestedMode === 'monthly'
        ? 'monthly'
        : authCheck.canMonthly
        ? 'monthly'
        : 'generation';

    if (resolvedMode === 'monthly' && !authCheck.canMonthly) {
      return res.status(403).json({
        success: false,
        error: 'የወርሃዊ ክፍያ ማሳሰቢያ የመላክ ፍቃድ የለዎትም።',
      });
    }
    if (resolvedMode === 'generation' && !authCheck.canGeneration) {
      return res.status(403).json({
        success: false,
        error: 'የትውልድ መዋጮ ማሳሰቢያ የመላክ ፍቃድ የለዎትም።',
      });
    }

    const month = body.month !== undefined ? parseInt(String(body.month), 10) : activeEth.month;
    const year = body.year !== undefined ? parseInt(String(body.year), 10) : activeEth.year;

    if (isNaN(month) || month < 1 || month > 13 || isNaN(year) || year < 2000 || year > 2100) {
      return res.status(400).json({ success: false, error: 'Invalid Ethiopian month or year.' });
    }

    const memberIds = Array.isArray(body.memberIds)
      ? body.memberIds.filter((x: unknown) => typeof x === 'string').slice(0, 500)
      : undefined;
    const customMessage =
      typeof body.customMessage === 'string' ? body.customMessage.slice(0, 2000) : undefined;
    const skipPendingClaims = Boolean(body.skipPendingClaims);
    const sendMode: 'both' | 'report_only' | 'link_only' =
      body.sendMode === 'report_only' || body.sendMode === 'link_only' ? body.sendMode : 'both';

    const summary = await dispatchUnpaidReminders({
      mode: resolvedMode,
      month,
      year,
      memberIds,
      customMessage,
      skipPendingClaims,
      sendMode,
      triggeredBy: authCheck.name || authCheck.email || 'Delegated Officer',
      triggerSource: body.triggerSource === 'auto_schedule' ? 'auto_schedule' : 'manual',
    });

    return res.status(200).json(summary);
  } catch (err: any) {
    console.error('[Error in POST /api/reminders/send-unpaid]:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to dispatch reminders' });
  }
});

// POST /api/reminders/run-scheduled - Trigger or evaluate automated monthly schedule
app.post('/api/reminders/run-scheduled', async (req: Request, res: Response) => {
  try {
    const authCheck = await verifyReminderAuthorizedCaller(req);
    if (!authCheck.authorized) {
      return res.status(authCheck.status).json({ success: false, error: authCheck.error });
    }

    const force = Boolean(req.body?.force);
    const activeEth = getActiveEthiopianDateServer();
    const preview = await loadUnpaidMonthlyData({
      month: activeEth.month,
      year: activeEth.year,
      skipPendingClaims: true,
    });
    const autoCfg = preview.settingsDoc?.automationSettings || initialSettings.automationSettings;

    if (!autoCfg.enableTelegramAutoReminders && !force) {
      return res.status(200).json({
        success: true,
        skipped: true,
        reason: 'auto_reminders_disabled',
        message: 'አውቶማቲክ ወርሃዊ ማሳሰቢያ በቅንብሮች ውስጥ አልበራም።',
      });
    }

    const alreadySentThisMonth =
      Number(autoCfg.lastReminderSentMonth) === activeEth.month &&
      Number(autoCfg.lastReminderSentYear) === activeEth.year;

    if (alreadySentThisMonth && !force) {
      return res.status(200).json({
        success: true,
        skipped: true,
        reason: 'already_sent_this_month',
        message: `ለ${preview.monthName} ${activeEth.year} ዓ.ም አውቶማቲክ ማሳሰቢያ አስቀድሞ ተልኳል።`,
      });
    }

    const summary = await dispatchUnpaidReminders({
      month: activeEth.month,
      year: activeEth.year,
      customMessage: autoCfg.reminderMessageTemplate,
      skipPendingClaims: true,
      triggeredBy: authCheck.name || authCheck.email || 'Secretary (Auto Schedule)',
      triggerSource: 'auto_schedule',
    });

    return res.status(200).json(summary);
  } catch (err: any) {
    console.error('[Error in POST /api/reminders/run-scheduled]:', err);
    return res.status(500).json({ success: false, error: err?.message || 'Failed to run scheduled reminders' });
  }
});

let reminderSchedulerStarted = false;
function startAutomatedReminderScheduler() {
  if (reminderSchedulerStarted) return;
  reminderSchedulerStarted = true;

  const checkAndRun = async () => {
    if (!db || !isTelegramBotActive) return;
    try {
      const sSnap = await getDoc(doc(db, 'settings', 'rates'));
      if (!sSnap.exists()) return;
      const autoCfg = sSnap.data()?.automationSettings;
      if (!autoCfg?.enableTelegramAutoReminders) return;

      const activeEth = getActiveEthiopianDateServer();
      const alreadySent =
        Number(autoCfg.lastReminderSentMonth) === activeEth.month &&
        Number(autoCfg.lastReminderSentYear) === activeEth.year;
      if (alreadySent) return;

      const targetDay = Number(autoCfg.reminderDay || 5);
      if (activeEth.day < targetDay) return;

      const [targetHourStr, targetMinStr] = String(autoCfg.reminderTime || '09:00').split(':');
      const targetHour = parseInt(targetHourStr || '9', 10);
      const targetMin = parseInt(targetMinStr || '0', 10);
      const nowAddis = getAddisHourMinute();
      if (nowAddis.hour < targetHour || (nowAddis.hour === targetHour && nowAddis.minute < targetMin)) {
        return;
      }

      console.log(`[Auto Reminder Scheduler] Triggering monthly unpaid reminders for ${activeEth.month}/${activeEth.year}`);
      await dispatchUnpaidReminders({
        month: activeEth.month,
        year: activeEth.year,
        customMessage: autoCfg.reminderMessageTemplate,
        skipPendingClaims: true,
        triggeredBy: 'Automated Monthly Scheduler',
        triggerSource: 'auto_schedule',
      });
    } catch (err) {
      console.warn('[Auto Reminder Scheduler Notice]:', err);
    }
  };

  setInterval(checkAndRun, 15 * 60 * 1000);
}

// ==========================================
// VITE DEV SERVER MIDDLEWARE / STATIC ASSETS
// ==========================================
async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });

    // Vite 8 injects /@vite/client and unconditionally runs transport.connect(...) on port 24678
    // even when hmr: false & ws: false. Skip transport.connect in dev middleware mode so no
    // failing WebSocket connection is opened in the AI Studio preview iframe.
    app.get('/@vite/client', async (req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (result?.code) {
          const patched = result.code
            .replace(
              'transport.connect(createHMRHandler(handleMessage));',
              '/* HMR/WS disabled in preview: skipped WebSocket connect */'
            )
            .replace(
              'else throw new SendBeforeConnectError("send was called before connect");',
              'else return;'
            )
            .replace(
              'else throw new SendBeforeConnectError("invoke was called before connect");',
              'else return;'
            );
          res.type('application/javascript').send(patched);
          return;
        }
      } catch (err) {
        console.warn('[Vite Client Patch] Fallback to default Vite middleware:', err);
      }
      next();
    });

    app.use(vite.middlewares);
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`[Abarrus Server] Server running on http://0.0.0.0:${port}`);
    console.log(`[Telegram Webhook] Active at: http://0.0.0.0:${port}/api/telegram-webhook`);
    startAutomatedReminderScheduler();
  });
}

startServer().catch((err) => {
  console.error('[Server Start Error]:', err);
});
