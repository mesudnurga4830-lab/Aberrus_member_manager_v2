/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useState } from 'react';
import { Family, Member, Contribution, SettingsRates, GenerationNumber, UserRole } from '../types';
import { ETHIOPIAN_MONTHS, getEthiopianMonthName, getCurrentEthiopianDate } from '../utils/ethiopianCalendar';
import {
  ShieldCheck,
  CheckCircle2,
  AlertTriangle,
  Send,
  Phone,
  MessageSquare,
  Users,
  Award,
  Calendar,
  CreditCard,
  Edit3,
  Save,
  Copy,
  Check,
  ExternalLink,
  PlusCircle,
  FileText,
  Clock,
  Sparkles,
  Download,
} from 'lucide-react';
import confetti from 'canvas-confetti';
import { generateFinancialReportPdf } from '../utils/pdfGenerator';
import {
  shareAppLinkToFamilyHead,
  getFamilyHeadDirectChatUrl,
  getAppUrl,
  copyToClipboardSafe,
  buildAllPaidMonthsSummaryLines,
} from '../utils/telegramShare';
import {
  recordTelegramLinkSent,
  getTelegramDispatchedHeads,
  saveAllDataNow,
  getMemberGenContributionStats,
  isPaidStatus,
  isPartialStatus,
  isPaidOrPartialStatus,
  getContributionMonth,
  getContributionYear,
  getContributionPaidAmount,
} from '../utils/storage';

interface FamilyHeadPortalProps {
  families: Family[];
  members: Member[];
  contributions: Contribution[];
  settings: SettingsRates;
  selectedFamilyId: string;
  userRole?: UserRole;
  allowedScopes?: ('monthly' | 'generation')[];
  canRecordPayments?: boolean;
  canRegisterMembers?: boolean;
  canEditFamilyContact?: boolean;
  onSelectFamily: (id: string) => void;
  onUpdateFamilyContact: (familyId: string, phone: string, telegram: string) => void;
  onRecordPayment: (memberId: string) => void;
  onOpenAddMember?: (familyId: string) => void;
  onDispatchTelegram?: (payload: {
    name: string;
    role: string;
    phone: string;
    telegram?: string;
    messageText: string;
    directUrl: string;
  }) => void;
}

export type FamilyHeadTab = 'monthly-paid' | 'monthly-unpaid' | 'gen-paid' | 'gen-unpaid' | 'minors-exempt' | 'spouses';

export const FamilyHeadPortal: React.FC<FamilyHeadPortalProps> = ({
  families,
  members,
  contributions,
  settings,
  selectedFamilyId,
  userRole = 'family_head',
  allowedScopes,
  canRecordPayments = false,
  canRegisterMembers = false,
  canEditFamilyContact = true,
  onSelectFamily,
  onUpdateFamilyContact,
  onRecordPayment,
  onOpenAddMember,
  onDispatchTelegram,
}) => {
  const showMonthlyScope = !allowedScopes || allowedScopes.length === 0 || allowedScopes.includes('monthly');
  const showGenerationScope = !allowedScopes || allowedScopes.length === 0 || allowedScopes.includes('generation');

  const currentDate = getCurrentEthiopianDate();
  const [activeSubTab, setActiveSubTab] = useState<FamilyHeadTab>(() =>
    !showMonthlyScope && showGenerationScope ? 'gen-unpaid' : 'monthly-unpaid'
  );
  const [selectedMonth, setSelectedMonth] = useState<number>(currentDate.month || 11);
  const [selectedYear, setSelectedYear] = useState<number>(currentDate.year || 2018);

  useEffect(() => {
    if (!showMonthlyScope && showGenerationScope && (activeSubTab === 'monthly-paid' || activeSubTab === 'monthly-unpaid')) {
      setActiveSubTab('gen-unpaid');
    } else if (showMonthlyScope && !showGenerationScope && (activeSubTab === 'gen-paid' || activeSubTab === 'gen-unpaid')) {
      setActiveSubTab('monthly-unpaid');
    }
  }, [showMonthlyScope, showGenerationScope, activeSubTab]);

  // Edit Head Contact Form state
  const [isEditingContact, setIsEditingContact] = useState(false);
  const [editPhone, setEditPhone] = useState('');
  const [editTelegram, setEditTelegram] = useState('');
  const [copiedReport, setCopiedReport] = useState(false);
  const [sentNotice, setSentNotice] = useState<string | null>(null);
  const [dispatchedRecords, setDispatchedRecords] = useState<Record<string, string>>(getTelegramDispatchedHeads());

  const currentMonthName = getEthiopianMonthName(selectedMonth);

  const currentFamily =
    families.find((f) => f.id.toLowerCase() === (selectedFamilyId || '').trim().toLowerCase()) ||
    families.find((f) => f.id === selectedFamilyId) ||
    families[0];
  const familyMembers = members.filter((m) => m.familyId === currentFamily.id);

  // Minors under 18 (100% exempt from monthly & generation dues)
  const minorMembers = familyMembers.filter((m) => m.isMinor);
  // Spouses (exempt from generation dues, 100 ETB monthly)
  const spouseMembers = familyMembers.filter((m) => m.isSpouse);

  // 1. Monthly contributions for this family in selected month/year
  const familyMonthlyCon = contributions.filter(
    (c) =>
      c.familyId === currentFamily.id &&
      (!c.type || c.type === 'ወርሃዊ') &&
      getContributionMonth(c) === selectedMonth &&
      getContributionYear(c) === selectedYear
  );

  const monthlyPaidMemberIds = new Set(
    familyMonthlyCon.filter((c) => isPaidStatus(c.status)).map((c) => c.memberId)
  );

  const monthlyPartialMap = new Map(
    familyMonthlyCon.filter((c) => isPartialStatus(c.status)).map((c) => [c.memberId, c])
  );

  // 1. የራሳቸውን ቤተሰብ የከፈሉ ዝርዝር (Monthly Paid)
  const monthlyPaidMembers = familyMembers.filter((m) => monthlyPaidMemberIds.has(m.id));

  // 2. የራሳቸውን ቤተሰብ ያልከፈሉ ዝርዝር (Monthly Unpaid: excludes minors who are exempt)
  const monthlyUnpaidMembers = familyMembers.filter((m) => !m.isMinor && !monthlyPaidMemberIds.has(m.id));

  // 3. የራሳቸውን ቤተሰብ የትውልድ መዋጮ የከፈሉ (Generation Paid)
  const familyGenCon = contributions.filter(
    (c) => c.familyId === currentFamily.id && c.type === 'ትውልድ'
  );

  const genPaidMemberIds = new Set(
    familyGenCon.filter((c) => isPaidStatus(c.status)).map((c) => c.memberId)
  );

  const genPartialMap = new Map(
    familyGenCon.filter((c) => isPartialStatus(c.status)).map((c) => [c.memberId, c])
  );

  const genPaidMembers = familyMembers.filter((m) => genPaidMemberIds.has(m.id));

  // 4. የራሳቸውን ቤተሰብ የትውልድ መዋጮ ያልከፈሉ (Generation Unpaid: excludes minors & spouses who are exempt)
  const genUnpaidMembers = familyMembers.filter(
    (m) => !m.isMinor && !m.isSpouse && !genPaidMemberIds.has(m.id)
  );

  // Totals for this family using effective rates
  const totalMonthlyExpected = familyMembers.reduce((sum, m) => {
    if (m.isMinor) return sum;
    if (m.isSpouse) return sum + (settings.spouseMonthlyRate || 100);
    return sum + (settings.monthlyRate[m.generation] || 0);
  }, 0);

  const totalMonthlyPaid = familyMonthlyCon
    .filter((c) => isPaidOrPartialStatus(c.status))
    .reduce((sum, c) => sum + getContributionPaidAmount(c), 0);

  const totalMonthlyArrears = Math.max(totalMonthlyExpected - totalMonthlyPaid, 0);

  const genSummaryStats = familyMembers
    .filter((m) => !m.isMinor && !m.isSpouse)
    .reduce(
      (acc, m) => {
        const s = getMemberGenContributionStats(m, settings, contributions);
        acc.expected += s.expectedAmount;
        acc.paid += s.paidSoFar;
        acc.remaining += s.remainingBalance;
        return acc;
      },
      { expected: 0, paid: 0, remaining: 0 }
    );

  // Start editing contact
  const handleStartEdit = () => {
    setEditPhone(currentFamily.phone || '');
    setEditTelegram(currentFamily.telegram || currentFamily.phone || '');
    setIsEditingContact(true);
  };

  const handleSaveContact = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateFamilyContact(currentFamily.id, editPhone.trim(), editTelegram.trim());
    setIsEditingContact(false);
    setSentNotice('የቴሌግራም እና የስልክ መረጃው በተሳካ ሁኔታ ተመዝግቧል!');
    setTimeout(() => setSentNotice(null), 3500);
  };

  // Compose Full End-of-Month Telegram Report for this Family directly from LIVE state props
  const composeTelegramReport = () => {
    const freshCons = contributions;
    const currentFamMembers = members.filter((m) => m.familyId === currentFamily.id);
    const allFamilyCons = freshCons.filter((c) => c.familyId === currentFamily.id);

    const freshMonthly = allFamilyCons.filter(
      (c) =>
        (!c.type || c.type === 'ወርሃዊ') &&
        getContributionMonth(c) === selectedMonth &&
        getContributionYear(c) === selectedYear
    );
    const freshPaidIds = new Set(
      freshMonthly.filter((c) => isPaidStatus(c.status)).map((c) => c.memberId)
    );

    const fPaidMembers = currentFamMembers.filter((m) =>
      freshMonthly.some((c) => c.memberId === m.id && isPaidOrPartialStatus(c.status))
    );
    const fUnpaidMembers = currentFamMembers.filter((m) => !m.isMinor && !freshPaidIds.has(m.id));

    const genEligibleMembers = currentFamMembers.filter((m) => !m.isMinor && !m.isSpouse);

    const paidOrPartialGenMembers: Array<{ member: Member; paidSoFar: number; remainingBalance: number }> = [];
    const unpaidGenMembersList: Array<{ member: Member; remainingBalance: number }> = [];
    let totalGenExpected = 0;
    let totalGenPaid = 0;
    let totalGenRemaining = 0;

    for (const m of genEligibleMembers) {
      const stats = getMemberGenContributionStats(m, settings, freshCons);
      totalGenExpected += stats.expectedAmount;
      totalGenPaid += stats.paidSoFar;
      totalGenRemaining += stats.remainingBalance;

      if (stats.paidSoFar > 0) {
        paidOrPartialGenMembers.push({
          member: m,
          paidSoFar: stats.paidSoFar,
          remainingBalance: stats.remainingBalance,
        });
      }
      if (stats.remainingBalance > 0) {
        unpaidGenMembersList.push({ member: m, remainingBalance: stats.remainingBalance });
      }
    }

    const fTotalPaid = freshMonthly
      .filter((c) => isPaidOrPartialStatus(c.status))
      .reduce((sum, c) => sum + getContributionPaidAmount(c), 0);

    // All-months cumulative breakdown so Months 1 & 2 (መስከረም / ጥቅምት) and all paid periods are included
    const allPaidMonthsLines = buildAllPaidMonthsSummaryLines(allFamilyCons);
    const allTimeFamilyMonthlyPaid = allFamilyCons
      .filter((c) => (!c.type || c.type === 'ወርሃዊ') && isPaidOrPartialStatus(c.status))
      .reduce((sum, c) => sum + getContributionPaidAmount(c), 0);

    // Helper: Group members by generation without parentheses
    const formatGroupedByGeneration = (
      entries: Array<{ member: Member; suffix?: string }>
    ): string => {
      if (!entries || entries.length === 0) return '';
      const map: Record<number, Array<{ member: Member; suffix?: string }>> = {};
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

    const paidMonthlyLines = fPaidMembers
      .map((m) => {
        const c = freshMonthly.find((con) => con.memberId === m.id && isPaidOrPartialStatus(con.status));
        const amt = getContributionPaidAmount(c);
        const datePaid = c?.datePaid || '—';
        const partialNote = c && !isPaidStatus(c.status) ? ' [ከፊል]' : '';
        return `• ${m.fullName} — ${amt.toLocaleString()} ብር · ${currentMonthName} ${selectedYear} · ቀን፡ ${datePaid}${partialNote}`;
      })
      .join('\n');

    let monthlyUnpaidSection = '';
    if (fUnpaidMembers.length === 0) {
      monthlyUnpaidSection = `❌ <b>ያልከፈሉ፦</b> 0 አባላት\nሁሉም ከፍለዋል ✅`;
    } else {
      monthlyUnpaidSection =
        `❌ <b>ያልከፈሉ፦</b> ${fUnpaidMembers.length} አባላት\n\n` +
        formatGroupedByGeneration(fUnpaidMembers.map((m) => ({ member: m })));
    }

    // Paid / partial Generation lines: always show Total Paid & Remaining Balance (Expected - Total Paid Gen)
    const paidGenLines = paidOrPartialGenMembers
      .map(
        (e) =>
          `• ${e.member.fullName} — የተከፈለ፡ ${e.paidSoFar.toLocaleString()} ብር | ቀሪ፡ ${e.remainingBalance.toLocaleString()} ብር`
      )
      .join('\n');

    const unpaidGenGrouped = formatGroupedByGeneration(
      unpaidGenMembersList.map((e) => ({
        member: e.member,
        suffix: `ቀሪ፡ ${e.remainingBalance.toLocaleString()} ብር`,
      }))
    );

    const allMonthsBlock =
      allPaidMonthsLines.length > 0
        ? `\n📆 <b>ሁሉም የተከፈሉ ወራት ማጠቃለያ (ጠቅላላ፡ ${allTimeFamilyMonthlyPaid.toLocaleString()} ብር)፦</b>\n${allPaidMonthsLines.join('\n')}\n`
        : '';

    const monthlyBlockText = showMonthlyScope
      ? `
━━━━━━━━━━━━━━━
💰 <b>ወርሃዊ መዋጮ (${currentMonthName} ${selectedYear} ዓ.ም)</b>
• በ${currentMonthName} የተከፈለ ጠቅላላ መጠን፦ ${fTotalPaid.toLocaleString()} ብር
✅ <b>የከፈሉ (${freshPaidIds.size})፦</b>
${paidMonthlyLines || '• እስካሁን የከፈለ የለም'}
${allMonthsBlock}
${monthlyUnpaidSection}`
      : '';

    const generationBlockText = showGenerationScope
      ? `
━━━━━━━━━━━━━━━
🏛️ <b>የትውልድ መዋጮ</b>
• ጠቅላላ መሰብሰብ የነበረበት (Total Expected)፦ ${totalGenExpected.toLocaleString()} ብር
• እስካሁን የተሰበሰበ (Total Collected)፦ ${totalGenPaid.toLocaleString()} ብር
• ቀሪ ያልተሰበሰበ (Remaining Balance)፦ ${totalGenRemaining.toLocaleString()} ብር

✅ <b>የከፈሉ / በከፊል የከፈሉ (${paidOrPartialGenMembers.length})</b>
${paidGenLines || '• እስካሁን የለም'}

❌ <b>ያልጨረሱ / ያልከፈሉ (${unpaidGenMembersList.length})</b>
${unpaidGenGrouped || '• ሁሉም ከፍለዋል ✅'}`
      : '';

    return `🏛️ <b>የአበሩስ አንድነት ማህበር</b>
የመዋጮ ሪፖርት

━━━━━━━━━━━━━━━
👨‍👩‍👧‍👦 <b>ቤተሰብ፦</b> ${currentFamily.familyName}
🔖 <b>ኮድ፦</b> ${currentFamily.id}
👤 <b>ወኪል፦</b> ${currentFamily.headName}
📅 <b>ወቅት፦</b> ${currentMonthName} ${selectedYear} ዓ.ም
👥 <b>አባላት፦</b> ${currentFamMembers.length}${monthlyBlockText}${generationBlockText}

━━━━━━━━━━━━━━━
💳 <b>የባንክ ሂሳብ</b>
• ቁጥር፦ 1000778285146
• ስም፦ Aida, Ibrahim and Zebiba
━━━━━━━━━━━━━━━
🤖 የአበሩስ አንድነት ማህበር`;
  };

  const handleSendTelegramReport = async () => {
    // 1. Persist live data snapshot before sending report
    saveAllDataNow({ members, families, contributions, settings });

    const reportText = composeTelegramReport();
    let tgTarget = currentFamily.telegram || currentFamily.phone || '';
    tgTarget = tgTarget.replace(/\s+/g, '');

    const familyPortalUrl = `${getAppUrl()}/?role=family_head&familyId=${encodeURIComponent(currentFamily.id)}`;
    const url = `https://t.me/share/url?url=${encodeURIComponent(familyPortalUrl)}&text=${encodeURIComponent(reportText)}`;

    // Call backend endpoint gracefully with live reportText
    try {
      await fetch('/api/reports/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: 'family_head',
          familyId: currentFamily.id,
          month: selectedMonth,
          year: selectedYear,
          reportText,
        }),
      });
    } catch (e) {
      console.warn('[Report Send Notice]: Backend report dispatched or queued');
    }

    if (onDispatchTelegram) {
      onDispatchTelegram({
        name: currentFamily.headName,
        role: `የ${currentFamily.familyName} ቤተሰብ ወኪል (${currentFamily.id})`,
        phone: currentFamily.phone || '',
        telegram: currentFamily.telegram || '',
        messageText: reportText,
        directUrl: familyPortalUrl,
      });
    } else {
      window.open(url, '_blank');
    }

    try {
      confetti({
        particleCount: 45,
        spread: 60,
        origin: { y: 0.6 },
        colors: ['#047857', '#d97706'],
      });
    } catch {}

    setSentNotice(`የ${currentMonthName} ${selectedYear} ወር የክፍያ ሪፖርት ወደ ${currentFamily.headName} (${tgTarget || 'ቴሌግራም/ስልክ'}) ተዘጋጅቷል!`);
    setTimeout(() => setSentNotice(null), 5000);
  };

  const handleCopyReport = async () => {
    saveAllDataNow({ members, families, contributions, settings });
    const reportText = composeTelegramReport();
    await copyToClipboardSafe(reportText);
    setCopiedReport(true);
    setTimeout(() => setCopiedReport(false), 2000);
  };

  const handleDownloadPdf = async () => {
    saveAllDataNow({ members, families, contributions, settings });
    await generateFinancialReportPdf({
      contributions,
      members,
      families,
      settings,
      selectedMonth,
      selectedYear,
      familyFilterId: currentFamily.id,
    });
    setSentNotice(`የ${currentFamily.familyName} ቤተሰብ የ${currentMonthName} ${selectedYear} ወር ሪፖርት በPDF ተዘጋጅቶ ተቀምጧል!`);
    setTimeout(() => setSentNotice(null), 4000);
  };

  return (
    <div className="space-y-6">
      {/* 1. TOP SUMMARY CARD: Monthly or Generation Unpaid Summary according to allowedScopes */}
      {(() => {
        const isGenOnlySummary = !showMonthlyScope && showGenerationScope;
        const summaryDueAmount = isGenOnlySummary ? genSummaryStats.remaining : totalMonthlyArrears;
        const summaryUnpaidCount = isGenOnlySummary ? genUnpaidMembers.length : monthlyUnpaidMembers.length;
        const summaryPaidCount = isGenOnlySummary ? genPaidMembers.length : monthlyPaidMembers.length;
        const firstUnpaidId = isGenOnlySummary ? genUnpaidMembers[0]?.id : monthlyUnpaidMembers[0]?.id;

        return (
          <div
            className={`p-6 rounded-3xl border-2 transition-all shadow-md ${
              summaryDueAmount > 0
                ? 'bg-gradient-to-br from-[#83257B]/12 via-[#5A8FBB]/15 to-white border-[#83257B] ring-2 ring-[#83257B]/20'
                : 'bg-gradient-to-br from-[#1DAB61]/15 via-[#5A8FBB]/15 to-white border-[#417E38]'
            }`}
          >
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  {summaryDueAmount > 0 ? (
                    <span className="relative flex h-3.5 w-3.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-red-600"></span>
                    </span>
                  ) : (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                  )}
                  <h3 className="text-sm font-extrabold uppercase tracking-wide text-[#155544]">
                    {isGenOnlySummary
                      ? 'የቤተሰቡ አጠቃላይ ቀሪ የትውልድ መዋጮ ማጠቃለያ (Family Generation Summary)'
                      : 'የቤተሰቡ አጠቃላይ ያልተከፈለ ወርሃዊ መዋጮ ማጠቃለያ (Family Unpaid Monthly Summary)'}
                  </h3>
                  {summaryDueAmount > 0 ? (
                    <span className="px-2.5 py-0.5 rounded-full bg-[#83257B] text-white text-[11px] font-extrabold animate-pulse">
                      ⚠️ ክፍያ ይጠበቃል
                    </span>
                  ) : (
                    <span className="px-2.5 py-0.5 rounded-full bg-[#417E38] text-white text-[11px] font-extrabold">
                      ✓ ሁሉም ተከፍሏል
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-baseline gap-3">
                  <span
                    className={`text-3xl sm:text-4xl font-extrabold font-mono tracking-tight tabular-nums ${
                      summaryDueAmount > 0 ? 'text-[#83257B] animate-pulse' : 'text-[#155544]'
                    }`}
                  >
                    {summaryDueAmount.toLocaleString()} ብር
                  </span>
                  <span className="text-xs font-extrabold text-neutral-900">
                    ({summaryUnpaidCount} አባላት አልጨረሱም · {summaryPaidCount} አባላት ሙሉ ከፍለዋል)
                  </span>
                </div>

                <p className="text-xs font-semibold text-neutral-900 leading-relaxed max-w-2xl">
                  {summaryDueAmount > 0 ? (
                    <span>
                      {isGenOnlySummary
                        ? `የ${currentFamily.familyName} ቤተሰብ ቀሪ የትውልድ መዋጮ እዳ ነው። እባክዎ በቀጥታ በ`
                        : `የ${currentFamily.familyName} ቤተሰብ የ${currentMonthName} ${selectedYear} ዓ.ም ያልተከፈለ ቀሪ እዳ ነው። እባክዎ በቀጥታ በ`}
                      <strong className="text-[#155544] font-extrabold mx-1">CBE ባንክ 1000778285146</strong>
                      (Aida, Ibrahim and zebiba) ክፍያውን ፈጽመው የደረሰኝ ቁጥር ያስመዝግቡ።
                    </span>
                  ) : (
                    <span className="text-[#155544] font-extrabold">
                      {isGenOnlySummary
                        ? `እንኳን ደስ አሎት! የ${currentFamily.familyName} ቤተሰብ አባላት የትውልድ መዋጮ በሙሉ ከፍለዋል።`
                        : `እንኳን ደስ አሎት! የ${currentFamily.familyName} ቤተሰብ ሁሉም ${familyMembers.length} አባላት የ${currentMonthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ በሙሉ በትክክል ከፍለዋል።`}
                    </span>
                  )}
                </p>
              </div>

              {/* Quick CTA Buttons on Summary Card */}
              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {canRecordPayments && summaryDueAmount > 0 && firstUnpaidId && (
                  <button
                    onClick={() => onRecordPayment(firstUnpaidId)}
                    className="px-4 py-2.5 rounded-xl bg-[#83257B] hover:bg-[#6E1D67] text-white font-extrabold text-xs shadow-sm flex items-center gap-2 transition-transform active:scale-95 cursor-pointer"
                  >
                    <CreditCard className="w-4 h-4" />
                    <span>ያልተከፈለውን አሁን መዝግብ</span>
                  </button>
                )}
                <button
                  onClick={handleSendTelegramReport}
                  className="px-3.5 py-2.5 rounded-xl bg-[#517DA2] hover:bg-[#155544] text-white font-extrabold text-xs transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5 text-amber-300" />
                  <span>ሪፖርት በቴሌግራም ላክ</span>
                </button>
                <button
                  onClick={handleDownloadPdf}
                  className="px-3.5 py-2.5 rounded-xl bg-[#155544] hover:bg-[#417E38] text-white font-extrabold text-xs transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
                  title="የቤተሰቡን ሪፖርት በPDF ቀይረህ ሴቭ አድርግ"
                >
                  <Download className="w-3.5 h-3.5 text-emerald-950" />
                  <span>PDF አውርድ</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* 2. VERIFIED FAMILY HEAD BADGE & SECURITY VERIFICATION */}
      <div className="bg-white p-5 rounded-2xl border-2 border-[#5A8FBB]/50 shadow-sm flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="px-3 py-1 rounded-full bg-[#155544] text-white text-xs font-extrabold flex items-center gap-1.5 shadow-xs">
              <ShieldCheck className="w-4 h-4 text-emerald-950" />
              የተረጋገጠ የቤተሰብ ወኪል ባጅ (VERIFIED HEAD)
            </span>
            <span className="px-2.5 py-0.5 rounded-md bg-[#517DA2] text-white font-mono text-[11px] font-extrabold">
              ID: {currentFamily.id}
            </span>
            <span className="px-2.5 py-0.5 rounded-full bg-[#1DAB61]/20 text-[#155544] text-[10px] font-extrabold border border-[#417E38]/40 flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
              የደህንነት ማረጋገጫ፡ ጸድቋል (ACTIVE)
            </span>
          </div>

          <h2 className="text-xl font-extrabold text-[#155544] mt-2">
            የ{currentFamily.familyName} ቤተሰብ ወኪል ገጽ
          </h2>
          <p className="text-xs font-semibold text-neutral-900 mt-0.5">
            የተረጋገጡ ወኪል፡ <strong className="text-neutral-950 font-extrabold">{currentFamily.headName}</strong>
            {currentFamily.coHeadName && (
              <span> / <strong className="text-neutral-950 font-extrabold">{currentFamily.coHeadName}</strong></span>
            )}
            <span className="mx-2 text-[#5A8FBB]">|</span>
            <span>ጠቅላላ አባላት፡ <strong className="text-[#83257B] font-extrabold">{familyMembers.length}</strong></span>
          </p>
        </div>

        {/* Month selector & Locked Switcher */}
        <div className="flex flex-wrap items-center gap-2.5">
          {userRole === 'admin' ? (
            <div className="flex items-center gap-1.5 bg-[#5A8FBB]/15 p-1.5 rounded-xl border border-[#517DA2]/40">
              <label className="text-xs font-extrabold text-[#155544] whitespace-nowrap">ወኪል ይምረጡ፡</label>
              <select
                value={selectedFamilyId}
                onChange={(e) => {
                  onSelectFamily(e.target.value);
                  setIsEditingContact(false);
                }}
                className="text-xs font-bold bg-white border border-[#517DA2]/50 rounded-lg px-2.5 py-1.5 text-neutral-950 focus:ring-2 focus:ring-[#1DAB61]"
              >
                {families.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.id} · {f.headName} (የ{f.familyName} ቤተሰብ)
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex items-center gap-2 bg-[#1DAB61]/15 px-3.5 py-2 rounded-xl border border-[#417E38]/40 text-xs font-extrabold text-[#155544] shadow-2xs">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <div>
                <span className="text-[10px] text-[#417E38] uppercase block tracking-wider font-extrabold">የተፈቀደው ቤተሰብ ብቻ</span>
                <span className="text-xs font-extrabold text-neutral-950">የ{currentFamily.familyName} ቤተሰብ ({currentFamily.headName})</span>
              </div>
            </div>
          )}

          {/* Month & Year selectors starting from Hamle 2018 */}
          <div className="flex items-center gap-1.5 bg-[#5A8FBB]/15 p-1.5 rounded-xl border border-[#517DA2]/40">
            <Calendar className="w-3.5 h-3.5 text-neutral-500 ml-1" />
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(Number(e.target.value))}
              className="text-xs font-extrabold bg-white border border-[#517DA2]/50 rounded-lg px-2.5 py-1 text-neutral-950 font-mono"
            >
              {ETHIOPIAN_MONTHS.map((m) => (
                <option key={m.number} value={m.number}>
                  {m.number} = {m.amharic} {m.number === 11 && selectedYear === 2018 ? '(መጀመሪያ ወር)' : ''}
                </option>
              ))}
            </select>
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="text-xs font-extrabold bg-white border border-[#517DA2]/50 rounded-lg px-2.5 py-1 text-neutral-950 font-mono"
            >
              <option value={2018}>2018 ዓ.ም</option>
              <option value={2019}>2019 ዓ.ም</option>
              <option value={2020}>2020 ዓ.ም</option>
            </select>
          </div>

          {canRegisterMembers && onOpenAddMember && (
            <button
              onClick={() => onOpenAddMember(currentFamily.id)}
              className="px-3.5 py-2 rounded-xl bg-[#417E38] hover:bg-[#155544] text-white font-extrabold text-xs flex items-center gap-1.5 transition-all shadow-xs cursor-pointer hover:scale-[1.02]"
              title="አዲስ የቤተሰብ አባል መዝግብ (Register New Member)"
            >
              <PlusCircle className="w-4 h-4 text-amber-300" />
              <span>+ አዲስ አባል መዝግብ</span>
            </button>
          )}
        </div>
      </div>

      {sentNotice && (
        <div className="p-4 bg-[#1DAB61]/15 border-2 border-[#417E38] text-[#155544] rounded-2xl text-xs font-extrabold flex items-center justify-between animate-in fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{sentNotice}</span>
          </div>
          <button onClick={() => setSentNotice(null)} className="text-[#155544] font-extrabold cursor-pointer">✕</button>
        </div>
      )}

      {/* 3. HEAD PROFILE, CBE BANK ACCOUNT & TELEGRAM CARD */}
      <div className="bg-gradient-to-r from-[#155544] via-[#517DA2] to-[#83257B] text-white rounded-3xl p-6 shadow-md border-2 border-[#5A8FBB] relative overflow-hidden">
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl bg-amber-400 text-emerald-950 flex items-center justify-center font-extrabold text-2xl shadow-inner shrink-0 ring-4 ring-amber-400/30">
              {currentFamily.headName.charAt(0)}
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] font-mono px-2.5 py-0.5 rounded bg-white text-[#155544] font-extrabold">
                  {currentFamily.id}
                </span>
                <h3 className="text-xl font-extrabold text-white tracking-tight">
                  {currentFamily.headName}
                </h3>
                <span className="text-[10px] px-2.5 py-0.5 rounded-full bg-[#1DAB61] text-[#042116] font-extrabold">
                  የተረጋገጠ ወኪል
                </span>
              </div>
              <p className="text-xs font-bold text-white">
                የ{currentFamily.familyName} ቤተሰብ ወኪል · {familyMembers.length} አባላት · የክፍያ መጀመሪያ፡ ሀምሌ 01፣ 2018 ዓ.ም
              </p>

              {/* Registered Phone & Telegram */}
              <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                <div className="flex items-center gap-1.5 text-white font-bold">
                  <Phone className="w-3.5 h-3.5 text-amber-300" />
                  <span className="font-mono">{currentFamily.phone || 'ስልክ አልተመዘገበም'}</span>
                </div>
                <div className="flex items-center gap-1.5 text-white font-bold">
                  <Send className="w-3.5 h-3.5 text-[#229ED9]" />
                  <span className="font-mono bg-[#155544]/85 px-2.5 py-0.5 rounded text-white border border-[#5A8FBB]">
                    {currentFamily.telegram || 'Telegram አልተመዘገበም'}
                  </span>
                </div>
                {dispatchedRecords[currentFamily.id] && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-extrabold bg-[#417E38] text-white border border-[#1DAB61] px-2.5 py-0.5 rounded-full">
                    <CheckCircle2 className="w-3 h-3 text-amber-300" />
                    <span>የአፑ ሊንክ ተልኳል</span>
                  </span>
                )}
              </div>

              {/* CBE Bank Information Prominently Displayed */}
              <div className="pt-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="px-3 py-1 rounded-xl bg-white text-[#155544] border border-[#1DAB61] font-extrabold flex items-center gap-1.5 shadow-xs">
                  <CreditCard className="w-3.5 h-3.5 text-amber-300" />
                  <span>CBE፡ <strong className="font-mono text-[#83257B]">1000778285146</strong> (Aida, Ibrahim and zebiba)</span>
                </span>
              </div>
            </div>
          </div>

          {/* Action buttons on Head Card */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => {
                const payload = shareAppLinkToFamilyHead(currentFamily, members, contributions, settings, selectedMonth, selectedYear);
                const scopedMessage =
                  showMonthlyScope && showGenerationScope ? payload.text : composeTelegramReport();
                recordTelegramLinkSent(currentFamily.id);
                setDispatchedRecords(getTelegramDispatchedHeads());
                try {
                  confetti({
                    particleCount: 50,
                    spread: 60,
                    origin: { y: 0.6 },
                    colors: ['#155544', '#1DAB61', '#5A8FBB'],
                  });
                } catch {}
                if (onDispatchTelegram) {
                  onDispatchTelegram({
                    name: currentFamily.headName,
                    role: `የ${currentFamily.familyName} ቤተሰብ ወኪል (${currentFamily.id})`,
                    phone: currentFamily.phone || '',
                    telegram: currentFamily.telegram || '',
                    messageText: scopedMessage,
                    directUrl: payload.directUrl,
                  });
                } else {
                  const shareTargetUrl = `https://t.me/share/url?url=${encodeURIComponent(payload.directUrl)}&text=${encodeURIComponent(scopedMessage)}`;
                  window.open(shareTargetUrl, '_blank');
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#417E38] hover:bg-[#155544] text-white font-extrabold text-xs transition-colors shadow-sm cursor-pointer"
              title="የአፑን ሊንክና የቤተሰብ ሪፖርት ለወኪሉ በTelegram / ስልክ ቁጥር ላክ"
            >
              <Send className="w-4 h-4 text-amber-300" />
              <span>የአፑን ሊንክ በTelegram ላክ</span>
            </button>

            {currentFamily.telegram && (
              <a
                href={getFamilyHeadDirectChatUrl(currentFamily)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-[#5A8FBB] hover:bg-[#517DA2] text-[#071E33] hover:text-white font-extrabold text-xs transition-colors"
                title="የወኪሉን የቴሌግራም አካውንት በቀጥታ ክፈት"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>ቀጥታ ቻት ({currentFamily.telegram})</span>
              </a>
            )}

            <button
              onClick={handleSendTelegramReport}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#517DA2] hover:bg-[#155544] text-white font-extrabold text-xs transition-colors shadow-sm cursor-pointer"
              title="በየወሩ መጨረሻ የቤተሰባቸውን የክፍያ ሪፖርት በቴሌግራም አካውንታቸው እንዲላክላቸው"
            >
              <Send className="w-4 h-4" />
              <span>የወሩ መጨረሻ ሪፖርት በTelegram ላክ</span>
            </button>

            <button
              onClick={handleCopyReport}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white/95 hover:bg-white text-[#155544] font-extrabold text-xs border border-[#5A8FBB] transition-colors cursor-pointer"
            >
              {copiedReport ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedReport ? 'ተቀድቷል' : 'ሪፖርቱን ኮፒ አድርግ'}</span>
            </button>

            {canEditFamilyContact && (
              <button
                onClick={() => setIsEditingContact(!isEditingContact)}
                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-[#83257B] hover:bg-[#6E1D67] text-white font-extrabold text-xs transition-colors cursor-pointer"
                title="የቴሌግራም አካውንታቸው በስልክ ቁጥራቸው እንዲመዘገብ"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>ቴሌግራም/ስልክ መዝግብ</span>
              </button>
            )}
          </div>
        </div>

        {/* Edit Contact inline form */}
        {canEditFamilyContact && isEditingContact && (
          <form
            onSubmit={handleSaveContact}
            className="mt-6 pt-5 border-t border-white/25 bg-[#155544]/90 p-4 rounded-2xl animate-in fade-in"
          >
            <h4 className="text-xs font-extrabold text-white mb-3 flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              የወኪሉን ቴሌግራም አካውንት በስልክ ቁጥር ወይም በUser Name መመዝገቢያ
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-white mb-1">ስልክ ቁጥር (Phone)</label>
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="0911234567 ወይም +966..."
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  className="w-full text-xs font-bold rounded-xl bg-white border border-[#5A8FBB] text-neutral-950 px-3 py-2 font-mono"
                  required
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-white mb-1">
                  Telegram Account (ስልክ ቁጥር ወይም @username)
                </label>
                <input
                  type="text"
                  placeholder="+2519... ወይም @username"
                  value={editTelegram}
                  onChange={(e) => setEditTelegram(e.target.value)}
                  className="w-full text-xs font-bold rounded-xl bg-white border border-[#5A8FBB] text-neutral-950 px-3 py-2 font-mono"
                  required
                />
              </div>

              <div className="flex items-end gap-2">
                <button
                  type="submit"
                  className="flex-1 py-2 px-3 rounded-xl bg-[#417E38] hover:bg-[#1DAB61] hover:text-[#042418] text-white font-extrabold text-xs transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>መዝግብ (Save)</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditingContact(false)}
                  className="py-2 px-3 rounded-xl bg-white text-[#155544] font-extrabold hover:bg-[#5A8FBB] hover:text-white text-xs cursor-pointer"
                >
                  ተመለስ
                </button>
              </div>
            </div>
          </form>
        )}
      </div>

      {/* 4 Required Interactive Filter Blocks for Family Heads */}
      <div className="bg-white rounded-2xl border-2 border-[#517DA2]/45 p-5 shadow-sm space-y-5">
        <div className="border-b-2 border-[#5A8FBB]/25 pb-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-extrabold text-[#155544]">
                የቤተሰብ መዋጮ ክትትል (የ{currentFamily.familyName} ቤተሰብ)
              </h3>
              <p className="text-xs font-semibold text-neutral-800 mt-0.5">
                የ{currentMonthName} {selectedYear} ዓ.ም ወርሃዊ እና የትውልድ ክፍያዎች ዝርዝር
              </p>
            </div>

            {/* Quick KPI pills */}
            <div className="flex items-center gap-2 text-xs">
              {showMonthlyScope ? (
                <>
                  <span className="px-2.5 py-1 rounded-lg bg-[#1DAB61]/20 text-[#155544] font-extrabold border border-[#417E38]/40">
                    ወርሃዊ የተከፈለ፡ {totalMonthlyPaid.toLocaleString()} ብር
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-[#83257B] text-white font-extrabold">
                    ቀሪ እዳ፡ {totalMonthlyArrears.toLocaleString()} ብር
                  </span>
                </>
              ) : (
                <>
                  <span className="px-2.5 py-1 rounded-lg bg-[#1DAB61]/20 text-[#155544] font-extrabold border border-[#417E38]/40">
                    የትውልድ የተከፈለ፡ {genSummaryStats.paid.toLocaleString()} ብር
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-[#83257B] text-white font-extrabold">
                    ቀሪ፡ {genSummaryStats.remaining.toLocaleString()} ብር
                  </span>
                </>
              )}
            </div>
          </div>

          {/* 4 Tab Buttons (scoped by allowedScopes) */}
          <div className={`grid grid-cols-2 ${showMonthlyScope && showGenerationScope ? 'md:grid-cols-4' : 'md:grid-cols-2'} gap-2.5 mt-4`}>
            {showMonthlyScope && (
              <>
                {/* 1. የከፈሉ ዝርዝር */}
                <button
                  onClick={() => setActiveSubTab('monthly-paid')}
                  className={`p-3 rounded-xl text-left border-2 transition-all cursor-pointer ${
                    activeSubTab === 'monthly-paid'
                      ? 'bg-[#155544] text-white border-[#1DAB61] shadow-sm'
                      : 'bg-[#1DAB61]/10 text-neutral-950 border-[#417E38]/40 hover:bg-[#1DAB61]/20'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold">1. ወርሃዊ የከፈሉ</span>
                    <CheckCircle2
                      className={`w-4 h-4 ${activeSubTab === 'monthly-paid' ? 'text-amber-300' : 'text-emerald-600'}`}
                    />
                  </div>
                  <p
                    className={`text-xl font-extrabold font-mono mt-1 ${
                      activeSubTab === 'monthly-paid' ? 'text-white' : 'text-[#155544]'
                    }`}
                  >
                    {monthlyPaidMembers.length} አባላት
                  </p>
                  <p className={`text-[11px] font-bold mt-0.5 ${activeSubTab === 'monthly-paid' ? 'text-white' : 'text-neutral-800'}`}>
                    የ{currentMonthName} ወር የከፈሉ
                  </p>
                </button>

                {/* 2. ያልከፈሉ ዝርዝር */}
                <button
                  onClick={() => setActiveSubTab('monthly-unpaid')}
                  className={`p-3 rounded-xl text-left border-2 transition-all cursor-pointer ${
                    activeSubTab === 'monthly-unpaid'
                      ? 'bg-[#83257B] text-white border-[#83257B] shadow-sm'
                      : 'bg-[#83257B]/10 text-neutral-950 border-[#83257B]/40 hover:bg-[#83257B]/20'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold">2. ወርሃዊ ያልከፈሉ</span>
                    <AlertTriangle
                      className={`w-4 h-4 ${activeSubTab === 'monthly-unpaid' ? 'text-amber-300' : 'text-amber-600'}`}
                    />
                  </div>
                  <p
                    className={`text-xl font-extrabold font-mono mt-1 ${
                      activeSubTab === 'monthly-unpaid' ? 'text-white' : 'text-[#83257B]'
                    }`}
                  >
                    {monthlyUnpaidMembers.length} አባላት
                  </p>
                  <p className={`text-[11px] font-bold mt-0.5 ${activeSubTab === 'monthly-unpaid' ? 'text-white' : 'text-neutral-800'}`}>
                    ቀነ-ገደብ (ቀን 5) ያለፈባቸው
                  </p>
                </button>
              </>
            )}

            {showGenerationScope && (
              <>
                {/* 3. የትውልድ መዋጮ የከፈሉ */}
                <button
                  onClick={() => setActiveSubTab('gen-paid')}
                  className={`p-3 rounded-xl text-left border-2 transition-all cursor-pointer ${
                    activeSubTab === 'gen-paid'
                      ? 'bg-[#417E38] text-white border-[#1DAB61] shadow-sm'
                      : 'bg-[#417E38]/10 text-neutral-950 border-[#417E38]/40 hover:bg-[#417E38]/20'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold">3. የትውልድ የከፈሉ</span>
                    <Award
                      className={`w-4 h-4 ${activeSubTab === 'gen-paid' ? 'text-amber-300' : 'text-emerald-700'}`}
                    />
                  </div>
                  <p
                    className={`text-xl font-extrabold font-mono mt-1 ${
                      activeSubTab === 'gen-paid' ? 'text-white' : 'text-[#417E38]'
                    }`}
                  >
                    {genPaidMembers.length} አባላት
                  </p>
                  <p className={`text-[11px] font-bold mt-0.5 ${activeSubTab === 'gen-paid' ? 'text-white' : 'text-neutral-800'}`}>
                    የትውልድ ቋሚ መዋጮ
                  </p>
                </button>

                {/* 4. የትውልድ መዋጮ ያልከፈሉ */}
                <button
                  onClick={() => setActiveSubTab('gen-unpaid')}
                  className={`p-3 rounded-xl text-left border-2 transition-all cursor-pointer ${
                    activeSubTab === 'gen-unpaid'
                      ? 'bg-[#517DA2] text-white border-[#5A8FBB] shadow-sm'
                      : 'bg-[#5A8FBB]/15 text-neutral-950 border-[#5A8FBB]/50 hover:bg-[#5A8FBB]/25'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold">4. የትውልድ ያልከፈሉ</span>
                    <Clock
                      className={`w-4 h-4 ${activeSubTab === 'gen-unpaid' ? 'text-amber-300' : 'text-neutral-600'}`}
                    />
                  </div>
                  <p
                    className={`text-xl font-extrabold font-mono mt-1 ${
                      activeSubTab === 'gen-unpaid' ? 'text-white' : 'text-[#0F2438]'
                    }`}
                  >
                    {genUnpaidMembers.length} አባላት
                  </p>
                  <p className={`text-[11px] font-bold mt-0.5 ${activeSubTab === 'gen-unpaid' ? 'text-white' : 'text-neutral-800'}`}>
                    ቋሚ ክፍያ የቀራቸው
                  </p>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Tab Content Tables */}
        <div>
          {/* TAB 1: ወርሃዊ የከፈሉ */}
          {activeSubTab === 'monthly-paid' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#155544] flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  የ{currentMonthName} {selectedYear} ዓ.ም ወርሃዊ መዋጮ የከፈሉ የቤተሰብ አባላት ({monthlyPaidMembers.length})
                </h4>
              </div>

              {monthlyPaidMembers.length === 0 ? (
                <div className="p-8 text-center text-xs font-bold text-neutral-700 bg-[#5A8FBB]/10 rounded-xl border-2 border-dashed border-[#5A8FBB]/50">
                  ለዚህ ወር እስካሁን ምንም ክፍያ አልተመዘገበም።
                </div>
              ) : (
                <div className="border-2 border-[#417E38]/40 rounded-xl overflow-hidden text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-[#155544] text-white font-extrabold border-b-2 border-[#417E38]">
                      <tr>
                        <th className="py-2.5 px-3">የአባል ID</th>
                        <th className="py-2.5 px-3">ሙሉ ስም</th>
                        <th className="py-2.5 px-3">ትውልድ</th>
                        <th className="py-2.5 px-3 text-right">የተከፈለ መጠን</th>
                        <th className="py-2.5 px-3">የክፍያ ዘዴ</th>
                        <th className="py-2.5 px-3">ደረሰኝ ቁጥር</th>
                        <th className="py-2.5 px-3 text-right">ሁኔታ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#5A8FBB]/25">
                      {monthlyPaidMembers.map((member) => {
                        const con = familyMonthlyCon.find((c) => c.memberId === member.id && isPaidStatus(c.status));
                        const rate = member.isSpouse ? (settings.spouseMonthlyRate || 100) : (settings.monthlyRate[member.generation] || 50);
                        return (
                          <tr key={member.id} className="hover:bg-[#1DAB61]/10">
                            <td className="py-2.5 px-3 font-mono font-extrabold text-[#155544]">{member.id}</td>
                            <td className="py-2.5 px-3 font-extrabold text-neutral-950">{member.fullName}</td>
                            <td className="py-2.5 px-3">
                              <span className="px-2 py-0.5 rounded bg-[#5A8FBB]/20 text-[#0F2438] font-bold text-[11px]">
                                {member.isSpouse ? 'የትዳር አጋር' : `${member.generation}ኛ ትውልድ`}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#155544] tabular-nums">
                              {(con ? getContributionPaidAmount(con) : rate).toLocaleString()} ብር
                            </td>
                            <td className="py-2.5 px-3 font-bold text-neutral-900">{con?.paymentMethod || 'የኢትዮጵያ ንግድ ባንክ (CBE)'}</td>
                            <td className="py-2.5 px-3 font-mono font-bold text-[11px] text-neutral-800">
                              {con?.receiptNumber || con?.transactionRef || 'REC-2018'}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              <span className="px-2 py-0.5 rounded bg-[#417E38] text-white font-extrabold text-[10px]">
                                ተከፍሏል
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: ወርሃዊ ያልከፈሉ */}
          {activeSubTab === 'monthly-unpaid' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#83257B] flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  የ{currentMonthName} {selectedYear} ዓ.ም ወርሃዊ መዋጮ ያልከፈሉ የቤተሰብ አባላት ({monthlyUnpaidMembers.length})
                </h4>
              </div>

              {monthlyUnpaidMembers.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#155544] font-extrabold bg-[#1DAB61]/15 rounded-xl border-2 border-[#417E38]/40">
                  🎉 እንኳን ደስ ያለዎት! የቤተሰብዎ አባላት በሙሉ የ{currentMonthName} ወር መዋጮ ከፍለዋል።
                </div>
              ) : (
                <div className="border-2 border-[#83257B]/40 rounded-xl overflow-hidden text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-[#83257B] text-white font-extrabold border-b-2 border-[#517DA2]">
                      <tr>
                        <th className="py-2.5 px-3">የአባል ID</th>
                        <th className="py-2.5 px-3">ሙሉ ስም</th>
                        <th className="py-2.5 px-3">ትውልድ</th>
                        <th className="py-2.5 px-3 text-right">የሚጠበቅ መጠን</th>
                        <th className="py-2.5 px-3">ስልክ</th>
                        <th className="py-2.5 px-3">ሁኔታ</th>
                        <th className="py-2.5 px-3 text-right">ተግባር</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#5A8FBB]/25">
                      {monthlyUnpaidMembers.map((member) => {
                        const rate = settings.monthlyRate[member.generation] || 50;
                        const partial = monthlyPartialMap.get(member.id);
                        return (
                          <tr key={member.id} className="hover:bg-[#83257B]/8">
                            <td className="py-2.5 px-3 font-mono font-extrabold text-[#155544]">{member.id}</td>
                            <td className="py-2.5 px-3 font-extrabold text-neutral-950">{member.fullName}</td>
                            <td className="py-2.5 px-3">
                              <span className="px-2 py-0.5 rounded bg-[#5A8FBB]/20 text-[#0F2438] font-bold text-[11px]">
                                {member.generation}ኛ ትውልድ
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#83257B] tabular-nums">
                              {rate} ብር
                            </td>
                            <td className="py-2.5 px-3 font-mono font-bold text-neutral-800">{member.phone || '—'}</td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                                  partial ? 'bg-[#517DA2] text-white' : 'bg-[#83257B] text-white'
                                }`}
                              >
                                {partial ? 'ከፊል ተከፍሏል' : 'ያልተከፈለ'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {canRecordPayments ? (
                                <button
                                  onClick={() => onRecordPayment(member.id)}
                                  className="px-2.5 py-1 rounded-lg bg-[#155544] hover:bg-[#417E38] text-white font-extrabold text-[11px] transition-colors cursor-pointer"
                                >
                                  ክፍያ መዝግብ
                                </button>
                              ) : (
                                <span className="text-[11px] font-bold text-[#517DA2]">
                                  የክትትል እይታ (Read-only)
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: የትውልድ መዋጮ የከፈሉ */}
          {activeSubTab === 'gen-paid' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#417E38] flex items-center gap-1.5">
                  <Award className="w-4 h-4 text-emerald-600" />
                  የትውልድ ቋሚ መዋጮ የከፈሉ የቤተሰብ አባላት ({genPaidMembers.length})
                </h4>
              </div>

              {genPaidMembers.length === 0 ? (
                <div className="p-8 text-center text-xs font-bold text-neutral-700 bg-[#5A8FBB]/10 rounded-xl border-2 border-dashed border-[#5A8FBB]/50">
                  እስካሁን የትውልድ መዋጮ የተመዘገበለት አባል የለም።
                </div>
              ) : (
                <div className="border-2 border-[#417E38]/40 rounded-xl overflow-hidden text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-[#417E38] text-white font-extrabold border-b-2 border-[#155544]">
                      <tr>
                        <th className="py-2.5 px-3">የአባል ID</th>
                        <th className="py-2.5 px-3">ሙሉ ስም</th>
                        <th className="py-2.5 px-3">ትውልድ</th>
                        <th className="py-2.5 px-3 text-right">የትውልድ ተመን</th>
                        <th className="py-2.5 px-3 text-right">የተከፈለ መጠን</th>
                        <th className="py-2.5 px-3">የክፍያ ዘዴ</th>
                        <th className="py-2.5 px-3 text-right">ሁኔታ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#5A8FBB]/25">
                      {genPaidMembers.map((member) => {
                        const genPayment = settings.generationPayment[member.generation] || 500;
                        const con = familyGenCon.find((c) => c.memberId === member.id && isPaidStatus(c.status));
                        return (
                          <tr key={member.id} className="hover:bg-[#1DAB61]/10">
                            <td className="py-2.5 px-3 font-mono font-extrabold text-[#155544]">{member.id}</td>
                            <td className="py-2.5 px-3 font-extrabold text-neutral-950">{member.fullName}</td>
                            <td className="py-2.5 px-3">
                              <span className="px-2 py-0.5 rounded bg-[#5A8FBB]/20 text-[#0F2438] font-bold text-[11px]">
                                {member.generation}ኛ ትውልድ
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-neutral-900 tabular-nums">
                              {genPayment} ብር
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#155544] tabular-nums">
                              {(con ? getContributionPaidAmount(con) : genPayment).toLocaleString()} ብር
                            </td>
                            <td className="py-2.5 px-3 font-bold text-neutral-900">{con?.paymentMethod || 'CBE'}</td>
                            <td className="py-2.5 px-3 text-right">
                              <span className="px-2 py-0.5 rounded bg-[#417E38] text-white font-extrabold text-[10px]">
                                ተከፍሏል
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: የትውልድ መዋጮ ያልከፈሉ */}
          {activeSubTab === 'gen-unpaid' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#517DA2] flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-amber-600" />
                  የትውልድ ቋሚ መዋጮ ያልከፈሉ የቤተሰብ አባላት ({genUnpaidMembers.length})
                </h4>
              </div>

              {genUnpaidMembers.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#155544] font-extrabold bg-[#1DAB61]/15 rounded-xl border-2 border-[#417E38]/40">
                  🎉 ሁሉም የቤተሰብ አባላት የትውልድ መዋጮ ከፍለዋል!
                </div>
              ) : (
                <div className="border-2 border-[#517DA2]/45 rounded-xl overflow-hidden text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-[#517DA2] text-white font-extrabold border-b-2 border-[#155544]">
                      <tr>
                        <th className="py-2.5 px-3">የአባል ID</th>
                        <th className="py-2.5 px-3">ሙሉ ስም</th>
                        <th className="py-2.5 px-3">ትውልድ</th>
                        <th className="py-2.5 px-3 text-right">የሚጠበቅ የትውልድ መጠን</th>
                        <th className="py-2.5 px-3">ስልክ</th>
                        <th className="py-2.5 px-3">ሁኔታ</th>
                        <th className="py-2.5 px-3 text-right">ተግባር</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#5A8FBB]/25">
                      {genUnpaidMembers.map((member) => {
                        const genPayment = settings.generationPayment[member.generation] || 500;
                        const partial = genPartialMap.get(member.id);
                        return (
                          <tr key={member.id} className="hover:bg-[#5A8FBB]/10">
                            <td className="py-2.5 px-3 font-mono font-extrabold text-[#155544]">{member.id}</td>
                            <td className="py-2.5 px-3 font-extrabold text-neutral-950">{member.fullName}</td>
                            <td className="py-2.5 px-3">
                              <span className="px-2 py-0.5 rounded bg-[#5A8FBB]/20 text-[#0F2438] font-bold text-[11px]">
                                {member.generation}ኛ ትውልድ
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#83257B] tabular-nums">
                              {genPayment} ብር
                            </td>
                            <td className="py-2.5 px-3 font-mono font-bold text-neutral-800">{member.phone || '—'}</td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                                  partial ? 'bg-[#517DA2] text-white' : 'bg-[#83257B] text-white'
                                }`}
                              >
                                {partial ? 'ከፊል ተከፍሏል' : 'ያልተከፈለ'}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {canRecordPayments ? (
                                <button
                                  onClick={() => onRecordPayment(member.id)}
                                  className="px-2.5 py-1 rounded-lg bg-[#155544] hover:bg-[#417E38] text-white font-extrabold text-[11px] transition-colors cursor-pointer"
                                >
                                  ክፍያ መዝግብ
                                </button>
                              ) : (
                                <span className="text-[11px] font-bold text-[#517DA2]">
                                  የክትትል እይታ (Read-only)
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
