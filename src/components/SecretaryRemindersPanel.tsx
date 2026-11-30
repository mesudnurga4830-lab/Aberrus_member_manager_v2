/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Filter,
  History,
  MessageSquare,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  Users,
  AlertCircle,
  FileText,
  Link2,
  Layers,
} from 'lucide-react';
import { Contribution, Family, Member, NotificationLog, SettingsRates } from '../types';
import {
  ETHIOPIAN_MONTHS,
  getCurrentEthiopianDate,
  getEthiopianMonthName,
} from '../utils/ethiopianCalendar';
import {
  getContributionMonth,
  getContributionYear,
  getEffectiveMonthlyRate,
  getMemberGenContributionStats,
  isPaidOrPartialStatus,
  isPendingStatus,
} from '../utils/storage';
import { auth, getNotificationLogsFromFirestore } from '../firebase';
import {
  buildMemberLoginGuideText,
  buildMemberLinkOnlyMessage,
  getAppUrl,
  getFamilyHeadDirectChatUrl,
  normalizeEthiopianPhone,
  MemberSendMode,
  TelegramDispatchPayload,
} from '../utils/telegramShare';

interface SecretaryRemindersPanelProps {
  members: Member[];
  families: Family[];
  contributions: Contribution[];
  settings: SettingsRates;
  onUpdateSettings: (updated: SettingsRates) => Promise<void> | void;
  currentUserName?: string;
  initialMonth?: number;
  initialYear?: number;
  allowedModes?: ('monthly' | 'generation')[];
  initialMode?: 'monthly' | 'generation';
  onDispatchTelegram?: (payload: TelegramDispatchPayload) => void;
  onActivityLogged?: (entry: {
    actionType: 'reminder_dispatch' | 'settings_update';
    actionTitleAm: string;
    actionTitleEn: string;
    summaryAm: string;
    targetType?: 'reminder' | 'settings';
    targetId?: string;
    targetName?: string;
    details?: string;
  }) => void;
}

interface ServerPreviewMember {
  memberId: string;
  fullName: string;
  familyId: string;
  familyName: string;
  generation: number;
  isSpouse: boolean;
  phone: string;
  rawPhone: string;
  telegramUsername: string;
  telegramChatId: string;
  botLinked: boolean;
  hasTelegramContact: boolean;
  hasPendingClaim: boolean;
  expectedAmount: number;
  loginToken: string;
  personalUrl: string;
}

interface DispatchMemberResult {
  memberId: string;
  fullName: string;
  status: 'sent' | 'no_bot_link' | 'bot_inactive' | 'failed';
  telegramChatId?: string;
  error?: string;
  directTelegramUrl?: string;
}

interface DispatchSummaryResponse {
  success: boolean;
  month: number;
  monthName: string;
  year: number;
  botActive: boolean;
  totalTargeted: number;
  sentCount: number;
  failedCount: number;
  unlinkedCount: number;
  triggeredBy: string;
  triggerSource: string;
  sentAt: string;
  results: DispatchMemberResult[];
}

function isMonthlyType(type: unknown): boolean {
  const t = String(type || '').trim().toLowerCase();
  return !type || t === 'ወርሃዊ' || t === 'monthly' || t.includes('month');
}

export const SecretaryRemindersPanel: React.FC<SecretaryRemindersPanelProps> = ({
  members,
  families,
  contributions,
  settings,
  onUpdateSettings,
  currentUserName = 'ጸሀፊ (Secretary)',
  initialMonth,
  initialYear,
  allowedModes,
  initialMode,
  onDispatchTelegram,
  onActivityLogged,
}) => {
  const effectiveAllowedModes: ('monthly' | 'generation')[] = useMemo(
    () => (allowedModes && allowedModes.length > 0 ? allowedModes : ['monthly', 'generation']),
    [allowedModes]
  );
  const [reminderMode, setReminderMode] = useState<'monthly' | 'generation'>(() => {
    const candidate = initialMode || effectiveAllowedModes[0] || 'monthly';
    return effectiveAllowedModes.includes(candidate) ? candidate : effectiveAllowedModes[0];
  });

  const currentEth = getCurrentEthiopianDate();
  const [selectedMonth, setSelectedMonth] = useState<number>(initialMonth || currentEth.month || 11);
  const [selectedYear, setSelectedYear] = useState<number>(initialYear || currentEth.year || 2018);
  const [skipPendingClaims, setSkipPendingClaims] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [linkFilter, setLinkFilter] = useState<'all' | 'bot_linked' | 'manual_only'>('all');
  const [sendMode, setSendMode] = useState<MemberSendMode>('both');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showFamilyFollowUp, setShowFamilyFollowUp] = useState<boolean>(true);

  // Schedule & template settings
  const [enableAutoReminders, setEnableAutoReminders] = useState<boolean>(
    settings.automationSettings?.enableTelegramAutoReminders ?? true
  );
  const [reminderDay, setReminderDay] = useState<number>(
    Number(settings.automationSettings?.reminderDay || 5)
  );
  const [reminderTime, setReminderTime] = useState<string>(
    settings.automationSettings?.reminderTime || '09:00'
  );
  const [customMessage, setCustomMessage] = useState<string>(
    settings.automationSettings?.reminderMessageTemplate || ''
  );
  const [isSavingSchedule, setIsSavingSchedule] = useState<boolean>(false);
  const [scheduleFeedback, setScheduleFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Server preview & dispatch state
  const [serverPreviewMap, setServerPreviewMap] = useState<Map<string, ServerPreviewMember>>(new Map());
  const [botActive, setBotActive] = useState<boolean | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState<boolean>(false);
  const [isSendingBulk, setIsSendingBulk] = useState<boolean>(false);
  const [sendingSingleId, setSendingSingleId] = useState<string | null>(null);
  const [dispatchResult, setDispatchResult] = useState<DispatchSummaryResponse | null>(null);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [showScheduleEditor, setShowScheduleEditor] = useState<boolean>(false);
  const [showMessagePreview, setShowMessagePreview] = useState<boolean>(false);

  // Dispatch logs
  const [reminderLogs, setReminderLogs] = useState<NotificationLog[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState<boolean>(false);

  const monthName = getEthiopianMonthName(selectedMonth);
  const yearOptions = useMemo(() => {
    const yrs = new Set<number>([2018, 2019, 2020]);
    if (currentEth.year >= 2018) yrs.add(currentEth.year);
    return Array.from(yrs).sort((a, b) => a - b);
  }, [currentEth.year]);

  useEffect(() => {
    setEnableAutoReminders(settings.automationSettings?.enableTelegramAutoReminders ?? true);
    setReminderDay(Number(settings.automationSettings?.reminderDay || 5));
    setReminderTime(settings.automationSettings?.reminderTime || '09:00');
    setCustomMessage(settings.automationSettings?.reminderMessageTemplate || '');
  }, [settings.automationSettings]);

  useEffect(() => {
    if (typeof initialMonth === 'number' && initialMonth >= 1 && initialMonth <= 13) {
      setSelectedMonth(initialMonth);
    }
    if (typeof initialYear === 'number' && initialYear >= 2015) {
      setSelectedYear(initialYear);
    }
  }, [initialMonth, initialYear]);

  useEffect(() => {
    if (initialMode && effectiveAllowedModes.includes(initialMode)) {
      setReminderMode(initialMode);
    } else if (!effectiveAllowedModes.includes(reminderMode)) {
      setReminderMode(effectiveAllowedModes[0]);
    }
  }, [initialMode, effectiveAllowedModes, reminderMode]);

  const familyMap = useMemo(() => {
    const map = new Map<string, Family>();
    families.forEach((f) => map.set(f.id, f));
    return map;
  }, [families]);

  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    const user = auth.currentUser;
    if (!user) return { 'Content-Type': 'application/json' };
    try {
      const token = await user.getIdToken();
      return {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
    } catch {
      return { 'Content-Type': 'application/json' };
    }
  }, []);

  const loadReminderLogs = useCallback(async () => {
    setIsLoadingLogs(true);
    try {
      const allLogs = await getNotificationLogsFromFirestore();
      const filtered = allLogs
        .filter((l) => l.type === 'payment_reminder')
        .sort((a, b) => String(b.sentAt || b.createdAt || '').localeCompare(String(a.sentAt || a.createdAt || '')))
        .slice(0, 40);
      setReminderLogs(filtered);
    } catch (err) {
      console.warn('[SecretaryRemindersPanel] Failed to fetch reminder logs:', err);
    } finally {
      setIsLoadingLogs(false);
    }
  }, []);

  const loadServerPreview = useCallback(async () => {
    setIsLoadingPreview(true);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch(
        `/api/reminders/unpaid-preview?month=${selectedMonth}&year=${selectedYear}&skipPending=${skipPendingClaims}&mode=${reminderMode}`,
        { headers }
      );
      if (res.ok) {
        const data = await res.json();
        setBotActive(Boolean(data.botActive));
        const map = new Map<string, ServerPreviewMember>();
        if (Array.isArray(data.unpaidMembers)) {
          for (const item of data.unpaidMembers) {
            map.set(item.memberId, item);
          }
        }
        setServerPreviewMap(map);
      }
    } catch {
      // Static-only hosting fallback: local Firestore calculation remains active
    } finally {
      setIsLoadingPreview(false);
    }
  }, [getAuthHeaders, selectedMonth, selectedYear, skipPendingClaims, reminderMode]);

  useEffect(() => {
    void loadServerPreview();
    void loadReminderLogs();
  }, [loadServerPreview, loadReminderLogs]);

  // Compute live Unpaid members from current Firestore state + enrich with server telegramUsers mapping
  const allUnpaidRows = useMemo(() => {
    const paidOrPartialIds = new Set<string>();
    const pendingMonthlyIds = new Set<string>();
    const pendingGenIds = new Set<string>();

    for (const c of contributions) {
      const mId = String(c.memberId || '').trim();
      if (!mId) continue;
      if (c.type === 'ትውልድ') {
        if (isPendingStatus(c.status)) pendingGenIds.add(mId);
        continue;
      }
      if (!isMonthlyType(c.type)) continue;
      if (getContributionMonth(c) !== selectedMonth || getContributionYear(c) !== selectedYear) {
        continue;
      }
      if (isPaidOrPartialStatus(c.status)) {
        paidOrPartialIds.add(mId);
      } else if (isPendingStatus(c.status)) {
        pendingMonthlyIds.add(mId);
      }
    }

    const appUrl = getAppUrl();
    const cbeAccount = settings.associationInfo?.cbeAccount || '1000778285146';
    const cbeName = settings.associationInfo?.cbeAccountName || 'Aida, Ibrahim and zebiba';

    const rows: Array<{
      member: Member;
      family?: Family;
      expectedAmount: number;
      genPaidSoFar?: number;
      genExpectedTotal?: number;
      hasPendingClaim: boolean;
      botLinked: boolean;
      telegramChatId: string;
      normalizedPhone: string;
      telegramUsername: string;
      personalUrl: string;
      directTelegramUrl: string;
    }> = [];

    for (const m of members) {
      if (m.isMinor) continue;

      let expectedAmount = 0;
      let hasPendingClaim = false;
      let genPaidSoFar: number | undefined;
      let genExpectedTotal: number | undefined;

      if (reminderMode === 'generation') {
        if (m.isSpouse) continue;
        const genStats = getMemberGenContributionStats(m, settings, contributions);
        if (genStats.remainingBalance <= 0) continue;
        hasPendingClaim = pendingGenIds.has(m.id);
        if (skipPendingClaims && hasPendingClaim) continue;
        const serverMatch = serverPreviewMap.get(m.id);
        expectedAmount = serverMatch?.expectedAmount ?? genStats.remainingBalance;
        genPaidSoFar = genStats.paidSoFar;
        genExpectedTotal = genStats.expectedAmount;
      } else {
        if (paidOrPartialIds.has(m.id)) continue;
        hasPendingClaim = pendingMonthlyIds.has(m.id);
        if (skipPendingClaims && hasPendingClaim) continue;
        const serverMatch = serverPreviewMap.get(m.id);
        expectedAmount = serverMatch?.expectedAmount ?? getEffectiveMonthlyRate(m, settings);
      }

      const serverMatch = serverPreviewMap.get(m.id);
      const rawChatId = String(
        serverMatch?.telegramChatId || m.telegramChatId || m.telegramId || ''
      ).trim();
      const botLinked = Boolean(rawChatId && /^\d+$/.test(rawChatId));

      const normalizedPhone =
        serverMatch?.phone || normalizeEthiopianPhone(m.phone || m.phoneNumber || '');
      const cleanHandle = String(m.telegram || '').trim().replace(/^@/, '');
      const personalUrl =
        serverMatch?.personalUrl ||
        `${appUrl}/login?token=${encodeURIComponent(m.loginToken || m.id)}`;

      const loginGuide = buildMemberLoginGuideText(m, personalUrl);
      const defaultReportOnly =
        reminderMode === 'generation'
          ? `ውድ ${m.fullName} (${m.id})፤ ከትውልድ መዋጮ (${(genExpectedTotal || expectedAmount).toLocaleString()} ብር) ውስጥ እስካሁን ${(genPaidSoFar || 0).toLocaleString()} ብር የተከፈለ ሲሆን ቀሪ ${expectedAmount.toLocaleString()} ብር ስላልተከፈለ እባክዎ በCBE ሂሳብ ${cbeAccount} (${cbeName}) በመክፈል በግል ገጽዎ ያስመዝግቡ።`
          : `ውድ ${m.fullName} (${m.id})፤ የ${monthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ (${expectedAmount.toLocaleString()} ብር) እስካሁን ስላልተከፈለ እባክዎ በCBE ሂሳብ ${cbeAccount} (${cbeName}) በመክፈል በግል ገጽዎ ያስመዝግቡ።`;
      const reportOnlyText = customMessage.trim()
        ? `${customMessage.trim()}\n\nአባል: ${m.fullName} (${m.id})\n${
            reminderMode === 'generation'
              ? 'ዓይነት: የትውልድ መዋጮ (ቀሪ)'
              : `ወር: ${monthName} ${selectedYear} ዓ.ም`
          }\nመጠን: ${expectedAmount.toLocaleString()} ብር\nCBE: ${cbeAccount} (${cbeName})`
        : defaultReportOnly;
      const linkOnlyText = buildMemberLinkOnlyMessage(m, personalUrl);
      const plainText =
        sendMode === 'report_only'
          ? reportOnlyText
          : sendMode === 'link_only'
          ? linkOnlyText
          : `${reportOnlyText}\n\n${loginGuide}`;

      const directTelegramUrl = normalizedPhone
        ? `https://t.me/${normalizedPhone}?text=${encodeURIComponent(plainText)}`
        : cleanHandle
        ? `https://t.me/${cleanHandle}?text=${encodeURIComponent(plainText)}`
        : sendMode === 'report_only'
        ? `https://t.me/share/url?text=${encodeURIComponent(plainText)}`
        : `https://t.me/share/url?url=${encodeURIComponent(personalUrl)}&text=${encodeURIComponent(plainText)}`;

      rows.push({
        member: m,
        family: familyMap.get(m.familyId),
        expectedAmount,
        genPaidSoFar,
        genExpectedTotal,
        hasPendingClaim,
        botLinked,
        telegramChatId: rawChatId,
        normalizedPhone,
        telegramUsername: cleanHandle ? `@${cleanHandle}` : '',
        personalUrl,
        directTelegramUrl,
      });
    }

    return rows.sort((a, b) => a.member.fullName.localeCompare(b.member.fullName));
  }, [
    members,
    contributions,
    settings,
    selectedMonth,
    selectedYear,
    skipPendingClaims,
    serverPreviewMap,
    familyMap,
    customMessage,
    monthName,
    sendMode,
    reminderMode,
  ]);

  const filteredUnpaidRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allUnpaidRows.filter((row) => {
      if (linkFilter === 'bot_linked' && !row.botLinked) return false;
      if (linkFilter === 'manual_only' && row.botLinked) return false;
      if (q) {
        const hay = `${row.member.fullName} ${row.member.id} ${row.member.familyName} ${row.member.phone || ''} ${row.member.telegram || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allUnpaidRows, linkFilter, searchQuery]);

  // Select all bot-linked unpaid members by default when list updates
  useEffect(() => {
    setSelectedIds(new Set(allUnpaidRows.filter((r) => r.botLinked).map((r) => r.member.id)));
  }, [selectedMonth, selectedYear, skipPendingClaims, reminderMode, allUnpaidRows.length]);

  const stats = useMemo(() => {
    const totalUnpaid = allUnpaidRows.length;
    const botLinkedCount = allUnpaidRows.filter((r) => r.botLinked).length;
    const manualOnlyCount = totalUnpaid - botLinkedCount;
    const totalDueAmount = allUnpaidRows.reduce((sum, r) => sum + r.expectedAmount, 0);
    return { totalUnpaid, botLinkedCount, manualOnlyCount, totalDueAmount };
  }, [allUnpaidRows]);

  const familyFollowUpGroups = useMemo(() => {
    const cbeAccount = settings.associationInfo?.cbeAccount || '1000778285146';
    const cbeName = settings.associationInfo?.cbeAccountName || 'Aida, Ibrahim and zebiba';
    const appUrl = getAppUrl();
    const grouped = new Map<
      string,
      {
        family: Family;
        rows: typeof allUnpaidRows;
        totalDue: number;
      }
    >();

    for (const r of allUnpaidRows) {
      const fam = r.family || {
        id: r.member.familyId || 'FA000',
        familyName: r.member.familyName || 'የአበሩስ ቤተሰብ',
        headName: 'የቤተሰብ ተወካይ',
        phone: '',
        generationRoot: 3,
      };
      const existing = grouped.get(fam.id) || { family: fam, rows: [], totalDue: 0 };
      existing.rows.push(r);
      existing.totalDue += r.expectedAmount;
      grouped.set(fam.id, existing);
    }

    return Array.from(grouped.values())
      .map((g) => {
        const lines = g.rows
          .map(
            (r, idx) =>
              `${idx + 1}. ${r.member.fullName} (${r.member.id}) — ${r.expectedAmount.toLocaleString()} ብር`
          )
          .join('\n');
        const portalUrl = `${appUrl}/?role=family_head&familyId=${encodeURIComponent(g.family.id)}`;
        const title =
          reminderMode === 'generation'
            ? `የትውልድ መዋጮ ቀሪ ክፍያ ማሳሰቢያ`
            : `የ${monthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ ማሳሰቢያ`;
        const messageText = `🏛️ የአበሩስ አንድነት ማህበር — ${title}\n━━━━━━━━━━━━━━━━━━━━\n👨‍👩‍👧‍👦 ቤተሰብ፦ ${g.family.familyName} (${g.family.id})\n👤 የቤተሰብ ተወካይ፦ ${g.family.headName}\n\n❌ ያልከፈሉ አባላት (${g.rows.length}) — ጠቅላላ ቀሪ፡ ${g.totalDue.toLocaleString()} ብር\n${lines}\n\n🏦 የCBE ሂሳብ፦ ${cbeAccount} (${cbeName})\n📲 የወኪል ገጽ ሊንክ፦ ${portalUrl}\n\nእባክዎ ተከታትለው እንዲከፍሉ ያሳስቡ።`;
        const directUrl = g.family.phone
          ? `https://t.me/${normalizeEthiopianPhone(g.family.phone)}?text=${encodeURIComponent(messageText)}`
          : g.family.telegram
          ? `${getFamilyHeadDirectChatUrl(g.family)}?text=${encodeURIComponent(messageText)}`
          : `https://t.me/share/url?url=${encodeURIComponent(portalUrl)}&text=${encodeURIComponent(messageText)}`;
        return { ...g, messageText, directUrl };
      })
      .sort((a, b) => b.rows.length - a.rows.length);
  }, [allUnpaidRows, reminderMode, monthName, selectedYear, settings.associationInfo]);

  const toggleSelect = (memberId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedIds(new Set(filteredUnpaidRows.map((r) => r.member.id)));
  };

  const selectBotLinkedOnly = () => {
    setSelectedIds(new Set(filteredUnpaidRows.filter((r) => r.botLinked).map((r) => r.member.id)));
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSchedule(true);
    setScheduleFeedback(null);
    try {
      const clampedDay = Math.min(Math.max(Number(reminderDay) || 5, 1), 30);
      const updatedSettings: SettingsRates = {
        ...settings,
        automationSettings: {
          ...settings.automationSettings,
          enableTelegramAutoReminders: enableAutoReminders,
          reminderDay: clampedDay,
          reminderTime: reminderTime || '09:00',
          reminderMessageTemplate: customMessage.trim(),
        },
      };
      await onUpdateSettings(updatedSettings);
      onActivityLogged?.({
        actionType: 'settings_update',
        actionTitleAm: 'የማሳሰቢያ መርሐግብር እና መልእክት ተቀይሯል',
        actionTitleEn: 'Updated reminder schedule',
        summaryAm: `አውቶማቲክ የማሳሰቢያ መርሐግብር (${enableAutoReminders ? 'ንቁ' : 'ቆሟል'} · ቀን ${clampedDay}፣ ${reminderTime}) አስተካክለዋል`,
        targetType: 'settings',
        targetId: 'automationSettings',
        targetName: 'የማሳሰቢያ መርሐግብር',
      });
      setScheduleFeedback({
        type: 'success',
        text: `አውቶማቲክ የማሳሰቢያ መርሐግብር (ቀን ${clampedDay}፣ ${reminderTime}) በተሳካ ሁኔታ ተቀምጧል!`,
      });
    } catch (err: any) {
      setScheduleFeedback({
        type: 'error',
        text: err?.message || 'መርሐግብሩን ማስቀመጥ አልተቻለም።',
      });
    } finally {
      setIsSavingSchedule(false);
    }
  };

  const handleSendBulkReminders = async (targetMemberIds?: string[]) => {
    const idsToSend =
      targetMemberIds && targetMemberIds.length > 0
        ? targetMemberIds
        : Array.from(selectedIds);

    if (idsToSend.length === 0) {
      setDispatchError('እባክዎ ማሳሰቢያ የሚላክላቸውን ቢያንስ አንድ አባል ይምረጡ።');
      return;
    }

    if (targetMemberIds && targetMemberIds.length === 1) {
      setSendingSingleId(targetMemberIds[0]);
    } else {
      setIsSendingBulk(true);
    }
    setDispatchError(null);
    setDispatchResult(null);

    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/reminders/send-unpaid', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: reminderMode,
          month: selectedMonth,
          year: selectedYear,
          memberIds: idsToSend,
          customMessage: customMessage.trim() || undefined,
          skipPendingClaims,
          sendMode,
          triggerSource: 'manual',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDispatchError(data?.error || 'ማሳሰቢያውን በቴሌግራም መላክ አልተቻለም።');
        return;
      }
      setDispatchResult(data);
      const sentCount = Number(data?.sentCount ?? 0);
      const totalTargeted = Number(data?.totalTargeted ?? idsToSend.length);
      onActivityLogged?.({
        actionType: 'reminder_dispatch',
        actionTitleAm:
          reminderMode === 'generation'
            ? 'የትውልድ መዋጮ ማሳሰቢያ ተልኳል'
            : 'የወርሃዊ ክፍያ ማሳሰቢያ ተልኳል',
        actionTitleEn: 'Dispatched payment reminders',
        summaryAm: `${
          reminderMode === 'generation' ? 'የትውልድ መዋጮ' : `የ${monthName} ${selectedYear}`
        } ማሳሰቢያ ለ${totalTargeted} አባላት ተልኳል (በቦት የተላከ፡ ${sentCount})`,
        targetType: 'reminder',
        targetId: idsToSend.length === 1 ? idsToSend[0] : `${reminderMode}_${selectedYear}_${selectedMonth}`,
        targetName: idsToSend.length === 1 ? idsToSend[0] : `${totalTargeted} አባላት`,
        details: `አማራጭ፡ ${sendMode === 'report_only' ? 'ሪፖርት ብቻ' : sendMode === 'link_only' ? 'ሊንክ ብቻ' : 'ሁለቱንም'}`,
      });
      await loadReminderLogs();
    } catch (err: any) {
      setDispatchError(
        err?.message ||
          'ከቴሌግራም ሰርቨር ጋር መገናኘት አልተቻለም። በሰንጠረዡ ላይ ባለው "Telegram ↗" ሊንክ በቀጥታ መላክ ይችላሉ።'
      );
    } finally {
      setIsSendingBulk(false);
      setSendingSingleId(null);
    }
  };

  const handleRunScheduledNow = async () => {
    setIsSendingBulk(true);
    setDispatchError(null);
    setDispatchResult(null);
    try {
      const headers = await getAuthHeaders();
      const res = await fetch('/api/reminders/run-scheduled', {
        method: 'POST',
        headers,
        body: JSON.stringify({ force: true }),
      });
      const data = await res.json();
      if (!res.ok) {
        setDispatchError(data?.error || 'አውቶማቲክ ማሳሰቢያውን ማስጀመር አልተቻለም።');
        return;
      }
      if (data.skipped) {
        setScheduleFeedback({ type: 'success', text: data.message });
      } else {
        setDispatchResult(data);
        onActivityLogged?.({
          actionType: 'reminder_dispatch',
          actionTitleAm: 'የመርሐግብር ማሳሰቢያ በእጅ ተጀምሯል',
          actionTitleEn: 'Triggered scheduled reminders',
          summaryAm: `የመርሐግብር የቴሌግራም ማሳሰቢያ (${Number(data?.sentCount ?? 0)} ተልኳል / ${Number(data?.totalTargeted ?? 0)} ተመርጠዋል) አስጀምረዋል`,
          targetType: 'reminder',
          targetId: 'scheduled_run',
          targetName: `${Number(data?.totalTargeted ?? 0)} አባላት`,
        });
      }
      await loadReminderLogs();
    } catch (err: any) {
      setDispatchError(err?.message || 'አውቶማቲክ መርሐግብሩን ማስጀመር አልተቻለም።');
    } finally {
      setIsSendingBulk(false);
    }
  };

  const sampleMember = filteredUnpaidRows[0] || allUnpaidRows[0];

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-[#155544] via-[#517DA2] to-[#83257B] text-white p-5 sm:p-6 rounded-2xl border-2 border-[#5A8FBB] shadow-md flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold">
            <span className="inline-flex items-center gap-1.5 bg-white text-[#155544] px-2.5 py-0.5 rounded-md">
              <Bot className="w-3.5 h-3.5" />
              የጸሀፊ የቴሌግራም ማሳሰቢያ (Secretary Reminders)
            </span>
            <span className="text-white/90 font-mono">
              {currentUserName}
            </span>
            {botActive !== null && (
              <span
                className={`px-2 py-0.5 rounded-md text-[11px] font-extrabold ${
                  botActive ? 'bg-[#1DAB61] text-[#042116]' : 'bg-amber-300 text-neutral-950'
                }`}
              >
                {botActive ? 'Telegram Bot Active' : 'Direct Share Mode'}
              </span>
            )}
          </div>
          <h2 className="text-lg sm:text-xl font-extrabold text-white">
            {reminderMode === 'generation'
              ? 'የትውልድ መዋጮ ያልከፈሉ / ቀሪ ያለባቸው አባላት የቴሌግራም ማሳሰቢያ'
              : `ለ${monthName} ${selectedYear} ዓ.ም ያልከፈሉ (Unpaid) አባላት አውቶማቲክ የቴሌግራም ማሳሰቢያ`}
          </h2>
          <p className="text-xs font-semibold text-white/90 max-w-2xl">
            {reminderMode === 'generation'
              ? 'የትውልድ መዋጮ ያልጨረሱ አባላትን እና የቤተሰብ ተወካዮችን ለይቶ በቴሌግራም ማሳሰቢያ እና ሪፖርት ይልካል።'
              : 'በተመረጠው ወር ወርሃዊ መዋጮ ያልከፈሉ አባላትን እና የቤተሰብ ተወካዮችን ለይቶ በቴሌግራም ቦት ማሳሰቢያ ይልካል።'}
          </p>
        </div>

        {/* Mode Switcher + Period & Action Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {effectiveAllowedModes.length > 1 ? (
            <div className="inline-flex items-center p-1 rounded-xl bg-white/15 border border-white/25">
              {effectiveAllowedModes.includes('monthly') && (
                <button
                  type="button"
                  onClick={() => setReminderMode('monthly')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${
                    reminderMode === 'monthly'
                      ? 'bg-white text-[#155544]'
                      : 'text-white hover:bg-white/10'
                  }`}
                >
                  1. ወርሃዊ ማሳሰቢያ
                </button>
              )}
              {effectiveAllowedModes.includes('generation') && (
                <button
                  type="button"
                  onClick={() => setReminderMode('generation')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-extrabold cursor-pointer transition-colors ${
                    reminderMode === 'generation'
                      ? 'bg-white text-[#83257B]'
                      : 'text-white hover:bg-white/10'
                  }`}
                >
                  2. የትውልድ ማሳሰቢያ
                </button>
              )}
            </div>
          ) : (
            <span className="px-3 py-1.5 rounded-xl bg-white/20 border border-white/30 text-xs font-extrabold text-white">
              {reminderMode === 'generation' ? '2. የትውልድ መዋጮ ክትትል ብቻ' : '1. የወርሃዊ ክፍያ ክትትል ብቻ'}
            </span>
          )}

          {reminderMode === 'monthly' && (
            <>
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="text-xs font-extrabold bg-white border-2 border-[#5A8FBB] rounded-xl px-3 py-2 text-neutral-950 cursor-pointer"
                aria-label="የኢትዮጵያ ወር"
              >
                {ETHIOPIAN_MONTHS.map((m) => (
                  <option key={m.number} value={m.number}>
                    ወር {m.number} · {m.amharic}
                  </option>
                ))}
              </select>

              <select
                value={selectedYear}
                onChange={(e) => setSelectedYear(Number(e.target.value))}
                className="text-xs font-extrabold bg-white border-2 border-[#5A8FBB] rounded-xl px-3 py-2 text-neutral-950 font-mono cursor-pointer"
                aria-label="ዓመተ ምህረት"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y} ዓ.ም
                  </option>
                ))}
              </select>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowScheduleEditor((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white text-[#155544] hover:bg-neutral-100 text-xs font-extrabold cursor-pointer whitespace-nowrap"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>መርሐግብር እና መልእክት</span>
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-2xl bg-white border-2 border-[#83257B]/45 space-y-1">
          <div className="flex items-center justify-between text-xs font-extrabold text-[#83257B]">
            <span>ያልከፈሉ (Unpaid)</span>
            <Users className="w-4 h-4 text-[#83257B]" />
          </div>
          <p className="text-2xl font-extrabold text-[#83257B] font-mono tabular-nums">
            {stats.totalUnpaid}{' '}
            <span className="text-xs font-sans font-bold text-neutral-900">አባላት</span>
          </p>
          <p className="text-[11px] font-bold text-neutral-800 font-mono tabular-nums">
            ጠቅላላ የሚጠበቅ፡ {stats.totalDueAmount.toLocaleString()} ብር
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#417E38]/55 space-y-1">
          <div className="flex items-center justify-between text-xs font-extrabold text-[#155544]">
            <span>ቦት የተገናኙ (Auto Send)</span>
            <Bot className="w-4 h-4 text-[#1DAB61]" />
          </div>
          <p className="text-2xl font-extrabold text-[#155544] font-mono tabular-nums">
            {stats.botLinkedCount}{' '}
            <span className="text-xs font-sans font-bold text-neutral-900">አባላት</span>
          </p>
          <p className="text-[11px] font-bold text-[#417E38]">
            በአንድ ጠቅታ በቴሌግራም ቦት ይላካል
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white border-2 border-[#517DA2]/50 space-y-1">
          <div className="flex items-center justify-between text-xs font-extrabold text-[#0F2438]">
            <span>በስልክ / ሊንክ ብቻ</span>
            <MessageSquare className="w-4 h-4 text-[#517DA2]" />
          </div>
          <p className="text-2xl font-extrabold text-[#0F2438] font-mono tabular-nums">
            {stats.manualOnlyCount}{' '}
            <span className="text-xs font-sans font-bold text-neutral-900">አባላት</span>
          </p>
          <p className="text-[11px] font-bold text-[#517DA2]">
            Telegram /start ያላደረጉ (በቀጥታ ሊንክ)
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-[#155544] text-white border-2 border-[#1DAB61]/70 space-y-1">
          <div className="flex items-center justify-between text-xs font-extrabold">
            <span>አውቶማቲክ ወርሃዊ መርሐግብር</span>
            <Clock className="w-4 h-4 text-[#1DAB61]" />
          </div>
          <p className="text-base font-extrabold mt-1">
            {enableAutoReminders
              ? `ንቁ · በየወሩ ቀን ${reminderDay} (${reminderTime})`
              : 'ቆሟል (Manual Only)'}
          </p>
          <p className="text-[11px] text-white/85 font-semibold truncate">
            {settings.automationSettings?.lastReminderSentAt
              ? `መጨረሻ የተላከው፡ ${settings.automationSettings.lastReminderSentCount ?? 0} አባላት`
              : 'ገና አልተላከም'}
          </p>
        </div>
      </div>

      {/* Collapsible Automated Schedule & Custom Message Composer */}
      {showScheduleEditor && (
        <form
          onSubmit={handleSaveSchedule}
          className="bg-white rounded-2xl border-2 border-[#517DA2]/45 p-5 space-y-4 shadow-sm"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-neutral-200">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#155544]" />
              <h3 className="text-sm font-extrabold text-neutral-950">
                አውቶማቲክ ወርሃዊ የማሳሰቢያ መርሐግብር እና የመልእክት ቅርጽ
              </h3>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-extrabold text-neutral-900 cursor-pointer">
              <input
                type="checkbox"
                checked={enableAutoReminders}
                onChange={(e) => setEnableAutoReminders(e.target.checked)}
                className="w-4 h-4 accent-[#155544] rounded cursor-pointer"
              />
              <span>በየወሩ በራስ-ሰር ማሳሰቢያ ይላክ (Enable Auto Schedule)</span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-extrabold text-neutral-800 mb-1">
                የሚላክበት የኢትዮጵያ ወር ቀን (1-30)
              </label>
              <input
                type="number"
                min={1}
                max={30}
                value={reminderDay}
                onChange={(e) => setReminderDay(Number(e.target.value))}
                className="w-full text-xs font-bold rounded-xl border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-extrabold text-neutral-800 mb-1">
                የሚላክበት ሰዓት (Addis Ababa)
              </label>
              <input
                type="time"
                value={reminderTime}
                onChange={(e) => setReminderTime(e.target.value)}
                className="w-full text-xs font-bold rounded-xl border border-neutral-300 px-3 py-2 font-mono"
              />
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={handleRunScheduledNow}
                disabled={isSendingBulk}
                className="w-full px-3 py-2 rounded-xl bg-[#517DA2] hover:bg-[#155544] text-white text-xs font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <BellRing className="w-3.5 h-3.5" />
                <span>የመርሐግብር ማሳሰቢያ አሁን ላክ</span>
              </button>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-extrabold text-neutral-800">
                ተጨማሪ ወይም ልዩ የማሳሰቢያ መልእክት (አማራጭ — ባዶ ከሆነ መደበኛው የማህበሩ መልእክት ይላካል)
              </label>
              <button
                type="button"
                onClick={() => setShowMessagePreview((v) => !v)}
                className="text-[11px] font-extrabold text-[#155544] hover:underline cursor-pointer"
              >
                {showMessagePreview ? 'ቅድመ-ዕይታ ዝጋ' : 'የሚላከውን መልእክት እይ'}
              </button>
            </div>
            <textarea
              rows={3}
              value={customMessage}
              onChange={(e) => setCustomMessage(e.target.value)}
              placeholder="ምሳሌ፦ ውድ {name}፣ የ{month} {year} ወርሃዊ መዋጮ ({amount}) በ{cbeAccount} እንዲከፍሉ እናሳስባለን።"
              className="w-full text-xs rounded-xl border border-neutral-300 p-3 text-neutral-900 focus:ring-2 focus:ring-[#155544]"
            />
            <p className="text-[10px] text-neutral-600 mt-1">
              የሚደገፉ ቃላት፡ <code>{'{name}'}</code>, <code>{'{memberId}'}</code>, <code>{'{month}'}</code>, <code>{'{year}'}</code>, <code>{'{amount}'}</code>, <code>{'{cbeAccount}'}</code>
            </p>
          </div>

          {showMessagePreview && sampleMember && (
            <div className="p-3.5 rounded-xl bg-neutral-900 text-neutral-100 text-xs font-sans whitespace-pre-line space-y-1">
              <span className="text-[10px] font-mono uppercase tracking-wider text-[#1DAB61] block font-bold">
                Preview for {sampleMember.member.fullName}:
              </span>
              {customMessage.trim()
                ? customMessage
                    .replace(/\{name\}/gi, sampleMember.member.fullName)
                    .replace(/\{memberId\}/gi, sampleMember.member.id)
                    .replace(/\{month\}/gi, reminderMode === 'generation' ? 'የትውልድ መዋጮ' : monthName)
                    .replace(/\{year\}/gi, String(selectedYear))
                    .replace(/\{amount\}/gi, `${sampleMember.expectedAmount.toLocaleString()} ብር`)
                    .replace(/\{cbeAccount\}/gi, settings.associationInfo?.cbeAccount || '1000778285146')
                : reminderMode === 'generation'
                ? `🔔 የትውልድ መዋጮ ክፍያ ማሳሰቢያ\nውድ ${sampleMember.member.fullName} (${sampleMember.member.id})፤\nከትውልድ መዋጮ ውስጥ ቀሪ (${sampleMember.expectedAmount.toLocaleString()} ብር) ያልተከፈለ በመሆኑ እባክዎ በCBE ${settings.associationInfo?.cbeAccount || '1000778285146'} በመክፈል ደረሰኙን በፖርታልዎ ያስመዝግቡ።`
                : `🔔 የወርሃዊ መዋጮ ክፍያ ማሳሰቢያ\nውድ ${sampleMember.member.fullName} (${sampleMember.member.id})፤\nየ${monthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ (${sampleMember.expectedAmount.toLocaleString()} ብር) እስካሁን ያልተከፈለ በመሆኑ እባክዎ በCBE ${settings.associationInfo?.cbeAccount || '1000778285146'} በመክፈል ደረሰኙን በፖርታልዎ ያስመዝግቡ።`}
            </div>
          )}

          {scheduleFeedback && (
            <div
              className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 ${
                scheduleFeedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-900 border border-emerald-200'
                  : 'bg-rose-50 text-rose-900 border border-rose-200'
              }`}
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{scheduleFeedback.text}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isSavingSchedule}
              className="px-4 py-2 rounded-xl bg-[#155544] hover:bg-[#417E38] text-white text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{isSavingSchedule ? 'በመቀመጥ ላይ...' : 'መርሐግብር አስቀምጥ'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Dispatch Status Feedback */}
      {dispatchError && (
        <div className="p-4 rounded-2xl bg-rose-50 border-2 border-rose-300 text-rose-950 text-xs flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-extrabold">የማሳሰቢያ መላክ ማስጠንቀቂያ</p>
            <p className="font-semibold">{dispatchError}</p>
          </div>
        </div>
      )}

      {dispatchResult && (
        <div className="p-4 rounded-2xl bg-emerald-50 border-2 border-[#417E38]/50 text-emerald-950 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-extrabold text-sm text-[#155544]">
              <CheckCircle2 className="w-4 h-4 text-[#1DAB61]" />
              <span>
                የ{dispatchResult.monthName} {dispatchResult.year} ዓ.ም ማሳሰቢያ ተጠናቋል!
              </span>
            </div>
            <span className="text-[11px] font-mono font-bold text-neutral-700">
              ጠቅላላ የተመረጡ፡ {dispatchResult.totalTargeted} · የተላከላቸው፡ {dispatchResult.sentCount} · ቦት ያልተገናኙ፡{' '}
              {dispatchResult.unlinkedCount}
              {dispatchResult.failedCount > 0 ? ` · ያልተሳኩ፡ ${dispatchResult.failedCount}` : ''}
            </span>
          </div>

          {!dispatchResult.botActive && (
            <p className="text-[11px] font-bold text-amber-900 bg-amber-100 px-3 py-1.5 rounded-lg border border-amber-300">
              ማሳሰቢያ፡ <code>TELEGRAM_BOT_TOKEN</code> በሰርቨር ላይ ገና አልተዋቀረም፤ ስለዚህ ከታች ያሉትን ቀጥታ የቴሌግራም ሊንኮች በመጫን መልእክቱን በእጅ መላክ ይችላሉ።
            </p>
          )}

          {dispatchResult.results.some((r) => r.status !== 'sent' && r.directTelegramUrl) && (
            <div className="pt-1 space-y-1.5">
              <p className="text-[11px] font-extrabold text-neutral-800">
                በቦት ያልተላከላቸው አባላት (በቀጥታ ቴሌግራም ቻት ለመላክ ይጫኑ)፦
              </p>
              <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto">
                {dispatchResult.results
                  .filter((r) => r.status !== 'sent' && r.directTelegramUrl)
                  .map((r) => (
                    <a
                      key={r.memberId}
                      href={r.directTelegramUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#517DA2]/50 hover:bg-[#517DA2] hover:text-white text-[11px] font-bold text-[#0F2438] transition-colors"
                    >
                      <span>{r.fullName}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Unpaid Members Selection & Dispatch Table */}
      <div className="bg-white rounded-2xl border-2 border-[#517DA2]/45 shadow-sm overflow-hidden">
        {/* Toolbar */}
        <div className="p-4 bg-[#5A8FBB]/12 border-b-2 border-[#517DA2]/30 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-2.5" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ያልከፈለ አባል ስም ወይም ID ፈልግ..."
                className="w-full text-xs font-bold pl-9 pr-3 py-2 bg-white border border-[#517DA2]/45 rounded-xl text-neutral-950"
              />
            </div>

            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-white border border-[#517DA2]/40">
              <button
                type="button"
                onClick={() => setLinkFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer ${
                  linkFilter === 'all' ? 'bg-[#155544] text-white' : 'text-neutral-900 hover:bg-neutral-100'
                }`}
              >
                ሁሉም ({allUnpaidRows.length})
              </button>
              <button
                type="button"
                onClick={() => setLinkFilter('bot_linked')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer ${
                  linkFilter === 'bot_linked'
                    ? 'bg-[#417E38] text-white'
                    : 'text-[#155544] hover:bg-neutral-100'
                }`}
              >
                ቦት የተገናኙ ({stats.botLinkedCount})
              </button>
              <button
                type="button"
                onClick={() => setLinkFilter('manual_only')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer ${
                  linkFilter === 'manual_only'
                    ? 'bg-[#83257B] text-white'
                    : 'text-[#83257B] hover:bg-neutral-100'
                }`}
              >
                በሊንክ ብቻ ({stats.manualOnlyCount})
              </button>
            </div>

            <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-neutral-900 cursor-pointer">
              <input
                type="checkbox"
                checked={skipPendingClaims}
                onChange={(e) => setSkipPendingClaims(e.target.checked)}
                className="w-3.5 h-3.5 accent-[#155544] rounded cursor-pointer"
              />
              <span>Pending ክፍያ ያላቸውን ዝለል</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="የመላኪያ አማራጭ"
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-white border border-[#517DA2]/45"
            >
              <button
                type="button"
                aria-pressed={sendMode === 'report_only'}
                onClick={() => setSendMode('report_only')}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                  sendMode === 'report_only'
                    ? 'bg-[#155544] text-white'
                    : 'text-neutral-900 hover:bg-neutral-100'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                <span>ሪፖርት ብቻ</span>
              </button>
              <button
                type="button"
                aria-pressed={sendMode === 'link_only'}
                onClick={() => setSendMode('link_only')}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                  sendMode === 'link_only'
                    ? 'bg-[#517DA2] text-white'
                    : 'text-neutral-900 hover:bg-neutral-100'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                <span>ሊንክ ብቻ</span>
              </button>
              <button
                type="button"
                aria-pressed={sendMode === 'both'}
                onClick={() => setSendMode('both')}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                  sendMode === 'both'
                    ? 'bg-[#83257B] text-white'
                    : 'text-neutral-900 hover:bg-neutral-100'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>ሁለቱንም</span>
              </button>
            </div>
            <button
              type="button"
              onClick={selectBotLinkedOnly}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#417E38]/50 hover:bg-[#1DAB61]/15 text-[11px] font-extrabold text-[#155544] cursor-pointer"
            >
              ቦት ያላቸውን ምረጥ
            </button>
            <button
              type="button"
              onClick={selectAllFiltered}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-[#517DA2]/50 hover:bg-[#5A8FBB]/15 text-[11px] font-extrabold text-neutral-900 cursor-pointer"
            >
              ሁሉንም ምረጥ
            </button>
            <button
              type="button"
              onClick={clearSelection}
              className="px-2.5 py-1.5 rounded-lg bg-white border border-neutral-300 hover:bg-neutral-100 text-[11px] font-bold text-neutral-700 cursor-pointer"
            >
              ምርጫ አጽዳ
            </button>
            <button
              type="button"
              disabled={isSendingBulk || selectedIds.size === 0}
              onClick={() => handleSendBulkReminders()}
              className="px-4 py-2 rounded-xl bg-[#155544] hover:bg-[#417E38] disabled:opacity-45 text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-sm cursor-pointer whitespace-nowrap"
            >
              {isSendingBulk ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              <span>
                {isSendingBulk
                  ? 'በመላክ ላይ...'
                  : `ለ${selectedIds.size} ያልከፈሉ አባላት በቴሌግራም ላክ`}
              </span>
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#155544] text-white font-extrabold sticky top-0 z-10">
              <tr>
                <th className="py-3 px-3 w-10">
                  <input
                    type="checkbox"
                    checked={
                      filteredUnpaidRows.length > 0 &&
                      filteredUnpaidRows.every((r) => selectedIds.has(r.member.id))
                    }
                    onChange={(e) => (e.target.checked ? selectAllFiltered() : clearSelection())}
                    className="w-3.5 h-3.5 accent-[#1DAB61] cursor-pointer"
                    aria-label="ሁሉንም ምረጥ"
                  />
                </th>
                <th className="py-3 px-3">አባል እና መታወቂያ</th>
                <th className="py-3 px-3">ቤተሰብ</th>
                <th className="py-3 px-3 text-right">
                  {reminderMode === 'generation' ? 'ቀሪ የትውልድ መዋጮ' : 'ወርሃዊ ተመን'}
                </th>
                <th className="py-3 px-3">የቴሌግራም ግንኙነት</th>
                <th className="py-3 px-3 text-right">ፈጣን ማሳሰቢያ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#5A8FBB]/25">
              {filteredUnpaidRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-xs font-bold text-neutral-600">
                    {isLoadingPreview
                      ? 'ያልከፈሉ አባላትን በመጫን ላይ...'
                      : reminderMode === 'generation'
                      ? 'በዚህ ማጣሪያ ውስጥ ቀሪ የትውልድ መዋጮ ያለበት አባል አልተገኘም።'
                      : `ለ${monthName} ${selectedYear} ዓ.ም በዚህ ማጣሪያ ውስጥ ያልከፈለ አባል አልተገኘም።`}
                  </td>
                </tr>
              ) : (
                filteredUnpaidRows.map((row) => {
                  const isChecked = selectedIds.has(row.member.id);
                  const isSendingOne = sendingSingleId === row.member.id;
                  return (
                    <tr
                      key={row.member.id}
                      className={`transition-colors ${
                        isChecked ? 'bg-[#1DAB61]/8 hover:bg-[#1DAB61]/15' : 'hover:bg-[#5A8FBB]/8'
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelect(row.member.id)}
                          className="w-3.5 h-3.5 accent-[#155544] cursor-pointer"
                          aria-label={`Select ${row.member.fullName}`}
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-extrabold text-neutral-950">{row.member.fullName}</span>
                          {row.hasPendingClaim && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold">
                              Pending አለው
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] font-mono text-neutral-600">
                          {row.member.id} ·{' '}
                          {row.member.isSpouse ? 'ትዳር አጋር' : `${row.member.generation}ኛ ትውልድ`}
                          {row.normalizedPhone ? ` · ${row.normalizedPhone}` : ''}
                        </p>
                      </td>
                      <td className="py-2.5 px-3">
                        <p className="font-bold text-neutral-900">{row.member.familyName}</p>
                        {row.family?.headName && (
                          <p className="text-[10px] text-neutral-600">ወኪል፡ {row.family.headName}</p>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#83257B] tabular-nums">
                        {row.expectedAmount.toLocaleString()} ብር
                      </td>
                      <td className="py-2.5 px-3">
                        {row.botLinked ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#1DAB61]/20 text-[#155544] border border-[#417E38]/40 text-[10px] font-extrabold">
                            <Bot className="w-3 h-3" />
                            <span>Bot ተገናኝቷል ({row.telegramChatId})</span>
                          </span>
                        ) : row.telegramUsername || row.normalizedPhone ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#5A8FBB]/20 text-[#0F2438] border border-[#517DA2]/40 text-[10px] font-bold">
                            <MessageSquare className="w-3 h-3" />
                            <span>
                              {row.telegramUsername || row.normalizedPhone} (/start ይጠብቃል)
                            </span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 text-neutral-600 text-[10px] font-bold">
                            ስልክ/ቴሌግራም የለም
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {row.botLinked && (
                            <button
                              type="button"
                              disabled={isSendingOne || isSendingBulk}
                              onClick={() => handleSendBulkReminders([row.member.id])}
                              className="px-2.5 py-1 rounded-lg bg-[#155544] hover:bg-[#417E38] disabled:opacity-50 text-white text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                              title="በቴሌግራም ቦት አሁን ላክ"
                            >
                              {isSendingOne ? (
                                <RefreshCw className="w-3 h-3 animate-spin" />
                              ) : (
                                <Send className="w-3 h-3" />
                              )}
                              <span>ቦት ላክ</span>
                            </button>
                          )}
                          <a
                            href={row.directTelegramUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() =>
                              onActivityLogged?.({
                                actionType: 'reminder_dispatch',
                                actionTitleAm: 'ቀጥታ የቴሌግራም ማሳሰቢያ ሊንክ ተከፍቷል',
                                actionTitleEn: 'Opened direct Telegram reminder link',
                                summaryAm: `ለ${row.member.fullName} (${row.member.id}) የ${
                                  reminderMode === 'generation' ? 'ትውልድ' : `${monthName} ${selectedYear}`
                                } ማሳሰቢያ በቴሌግራም ከፍተዋል`,
                                targetType: 'reminder',
                                targetId: row.member.id,
                                targetName: row.member.fullName,
                              })
                            }
                            className="px-2.5 py-1 rounded-lg bg-[#229ED9]/15 hover:bg-[#229ED9] text-[#0F2438] hover:text-white border border-[#229ED9]/40 text-[11px] font-extrabold inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                            title="በቴሌግራም መተግበሪያ በቀጥታ ላክ"
                          >
                            <span>Telegram</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Family Representatives Follow-up Section (ለቤተሰብ ተወካዮች ሪፖርት እና ማሳሰቢያ) */}
      <div className="bg-white rounded-2xl border-2 border-[#83257B]/35 shadow-sm overflow-hidden">
        <div className="px-4 py-3 bg-[#83257B]/8 border-b border-[#83257B]/20 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-[#83257B]" />
            <h3 className="text-xs sm:text-sm font-extrabold text-neutral-950">
              ለቤተሰብ ተወካዮች ሪፖርት እና ማሳሰቢያ ({familyFollowUpGroups.length} ቤተሰቦች)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setShowFamilyFollowUp((v) => !v)}
            className="px-2.5 py-1 rounded-lg bg-white border border-[#83257B]/30 text-[11px] font-extrabold text-[#83257B] cursor-pointer"
          >
            {showFamilyFollowUp ? 'ደብቅ' : 'አሳይ'}
          </button>
        </div>

        {showFamilyFollowUp && (
          <div className="divide-y divide-neutral-100 max-h-72 overflow-y-auto">
            {familyFollowUpGroups.length === 0 ? (
              <div className="py-8 text-center text-xs font-bold text-emerald-800">
                ሁሉም ቤተሰቦች በዚህ ክፍል ውስጥ ክፍያቸውን አጠናቀዋል።
              </div>
            ) : (
              familyFollowUpGroups.map((group) => (
                <div
                  key={group.family.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-neutral-50"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[11px] font-extrabold px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-800">
                        {group.family.id}
                      </span>
                      <span className="font-extrabold text-xs text-neutral-950">
                        {group.family.familyName}
                      </span>
                      <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px] font-extrabold">
                        {group.rows.length} ያልከፈሉ ({group.totalDue.toLocaleString()} ብር)
                      </span>
                    </div>
                    <p className="text-[11px] text-neutral-600">
                      ተወካይ፡ <strong className="text-neutral-900">{group.family.headName}</strong>
                      {group.family.phone ? ` · ${group.family.phone}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {onDispatchTelegram ? (
                      <button
                        type="button"
                        onClick={() =>
                          onDispatchTelegram({
                            name: `${group.family.headName} (${group.family.id})`,
                            role: 'የቤተሰብ ተወካይ',
                            phone: group.family.phone || '',
                            telegram: group.family.telegram || '',
                            messageText: group.messageText,
                            directUrl: group.directUrl,
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-[#83257B] hover:bg-[#155544] text-white text-[11px] font-extrabold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Send className="w-3 h-3" />
                        <span>ለተወካይ ሪፖርት ላክ</span>
                      </button>
                    ) : (
                      <a
                        href={group.directUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3 py-1.5 rounded-lg bg-[#83257B] hover:bg-[#155544] text-white text-[11px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <span>በTelegram ላክ</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Dispatch Logs History */}
      <div className="bg-white rounded-2xl border border-neutral-200 shadow-sm overflow-hidden">
        <div className="px-4 py-3 bg-neutral-50 border-b border-neutral-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#517DA2]" />
            <h3 className="text-xs font-extrabold text-neutral-900">
              የተላኩ የክፍያ ማሳሰቢያዎች ታሪክ (Reminder Dispatch Log)
            </h3>
          </div>
          <button
            type="button"
            onClick={loadReminderLogs}
            disabled={isLoadingLogs}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-neutral-300 hover:bg-neutral-100 text-[11px] font-bold text-neutral-800 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${isLoadingLogs ? 'animate-spin' : ''}`} />
            <span>አድስ</span>
          </button>
        </div>

        <div className="divide-y divide-neutral-100 max-h-64 overflow-y-auto">
          {reminderLogs.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-500">
              እስካሁን በቴሌግራም ቦት የተላከ የክፍያ ማሳሰቢያ መዝገብ የለም።
            </div>
          ) : (
            reminderLogs.map((log) => (
              <div
                key={log.id}
                className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-neutral-50"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-extrabold text-neutral-900">{log.memberName}</span>
                    <span className="font-mono text-[10px] text-neutral-500">({log.memberId})</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        log.status === 'sent'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      {log.status === 'sent' ? 'ተልኳል (Sent)' : 'አልተሳካም (Failed)'}
                    </span>
                  </div>
                  <p className="text-[11px] text-neutral-600 truncate">{log.subject}</p>
                </div>
                <div className="text-right shrink-0 text-[10px] text-neutral-500 font-mono">
                  <span className="block">
                    {log.sentAt ? new Date(log.sentAt).toLocaleString('am-ET') : ''}
                  </span>
                  {log.details?.triggeredBy && (
                    <span className="text-neutral-400">ላኪ፡ {log.details.triggeredBy}</span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
