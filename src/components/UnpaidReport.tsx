/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Member, Family, Contribution, SettingsRates } from '../types';
import {
  ETHIOPIAN_MONTHS,
  getCurrentEthiopianDate,
  getEthiopianMonthName,
} from '../utils/ethiopianCalendar';
import {
  getContributionMonth,
  getContributionPaidAmount,
  getContributionYear,
  getEffectiveMonthlyRate,
  getMemberGenContributionStats,
  isPaidOrPartialStatus,
  isPaidStatus,
  isPartialStatus,
} from '../utils/storage';
import {
  AlertCircle,
  BellRing,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  Layers,
  ListChecks,
  Search,
  Send,
  Users,
} from 'lucide-react';

import {
  TelegramDispatchPayload,
  getAppUrl,
  normalizeEthiopianPhone,
} from '../utils/telegramShare';

export type ContributionListMode = 'ወርሃዊ' | 'ትውልድ';
export type StatusCategoryKey = 'paid' | 'partial' | 'unpaid';
export type CategoryViewMode = 'all' | StatusCategoryKey;

interface UnpaidReportProps {
  members: Member[];
  families: Family[];
  contributions: Contribution[];
  settings: SettingsRates;
  onRecordPayment: (memberId: string) => void;
  onOpenPaymentManager?: (memberId?: string, mode?: 'list' | 'add') => void;
  initialContributionType?: ContributionListMode;
  allowedModes?: ContributionListMode[];
  canRecordPayments?: boolean;
  canSendReminders?: boolean;
  onOpenReminders?: (month: number, year: number, mode?: ContributionListMode) => void;
  onOpenFamilyHeads?: (scope: 'monthly' | 'generation') => void;
  onDispatchTelegram?: (payload: TelegramDispatchPayload) => void;
}

interface CategorizedMemberRow {
  member: Member;
  family?: Family;
  category: StatusCategoryKey;
  paidAmount: number;
  expectedAmount: number;
  remainingAmount: number; // Only populated/displayed in Generation ('ትውልድ') mode
  datePaid?: string;
}

function isMonthlyContributionType(type: unknown): boolean {
  const t = String(type || '').trim().toLowerCase();
  return !type || t === 'ወርሃዊ' || t === 'monthly' || t.includes('month');
}

export const UnpaidReport: React.FC<UnpaidReportProps> = ({
  members,
  families,
  contributions,
  settings,
  onRecordPayment,
  onOpenPaymentManager,
  initialContributionType = 'ወርሃዊ',
  allowedModes,
  canRecordPayments = true,
  canSendReminders = false,
  onOpenReminders,
  onOpenFamilyHeads,
  onDispatchTelegram,
}) => {
  const effectiveAllowedModes = useMemo<ContributionListMode[]>(
    () => (allowedModes && allowedModes.length > 0 ? allowedModes : ['ወርሃዊ', 'ትውልድ']),
    [allowedModes]
  );
  const currentDate = getCurrentEthiopianDate();
  const [contributionMode, setContributionMode] = useState<ContributionListMode>(() =>
    effectiveAllowedModes.includes(initialContributionType)
      ? initialContributionType
      : effectiveAllowedModes[0]
  );
  const [categoryView, setCategoryView] = useState<CategoryViewMode>('all');
  const [showFamilyFollowup, setShowFamilyFollowup] = useState<boolean>(false);
  const [selectedMonth, setSelectedMonth] = useState<number>(currentDate.month || 11);
  const [selectedYear, setSelectedYear] = useState<number>(currentDate.year || 2018);
  const [selectedFamilyFilter, setSelectedFamilyFilter] = useState<string>('all');
  const [selectedGenFilter, setSelectedGenFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [copiedCategory, setCopiedCategory] = useState<StatusCategoryKey | null>(null);

  useEffect(() => {
    if (effectiveAllowedModes.includes(initialContributionType)) {
      setContributionMode(initialContributionType);
    } else if (!effectiveAllowedModes.includes(contributionMode)) {
      setContributionMode(effectiveAllowedModes[0]);
    }
  }, [initialContributionType, effectiveAllowedModes, contributionMode]);

  const monthName = getEthiopianMonthName(selectedMonth);
  const yearOptions = useMemo(() => {
    const years = new Set<number>([2018, 2019, 2020]);
    if (currentDate.year >= 2018) years.add(currentDate.year);
    return Array.from(years).sort((a, b) => a - b);
  }, [currentDate.year]);

  const familyMap = useMemo(() => {
    const map = new Map<string, Family>();
    families.forEach((f) => map.set(f.id, f));
    return map;
  }, [families]);

  // Pre-index monthly contributions for selectedMonth & selectedYear
  const monthlyMemberBuckets = useMemo(() => {
    const map = new Map<
      string,
      {
        paidAmount: number;
        hasFullPaidStatus: boolean;
        hasPartialStatus: boolean;
        latestDatePaid: string;
      }
    >();

    for (const c of contributions) {
      if (!isMonthlyContributionType(c.type)) continue;
      if (getContributionMonth(c) !== selectedMonth || getContributionYear(c) !== selectedYear) {
        continue;
      }
      if (!isPaidOrPartialStatus(c.status)) continue;

      const key = String(c.memberId || '').trim();
      if (!key) continue;

      const existing = map.get(key) || {
        paidAmount: 0,
        hasFullPaidStatus: false,
        hasPartialStatus: false,
        latestDatePaid: '',
      };

      existing.paidAmount += getContributionPaidAmount(c);
      if (isPaidStatus(c.status)) existing.hasFullPaidStatus = true;
      if (isPartialStatus(c.status)) existing.hasPartialStatus = true;
      if (c.datePaid && !existing.latestDatePaid) {
        existing.latestDatePaid = c.datePaid;
      }
      map.set(key, existing);
    }

    return map;
  }, [contributions, selectedMonth, selectedYear]);

  // Filter members by search, family, and generation
  const filteredMembers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return members.filter((m) => {
      if (selectedFamilyFilter !== 'all' && m.familyId !== selectedFamilyFilter) {
        return false;
      }
      if (selectedGenFilter !== 'all' && String(m.generation) !== selectedGenFilter) {
        return false;
      }
      if (q) {
        const hay = `${m.fullName} ${m.id} ${m.familyName} ${m.familyId} ${m.phone || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [members, selectedFamilyFilter, selectedGenFilter, searchQuery]);

  // Categorize members cleanly for the active mode (Monthly vs Generation)
  const { paidRows, partialRows, unpaidRows, exemptCount, totals } = useMemo(() => {
    const paid: CategorizedMemberRow[] = [];
    const partial: CategorizedMemberRow[] = [];
    const unpaid: CategorizedMemberRow[] = [];
    let exempt = 0;

    let collectedPaidSum = 0;
    let collectedPartialSum = 0;
    let genExpectedSum = 0;
    let genRemainingSum = 0;

    for (const member of filteredMembers) {
      const fam = familyMap.get(member.familyId);

      if (contributionMode === 'ወርሃዊ') {
        if (member.isMinor) {
          exempt++;
          continue;
        }

        const expectedRate = getEffectiveMonthlyRate(member, settings);
        const rec = monthlyMemberBuckets.get(String(member.id).trim());
        const paidAmt = rec?.paidAmount || 0;

        if (rec && (rec.hasFullPaidStatus || (expectedRate > 0 && paidAmt >= expectedRate))) {
          const finalPaid = paidAmt > 0 ? paidAmt : expectedRate;
          collectedPaidSum += finalPaid;
          paid.push({
            member,
            family: fam,
            category: 'paid',
            paidAmount: finalPaid,
            expectedAmount: expectedRate,
            remainingAmount: 0,
            datePaid: rec.latestDatePaid,
          });
        } else if (rec && (rec.hasPartialStatus || paidAmt > 0)) {
          collectedPartialSum += paidAmt;
          partial.push({
            member,
            family: fam,
            category: 'partial',
            paidAmount: paidAmt,
            expectedAmount: expectedRate,
            remainingAmount: 0, // Monthly reports strictly omit remaining balance/arrears
            datePaid: rec.latestDatePaid,
          });
        } else {
          unpaid.push({
            member,
            family: fam,
            category: 'unpaid',
            paidAmount: 0,
            expectedAmount: expectedRate,
            remainingAmount: 0,
          });
        }
      } else {
        // Generation ('ትውልድ') cumulative tracking
        const stats = getMemberGenContributionStats(member, settings, contributions);
        if (stats.isExempt) {
          exempt++;
          continue;
        }

        genExpectedSum += stats.expectedAmount;
        genRemainingSum += stats.remainingBalance;

        const latestDatePaid =
          stats.contributions.find((c) => isPaidOrPartialStatus(c.status) && c.datePaid)?.datePaid || '';

        if (stats.status === 'ተከፍሏል (ሙሉ)') {
          collectedPaidSum += stats.paidSoFar;
          paid.push({
            member,
            family: fam,
            category: 'paid',
            paidAmount: stats.paidSoFar,
            expectedAmount: stats.expectedAmount,
            remainingAmount: 0,
            datePaid: latestDatePaid,
          });
        } else if (stats.status === 'ከፊል ክፍያ') {
          collectedPartialSum += stats.paidSoFar;
          partial.push({
            member,
            family: fam,
            category: 'partial',
            paidAmount: stats.paidSoFar,
            expectedAmount: stats.expectedAmount,
            remainingAmount: stats.remainingBalance,
            datePaid: latestDatePaid,
          });
        } else {
          unpaid.push({
            member,
            family: fam,
            category: 'unpaid',
            paidAmount: 0,
            expectedAmount: stats.expectedAmount,
            remainingAmount: stats.remainingBalance,
          });
        }
      }
    }

    return {
      paidRows: paid,
      partialRows: partial,
      unpaidRows: unpaid,
      exemptCount: exempt,
      totals: {
        eligibleCount: paid.length + partial.length + unpaid.length,
        collectedSum: collectedPaidSum + collectedPartialSum,
        collectedPaidSum,
        collectedPartialSum,
        genExpectedSum,
        genRemainingSum,
      },
    };
  }, [filteredMembers, familyMap, contributionMode, settings, monthlyMemberBuckets, contributions]);

  const familyFollowupList = useMemo(() => {
    const byFamily = new Map<
      string,
      {
        family: Family;
        paidMembers: CategorizedMemberRow[];
        partialMembers: CategorizedMemberRow[];
        unpaidMembers: CategorizedMemberRow[];
        dueAmount: number;
      }
    >();

    for (const fam of families) {
      byFamily.set(fam.id, {
        family: fam,
        paidMembers: [],
        partialMembers: [],
        unpaidMembers: [],
        dueAmount: 0,
      });
    }

    const addRow = (row: CategorizedMemberRow) => {
      const bucket = byFamily.get(row.member.familyId);
      if (!bucket) return;
      if (row.category === 'paid') {
        bucket.paidMembers.push(row);
      } else if (row.category === 'partial') {
        bucket.partialMembers.push(row);
        bucket.dueAmount +=
          contributionMode === 'ትውልድ'
            ? row.remainingAmount
            : Math.max(row.expectedAmount - row.paidAmount, 0);
      } else {
        bucket.unpaidMembers.push(row);
        bucket.dueAmount +=
          contributionMode === 'ትውልድ' ? row.remainingAmount : row.expectedAmount;
      }
    };

    paidRows.forEach(addRow);
    partialRows.forEach(addRow);
    unpaidRows.forEach(addRow);

    return Array.from(byFamily.values())
      .filter(
        (b) =>
          b.paidMembers.length + b.partialMembers.length + b.unpaidMembers.length > 0
      )
      .sort(
        (a, b) =>
          b.unpaidMembers.length +
          b.partialMembers.length -
          (a.unpaidMembers.length + a.partialMembers.length)
      );
  }, [families, paidRows, partialRows, unpaidRows, contributionMode]);

  const buildFamilyHeadScopedMessage = (bucket: (typeof familyFollowupList)[number]) => {
    const fam = bucket.family;
    const baseUrl = getAppUrl();
    const directUrl = `${baseUrl}/?role=family_head&familyId=${encodeURIComponent(fam.id)}`;
    const cbeAccount = settings.associationInfo?.cbeAccount || '1000778285146';
    const cbeName = settings.associationInfo?.cbeAccountName || 'Aida, Ibrahim and zebiba';

    if (contributionMode === 'ወርሃዊ') {
      const unpaidLines = bucket.unpaidMembers
        .map((r, i) => `${i + 1}. ${r.member.fullName} — ${r.expectedAmount.toLocaleString()} ብር`)
        .join('\n');
      const partialLines = bucket.partialMembers
        .map((r, i) => `${i + 1}. ${r.member.fullName} — የተከፈለ ${r.paidAmount.toLocaleString()} ብር`)
        .join('\n');
      const text = `🏛️ የአበሩስ አንድነት ማህበር
📅 የ${monthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ — ለቤተሰብ ወኪል ሪፖርት እና ማሳሰቢያ

👤 ውድ ወኪል ${fam.headName} (የ${fam.familyName} ቤተሰብ · ${fam.id})፤
• የከፈሉ አባላት፡ ${bucket.paidMembers.length}
• ያልከፈሉ አባላት፡ ${bucket.unpaidMembers.length}${bucket.partialMembers.length > 0 ? ` · በከፊል፡ ${bucket.partialMembers.length}` : ''}

${bucket.unpaidMembers.length > 0 ? `❌ ያልከፈሉ አባላት ዝርዝር፦\n${unpaidLines}\n` : '✅ ሁሉም የቤተሰብ አባላት ወርሃዊ መዋጮ ከፍለዋል።\n'}${bucket.partialMembers.length > 0 ? `\n⏳ በከፊል የከፈሉ፦\n${partialLines}\n` : ''}
🏦 CBE ባንክ፡ ${cbeAccount} (${cbeName})
🔗 የወኪል ገጽ ሊንክ፡ ${directUrl}`;
      return { text, directUrl };
    }

    const unpaidGenLines = [...bucket.partialMembers, ...bucket.unpaidMembers]
      .map(
        (r, i) =>
          `${i + 1}. ${r.member.fullName} — ቀሪ ${r.remainingAmount.toLocaleString()} ብር (ከ${r.expectedAmount.toLocaleString()} ብር)`
      )
      .join('\n');
    const text = `🏛️ የአበሩስ አንድነት ማህበር
🏛️ የትውልድ መዋጮ — ለቤተሰብ ወኪል ሪፖርት እና ማሳሰቢያ

👤 ውድ ወኪል ${fam.headName} (የ${fam.familyName} ቤተሰብ · ${fam.id})፤
• ሙሉ የከፈሉ አባላት፡ ${bucket.paidMembers.length}
• በከፊል የከፈሉ፡ ${bucket.partialMembers.length}
• ያልከፈሉ አባላት፡ ${bucket.unpaidMembers.length}
• ጠቅላላ ቀሪ የትውልድ መዋጮ፡ ${bucket.dueAmount.toLocaleString()} ብር

${unpaidGenLines ? `❌ ያልጨረሱ / ያልከፈሉ አባላት፦\n${unpaidGenLines}\n` : '✅ ሁሉም የቤተሰብ አባላት የትውልድ መዋጮ ከፍለዋል።\n'}
🏦 CBE ባንክ፡ ${cbeAccount} (${cbeName})
🔗 የወኪል ገጽ ሊንክ፡ ${directUrl}`;
    return { text, directUrl };
  };

  const handleSendToFamilyHead = (bucket: (typeof familyFollowupList)[number]) => {
    const fam = bucket.family;
    const { text, directUrl } = buildFamilyHeadScopedMessage(bucket);
    if (onDispatchTelegram) {
      onDispatchTelegram({
        name: fam.headName,
        role: `የ${fam.familyName} ቤተሰብ ወኪል (${fam.id})`,
        phone: fam.phone || '',
        telegram: fam.telegram || '',
        messageText: text,
        directUrl,
        reportOnlyText: text,
        bothText: text,
      });
      return;
    }
    const cleanPhone = normalizeEthiopianPhone(fam.phone || '');
    const cleanHandle = String(fam.telegram || '').trim().replace(/^@/, '');
    const url = cleanPhone
      ? `https://t.me/${cleanPhone}?text=${encodeURIComponent(text)}`
      : cleanHandle
      ? `https://t.me/${cleanHandle}?text=${encodeURIComponent(text)}`
      : `https://t.me/share/url?url=${encodeURIComponent(directUrl)}&text=${encodeURIComponent(text)}`;
    window.open(url, '_blank');
  };

  const getCategoryTitle = (cat: StatusCategoryKey) => {
    if (cat === 'paid') {
      return contributionMode === 'ትውልድ' ? 'ሙሉ የከፈሉ ስም ዝርዝር' : 'የከፈሉ ስም ዝርዝር';
    }
    if (cat === 'partial') {
      return 'በከፊል የከፈሉ ስም ዝርዝር';
    }
    return 'ያልከፈሉ ስም ዝርዝር';
  };

  const handleCopyList = async (cat: StatusCategoryKey, rows: CategorizedMemberRow[]) => {
    const headerTitle =
      contributionMode === 'ወርሃዊ'
        ? `የ${monthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ — ${getCategoryTitle(cat)} (${rows.length} አባላት)`
        : `የትውልድ መዋጮ — ${getCategoryTitle(cat)} (${rows.length} አባላት)`;

    const lines = rows.map((row, index) => {
      const genLabel = row.member.isSpouse ? 'የትዳር አጋር' : `${row.member.generation}ኛ ትውልድ`;
      if (cat === 'paid') {
        return `${index + 1}. ${row.member.fullName} (${row.member.familyName} · ${genLabel}) — ${row.paidAmount.toLocaleString()} ብር`;
      }
      if (cat === 'partial') {
        if (contributionMode === 'ትውልድ') {
          return `${index + 1}. ${row.member.fullName} (${row.member.familyName} · ${genLabel}) — የተከፈለ ${row.paidAmount.toLocaleString()} ብር / ቀሪ ${row.remainingAmount.toLocaleString()} ብር`;
        }
        return `${index + 1}. ${row.member.fullName} (${row.member.familyName} · ${genLabel}) — በከፊል የተከፈለ ${row.paidAmount.toLocaleString()} ብር`;
      }
      return `${index + 1}. ${row.member.fullName} (${row.member.familyName} · ${genLabel}) — ተመን ${row.expectedAmount.toLocaleString()} ብር`;
    });

    const text = [headerTitle, '', ...lines].join('\n');

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopiedCategory(cat);
      setTimeout(() => setCopiedCategory((curr) => (curr === cat ? null : curr)), 2000);
    } catch {
      // Clipboard blocked silently
    }
  };

  const handleExportCsv = (cat: StatusCategoryKey, rows: CategorizedMemberRow[]) => {
    const escapeCsv = (val: string | number) => {
      const s = String(val ?? '');
      return `"${s.replace(/"/g, '""')}"`;
    };

    const headers =
      contributionMode === 'ትውልድ'
        ? ['ተ.ቁ', 'የአባል ID', 'ሙሉ ስም', 'ቤተሰብ', 'ትውልድ', 'ሁኔታ', 'የተከፈለ (ብር)', 'ቀሪ (ብር)', 'የትውልድ ተመን (ብር)', 'የክፍያ ቀን']
        : ['ተ.ቁ', 'የአባል ID', 'ሙሉ ስም', 'ቤተሰብ', 'ትውልድ', 'ሁኔታ', 'የተከፈለ (ብር)', 'ወርሃዊ ተመን (ብር)', 'የክፍያ ቀን'];

    const statusAm =
      cat === 'paid' ? 'ተከፍሏል' : cat === 'partial' ? 'በከፊል የተከፈለ' : 'ያልተከፈለ';

    const csvRows = rows.map((row, idx) => {
      const genText = row.member.isSpouse ? 'የትዳር አጋር' : `${row.member.generation}ኛ ትውልድ`;
      const baseCols = [
        idx + 1,
        row.member.id,
        row.member.fullName,
        `${row.member.familyId} - ${row.member.familyName}`,
        genText,
        statusAm,
        row.paidAmount,
      ];
      if (contributionMode === 'ትውልድ') {
        baseCols.push(row.remainingAmount, row.expectedAmount, row.datePaid || '');
      } else {
        baseCols.push(row.expectedAmount, row.datePaid || '');
      }
      return baseCols.map(escapeCsv).join(',');
    });

    const csvContent = '\uFEFF' + [headers.map(escapeCsv).join(','), ...csvRows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const modeSlug = contributionMode === 'ወርሃዊ' ? `monthly-${selectedYear}-m${selectedMonth}` : 'generation';
    link.href = url;
    link.download = `abarrus-${modeSlug}-${cat}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const renderSeparatedPanel = (
    cat: StatusCategoryKey,
    rows: CategorizedMemberRow[],
    theme: {
      border: string;
      headerBg: string;
      titleColor: string;
      badgeBg: string;
      accentText: string;
      icon: React.ReactNode;
      emptyText: string;
    }
  ) => (
    <section
      key={cat}
      className={`bg-white rounded-2xl border-2 ${theme.border} overflow-hidden flex flex-col shadow-sm`}
    >
      {/* Panel Header */}
      <div className={`px-4 py-3.5 border-b-2 ${theme.border} ${theme.headerBg} flex items-center justify-between gap-2`}>
        <div className="flex items-center gap-2 min-w-0">
          {theme.icon}
          <div className="min-w-0">
            <h3 className={`text-sm font-extrabold ${theme.titleColor} truncate`}>
              {getCategoryTitle(cat)}
            </h3>
            <p className="text-[11px] font-bold text-neutral-900 tabular-nums">
              <strong className="font-mono">{rows.length}</strong> አባላት
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() => handleCopyList(cat, rows)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#517DA2]/50 hover:bg-[#5A8FBB]/15 disabled:opacity-40 text-[11px] font-extrabold text-neutral-950 transition-colors cursor-pointer whitespace-nowrap"
            title="ስም ዝርዝሩን ቅዳ"
          >
            {copiedCategory === cat ? (
              <>
                <Check className="w-3 h-3 text-emerald-700" />
                <span className="text-[#155544]">ተቀድቷል</span>
              </>
            ) : (
              <>
                <Copy className="w-3 h-3" />
                <span>ቅዳ</span>
              </>
            )}
          </button>
          <button
            type="button"
            disabled={rows.length === 0}
            onClick={() => handleExportCsv(cat, rows)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#517DA2]/50 hover:bg-[#5A8FBB]/15 disabled:opacity-40 text-[11px] font-extrabold text-neutral-950 transition-colors cursor-pointer whitespace-nowrap"
            title="በCSV አውርድ"
          >
            <Download className="w-3 h-3" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      {/* Member Name Rows */}
      <div className="divide-y divide-[#5A8FBB]/20 max-h-[540px] overflow-y-auto flex-1">
        {rows.length === 0 ? (
          <div className="py-12 px-4 text-center text-xs font-bold text-neutral-700">
            {theme.emptyText}
          </div>
        ) : (
          rows.map((row, idx) => (
            <div
              key={row.member.id}
              className="px-3.5 py-2.5 hover:bg-[#5A8FBB]/10 transition-colors flex items-center justify-between gap-2"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span className="text-[11px] font-mono font-extrabold text-[#517DA2] tabular-nums pt-0.5 w-6 shrink-0">
                  {idx + 1}.
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-neutral-950 truncate">
                    {row.member.fullName}
                  </p>
                  <p className="text-[11px] font-semibold text-neutral-800 truncate">
                    <span className="font-mono font-bold text-[#155544]">{row.member.id}</span>
                    {' · '}
                    <span>{row.member.familyName}</span>
                    {' · '}
                    <span>
                      {row.member.isSpouse ? 'ትዳር አጋር' : `${row.member.generation}ኛ`}
                    </span>
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <div className="text-right">
                  {cat === 'paid' && (
                    <>
                      <p className={`text-xs font-mono font-extrabold tabular-nums ${theme.accentText}`}>
                        {row.paidAmount.toLocaleString()} ብር
                      </p>
                      {row.datePaid && (
                        <p className="text-[10px] font-bold text-neutral-800 font-mono tabular-nums">
                          {row.datePaid}
                        </p>
                      )}
                    </>
                  )}
                  {cat === 'partial' && (
                    <>
                      <p className={`text-xs font-mono font-extrabold tabular-nums ${theme.accentText}`}>
                        {row.paidAmount.toLocaleString()} ብር
                      </p>
                      {contributionMode === 'ትውልድ' ? (
                        <p className="text-[10px] text-[#83257B] font-extrabold font-mono tabular-nums">
                          ቀሪ {row.remainingAmount.toLocaleString()} ብር
                        </p>
                      ) : (
                        <p className="text-[10px] font-bold text-[#517DA2]">በከፊል</p>
                      )}
                    </>
                  )}
                  {cat === 'unpaid' && (
                    <>
                      <p className={`text-xs font-mono font-extrabold tabular-nums ${theme.accentText}`}>
                        {row.expectedAmount.toLocaleString()} ብር
                      </p>
                      <p className="text-[10px] font-bold text-neutral-800">
                        {contributionMode === 'ትውልድ' ? 'ያልተከፈለ' : 'ተመን'}
                      </p>
                    </>
                  )}
                </div>

                {canRecordPayments && (
                  cat !== 'paid' ? (
                    <button
                      type="button"
                      onClick={() => onRecordPayment(row.member.id)}
                      className="px-2.5 py-1 rounded-lg bg-[#155544] hover:bg-[#417E38] text-white text-[10px] font-extrabold transition-colors cursor-pointer whitespace-nowrap"
                      title="ክፍያ መዝግብ"
                    >
                      መዝግብ
                    </button>
                  ) : (
                    onOpenPaymentManager && (
                      <button
                        type="button"
                        onClick={() => onOpenPaymentManager(row.member.id, 'list')}
                        className="p-1.5 rounded-lg bg-[#5A8FBB]/20 hover:bg-[#517DA2] text-[#0F2438] hover:text-white transition-colors cursor-pointer"
                        title="የአባሉን ክፍያዎች እይ"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                      </button>
                    )
                  )
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Footer Action */}
      <div className="px-4 py-2.5 bg-[#5A8FBB]/10 border-t border-[#5A8FBB]/30 flex items-center justify-between text-[11px]">
        <span className="font-bold text-neutral-900 tabular-nums">
          ድምር፡ <strong className="text-[#155544] font-extrabold">{rows.length}</strong> አባላት
        </span>
        <button
          type="button"
          onClick={() => setCategoryView(cat)}
          className="font-extrabold text-[#155544] hover:text-[#417E38] hover:underline cursor-pointer whitespace-nowrap"
        >
          ሙሉ ሰንጠረዥ እይ →
        </button>
      </div>
    </section>
  );

  const renderFocusedTable = (cat: StatusCategoryKey, rows: CategorizedMemberRow[]) => {
    const title = getCategoryTitle(cat);
    const badgeStyle =
      cat === 'paid'
        ? 'bg-[#1DAB61]/20 text-[#155544] border border-[#417E38]/40'
        : cat === 'partial'
        ? 'bg-[#5A8FBB]/25 text-[#0F2438] border border-[#517DA2]/50'
        : 'bg-[#83257B] text-white';
    const statusLabel =
      cat === 'paid'
        ? contributionMode === 'ትውልድ'
          ? 'ሙሉ ተከፍሏል'
          : 'ተከፍሏል'
        : cat === 'partial'
        ? 'በከፊል የተከፈለ'
        : 'ያልተከፈለ';

    return (
      <div className="bg-white rounded-2xl border-2 border-[#517DA2]/45 overflow-hidden shadow-sm">
        <div className="px-5 py-3.5 bg-[#5A8FBB]/15 border-b-2 border-[#517DA2]/35 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <h3 className="text-sm font-extrabold text-[#155544]">{title}</h3>
            <span className={`px-2.5 py-0.5 rounded-md text-xs font-extrabold font-mono tabular-nums ${badgeStyle}`}>
              {rows.length} አባላት
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={() => handleCopyList(cat, rows)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#517DA2]/50 hover:bg-[#5A8FBB]/15 disabled:opacity-40 text-xs font-extrabold text-neutral-950 cursor-pointer whitespace-nowrap"
            >
              {copiedCategory === cat ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                  <span className="text-[#155544]">ተቀድቷል</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>ስም ዝርዝር ቅዳ</span>
                </>
              )}
            </button>
            <button
              type="button"
              disabled={rows.length === 0}
              onClick={() => handleExportCsv(cat, rows)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#517DA2] hover:bg-[#155544] disabled:opacity-40 text-xs font-extrabold text-white cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>CSV አውርድ</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#155544] text-white font-extrabold border-b-2 border-[#417E38]">
              <tr>
                <th className="py-3 px-4 w-12">#</th>
                <th className="py-3 px-4">የአባል ID</th>
                <th className="py-3 px-4">ሙሉ ስም</th>
                <th className="py-3 px-4">ትውልድ</th>
                <th className="py-3 px-4">ቤተሰብ እና ወኪል</th>
                {cat === 'paid' && (
                  <>
                    <th className="py-3 px-4 text-right">የተከፈለ መጠን</th>
                    <th className="py-3 px-4">የክፍያ ቀን</th>
                  </>
                )}
                {cat === 'partial' && (
                  <>
                    <th className="py-3 px-4 text-right">የተከፈለ መጠን</th>
                    {contributionMode === 'ትውልድ' && (
                      <>
                        <th className="py-3 px-4 text-right">ቀሪ</th>
                        <th className="py-3 px-4 text-right">የትውልድ ተመን</th>
                      </>
                    )}
                    <th className="py-3 px-4">የክፍያ ቀን</th>
                  </>
                )}
                {cat === 'unpaid' && (
                  <th className="py-3 px-4 text-right">
                    {contributionMode === 'ትውልድ' ? 'የሚጠበቅ (ቀሪ)' : 'ወርሃዊ ተመን'}
                  </th>
                )}
                <th className="py-3 px-4">ሁኔታ</th>
                {canRecordPayments && <th className="py-3 px-4 text-right">ፈጣን ተግባር</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#5A8FBB]/25">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-10 text-center font-bold text-neutral-700">
                    በዚህ ምድብ ውስጥ የተገኘ አባል የለም።
                  </td>
                </tr>
              ) : (
                rows.map((row, idx) => (
                  <tr key={row.member.id} className="hover:bg-[#5A8FBB]/10 transition-colors">
                    <td className="py-2.5 px-4 font-mono font-bold text-[#517DA2] tabular-nums">{idx + 1}</td>
                    <td className="py-2.5 px-4 font-mono font-extrabold text-[#155544]">{row.member.id}</td>
                    <td className="py-2.5 px-4 font-extrabold text-neutral-950">{row.member.fullName}</td>
                    <td className="py-2.5 px-4 font-bold text-neutral-900">
                      {row.member.isSpouse ? 'የትዳር አጋር' : `${row.member.generation}ኛ ትውልድ`}
                    </td>
                    <td className="py-2.5 px-4">
                      <p className="font-bold text-neutral-950">
                        {row.member.familyId} · {row.member.familyName}
                      </p>
                      {row.family?.headName && (
                        <p className="text-[11px] font-semibold text-neutral-800">ወኪል፡ {row.family.headName}</p>
                      )}
                    </td>
                    {cat === 'paid' && (
                      <>
                        <td className="py-2.5 px-4 text-right font-mono font-extrabold text-[#155544] tabular-nums">
                          {row.paidAmount.toLocaleString()} ብር
                        </td>
                        <td className="py-2.5 px-4 font-mono font-semibold text-neutral-800 tabular-nums">
                          {row.datePaid || '—'}
                        </td>
                      </>
                    )}
                    {cat === 'partial' && (
                      <>
                        <td className="py-2.5 px-4 text-right font-mono font-extrabold text-[#517DA2] tabular-nums">
                          {row.paidAmount.toLocaleString()} ብር
                        </td>
                        {contributionMode === 'ትውልድ' && (
                          <>
                            <td className="py-2.5 px-4 text-right font-mono font-extrabold text-[#83257B] tabular-nums">
                              {row.remainingAmount.toLocaleString()} ብር
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono font-bold text-neutral-900 tabular-nums">
                              {row.expectedAmount.toLocaleString()} ብር
                            </td>
                          </>
                        )}
                        <td className="py-2.5 px-4 font-mono font-semibold text-neutral-800 tabular-nums">
                          {row.datePaid || '—'}
                        </td>
                      </>
                    )}
                    {cat === 'unpaid' && (
                      <td className="py-2.5 px-4 text-right font-mono font-extrabold text-[#83257B] tabular-nums">
                        {row.expectedAmount.toLocaleString()} ብር
                      </td>
                    )}
                    <td className="py-2.5 px-4">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${badgeStyle}`}>
                        {statusLabel}
                      </span>
                    </td>
                    {canRecordPayments && (
                      <td className="py-2.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {onOpenPaymentManager && (
                            <button
                              type="button"
                              onClick={() => onOpenPaymentManager(row.member.id, 'list')}
                              className="px-2 py-1 rounded-lg bg-[#5A8FBB]/20 hover:bg-[#517DA2] text-[#0F2438] hover:text-white font-extrabold text-[11px] transition-colors inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                            >
                              <CreditCard className="w-3 h-3" />
                              <span>ክፍያዎች</span>
                            </button>
                          )}
                          {cat !== 'paid' && (
                            <button
                              type="button"
                              onClick={() => onRecordPayment(row.member.id)}
                              className="px-2.5 py-1 rounded-lg bg-[#155544] hover:bg-[#417E38] text-white font-extrabold text-[11px] transition-colors cursor-pointer whitespace-nowrap"
                            >
                              ክፍያ መዝግብ
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {/* Top Header & Mode Switcher */}
      <div className="bg-gradient-to-r from-[#155544] via-[#517DA2] to-[#83257B] text-white p-5 rounded-2xl border-2 border-[#5A8FBB] shadow-md flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-white font-extrabold">
            <ListChecks className="w-4 h-4 text-[#1B5E20]" />
            <span className="bg-white text-[#155544] px-2.5 py-0.5 rounded-full">የአባላት የክፍያ ሁኔታ ስም ዝርዝር</span>
            <span>·</span>
            <span className="tabular-nums font-bold">
              {totals.eligibleCount} ከፋይ አባላት ({exemptCount} ነፃ)
            </span>
          </div>
          <h2 className="text-lg sm:text-xl font-extrabold text-white">
            {contributionMode === 'ወርሃዊ'
              ? `የ${monthName} ${selectedYear} ዓ.ም ወርሃዊ መዋጮ — የከፈሉ፣ በከፊል እና ያልከፈሉ`
              : 'የትውልድ መዋጮ — ሙሉ የከፈሉ፣ በከፊል እና ያልከፈሉ'}
          </h2>
          <p className="text-xs font-semibold text-white">
            {contributionMode === 'ወርሃዊ'
              ? 'ለተመረጠው ወር ወርሃዊ መዋጮ የከፈሉ፣ በከፊል የከፈሉ እና ያልከፈሉ አባላት ስም ዝርዝር ለየብቻ'
              : 'የትውልድ መዋጮ በጠቅላላው ሙሉ የከፈሉ፣ በከፊል የከፈሉ እና ያልከፈሉ አባላት ስም ዝርዝር ለየብቻ'}
          </p>
        </div>

        {/* Contribution Type Toggle + Monthly Period Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex p-1 rounded-xl bg-white/95 border border-[#5A8FBB]">
            {effectiveAllowedModes.includes('ወርሃዊ') && (
              <button
                type="button"
                onClick={() => setContributionMode('ወርሃዊ')}
                className={`px-3.5 py-2 rounded-lg text-xs font-extrabold transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  contributionMode === 'ወርሃዊ'
                    ? 'bg-[#155544] text-white shadow-xs'
                    : 'text-neutral-950 hover:text-[#155544]'
                }`}
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>ወርሃዊ መዋጮ</span>
              </button>
            )}
            {effectiveAllowedModes.includes('ትውልድ') && (
              <button
                type="button"
                onClick={() => setContributionMode('ትውልድ')}
                className={`px-3.5 py-2 rounded-lg text-xs font-extrabold transition-colors inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                  contributionMode === 'ትውልድ'
                    ? 'bg-[#83257B] text-white shadow-xs'
                    : 'text-neutral-950 hover:text-[#83257B]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>የትውልድ መዋጮ</span>
              </button>
            )}
          </div>

          {contributionMode === 'ወርሃዊ' && (
            <div className="flex items-center gap-2">
              <select
                value={selectedMonth}
                onChange={(e) => setSelectedMonth(Number(e.target.value))}
                className="text-xs font-extrabold bg-white border-2 border-[#5A8FBB] rounded-xl px-3 py-2 text-neutral-950 focus:ring-2 focus:ring-[#1DAB61] cursor-pointer"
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
                className="text-xs font-extrabold bg-white border-2 border-[#5A8FBB] rounded-xl px-3 py-2 text-neutral-950 focus:ring-2 focus:ring-[#1DAB61] font-mono cursor-pointer"
                aria-label="ዓመተ ምህረት"
              >
                {yearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y} ዓ.ም
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => setCategoryView(categoryView === 'paid' ? 'all' : 'paid')}
          className={`text-left p-4 rounded-2xl border-2 transition-colors cursor-pointer ${
            categoryView === 'paid'
              ? 'bg-[#1DAB61]/15 border-[#155544]'
              : 'bg-white border-[#417E38]/45 hover:border-[#1DAB61]'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-extrabold text-[#155544]">
            <span>{contributionMode === 'ትውልድ' ? 'ሙሉ የከፈሉ' : 'የከፈሉ'}</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-2xl font-extrabold text-[#155544] font-mono tabular-nums mt-2">
            {paidRows.length} <span className="text-xs font-sans font-bold text-neutral-900">አባላት</span>
          </p>
          <p className="text-[11px] font-bold text-[#417E38] font-mono tabular-nums mt-1">
            {totals.collectedPaidSum.toLocaleString()} ብር ተሰብስቧል
          </p>
        </button>

        <button
          type="button"
          onClick={() => setCategoryView(categoryView === 'partial' ? 'all' : 'partial')}
          className={`text-left p-4 rounded-2xl border-2 transition-colors cursor-pointer ${
            categoryView === 'partial'
              ? 'bg-[#5A8FBB]/20 border-[#517DA2]'
              : 'bg-white border-[#5A8FBB]/55 hover:border-[#517DA2]'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-extrabold text-[#517DA2]">
            <span>በከፊል የከፈሉ</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <p className="text-2xl font-extrabold text-[#0F2438] font-mono tabular-nums mt-2">
            {partialRows.length} <span className="text-xs font-sans font-bold text-neutral-900">አባላት</span>
          </p>
          <p className="text-[11px] font-bold text-[#517DA2] font-mono tabular-nums mt-1">
            {totals.collectedPartialSum.toLocaleString()} ብር በከፊል
          </p>
        </button>

        <button
          type="button"
          onClick={() => setCategoryView(categoryView === 'unpaid' ? 'all' : 'unpaid')}
          className={`text-left p-4 rounded-2xl border-2 transition-colors cursor-pointer ${
            categoryView === 'unpaid'
              ? 'bg-[#83257B]/15 border-[#83257B]'
              : 'bg-white border-[#83257B]/45 hover:border-[#83257B]'
          }`}
        >
          <div className="flex items-center justify-between text-xs font-extrabold text-[#83257B]">
            <span>ያልከፈሉ</span>
            <AlertCircle className="w-4 h-4 text-rose-600" />
          </div>
          <p className="text-2xl font-extrabold text-[#83257B] font-mono tabular-nums mt-2">
            {unpaidRows.length} <span className="text-xs font-sans font-bold text-neutral-900">አባላት</span>
          </p>
          <p className="text-[11px] font-bold text-neutral-900 mt-1 tabular-nums">
            ከ{totals.eligibleCount} ከፋይ አባላት ውስጥ
          </p>
        </button>

        {/* 4th Card: Collection Totals (respecting Monthly vs Generation domain rules) */}
        <div className="p-4 rounded-2xl bg-[#155544] text-white border-2 border-[#1DAB61]/70 flex flex-col justify-between shadow-sm">
          <div className="flex items-center justify-between text-xs font-extrabold text-white">
            <span>
              {contributionMode === 'ወርሃዊ' ? 'በወሩ የተሰበሰበ' : 'የትውልድ ገንዘብ ማጠቃለያ'}
            </span>
            <Users className="w-4 h-4 text-neutral-500" />
          </div>
          {contributionMode === 'ወርሃዊ' ? (
            <>
              <p className="text-2xl font-extrabold text-white font-mono tabular-nums mt-2">
                {totals.collectedSum.toLocaleString()} <span className="text-xs font-sans font-bold">ብር</span>
              </p>
              <p className="text-[11px] font-bold text-white/95 mt-1 tabular-nums">
                {monthName} {selectedYear} · {exemptCount} ነፃ (18-)
              </p>
            </>
          ) : (
            <div className="mt-2 space-y-1 text-[11px] tabular-nums">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white">እስካሁን የተሰበሰበ፦</span>
                <span className="font-mono font-extrabold text-[#1DAB61] bg-white px-1.5 rounded">
                  {totals.collectedSum.toLocaleString()} ብር
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-bold text-white">ቀሪ ያልተሰበሰበ፦</span>
                <span className="font-mono font-extrabold text-white bg-[#83257B] px-1.5 rounded">
                  {totals.genRemainingSum.toLocaleString()} ብር
                </span>
              </div>
              <div className="flex items-center justify-between pt-1 border-t border-white/25">
                <span className="font-bold text-white">መሰብሰብ የነበረበት፦</span>
                <span className="font-mono font-extrabold text-white">
                  {totals.genExpectedSum.toLocaleString()} ብር
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Telegram Reminders & Family Representatives Follow-up Bar (Monthly & Generation Scoped) */}
      {canSendReminders && (onOpenReminders || onDispatchTelegram || onOpenFamilyHeads) && (
        <div className="space-y-3">
          <div className="bg-gradient-to-r from-[#517DA2]/15 via-[#1DAB61]/10 to-[#155544]/15 border-2 border-[#517DA2]/45 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-2xs">
            <div className="flex items-start sm:items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#155544] text-white flex items-center justify-center shrink-0 shadow-xs">
                <BellRing className="w-5 h-5 text-[#FFD700]" />
              </div>
              <div>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#155544]">
                  {contributionMode === 'ወርሃዊ'
                    ? `ለ${monthName} ${selectedYear} ያልከፈሉ ${unpaidRows.length} አባላት እና የቤተሰብ ተወካዮች ክትትል`
                    : `የትውልድ መዋጮ ያልጨረሱ ${unpaidRows.length + partialRows.length} አባላት እና የቤተሰብ ተወካዮች ክትትል`}
                </h3>
                <p className="text-[11px] font-semibold text-neutral-800">
                  {contributionMode === 'ወርሃዊ'
                    ? 'ላልከፈሉ አባላት እና ለቤተሰብ ተወካዮች በቀጥታ በቴሌግራም የወርሃዊ ክፍያ ሪፖርት እና ማሳሰቢያ ይላኩ።'
                    : 'የትውልድ መዋጮ ላልከፈሉ አባላት እና ለቤተሰብ ተወካዮች በቀጥታ በቴሌግራም ሪፖርት እና ማሳሰቢያ ይላኩ።'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowFamilyFollowup((prev) => !prev)}
                className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap ${
                  showFamilyFollowup
                    ? 'bg-[#517DA2] text-white border-[#517DA2]'
                    : 'bg-white hover:bg-[#5A8FBB]/15 text-[#0F2438] border-[#517DA2]/50'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>የቤተሰብ ተወካዮች ሪፖርት ({familyFollowupList.length})</span>
              </button>

              {onOpenFamilyHeads && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenFamilyHeads(contributionMode === 'ትውልድ' ? 'generation' : 'monthly')
                  }
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-white hover:bg-neutral-100 text-[#155544] border border-[#417E38]/50 text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>የወኪሎች ገጽ ክፈት</span>
                </button>
              )}

              {onOpenReminders && (
                <button
                  type="button"
                  onClick={() => onOpenReminders(selectedMonth, selectedYear, contributionMode)}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-[#155544] hover:bg-[#417E38] text-white text-xs font-extrabold transition-colors shadow-xs cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5 text-[#FFD700]" />
                  <span>
                    {contributionMode === 'ወርሃዊ'
                      ? `ለአባላት ማሳሰቢያ ላክ (${unpaidRows.length})`
                      : `የትውልድ ማሳሰቢያ ላክ (${unpaidRows.length + partialRows.length})`}
                  </span>
                </button>
              )}
            </div>
          </div>

          {showFamilyFollowup && (
            <div className="bg-white rounded-2xl border-2 border-[#517DA2]/45 overflow-hidden shadow-sm">
              <div className="px-4 py-3 bg-[#5A8FBB]/15 border-b border-[#517DA2]/30 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs sm:text-sm font-extrabold text-[#155544]">
                    {contributionMode === 'ወርሃዊ'
                      ? `የቤተሰብ ተወካዮች የ${monthName} ${selectedYear} ወርሃዊ ክትትል`
                      : 'የቤተሰብ ተወካዮች የትውልድ መዋጮ ክትትል'}
                  </h4>
                  <p className="text-[11px] text-neutral-700 font-semibold">
                    እያንዳንዱን ቤተሰብ በመከታተል ላልከፈሉ አባላት ዝርዝር ለቤተሰብ ወኪሉ በቀጥታ በTelegram ይላኩ።
                  </p>
                </div>
                <span className="text-[11px] font-mono font-bold text-[#0F2438]">
                  {familyFollowupList.length} ቤተሰቦች
                </span>
              </div>
              <div className="overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#155544] text-white font-extrabold sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">ቤተሰብ</th>
                      <th className="py-2.5 px-3">የቤተሰብ ወኪል</th>
                      <th className="py-2.5 px-3 text-center">የከፈሉ</th>
                      <th className="py-2.5 px-3 text-center">በከፊል</th>
                      <th className="py-2.5 px-3 text-center">ያልከፈሉ</th>
                      <th className="py-2.5 px-3 text-right">ቀሪ / የሚጠበቅ</th>
                      <th className="py-2.5 px-3 text-right">ለወኪሉ ላክ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#5A8FBB]/20">
                    {familyFollowupList.map((bucket) => (
                      <tr key={bucket.family.id} className="hover:bg-[#5A8FBB]/10">
                        <td className="py-2.5 px-3 font-extrabold text-neutral-950">
                          <span className="font-mono text-[#155544] mr-1">{bucket.family.id}</span>
                          {bucket.family.familyName}
                        </td>
                        <td className="py-2.5 px-3">
                          <p className="font-bold text-neutral-900">{bucket.family.headName}</p>
                          <p className="text-[10px] font-mono text-neutral-600">
                            {bucket.family.telegram || bucket.family.phone || '—'}
                          </p>
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono font-extrabold text-[#155544]">
                          {bucket.paidMembers.length}
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono font-extrabold text-[#517DA2]">
                          {bucket.partialMembers.length}
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono font-extrabold text-[#83257B]">
                          {bucket.unpaidMembers.length}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#83257B] tabular-nums">
                          {bucket.dueAmount.toLocaleString()} ብር
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleSendToFamilyHead(bucket)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#517DA2] hover:bg-[#155544] text-white text-[11px] font-extrabold cursor-pointer whitespace-nowrap"
                          >
                            <Send className="w-3 h-3" />
                            <span>በTelegram ላክ</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Filters & Category View Switcher */}
      <div className="bg-white p-4 rounded-2xl border-2 border-[#5A8FBB]/45 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 flex-1">
          <div className="relative flex-1 min-w-[210px] max-w-sm">
            <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="ስም፣ የአባል ID ወይም ቤተሰብ ፈልግ..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full text-xs font-bold pl-9 pr-3 py-2 bg-[#5A8FBB]/10 border border-[#517DA2]/45 rounded-xl text-neutral-950 placeholder:text-neutral-600 focus:outline-none focus:ring-2 focus:ring-[#1DAB61]"
            />
          </div>

          <select
            value={selectedFamilyFilter}
            onChange={(e) => setSelectedFamilyFilter(e.target.value)}
            className="text-xs font-bold bg-[#5A8FBB]/10 border border-[#517DA2]/45 rounded-xl px-3 py-2 text-neutral-950 cursor-pointer"
            aria-label="ቤተሰብ ማጣሪያ"
          >
            <option value="all">ሁሉም ቤተሰቦች ({families.length})</option>
            {families.map((f) => (
              <option key={f.id} value={f.id}>
                {f.id} · {f.familyName}
              </option>
            ))}
          </select>

          <select
            value={selectedGenFilter}
            onChange={(e) => setSelectedGenFilter(e.target.value)}
            className="text-xs font-bold bg-[#5A8FBB]/10 border border-[#517DA2]/45 rounded-xl px-3 py-2 text-neutral-950 cursor-pointer"
            aria-label="ትውልድ ማጣሪያ"
          >
            <option value="all">ሁሉም ትውልዶች</option>
            <option value="3">3ኛ ትውልድ</option>
            <option value="4">4ኛ ትውልድ</option>
            <option value="5">5ኛ ትውልድ</option>
            <option value="6">6ኛ ትውልድ</option>
          </select>
        </div>

        {/* Category Focus Segmented Buttons */}
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#5A8FBB]/15 border border-[#5A8FBB]/40">
          <button
            type="button"
            onClick={() => setCategoryView('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              categoryView === 'all'
                ? 'bg-[#155544] text-white'
                : 'text-neutral-950 hover:bg-white'
            }`}
          >
            ሁሉም 3 ክፍሎች
          </button>
          <button
            type="button"
            onClick={() => setCategoryView('paid')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
              categoryView === 'paid'
                ? 'bg-[#417E38] text-white'
                : 'text-[#155544] hover:bg-white'
            }`}
          >
            የከፈሉ ({paidRows.length})
          </button>
          <button
            type="button"
            onClick={() => setCategoryView('partial')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
              categoryView === 'partial'
                ? 'bg-[#517DA2] text-white'
                : 'text-[#0F2438] hover:bg-white'
            }`}
          >
            በከፊል ({partialRows.length})
          </button>
          <button
            type="button"
            onClick={() => setCategoryView('unpaid')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums ${
              categoryView === 'unpaid'
                ? 'bg-[#83257B] text-white'
                : 'text-[#83257B] hover:bg-white'
            }`}
          >
            ያልከፈሉ ({unpaidRows.length})
          </button>
        </div>
      </div>

      {/* Main Content: 3 Separate Lists Side-by-Side OR Focused Full-Width Table */}
      {categoryView === 'all' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
          {renderSeparatedPanel('paid', paidRows, {
            border: 'border-[#417E38]/55',
            headerBg: 'bg-[#1DAB61]/15',
            titleColor: 'text-[#155544]',
            badgeBg: 'bg-[#1DAB61]/25 text-[#155544]',
            accentText: 'text-[#155544]',
            icon: <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />,
            emptyText: 'በዚህ ማጣሪያ ውስጥ የከፈለ አባል የለም።',
          })}

          {renderSeparatedPanel('partial', partialRows, {
            border: 'border-[#517DA2]/55',
            headerBg: 'bg-[#5A8FBB]/20',
            titleColor: 'text-[#0F2438]',
            badgeBg: 'bg-[#5A8FBB]/30 text-[#0F2438]',
            accentText: 'text-[#517DA2]',
            icon: <Clock className="w-4 h-4 text-amber-700 shrink-0" />,
            emptyText: 'በከፊል የከፈለ አባል የለም።',
          })}

          {renderSeparatedPanel('unpaid', unpaidRows, {
            border: 'border-[#83257B]/55',
            headerBg: 'bg-[#83257B]/12',
            titleColor: 'text-[#83257B]',
            badgeBg: 'bg-[#83257B]/20 text-[#83257B]',
            accentText: 'text-[#83257B]',
            icon: <AlertCircle className="w-4 h-4 text-rose-700 shrink-0" />,
            emptyText: 'ያልከፈለ አባል የለም — ሁሉም ከፍለዋል።',
          })}
        </div>
      ) : categoryView === 'paid' ? (
        renderFocusedTable('paid', paidRows)
      ) : categoryView === 'partial' ? (
        renderFocusedTable('partial', partialRows)
      ) : (
        renderFocusedTable('unpaid', unpaidRows)
      )}
    </div>
  );
};
