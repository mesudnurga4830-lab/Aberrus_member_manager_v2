/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Member, Family, AssociationLeadership, Contribution, SettingsRates } from '../types';
import {
  APP_CURRENT_VERSION,
  getContributions,
  getSettings,
  getEffectiveMonthlyRate,
  getMemberGenContributionStats,
  isPaidStatus,
  isPaidOrPartialStatus,
  getContributionMonth,
  getContributionYear,
  getContributionPaidAmount,
} from './storage';
import { getEthiopianMonthName, formatDisplayPaymentDateTime, formatPaymentDateTime } from './ethiopianCalendar';

export type MemberSendMode = 'both' | 'report_only' | 'link_only';

export interface TelegramDispatchPayload {
  name: string;
  role: string;
  phone: string;
  telegram?: string;
  messageText: string;
  directUrl: string;
  reportOnlyText?: string;
  linkOnlyText?: string;
  bothText?: string;
  defaultSendMode?: MemberSendMode;
}

export function buildChronologicalPeriodKey(year: number, month: number): number {
  // Association starts Hamle 2018 (month 11). If Month 1..10 appears in 2018, keep numeric order,
  // and place 2018-11, 2018-12, 2019-1, 2019-2... chronologically.
  return year * 100 + month;
}

export function buildAllPaidMonthsSummaryLines(contributions: Contribution[]): string[] {
  const paidMonthly = contributions.filter((c) => {
    const t = String(c.type || '').trim().toLowerCase();
    const isMonthly = !c.type || t === 'ወርሃዊ' || t === 'monthly' || t.includes('month');
    return isMonthly && isPaidOrPartialStatus(c.status);
  });

  if (paidMonthly.length === 0) return [];

  const buckets = new Map<string, { year: number; month: number; totalPaid: number; memberIds: Set<string> }>();
  for (const c of paidMonthly) {
    const m = getContributionMonth(c);
    const y = getContributionYear(c);
    if (m <= 0) continue;
    const key = `${y}-${m}`;
    const existing = buckets.get(key) || { year: y, month: m, totalPaid: 0, memberIds: new Set<string>() };
    existing.totalPaid += getContributionPaidAmount(c);
    if (c.memberId) existing.memberIds.add(String(c.memberId));
    buckets.set(key, existing);
  }

  return Array.from(buckets.values())
    .sort((a, b) => buildChronologicalPeriodKey(a.year, a.month) - buildChronologicalPeriodKey(b.year, b.month))
    .map((b) => {
      const mName = getEthiopianMonthName(b.month);
      return `• ${mName} ${b.year} ዓ.ም (${b.month}ኛ ወር) — ${b.totalPaid.toLocaleString()} ብር (${b.memberIds.size} አባላት)`;
    });
}

export interface MonthlyPaymentStreak {
  startYear: number;
  startMonth: number;
  endYear: number;
  endMonth: number;
  monthCount: number;
  amount: number;
}

export function buildMemberMonthlyRangesSummary(monthlyCons: Contribution[]): {
  totalMonths: number;
  totalAmount: number;
  streaks: MonthlyPaymentStreak[];
  lines: string[];
  text: string;
} {
  const byMonth = new Map<string, { year: number; month: number; amount: number }>();
  for (const c of monthlyCons) {
    const m = getContributionMonth(c);
    const y = getContributionYear(c);
    const amt = getContributionPaidAmount(c);
    if (m < 1 || m > 12 || y < 2000) continue;
    const key = `${y}-${m}`;
    const existing = byMonth.get(key);
    if (existing) {
      existing.amount += amt;
    } else {
      byMonth.set(key, { year: y, month: m, amount: amt });
    }
  }

  const sorted = Array.from(byMonth.values()).sort(
    (a, b) => a.year * 12 + (a.month - 1) - (b.year * 12 + (b.month - 1))
  );

  if (sorted.length === 0) {
    const fallbackTotal = monthlyCons.reduce((s, c) => s + getContributionPaidAmount(c), 0);
    return {
      totalMonths: 0,
      totalAmount: fallbackTotal,
      streaks: [],
      lines: ['• እስካሁን አልተመዘገበም'],
      text: '• እስካሁን አልተመዘገበም',
    };
  }

  const streaks: MonthlyPaymentStreak[] = [];
  for (const item of sorted) {
    const itemIdx = item.year * 12 + (item.month - 1);
    const last = streaks[streaks.length - 1];
    if (last && last.endYear * 12 + (last.endMonth - 1) + 1 === itemIdx) {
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

  const lines: string[] = [];
  let activeYearHeader: number | null = null;

  for (const s of streaks) {
    const startName = getEthiopianMonthName(s.startMonth);
    const endName = getEthiopianMonthName(s.endMonth);
    if (s.startYear !== s.endYear) {
      activeYearHeader = null;
      lines.push(
        `• ከ${startName} ${s.startYear} - ${endName} ${s.endYear} (የ${s.monthCount} ወር) — ${s.amount.toLocaleString()} ብር`
      );
    } else {
      if (activeYearHeader !== s.startYear) {
        activeYearHeader = s.startYear;
        lines.push(`የ${s.startYear} ዓ.ም፦`);
      }
      if (s.monthCount === 1) {
        lines.push(`• ${startName} (የ1 ወር) — ${s.amount.toLocaleString()} ብር`);
      } else {
        lines.push(
          `• ከ${startName} - ${endName} (የ${s.monthCount} ወር) — ${s.amount.toLocaleString()} ብር`
        );
      }
    }
  }

  const totalMonths = sorted.length;
  const totalAmount = sorted.reduce((sum, item) => sum + item.amount, 0);

  return {
    totalMonths,
    totalAmount,
    streaks,
    lines,
    text: lines.join('\n'),
  };
}

// Canonical Public Shared URL accessible to any recipient on mobile without login barrier
export const PUBLIC_SHARED_APP_URL =
  'https://ais-pre-m2yi2k7mkfljr6u6wey5u2-772686905687.europe-west2.run.app';

const CUSTOM_APP_URL_KEY = 'abarrus_custom_public_url_v4';

export function getCustomPublicAppUrl(): string | null {
  try {
    return localStorage.getItem(CUSTOM_APP_URL_KEY);
  } catch {
    return null;
  }
}

export function setCustomPublicAppUrl(url: string): void {
  try {
    if (url && url.trim()) {
      localStorage.setItem(CUSTOM_APP_URL_KEY, url.trim().replace(/\/+$/, ''));
    } else {
      localStorage.removeItem(CUSTOM_APP_URL_KEY);
    }
  } catch {}
}

export function getAppUrl(): string {
  // 1. Check if user configured a custom published URL
  const custom = getCustomPublicAppUrl();
  if (custom) return custom;

  // 2. Check current window location
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    const origin = window.location.origin;

    // Converting 'ais-dev-' to 'ais-pre-' gives the public preview route!
    if (origin.includes('ais-dev-')) {
      return origin.replace('ais-dev-', 'ais-pre-');
    }

    // If already on ais-pre- or a custom public production domain (not localhost)
    if (origin.includes('ais-pre-') || (!origin.includes('localhost') && !origin.includes('127.0.0.1'))) {
      return origin;
    }
  }

  return PUBLIC_SHARED_APP_URL;
}

export async function copyToClipboardSafe(text: string): Promise<boolean> {
  try {
    if (navigator && navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}

  // Fallback for mobile in-app browsers
  try {
    const textArea = document.createElement('textarea');
    textArea.value = text;
    textArea.style.position = 'fixed';
    textArea.style.left = '-9999px';
    textArea.style.top = '0';
    document.body.appendChild(textArea);
    textArea.focus();
    textArea.select();
    const successful = document.execCommand('copy');
    document.body.removeChild(textArea);
    return successful;
  } catch {
    return false;
  }
}

// Format phone number to clean international E.164 string (+251...)
export function normalizeEthiopianPhone(phone: string): string {
  if (!phone) return '';
  let clean = phone.replace(/[^\d+]/g, '');
  if (clean.startsWith('09') || clean.startsWith('07')) {
    clean = '+251' + clean.substring(1);
  } else if (clean.startsWith('251') && !clean.startsWith('+')) {
    clean = '+' + clean;
  } else if (clean.startsWith('9') && clean.length === 9) {
    clean = '+251' + clean;
  }
  return clean;
}

// Telegram chat URL for phone number or username
export function getDirectChatUrl(contact: string): string {
  const tg = (contact || '').trim().replace(/\s+/g, '');
  if (tg.startsWith('@')) {
    return `https://t.me/${tg.replace('@', '')}`;
  }
  const normPhone = normalizeEthiopianPhone(tg);
  if (normPhone) {
    return `https://t.me/${normPhone}`;
  }
  if (tg.startsWith('+')) {
    return `https://t.me/${tg}`;
  }
  return 'https://t.me';
}

export function getTelegramPhoneUrl(phone: string): string {
  const norm = normalizeEthiopianPhone(phone);
  return norm ? `https://t.me/${norm}` : 'https://t.me';
}

export function getSmsUrl(phone: string, text: string): string {
  const cleanPhone = phone ? phone.replace(/[^\d+]/g, '') : '';
  return `sms:${cleanPhone}?body=${encodeURIComponent(text)}`;
}

export function getFamilyHeadDirectChatUrl(family: Family): string {
  return getDirectChatUrl(family.telegram || family.phone || '');
}

export function getMemberLoginCredentialsInfo(member: {
  id?: string;
  phone?: string;
  phoneNumber?: string;
}): {
  memberId: string;
  loginPhone: string;
  defaultPassword: string;
  hasPhone: boolean;
} {
  const memberId = String(member?.id || '').trim();
  const rawPhone = String(member?.phone || member?.phoneNumber || '').trim();
  const normalizedPhone = normalizeEthiopianPhone(rawPhone) || rawPhone;
  const digitsOnly = normalizedPhone.replace(/\D/g, '');
  const defaultPassword = digitsOnly.length >= 4 ? digitsOnly.slice(-4) : '';
  return {
    memberId,
    loginPhone: normalizedPhone,
    defaultPassword,
    hasPhone: Boolean(normalizedPhone),
  };
}

export function buildMemberLoginGuideText(
  member: { id?: string; phone?: string; phoneNumber?: string },
  loginUrl?: string
): string {
  const creds = getMemberLoginCredentialsInfo(member);
  const targetUrl = loginUrl || getAppUrl();
  const userIdValue = creds.hasPhone
    ? `${creds.loginPhone} (የአባል መታወቂያ፡ ${creds.memberId || '—'})`
    : `በማህበሩ የተመዘገበው ስልክ ቁጥርዎ (የአባል መታወቂያ፡ ${creds.memberId || '—'})`;
  const passwordValue = creds.defaultPassword
    ? `${creds.defaultPassword} (የስልክ ቁጥርዎ የመጨረሻ 4 አሃዞች — ቀድመው ቀይረውት ከነበረ በአዲሱ ይግቡ)`
    : `የስልክ ቁጥርዎ የመጨረሻ 4 አሃዞች (ቀድመው ቀይረውት ከነበረ በአዲሱ ይግቡ)`;

  return `📲 የግል መለያ መግቢያ መረጃ (Login Info)፦
• ሊንክ (Login Link)፡ ${targetUrl}
• የመግቢያ መለያ (User ID / ስልክ)፡ ${userIdValue}
• ነባሪ የይለፍ ቃል (Password)፡ ${passwordValue}

🔐 የይለፍ ቃል (Password) እንዴት መቀየር ይቻላል?
1. ከላይ ባለው ሊንክ ገብተው በስልክ ቁጥርዎ እና በይለፍ ቃልዎ «ግባ / ተመዝገብ» ይጫኑ።
2. ከገቡ በኋላ ከላይ የሚገኘውን «🔑 የይለፍ ቃል ቀይር» የሚለውን ይምረጡ።
3. ቢያንስ 6 ፊደላት ወይም ቁጥሮች ያሉት አዲስ የይለፍ ቃል አስገብተው «አዲሱን የይለፍ ቃል መዝግብ» ይጫኑ።`;
}

export function buildMemberLinkOnlyMessage(
  member: { id?: string; fullName?: string; phone?: string; phoneNumber?: string },
  loginUrl?: string
): string {
  const targetUrl = loginUrl || getAppUrl();
  const displayName = String(member?.fullName || 'አባል').trim();
  const guide = buildMemberLoginGuideText(member, targetUrl);
  return `ሰላም ${displayName}፤

የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ) የግል መለያ መግቢያ ሊንክዎ እና መመሪያዎ እንደሚከተለው ተዘጋጅቷል፦

${guide}

— የአበሩስ አንድነት ማህበር`;
}

/**
 * Formats an individual payment receipt message for Telegram according to strict rules:
 * - Monthly ('ወርሃዊ'): Shows ONLY paid amount, month name, and payment date (NO remaining balance).
 * - Generation ('ትውልድ'): Shows paid amount, date, Total Paid, and Remaining Balance
 *   (Total Expected Generation Contribution - Total Paid Generation Contribution).
 */
export function formatSinglePaymentTelegramReport(
  contribution: Contribution,
  member: Member | undefined,
  allContributions: Contribution[] = getContributions(),
  settings: SettingsRates = getSettings(),
  options?: { includeDateTime?: boolean; includeLoginGuide?: boolean; directUrl?: string }
): string {
  const includeDateTime = options?.includeDateTime !== false;
  const loginFooter =
    options?.includeLoginGuide && (member || contribution.memberId)
      ? `\n\n${buildMemberLoginGuideText(
          member || { id: contribution.memberId },
          options.directUrl
        )}`
      : '';
  const paidAmt = Number(contribution.paidAmount ?? contribution.amount ?? 0);
  const datePaid = formatDisplayPaymentDateTime(contribution.datePaid, contribution.paidAt);
  const memberName = member?.fullName || contribution.memberName || 'አባል';
  const memberId = member?.id || contribution.memberId;

  if (contribution.type === 'ትውልድ') {
    const genStats = member
      ? getMemberGenContributionStats(member, settings, allContributions)
      : (() => {
          const genContribs = allContributions.filter(
            (c) =>
              c.memberId === memberId &&
              c.type === 'ትውልድ' &&
              (c.status === 'ተከፍሏል' ||
                c.status === 'ከፊል' ||
                String(c.status).toLowerCase() === 'paid' ||
                String(c.status).toLowerCase() === 'partial')
          );
          const paidSoFar = genContribs.reduce(
            (sum, c) => sum + Number(c.paidAmount ?? c.amount ?? 0),
            0
          );
          const expectedAmount =
            settings.generationPayment[contribution.generation] ?? 500;
          return {
            expectedAmount,
            paidSoFar,
            remainingBalance: Math.max(expectedAmount - paidSoFar, 0),
          };
        })();

    return `🏛️ የአበሩስ አንድነት ማህበር — የትውልድ መዋጮ የክፍያ ሪፖርት
━━━━━━━━━━━━━━━━━━━━
👤 አባል፦ ${memberName} (${memberId})
🏷️ የክፍያ ዓይነት፦ የትውልድ መዋጮ
💵 የተከፈለ መጠን፦ ${paidAmt.toLocaleString()} ብር
📅 የክፍያ ቀንና ሰዓት፦ ${datePaid}

📊 የትውልድ መዋጮ ማጠቃለያ፦
• ጠቅላላ የተከፈለ (Total Paid)፦ ${genStats.paidSoFar.toLocaleString()} ብር
• ቀሪ መዋጮ (Remaining Balance)፦ ${genStats.remainingBalance.toLocaleString()} ብር
━━━━━━━━━━━━━━━━━━━━${loginFooter}
— የአበሩስ አንድነት ማህበር`;
  }

  // Monthly contribution ('ወርሃዊ') — STRICTLY NO remaining balance!
  const cMonth = getContributionMonth(contribution) || 11;
  const cYear = getContributionYear(contribution) || 2018;
  const monthName =
    contribution.ethiopianMonthName ||
    getEthiopianMonthName(cMonth);

  if (!includeDateTime) {
    const memberMonthlyCons = allContributions.filter(
      (c) =>
        c.memberId === memberId &&
        (!c.type || c.type === 'ወርሃዊ') &&
        isPaidOrPartialStatus(c.status)
    );
    const monthlySummary = buildMemberMonthlyRangesSummary(memberMonthlyCons);
    const rangeSection =
      monthlySummary.totalMonths > 0
        ? `\n\n📊 የተከፈሉ ወራት ማጠቃለያ (ጠቅላላ የ${monthlySummary.totalMonths} ወር — ${monthlySummary.totalAmount.toLocaleString()} ብር)፦\n${monthlySummary.text}`
        : '';

    return `🏛️ የአበሩስ አንድነት ማህበር — የወርሃዊ መዋጮ የክፍያ ሪፖርት
━━━━━━━━━━━━━━━━━━━━
👤 አባል፦ ${memberName} (${memberId})
🏷️ የክፍያ ዓይነት፦ ወርሃዊ መዋጮ
💵 የተከፈለው መጠን፦ ${paidAmt.toLocaleString()} ብር
📅 የወሩ ስም፦ ${monthName} ${cYear} ዓ.ም${rangeSection}
━━━━━━━━━━━━━━━━━━━━${loginFooter}
— የአበሩስ አንድነት ማህበር`;
  }

  return `🏛️ የአበሩስ አንድነት ማህበር — የወርሃዊ መዋጮ የክፍያ ሪፖርት
━━━━━━━━━━━━━━━━━━━━
👤 አባል፦ ${memberName} (${memberId})
🏷️ የክፍያ ዓይነት፦ ወርሃዊ መዋጮ
💵 የተከፈለው መጠን፦ ${paidAmt.toLocaleString()} ብር
📅 የወሩ ስም፦ ${monthName} ${cYear} ዓ.ም
🗓️ የክፍያ ቀንና ሰዓት፦ ${datePaid}
━━━━━━━━━━━━━━━━━━━━${loginFooter}
— የአበሩስ አንድነት ማህበር`;
}

export interface BulkTelegramPaymentItem {
  member: Member;
  type: Contribution['type'];
  amount: number;
  ethiopianMonth?: number;
  ethiopianMonthName?: string;
  ethiopianYear?: number;
  datePaid?: string;
  paidAt?: string;
}

/**
 * Formats a bulk/batch payment report for Telegram:
 * - For each member in the list:
 *   - If Generation ('ትውልድ'): appends `ቀሪ፡ X ብር` (Total Expected Gen - Total Paid Gen).
 *   - If Monthly ('ወርሃዊ'): shows ONLY paid amount, month name, and payment date; NO remaining info.
 */
export function formatBulkPaymentTelegramReport(params: {
  payer?: Member | null;
  items: BulkTelegramPaymentItem[];
  allContributions?: Contribution[];
  settings?: SettingsRates;
  masterReceiptNumber?: string;
  title?: string;
}): string {
  const {
    payer,
    items,
    allContributions = getContributions(),
    settings = getSettings(),
    masterReceiptNumber,
    title = 'የጅምላ ክፍያ ሪፖርት (Bulk Payment Report)',
  } = params;

  const totalAmount = items.reduce((s, i) => s + Number(i.amount || 0), 0);
  const todayStr = formatPaymentDateTime();

  const lines = items.map((item, idx) => {
    const datePaid =
      item.datePaid || item.paidAt
        ? formatDisplayPaymentDateTime(item.datePaid, item.paidAt)
        : todayStr;
    if (item.type === 'ትውልድ') {
      const genStats = getMemberGenContributionStats(
        item.member,
        settings,
        allContributions
      );
      return `${idx + 1}. ${item.member.fullName} — የትውልድ መዋጮ፡ ${Number(item.amount).toLocaleString()} ብር | ቀንና ሰዓት፡ ${datePaid} | ጠቅላላ የተከፈለ፡ ${genStats.paidSoFar.toLocaleString()} ብር | ቀሪ፡ ${genStats.remainingBalance.toLocaleString()} ብር`;
    }

    const monthName =
      item.ethiopianMonthName ||
      getEthiopianMonthName(item.ethiopianMonth || 11);
    const year = item.ethiopianYear || 2018;
    return `${idx + 1}. ${item.member.fullName} — ወርሃዊ (${monthName} ${year} ዓ.ም)፡ ${Number(item.amount).toLocaleString()} ብር · የክፍያ ቀንና ሰዓት፡ ${datePaid}`;
  });

  const payerLine = payer
    ? `💳 ከፋይ አባል፦ ${payer.fullName} (${payer.id})\n`
    : '';
  const receiptLine = masterReceiptNumber
    ? `🧾 የዋና ደረሰኝ ቁጥር፦ ${masterReceiptNumber}\n`
    : '';

  return `🏛️ የአበሩስ አንድነት ማህበር
📋 ${title}
━━━━━━━━━━━━━━━━━━━━
${payerLine}${receiptLine}👥 የተከፈለላቸው አባላት ብዛት፦ ${items.length}
💰 ጠቅላላ የተከፈለ መጠን፦ ${totalAmount.toLocaleString()} ብር
📅 ቀንና ሰዓት፦ ${todayStr}

📌 የአባላት ክፍያ ዝርዝር፦
${lines.join('\n') || '• ምንም ክፍያ አልተመዘገበም'}
━━━━━━━━━━━━━━━━━━━━
— የአበሩስ አንድነት ማህበር`;
}

/**
 * Sends an approved single or bulk payment report exclusively to the official
 * Telegram Group (VITE_TELEGRAM_GROUP_CHAT_ID) via server-side /api/reports/send.
 */
export async function dispatchApprovedPaymentReportToGroup(params: {
  target: 'payment' | 'bulk_payment';
  payment?: Partial<Contribution>;
  payerName?: string;
  masterReceiptNumber?: string;
  bulkItems?: Array<{
    memberId: string;
    memberName: string;
    generation?: number;
    isMinor?: boolean;
    isSpouse?: boolean;
    type: Contribution['type'];
    amount: number;
    ethiopianMonth?: number;
    ethiopianMonthName?: string;
    ethiopianYear?: number;
    datePaid?: string;
    paidAt?: string;
  }>;
  reportText?: string;
}): Promise<{
  success: boolean;
  telegramDispatched: boolean;
  targetChatId?: string | null;
  reportText?: string;
}> {
  try {
    const res = await fetch('/api/reports/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        target: params.target,
        payment: params.payment,
        payerName: params.payerName,
        masterReceiptNumber: params.masterReceiptNumber,
        items: params.bulkItems,
        reportText: params.reportText,
      }),
    });
    if (!res.ok) {
      return { success: false, telegramDispatched: false };
    }
    const data = await res.json();
    return {
      success: Boolean(data?.success),
      telegramDispatched: Boolean(data?.telegramDispatched),
      targetChatId: data?.targetChatId || null,
      reportText: data?.reportText,
    };
  } catch (err) {
    console.warn('[Telegram Group Dispatch Notice]:', err);
    return { success: false, telegramDispatched: false };
  }
}

/**
 * Generates an up-to-date shareable message and deep-link for a member.
 * Includes monthly payments (no remaining balance) and generation stats (Total Paid + Remaining Balance).
 */
export function shareAppLinkToMember(
  member: Member,
  allContributions: Contribution[] = getContributions(),
  settings: SettingsRates = getSettings(),
  sendMode: MemberSendMode = 'both'
): {
  url: string;
  directUrl: string;
  text: string;
  reportOnlyText: string;
  linkOnlyText: string;
  bothText: string;
  phoneTelegramUrl: string;
  smsUrl: string;
} {
  const baseUrl = getAppUrl();
  const directUrl = `${baseUrl}/?role=member&memberId=${encodeURIComponent(member.id)}&v=${APP_CURRENT_VERSION}`;

  // Member's contribution history
  const memberCons = allContributions.filter((c) => c.memberId === member.id);
  const monthlyRate = getEffectiveMonthlyRate(member, settings);

  let statusSection = '';
  let totalPaidSoFar = 0;

  if (member.isMinor) {
    statusSection = `👶 ሁኔታ፡ የ3ኛ ትውልድ ልጅ (ዕድሜ ከ18 ዓመት በታች)
• ከወርሃዊ እና ከትውልድ መዋጮ ክፍያ ሙሉ በሙሉ ነፃ`;
  } else if (member.isSpouse) {
    const monthlyCons = memberCons
      .filter((c) => (!c.type || c.type === 'ወርሃዊ') && isPaidOrPartialStatus(c.status))
      .sort(
        (a, b) =>
          buildChronologicalPeriodKey(getContributionYear(a), getContributionMonth(a)) -
          buildChronologicalPeriodKey(getContributionYear(b), getContributionMonth(b))
      );
    const monthlyPaid = monthlyCons.reduce((sum, c) => sum + getContributionPaidAmount(c), 0);
    totalPaidSoFar = monthlyPaid;

    const monthlySummary = buildMemberMonthlyRangesSummary(monthlyCons);
    const monthCountLabel =
      monthlySummary.totalMonths > 0
        ? ` (ጠቅላላ የ${monthlySummary.totalMonths} ወር — ${monthlyPaid.toLocaleString()} ብር)`
        : '';

    statusSection = `💍 ሁኔታ፡ የአባል የትዳር አጋር
• ወርሃዊ መዋጮ፡ ${monthlyRate} ብር በወር
• ከትውልድ መዋጮ ሙሉ በሙሉ ነፃ
💰 የተከፈሉ ወራት (ወርሃዊ)${monthCountLabel}፦
${monthlySummary.text}`;
  } else {
    // Standard Member: Monthly shows grouped month ranges & totals (ZERO payment date/time, ZERO remaining balance).
    // Generation shows Total Paid and Remaining Balance (Total Expected Gen - Total Paid Gen).
    const monthlyCons = memberCons
      .filter((c) => (!c.type || c.type === 'ወርሃዊ') && isPaidOrPartialStatus(c.status))
      .sort(
        (a, b) =>
          buildChronologicalPeriodKey(getContributionYear(a), getContributionMonth(a)) -
          buildChronologicalPeriodKey(getContributionYear(b), getContributionMonth(b))
      );
    const monthlyPaid = monthlyCons.reduce((sum, c) => sum + getContributionPaidAmount(c), 0);

    const monthlySummary = buildMemberMonthlyRangesSummary(monthlyCons);
    const monthCountLabel =
      monthlySummary.totalMonths > 0
        ? ` (ጠቅላላ የ${monthlySummary.totalMonths} ወር — ${monthlyPaid.toLocaleString()} ብር)`
        : '';

    const genStats = getMemberGenContributionStats(member, settings, allContributions);
    totalPaidSoFar = monthlyPaid + genStats.paidSoFar;

    statusSection = `📊 የወርሃዊ መዋጮ ክፍያ ታሪክ${monthCountLabel}፦
${monthlySummary.text}

🏛️ የትውልድ መዋጮ፡
• Total Expected: ${genStats.expectedAmount.toLocaleString()} ብር
• Total Paid (ጠቅላላ የተከፈለ)፡ ${genStats.paidSoFar.toLocaleString()} ብር
• Remaining Balance (ቀሪ መዋጮ)፡ ${genStats.remainingBalance.toLocaleString()} ብር (${genStats.status})`;
  }

  const loginGuideSection = buildMemberLoginGuideText(member, directUrl);

  const reportOnlyText = `ሰላም ${member.fullName}፤

የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ) ወቅታዊ የክፍያ ሁኔታዎ ሪፖርት እንደሚከተለው ተዘጋጅቷል፦

📋 የአባል መረጃ፡
• የአባል መታወቂያ፡ ${member.id}
• ቤተሰብ፡ ${member.familyName} (${member.isSpouse ? 'የትዳር አጋር' : `${member.generation}ኛ ትውልድ`})
• የክፍያ መጀመሪያ ቀን፡ ሀምሌ 01፣ 2018 ዓ.ም

${statusSection}
• አጠቃላይ የተከፈለ ድምር፡ ${totalPaidSoFar.toLocaleString()} ብር

🏦 የኢትዮጵያ ንግድ ባንክ (CBE) ይፋዊ ሂሳብ፡
• ሂሳብ ቁጥር፡ 1000778285146
• ስም፡ Aida, Ibrahim and zebiba

ማሳሰቢያ፡ ክፍያዎ ሲጠናቀቅ የደረሰኝ ቁጥር በቴሌግራም ወይም በስልክ ለቤተሰብ ወኪልዎ ወይም ለአስተዳዳሪው ያሳውቁ።

— የአበሩስ አንድነት ማህበር`;

  const bothText = `ሰላም ${member.fullName}፤

የአበሩስ አንድነት ማህበር (አሲያ መስኡድ አፕ) ወቅታዊ የክፍያ ሁኔታዎ እና የግል መረጃ መተግበሪያ ሊንክ እንደሚከተለው ተዘጋጅቷል፦

📋 የአባል መረጃ፡
• የአባል መታወቂያ፡ ${member.id}
• ቤተሰብ፡ ${member.familyName} (${member.isSpouse ? 'የትዳር አጋር' : `${member.generation}ኛ ትውልድ`})
• የክፍያ መጀመሪያ ቀን፡ ሀምሌ 01፣ 2018 ዓ.ም

${statusSection}
• አጠቃላይ የተከፈለ ድምር፡ ${totalPaidSoFar.toLocaleString()} ብር

${loginGuideSection}

🏦 የኢትዮጵያ ንግድ ባንክ (CBE) ይፋዊ ሂሳብ፡
• ሂሳብ ቁጥር፡ 1000778285146
• ስም፡ Aida, Ibrahim and zebiba

ማሳሰቢያ፡ ክፍያዎ ሲጠናቀቅ የደረሰኝ ቁጥር በቴሌግራም ወይም በስልክ ለቤተሰብ ወኪልዎ ወይም ለአስተዳዳሪው ያሳውቁ።

— የአበሩስ አንድነት ማህበር`;

  const linkOnlyText = buildMemberLinkOnlyMessage(member, directUrl);
  const text =
    sendMode === 'report_only'
      ? reportOnlyText
      : sendMode === 'link_only'
      ? linkOnlyText
      : bothText;

  const shareUrl =
    sendMode === 'report_only'
      ? `https://t.me/share/url?text=${encodeURIComponent(text)}`
      : `https://t.me/share/url?url=${encodeURIComponent(directUrl)}&text=${encodeURIComponent(text)}`;
  const phoneTelegramUrl = getTelegramPhoneUrl(member.phone || '');
  const smsUrl = getSmsUrl(member.phone || '', text);

  return {
    url: shareUrl,
    directUrl,
    text,
    reportOnlyText,
    linkOnlyText,
    bothText,
    phoneTelegramUrl,
    smsUrl,
  };
}

/**
 * Generates an up-to-date shareable message and deep-link for a family representative.
 * Monthly section shows ONLY paid amount, month name, and payment dates (ZERO remaining info).
 * Generation section shows Total Paid and Remaining Balance (Expected - Total Paid Gen).
 */
export function shareAppLinkToFamilyHead(
  family: Family,
  allMembers: Member[] = [],
  allContributions: Contribution[] = getContributions(),
  settings: SettingsRates = getSettings(),
  reportMonth: number = 11,
  reportYear: number = 2018
): {
  url: string;
  directUrl: string;
  directChatUrl: string;
  phoneTelegramUrl: string;
  smsUrl: string;
  text: string;
} {
  const baseUrl = getAppUrl();
  const directUrl = `${baseUrl}/?role=family_head&familyId=${encodeURIComponent(family.id)}&v=${APP_CURRENT_VERSION}`;
  const directChatUrl = getFamilyHeadDirectChatUrl(family);
  const phoneTelegramUrl = getTelegramPhoneUrl(family.phone || '');

  const monthName = getEthiopianMonthName(reportMonth);

  // Calculate family aggregates if members provided
  const familyMembers = allMembers.filter((m) => m.familyId === family.id);
  const familyCons = allContributions.filter((c) => c.familyId === family.id);

  // 1. Monthly contributions for this period (NO remaining balance!)
  const monthCons = familyCons.filter(
    (c) =>
      (!c.type || c.type === 'ወርሃዊ') &&
      getContributionMonth(c) === reportMonth &&
      getContributionYear(c) === reportYear
  );
  const paidMonthlyCons = monthCons.filter((c) => isPaidOrPartialStatus(c.status));
  const monthlyCollected = paidMonthlyCons.reduce(
    (sum, c) => sum + getContributionPaidAmount(c),
    0
  );

  const paidMonthlyMemberIds = new Set(
    paidMonthlyCons
      .filter((c) => isPaidStatus(c.status))
      .map((c) => c.memberId)
  );

  const paidMonthlyLines = familyMembers
    .filter((m) => paidMonthlyCons.some((c) => c.memberId === m.id))
    .map((m) => {
      const c = paidMonthlyCons.find((con) => con.memberId === m.id);
      const amt = getContributionPaidAmount(c);
      const d = formatDisplayPaymentDateTime(c?.datePaid, c?.paidAt);
      const partialNote = c && !isPaidStatus(c.status) ? ' [ከፊል]' : '';
      return `• ${m.fullName} — ${amt.toLocaleString()} ብር · ${monthName} ${reportYear} · ቀንና ሰዓት፡ ${d}${partialNote}`;
    })
    .join('\n');

  // All-months cumulative monthly paid breakdown so Meskerem (Month 1), Tikimt (Month 2), etc. are NEVER omitted
  const allPaidMonthsLines = buildAllPaidMonthsSummaryLines(familyCons);
  const allTimeMonthlyCollected = familyCons
    .filter((c) => (!c.type || c.type === 'ወርሃዊ') && isPaidOrPartialStatus(c.status))
    .reduce((sum, c) => sum + getContributionPaidAmount(c), 0);

  // 2. Generation contributions per eligible member (Total Expected - Total Paid Gen)
  const genEligibleMembers = familyMembers.filter((m) => !m.isMinor && !m.isSpouse);
  const paidOrPartialGenLines: string[] = [];
  const unpaidGenMembers: Array<{ member: Member; remainingBalance: number }> = [];
  let totalGenExpected = 0;
  let totalGenPaid = 0;
  let totalGenRemaining = 0;

  for (const m of genEligibleMembers) {
    const stats = getMemberGenContributionStats(m, settings, familyCons);
    totalGenExpected += stats.expectedAmount;
    totalGenPaid += stats.paidSoFar;
    totalGenRemaining += stats.remainingBalance;

    if (stats.paidSoFar > 0) {
      paidOrPartialGenLines.push(
        `• ${m.fullName} — የተከፈለ፡ ${stats.paidSoFar.toLocaleString()} ብር | ቀሪ፡ ${stats.remainingBalance.toLocaleString()} ብር`
      );
    }
    if (stats.remainingBalance > 0) {
      unpaidGenMembers.push({ member: m, remainingBalance: stats.remainingBalance });
    }
  }

  const formatUnpaidGenGrouped = (): string => {
    if (unpaidGenMembers.length === 0) return '';
    const map: Record<number, Array<{ member: Member; remainingBalance: number }>> = {};
    for (const entry of unpaidGenMembers) {
      const gen = Number(entry.member.generation) || 4;
      if (!map[gen]) map[gen] = [];
      map[gen].push(entry);
    }
    const gens = Object.keys(map).map(Number).sort((a, b) => a - b);
    return gens
      .map((g) => {
        const list = map[g]
          .map((e) => `• ${e.member.fullName} — ቀሪ፡ ${e.remainingBalance.toLocaleString()} ብር`)
          .join('\n');
        return `${g}ኛ ትውልድ\n${list}`;
      })
      .join('\n\n');
  };

  const unpaidGenGrouped = formatUnpaidGenGrouped();

  const allMonthsSection =
    allPaidMonthsLines.length > 0
      ? `\n📆 ሁሉም የተከፈሉ ወራት ማጠቃለያ (ጠቅላላ፡ ${allTimeMonthlyCollected.toLocaleString()} ብር)፦\n${allPaidMonthsLines.join('\n')}`
      : '';

  const text = `🏛️ የአበሩስ አንድነት ማህበር
የመዋጮ ሪፖርት

━━━━━━━━━━━━━━━
👨‍👩‍👧‍👦 ቤተሰብ፦ ${family.familyName}
🔖 ኮድ፦ ${family.id}
👤 ወኪል፦ ${family.headName}
📅 ወቅት፦ ${monthName} ${reportYear} ዓ.ም
👥 አባላት፦ ${familyMembers.length}

━━━━━━━━━━━━━━━
💰 ወርሃዊ መዋጮ (${monthName} ${reportYear} ዓ.ም)
• በ${monthName} የተከፈለ ጠቅላላ መጠን፦ ${monthlyCollected.toLocaleString()} ብር
• የከፈሉ አባላት (${paidMonthlyMemberIds.size})፦
${paidMonthlyLines || '• እስካሁን የከፈለ የለም'}${allMonthsSection}

━━━━━━━━━━━━━━━
🏛️ የትውልድ መዋጮ
• ጠቅላላ መሰብሰብ የነበረበት (Total Expected)፦ ${totalGenExpected.toLocaleString()} ብር
• እስካሁን የተሰበሰበ (Total Collected)፦ ${totalGenPaid.toLocaleString()} ብር
• ቀሪ ያልተሰበሰበ (Remaining Balance)፦ ${totalGenRemaining.toLocaleString()} ብር

✅ የከፈሉ / በከፊል የከፈሉ
${paidOrPartialGenLines.join('\n') || '• እስካሁን የለም'}

❌ ያልጨረሱ / ያልከፈሉ
${unpaidGenGrouped || '• ሁሉም ከፍለዋል ✅'}

━━━━━━━━━━━━━━━
💳 የባንክ ሂሳብ
• ቁጥር፦ 1000778285146
• ስም፦ Aida, Ibrahim and Zebiba
━━━━━━━━━━━━━━━
🤖 የአበሩስ አንድነት ማህበር`;

  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(directUrl)}&text=${encodeURIComponent(text)}`;
  const smsUrl = getSmsUrl(family.phone || '', text);

  return { url: shareUrl, directUrl, directChatUrl, phoneTelegramUrl, smsUrl, text };
}

// Share Financial Status Report to Finance Officer
export function shareReportToFinanceOfficer(
  leadership: AssociationLeadership,
  reportSummary: string
): {
  url: string;
  directChatUrl: string;
  phoneTelegramUrl: string;
  smsUrl: string;
  text: string;
} {
  const officer = leadership.financeOfficer;
  const baseUrl = getAppUrl();
  const directChatUrl = getDirectChatUrl(officer.telegram || officer.telegramUsername || officer.phone || officer.phoneNumber || '');
  const phoneTelegramUrl = getTelegramPhoneUrl(officer.phone || officer.phoneNumber || '');

  const text = `📊 ለአበሩስ አንድነት ማህበር ፋይናንስ ሀላፊ
━━━━━━━━━━━━━━━━━━━━
ክቡር ${officer.name || officer.fullName || 'ፋይናንስ ሀላፊ'}፤

የማህበሩ ወቅታዊ የፋይናንስ፣ የወርሃዊ መዋጮ ገቢ እና የትውልድ መዋጮ (የተከፈለና ቀሪ) ሪፖርት እንደሚከተለው ተዘጋጅቷል፦

${reportSummary}

የማህበሩ መተግበሪያ ሊንክ፦
👉 ${baseUrl}/?v=${APP_CURRENT_VERSION}

💳 CBE ይፋዊ ሂሳብ፡ 1000778285146 (Aida, Ibrahim and zebiba)
የክፍያ መጀመሪያ ቀን፡ ሀምሌ 01፣ 2018 ዓ.ም

— የአበሩስ አንድነት ማህበር አስተዳደር`;

  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(baseUrl)}&text=${encodeURIComponent(text)}`;
  const smsUrl = getSmsUrl(officer.phone || officer.phoneNumber || '', text);

  return { url: shareUrl, directChatUrl, phoneTelegramUrl, smsUrl, text };
}

// Share General Membership & Operations Report to Executive & Secretary
export function shareReportToExecutiveOrSecretary(
  roleName: 'ስራ አስፈፃሚ' | 'ጸሀፊ',
  targetPerson: { name?: string; fullName?: string; phone?: string; phoneNumber?: string; telegram?: string; telegramUsername?: string },
  reportSummary: string
): {
  url: string;
  directChatUrl: string;
  phoneTelegramUrl: string;
  smsUrl: string;
  text: string;
} {
  const baseUrl = getAppUrl();
  const directChatUrl = getDirectChatUrl(targetPerson.telegram || targetPerson.telegramUsername || targetPerson.phone || targetPerson.phoneNumber || '');
  const phoneTelegramUrl = getTelegramPhoneUrl(targetPerson.phone || targetPerson.phoneNumber || '');

  const text = `📋 ለአበሩስ አንድነት ማህበር ${roleName}
━━━━━━━━━━━━━━━━━━━━
ክቡር ${targetPerson.name || targetPerson.fullName || roleName}፤

የማህበሩ አጠቃላይ የአባላት ምዝገባ፣ የቤተሰብ ወኪሎች እንቅስቃሴ እና የመዋጮ አፈፃፀም ሪፖርት እንደሚከተለው ቀርቧል፦

${reportSummary}

የማህበሩ መተግበሪያ ሊንክ፦
👉 ${baseUrl}/?v=${APP_CURRENT_VERSION}

የክፍያ መጀመሪያ ቀን፡ ሀምሌ 01፣ 2018 ዓ.ም
— የአበሩስ አንድነት ማህበር አስተዳደር`;

  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(baseUrl)}&text=${encodeURIComponent(text)}`;
  const smsUrl = getSmsUrl(targetPerson.phone || targetPerson.phoneNumber || '', text);

  return { url: shareUrl, directChatUrl, phoneTelegramUrl, smsUrl, text };
}
