/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BellRing,
  Check,
  ClipboardList,
  Clock,
  CreditCard,
  Mail,
  MessageSquareWarning,
  Phone,
  Search,
  Settings,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { AppRoleType, DelegatedActivityCategory, DelegatedActivityRecord } from '../types';
import { getRoleDisplayLabel } from '../utils/roles';
import { formatPaymentDateTime } from '../utils/ethiopianCalendar';
import { deleteDelegatedActivityFromFirestore } from '../firebase';

interface DelegatedActivitiesMonitorProps {
  activities: DelegatedActivityRecord[];
  isLoading?: boolean;
  error?: string | null;
  lang?: 'am' | 'en';
  compact?: boolean;
  onOpenFullTab?: () => void;
}

type CategoryGroup =
  | 'all'
  | 'members'
  | 'payments'
  | 'complaints'
  | 'reminders_reports'
  | 'settings';

function getCategoryGroup(actionType: DelegatedActivityCategory): Exclude<CategoryGroup, 'all'> {
  switch (actionType) {
    case 'member_register':
    case 'member_contact_update':
    case 'member_update':
    case 'member_delete':
    case 'family_contact_update':
      return 'members';
    case 'payment_record':
    case 'payment_delete':
      return 'payments';
    case 'complaint_reply':
    case 'complaint_read':
    case 'complaint_delete':
      return 'complaints';
    case 'reminder_dispatch':
    case 'report_share':
      return 'reminders_reports';
    case 'settings_update':
    default:
      return 'settings';
  }
}

function formatRelativeTime(createdAtMs: number, nowMs: number, isEn: boolean): string {
  if (!createdAtMs || createdAtMs <= 0) {
    return isEn ? 'Just now' : 'አሁን';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - createdAtMs) / 1000));
  if (diffSec < 45) return isEn ? 'Just now' : 'አሁን';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return isEn ? `${diffMin}m ago` : `ከ${diffMin} ደቂቃ በፊት`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return isEn ? `${diffHours}h ago` : `ከ${diffHours} ሰዓት በፊት`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return isEn ? `${diffDays}d ago` : `ከ${diffDays} ቀን በፊት`;
}

function getActionBadgeStyle(actionType: DelegatedActivityCategory): {
  bg: string;
  labelAm: string;
  labelEn: string;
  Icon: React.ComponentType<{ className?: string }>;
} {
  switch (actionType) {
    case 'member_register':
      return {
        bg: 'bg-emerald-100 text-emerald-900 border-emerald-300',
        labelAm: 'አዲስ አባል',
        labelEn: 'Member Added',
        Icon: UserPlus,
      };
    case 'member_contact_update':
      return {
        bg: 'bg-sky-100 text-sky-900 border-sky-300',
        labelAm: 'ስልክ/ቴሌግራም',
        labelEn: 'Contact Edit',
        Icon: Phone,
      };
    case 'member_update':
    case 'family_contact_update':
      return {
        bg: 'bg-blue-100 text-blue-900 border-blue-300',
        labelAm: 'የአባል/ቤተሰብ ለውጥ',
        labelEn: 'Profile Update',
        Icon: Users,
      };
    case 'member_delete':
      return {
        bg: 'bg-rose-100 text-rose-900 border-rose-300',
        labelAm: 'አባል ተሰርዟል',
        labelEn: 'Member Deleted',
        Icon: Trash2,
      };
    case 'payment_record':
      return {
        bg: 'bg-[#155544]/15 text-[#155544] border-[#155544]/35',
        labelAm: 'ክፍያ ምዝገባ',
        labelEn: 'Payment',
        Icon: CreditCard,
      };
    case 'payment_delete':
      return {
        bg: 'bg-rose-100 text-rose-900 border-rose-300',
        labelAm: 'ክፍያ ስረዛ',
        labelEn: 'Payment Delete',
        Icon: Trash2,
      };
    case 'complaint_reply':
    case 'complaint_read':
      return {
        bg: 'bg-amber-100 text-amber-950 border-amber-300',
        labelAm: 'ቅሬታ/አቤቱታ',
        labelEn: 'Complaint',
        Icon: MessageSquareWarning,
      };
    case 'complaint_delete':
      return {
        bg: 'bg-rose-100 text-rose-900 border-rose-300',
        labelAm: 'ቅሬታ ስረዛ',
        labelEn: 'Complaint Delete',
        Icon: Trash2,
      };
    case 'reminder_dispatch':
      return {
        bg: 'bg-purple-100 text-purple-900 border-purple-300',
        labelAm: 'ማሳሰቢያ',
        labelEn: 'Reminder',
        Icon: BellRing,
      };
    case 'report_share':
      return {
        bg: 'bg-indigo-100 text-indigo-900 border-indigo-300',
        labelAm: 'ሪፖርት መላክ',
        labelEn: 'Report Share',
        Icon: Activity,
      };
    case 'settings_update':
    default:
      return {
        bg: 'bg-neutral-200 text-neutral-900 border-neutral-300',
        labelAm: 'ቅንብር',
        labelEn: 'Settings',
        Icon: Settings,
      };
  }
}

function getActorRoleBadgeClasses(role: AppRoleType): string {
  switch (role) {
    case 'co_admin':
      return 'bg-[#155544] text-white';
    case 'finance_officer':
      return 'bg-[#417E38] text-white';
    case 'secretary':
      return 'bg-[#517DA2] text-white';
    case 'family_head':
      return 'bg-[#5A8FBB] text-[#071E33]';
    default:
      return 'bg-neutral-200 text-neutral-900';
  }
}

export const DelegatedActivitiesMonitor: React.FC<DelegatedActivitiesMonitorProps> = ({
  activities,
  isLoading = false,
  error = null,
  lang = 'am',
  compact = false,
  onOpenFullTab,
}) => {
  const isEn = lang === 'en';
  const [selectedActorUid, setSelectedActorUid] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryGroup>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [visibleLimit, setVisibleLimit] = useState<number>(compact ? 10 : 50);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    setVisibleLimit(compact ? 10 : 50);
  }, [compact]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const kpis = useMemo(() => {
    const todayStart = new Date(nowMs);
    todayStart.setHours(0, 0, 0, 0);
    const todayMs = todayStart.getTime();

    const todayCount = activities.filter((a) => (a.createdAtMs || 0) >= todayMs).length;
    const actorSet = new Set(activities.map((a) => a.actorUid).filter(Boolean));
    const paymentAndMemberCount = activities.filter((a) => {
      const grp = getCategoryGroup(a.actionType);
      return grp === 'payments' || grp === 'members';
    }).length;

    return {
      total: activities.length,
      todayCount,
      uniqueActors: actorSet.size,
      paymentAndMemberCount,
    };
  }, [activities, nowMs]);

  const actorOptions = useMemo(() => {
    const map = new Map<
      string,
      { uid: string; name: string; roleLabel: string; count: number }
    >();
    for (const a of activities) {
      if (!a.actorUid) continue;
      const existing = map.get(a.actorUid);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(a.actorUid, {
          uid: a.actorUid,
          name: a.actorName,
          roleLabel: a.actorRoleLabel || getRoleDisplayLabel(a.actorRole, lang),
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [activities, lang]);

  const filteredActivities = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activities.filter((a) => {
      if (selectedActorUid !== 'all' && a.actorUid !== selectedActorUid) return false;
      if (categoryFilter !== 'all' && getCategoryGroup(a.actionType) !== categoryFilter) {
        return false;
      }
      if (!q) return true;

      const haystack = [
        a.actorName,
        a.actorPhone,
        a.actorEmail,
        a.actorRoleLabel,
        a.actionTitleAm,
        a.actionTitleEn,
        a.summaryAm,
        a.targetId,
        a.targetName,
        a.details,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      return haystack.includes(q);
    });
  }, [activities, selectedActorUid, categoryFilter, searchQuery]);

  const displayedActivities = useMemo(
    () => filteredActivities.slice(0, visibleLimit),
    [filteredActivities, visibleLimit]
  );

  const handleDeleteEntry = async (activityId: string) => {
    setDeletingId(activityId);
    try {
      await deleteDelegatedActivityFromFirestore(activityId);
      setConfirmDeleteId(null);
    } catch (err) {
      console.warn('[DelegatedActivitiesMonitor] Failed to delete log entry:', err);
    } finally {
      setDeletingId(null);
    }
  };

  const categoryButtons: Array<{ id: CategoryGroup; labelAm: string; labelEn: string }> = [
    { id: 'all', labelAm: 'ሁሉም', labelEn: 'All' },
    { id: 'members', labelAm: 'አባላት እና ስልክ', labelEn: 'Members & Contacts' },
    { id: 'payments', labelAm: 'ክፍያዎች', labelEn: 'Payments' },
    { id: 'complaints', labelAm: 'ቅሬታዎች', labelEn: 'Complaints' },
    { id: 'reminders_reports', labelAm: 'ማሳሰቢያ እና ሪፖርት', labelEn: 'Reminders & Reports' },
    { id: 'settings', labelAm: 'ቅንብር', labelEn: 'Settings' },
  ];

  return (
    <section
      id="super-admin-delegated-activities"
      className="bg-white rounded-3xl p-5 sm:p-7 border-2 border-[#83257B]/30 shadow-sm space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-neutral-200">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#83257B] text-white flex items-center justify-center shrink-0 shadow-xs">
            <ClipboardList className="w-5 h-5 text-[#FFD700]" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap text-xs font-extrabold text-[#83257B]">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>{isEn ? 'Super Admin Exclusive Audit Log' : 'ለዋና አስተዳዳሪ (Super Admin) ብቻ'}</span>
              <span aria-hidden="true" className="text-neutral-300">·</span>
              <span className="text-[#155544]">
                {isEn ? 'Immutable Real-Time Activity Stream' : 'የማይጠፋ ቀጥታ የለውጥ መዝገብ'}
              </span>
            </div>
            <h2 className="text-lg sm:text-xl font-extrabold text-neutral-950 tracking-tight">
              {isEn
                ? 'Delegated Role Holders — Overall Activities'
                : 'ሀላፊነት የተሰጣቸው አባላት አጠቃላይ እንቅስቃሴ (Overall Activities)'}
            </h2>
            <p className="text-xs font-medium text-neutral-600 max-w-3xl">
              {isEn
                ? 'Live audit trail of every action and change made by delegated role holders (member registration, contact edits, payments, complaints, reminders & reports).'
                : 'ሀላፍትና የተሰጣቸው አባላት የሚያደርጓቸውን አጠቃላይ ለውጦች (የአባላት ምዝገባ፣ ስልክ/ቴሌግራም ማስተካከያ፣ ክፍያ ምዝገባ፣ ቅሬታ ምላሽ እና ማሳሰቢያ/ሪፖርት መላክ) በቀጥታ እዚህ ይከታተሉ።'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#83257B] text-white shadow-xs">
            <Activity className="w-4 h-4 text-[#FFD700] shrink-0" />
            <div>
              <span className="text-[11px] font-bold text-white/85 block leading-none">
                {isEn ? 'Logged Changes' : 'ጠቅላላ ለውጦች'}
              </span>
              <span className="text-xl font-black font-mono tabular-nums text-white leading-tight">
                {kpis.total}
              </span>
            </div>
          </div>

          {compact && onOpenFullTab && (
            <button
              type="button"
              onClick={onOpenFullTab}
              className="px-4 py-2.5 rounded-xl bg-[#155544] hover:bg-[#104235] text-white text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isEn ? 'Open Full Activity Log →' : 'ሙሉ እንቅስቃሴ ክፈት →'}
            </button>
          )}
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="p-4 rounded-2xl bg-[#83257B]/10 border border-[#83257B]/30 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-[#83257B]">
              {isEn ? 'Total Activities' : 'ጠቅላላ እንቅስቃሴዎች'}
            </p>
            <p className="text-2xl font-black text-[#83257B] font-mono tabular-nums mt-0.5">
              {kpis.total}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-[#83257B]/15 text-[#83257B] flex items-center justify-center shrink-0">
            <ClipboardList className="w-5 h-5" />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#1DAB61]/10 border border-[#1DAB61]/40 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-[#155544]">
              {isEn ? "Today's Activities" : 'የዛሬ እንቅስቃሴዎች'}
            </p>
            <p className="text-2xl font-black text-[#155544] font-mono tabular-nums mt-0.5">
              {kpis.todayCount}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5" />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#5A8FBB]/15 border border-[#5A8FBB]/40 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-[#071E33]">
              {isEn ? 'Active Delegated Actors' : 'የተሳተፉ ተወካዮች'}
            </p>
            <p className="text-2xl font-black text-[#071E33] font-mono tabular-nums mt-0.5">
              {kpis.uniqueActors}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-800 flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5" />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300/80 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-amber-950">
              {isEn ? 'Member & Payment Edits' : 'የአባል እና ክፍያ ለውጦች'}
            </p>
            <p className="text-2xl font-black text-amber-900 font-mono tabular-nums mt-0.5">
              {kpis.paymentAndMemberCount}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
            <CreditCard className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Category Chips */}
          <div
            className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-neutral-100 border border-neutral-200"
            role="group"
            aria-label={isEn ? 'Filter activities by category' : 'እንቅስቃሴዎችን በምድብ አጣራ'}
          >
            {categoryButtons.map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setCategoryFilter(btn.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap ${
                  categoryFilter === btn.id
                    ? 'bg-[#83257B] text-white shadow-xs'
                    : 'text-neutral-700 hover:text-neutral-950 hover:bg-white/60'
                }`}
              >
                {isEn ? btn.labelEn : btn.labelAm}
              </button>
            ))}
          </div>

          {/* Actor Selector + Search */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <select
              value={selectedActorUid}
              onChange={(e) => setSelectedActorUid(e.target.value)}
              aria-label={isEn ? 'Filter by delegated actor' : 'በተወካይ ስም አጣራ'}
              className="text-xs font-bold bg-neutral-50 border border-neutral-300 rounded-xl px-3 py-2.5 text-neutral-900 focus:ring-2 focus:ring-[#83257B]/30 focus:border-[#83257B] cursor-pointer"
            >
              <option value="all">
                {isEn
                  ? `All Delegated Users (${actorOptions.length})`
                  : `ሁሉም ተወካዮች (${actorOptions.length})`}
              </option>
              {actorOptions.map((actor) => (
                <option key={actor.uid} value={actor.uid}>
                  {actor.name} · {actor.roleLabel} ({actor.count})
                </option>
              ))}
            </select>

            <div className="relative w-full sm:w-72">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  isEn
                    ? 'Search actor, member, action, details...'
                    : 'በተወካይ፣ አባል፣ መለያ ወይም ለውጥ ፈልግ...'
                }
                className="w-full text-xs font-bold bg-neutral-50 border border-neutral-300 rounded-xl py-2.5 pl-9 pr-8 text-neutral-950 placeholder:text-neutral-500 outline-none focus:ring-2 focus:ring-[#83257B]/30 focus:border-[#83257B]"
              />
              <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-2.5" />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-2 p-0.5 rounded text-neutral-500 hover:text-neutral-900 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Error State */}
      {error && (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-800">
          {error}
        </div>
      )}

      {/* Loading / Empty / Data List */}
      {isLoading && activities.length === 0 ? (
        <div className="space-y-2.5">
          {[1, 2, 3, 4].map((row) => (
            <div
              key={row}
              className="h-16 rounded-xl bg-neutral-100 animate-pulse border border-neutral-200"
            />
          ))}
        </div>
      ) : displayedActivities.length === 0 ? (
        <div className="p-8 rounded-2xl bg-neutral-50 border border-dashed border-neutral-300 text-center space-y-2">
          <ClipboardList className="w-8 h-8 text-neutral-400 mx-auto" />
          <p className="text-sm font-extrabold text-neutral-800">
            {activities.length === 0
              ? isEn
                ? 'No delegated user activities recorded yet.'
                : 'እስካሁን በሀላፊነት የተሰጣቸው አባላት የተደረገ ለውጥ አልተመዘገበም።'
              : isEn
              ? 'No activities match your current filters.'
              : 'በተመረጠው ማጣሪያ ውስጥ ምንም እንቅስቃሴ አልተገኘም።'}
          </p>
          <p className="text-xs text-neutral-600">
            {isEn
              ? 'Every action performed by delegated role holders is automatically logged here in real time.'
              : 'ማንኛውም ሀላፊነት የተሰጠው አባል ለውጥ ሲያደርግ (አባል ሲመዘግብ፣ ስልክ ሲያስተካክል፣ ክፍያ ሲመዘግብ፣ ቅሬታ ሲመልስ ወይም ማሳሰቢያ ሲልክ) ወዲያውኑ እዚህ ይታያል።'}
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden lg:block overflow-x-auto rounded-2xl border border-neutral-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#155544] text-white font-extrabold">
                <tr>
                  <th className="py-3 px-4">{isEn ? 'Time' : 'ቀን እና ሰዓት'}</th>
                  <th className="py-3 px-4">{isEn ? 'Delegated Actor' : 'ሀላፊነት የተሰጠው አባል'}</th>
                  <th className="py-3 px-4">{isEn ? 'Action' : 'የተደረገው ተግባር'}</th>
                  <th className="py-3 px-4">{isEn ? 'Target' : 'ተጠቃሚ / ኢላማ'}</th>
                  <th className="py-3 px-4">{isEn ? 'Change Details' : 'ዝርዝር ለውጥ'}</th>
                  {!compact && <th className="py-3 px-3 text-right">{isEn ? 'Manage' : 'አስተዳድር'}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 bg-white">
                {displayedActivities.map((act, idx) => {
                  const badge = getActionBadgeStyle(act.actionType);
                  const ActionIcon = badge.Icon;
                  const roleLabel =
                    act.actorRoleLabel || getRoleDisplayLabel(act.actorRole, lang);
                  const formattedTime =
                    act.createdAtMs > 0
                      ? formatPaymentDateTime(new Date(act.createdAtMs))
                      : '-';
                  const relative = formatRelativeTime(act.createdAtMs, nowMs, isEn);

                  return (
                    <tr
                      key={act.id}
                      className={
                        idx % 2 === 0
                          ? 'bg-white hover:bg-[#5A8FBB]/8'
                          : 'bg-neutral-50/70 hover:bg-[#5A8FBB]/8'
                      }
                    >
                      <td className="py-3 px-4 align-top whitespace-nowrap">
                        <div className="font-bold text-neutral-950">{relative}</div>
                        <div className="text-[11px] font-mono tabular-nums text-neutral-600 mt-0.5">
                          {formattedTime}
                        </div>
                      </td>

                      <td className="py-3 px-4 align-top">
                        <div className="font-extrabold text-neutral-950 text-sm">
                          {act.actorName}
                        </div>
                        <div className="mt-1">
                          <span
                            className={`inline-block px-2 py-0.5 rounded-md text-[10px] font-extrabold ${getActorRoleBadgeClasses(
                              act.actorRole
                            )}`}
                          >
                            {roleLabel}
                          </span>
                        </div>
                        {(act.actorPhone || act.actorEmail) && (
                          <div className="mt-1 space-y-0.5 text-[11px] font-mono text-neutral-600">
                            {act.actorPhone && (
                              <div className="inline-flex items-center gap-1 mr-2">
                                <Phone className="w-3 h-3 text-[#417E38]" />
                                <span>{act.actorPhone}</span>
                              </div>
                            )}
                            {act.actorEmail && (
                              <div className="inline-flex items-center gap-1">
                                <Mail className="w-3 h-3 text-[#517DA2]" />
                                <span className="truncate max-w-[170px]">{act.actorEmail}</span>
                              </div>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 align-top">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-extrabold whitespace-nowrap ${badge.bg}`}
                        >
                          <ActionIcon className="w-3.5 h-3.5 shrink-0" />
                          <span>{isEn ? badge.labelEn : badge.labelAm}</span>
                        </span>
                        <div className="text-xs font-bold text-neutral-900 mt-1.5">
                          {isEn && act.actionTitleEn ? act.actionTitleEn : act.actionTitleAm}
                        </div>
                      </td>

                      <td className="py-3 px-4 align-top">
                        {act.targetName || act.targetId ? (
                          <div>
                            {act.targetName && (
                              <div className="font-bold text-neutral-900">{act.targetName}</div>
                            )}
                            {act.targetId && (
                              <div className="text-[11px] font-mono font-semibold text-[#517DA2]">
                                {act.targetId}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-neutral-400">—</span>
                        )}
                      </td>

                      <td className="py-3 px-4 align-top max-w-md">
                        <p className="text-xs font-semibold text-neutral-900 leading-relaxed">
                          {isEn && act.summaryEn ? act.summaryEn : act.summaryAm}
                        </p>
                        {act.details && (
                          <p className="mt-1.5 px-2.5 py-1.5 rounded-lg bg-neutral-100 border border-neutral-200 text-[11px] font-mono text-neutral-800 whitespace-pre-wrap break-words">
                            {act.details}
                          </p>
                        )}
                      </td>

                      {!compact && (
                        <td className="py-3 px-3 align-top text-right whitespace-nowrap">
                          {confirmDeleteId === act.id ? (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                disabled={deletingId === act.id}
                                onClick={() => void handleDeleteEntry(act.id)}
                                className="px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === act.id}
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 rounded bg-neutral-200 hover:bg-neutral-300 text-neutral-800 text-[10px] font-bold cursor-pointer"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(act.id)}
                              className="p-1.5 rounded-lg text-neutral-400 hover:text-rose-700 hover:bg-rose-50 transition-colors cursor-pointer"
                              title={isEn ? 'Delete log entry' : 'መዝገቡን ሰርዝ'}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile / Tablet Card List */}
          <div className="lg:hidden space-y-3">
            {displayedActivities.map((act) => {
              const badge = getActionBadgeStyle(act.actionType);
              const ActionIcon = badge.Icon;
              const roleLabel =
                act.actorRoleLabel || getRoleDisplayLabel(act.actorRole, lang);
              const formattedTime =
                act.createdAtMs > 0
                  ? formatPaymentDateTime(new Date(act.createdAtMs))
                  : '-';
              const relative = formatRelativeTime(act.createdAtMs, nowMs, isEn);

              return (
                <div
                  key={act.id}
                  className="p-4 rounded-2xl bg-neutral-50 border border-neutral-200 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-extrabold text-sm text-neutral-950 truncate">
                        {act.actorName}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${getActorRoleBadgeClasses(
                            act.actorRole
                          )}`}
                        >
                          {roleLabel}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-extrabold ${badge.bg}`}
                        >
                          <ActionIcon className="w-3 h-3 shrink-0" />
                          <span>{isEn ? badge.labelEn : badge.labelAm}</span>
                        </span>
                      </div>
                    </div>
                    <span className="text-[11px] font-bold text-neutral-600 whitespace-nowrap shrink-0">
                      {relative}
                    </span>
                  </div>

                  <div className="text-xs font-extrabold text-neutral-900">
                    {isEn && act.actionTitleEn ? act.actionTitleEn : act.actionTitleAm}
                    {(act.targetName || act.targetId) && (
                      <span className="ml-1.5 font-mono text-[11px] text-[#517DA2]">
                        · {act.targetName || ''} {act.targetId ? `(${act.targetId})` : ''}
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-neutral-800 leading-relaxed">
                    {isEn && act.summaryEn ? act.summaryEn : act.summaryAm}
                  </p>

                  {act.details && (
                    <div className="px-2.5 py-1.5 rounded-lg bg-white border border-neutral-200 text-[11px] font-mono text-neutral-800 whitespace-pre-wrap break-words">
                      {act.details}
                    </div>
                  )}

                  <div className="pt-2 border-t border-neutral-200 flex items-center justify-between text-[11px] text-neutral-600 font-mono">
                    <span>{act.actorPhone || act.actorEmail || ''}</span>
                    <span>{formattedTime}</span>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Pagination / Show More */}
          {!compact && filteredActivities.length > visibleLimit && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => setVisibleLimit((prev) => prev + 50)}
                className="px-5 py-2.5 rounded-xl bg-neutral-100 hover:bg-neutral-200 text-neutral-900 text-xs font-extrabold border border-neutral-300 cursor-pointer transition-colors"
              >
                {isEn
                  ? `Show More (${filteredActivities.length - visibleLimit} remaining)`
                  : `ተጨማሪ አሳይ (${filteredActivities.length - visibleLimit} ቀሪ)`}
              </button>
            </div>
          )}

          {compact && filteredActivities.length > visibleLimit && onOpenFullTab && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={onOpenFullTab}
                className="px-5 py-2 rounded-xl bg-[#83257B]/10 hover:bg-[#83257B]/20 text-[#83257B] text-xs font-extrabold border border-[#83257B]/30 cursor-pointer transition-colors"
              >
                {isEn
                  ? `View all ${filteredActivities.length} activities →`
                  : `ሁሉንም ${filteredActivities.length} እንቅስቃሴዎች በሙሉ ገጽ እይ →`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
};
