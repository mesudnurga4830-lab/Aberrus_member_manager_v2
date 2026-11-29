/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Clock,
  Mail,
  Phone,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { AppRoleType, UserPresenceRecord } from '../types';
import { getRoleDisplayLabel } from '../utils/roles';
import { formatPaymentDateTime } from '../utils/ethiopianCalendar';

interface OnlineUsersMonitorProps {
  users: UserPresenceRecord[];
  isLoading?: boolean;
  error?: string | null;
  lang?: 'am' | 'en';
  compact?: boolean;
  onOpenFullTab?: () => void;
}

const OFFLINE_THRESHOLD_MS = 2 * 60 * 1000; // 2 minutes

export function isPresenceUserOnline(record: UserPresenceRecord, nowMs: number): boolean {
  if (!record.isOnline) return false;
  if (!record.lastSeenMs || record.lastSeenMs <= 0) return false;
  return nowMs - record.lastSeenMs <= OFFLINE_THRESHOLD_MS;
}

function formatRelativeLastSeen(lastSeenMs: number, nowMs: number, isEn: boolean): string {
  if (!lastSeenMs || lastSeenMs <= 0) {
    return isEn ? 'Just now' : 'አሁን';
  }
  const diffSec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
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

function getRoleBadgeClasses(role: AppRoleType): string {
  switch (role) {
    case 'super_admin':
      return 'bg-[#83257B] text-white';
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

export const OnlineUsersMonitor: React.FC<OnlineUsersMonitorProps> = ({
  users,
  isLoading = false,
  error = null,
  lang = 'am',
  compact = false,
  onOpenFullTab,
}) => {
  const isEn = lang === 'en';
  const [filterMode, setFilterMode] = useState<'all' | 'online'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Re-evaluate 2-minute timeout every 10 seconds so badges flip to Offline automatically
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 10000);
    return () => window.clearInterval(timer);
  }, []);

  const enrichedUsers = useMemo(() => {
    return users
      .map((u) => ({
        ...u,
        effectiveOnline: isPresenceUserOnline(u, nowMs),
      }))
      .sort((a, b) => {
        if (a.effectiveOnline !== b.effectiveOnline) {
          return a.effectiveOnline ? -1 : 1;
        }
        return (b.lastSeenMs || 0) - (a.lastSeenMs || 0);
      });
  }, [users, nowMs]);

  const onlineCount = useMemo(
    () => enrichedUsers.filter((u) => u.effectiveOnline).length,
    [enrichedUsers]
  );

  const offlineCount = Math.max(enrichedUsers.length - onlineCount, 0);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedUsers.filter((u) => {
      if (filterMode === 'online' && !u.effectiveOnline) return false;
      if (!q) return true;
      const roleLabel = (u.roleLabel || getRoleDisplayLabel(u.role, lang)).toLowerCase();
      return (
        u.fullName.toLowerCase().includes(q) ||
        (u.phone && u.phone.toLowerCase().includes(q)) ||
        (u.email && u.email.toLowerCase().includes(q)) ||
        (u.memberId && u.memberId.toLowerCase().includes(q)) ||
        roleLabel.includes(q)
      );
    });
  }, [enrichedUsers, filterMode, searchQuery, lang]);

  return (
    <section
      id="super-admin-online-users"
      className="bg-white rounded-3xl p-5 sm:p-7 border-2 border-[#155544]/25 shadow-sm space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-5 border-b border-neutral-200">
        <div className="flex items-start gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#155544] text-white flex items-center justify-center shrink-0 shadow-xs">
            <Activity className="w-5 h-5 text-[#1DAB61]" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap text-xs font-extrabold text-[#83257B]">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>{isEn ? 'Super Admin Exclusive Monitor' : 'ለዋና አስተዳዳሪ (Super Admin) ብቻ'}</span>
              <span aria-hidden="true" className="text-neutral-300">·</span>
              <span className="text-[#155544]">
                {isEn ? 'Auto-heartbeat every 60s · 2m idle timeout' : 'በየ 60 ሰከንዱ ይታደሳል · ከ2 ደቂቃ በኋላ Offline'}
              </span>
            </div>
            <h2 className="text-lg sm:text-xl font-extrabold text-neutral-950 tracking-tight">
              {isEn
                ? 'User Activity & Online Status (Online Users)'
                : 'ተጠቃሚዎች ክትትል (Online Users)'}
            </h2>
            <p className="text-xs font-medium text-neutral-600">
              {isEn
                ? 'Live tracking of every member and administrator signed in via Phone + 4-digit PIN or Google Sign-In.'
                : 'በስልክ ቁጥር + 4 አሃዝ ፒን ወይም በGoogle Sign-In የገቡ ሁሉም ተጠቃሚዎች መስመር ላይ መሆናቸውን እና መጨረሻ የገቡበትን ሰዓት በቀጥታ ይከታተሉ።'}
            </p>
          </div>
        </div>

        {/* Live Counter + Optional Full View Button */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-3 px-4 py-2.5 rounded-2xl bg-[#155544] text-white shadow-xs">
            <span className="w-2.5 h-2.5 rounded-full bg-[#1DAB61] animate-pulse shrink-0" />
            <div>
              <span className="text-[11px] font-bold text-white/85 block leading-none">
                {isEn ? 'Currently Online' : 'አሁን መስመር ላይ'}
              </span>
              <span className="text-xl font-black font-mono tabular-nums text-white leading-tight">
                {onlineCount}{' '}
                <span className="text-xs font-bold text-white/80">
                  / {enrichedUsers.length}
                </span>
              </span>
            </div>
          </div>

          {compact && onOpenFullTab && (
            <button
              type="button"
              onClick={onOpenFullTab}
              className="px-4 py-2.5 rounded-xl bg-[#517DA2] hover:bg-[#42698A] text-white text-xs font-extrabold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {isEn ? 'Open Full Monitor →' : 'ሙሉ ክትትል ክፈት →'}
            </button>
          )}
        </div>
      </div>

      {/* Summary Metric Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
        <div className="p-4 rounded-2xl bg-[#1DAB61]/10 border border-[#1DAB61]/40 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-[#155544]">
              {isEn ? 'Online Now' : 'መስመር ላይ ያሉ (Online)'}
            </p>
            <p className="text-2xl font-black text-[#155544] font-mono tabular-nums mt-0.5">
              {onlineCount}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
            <Wifi className="w-5 h-5" />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-neutral-100 border border-neutral-200 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-neutral-700">
              {isEn ? 'Offline' : 'ከመስመር ውጭ (Offline)'}
            </p>
            <p className="text-2xl font-black text-neutral-800 font-mono tabular-nums mt-0.5">
              {offlineCount}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-neutral-200 text-neutral-600 flex items-center justify-center shrink-0">
            <WifiOff className="w-5 h-5" />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#5A8FBB]/15 border border-[#5A8FBB]/40 flex items-center justify-between">
          <div>
            <p className="text-xs font-extrabold text-[#071E33]">
              {isEn ? 'Total Tracked Accounts' : 'ጠቅላላ የተከታተሉ ተጠቃሚዎች'}
            </p>
            <p className="text-2xl font-black text-[#071E33] font-mono tabular-nums mt-0.5">
              {enrichedUsers.length}
            </p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-800 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filter Controls & Search */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-neutral-100 border border-neutral-200 self-start"
          role="group"
          aria-label={isEn ? 'Filter users by status' : 'ተጠቃሚዎችን በሁኔታ አጣራ'}
        >
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`px-3.5 py-2 rounded-lg text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              filterMode === 'all'
                ? 'bg-[#155544] text-white shadow-xs'
                : 'text-neutral-700 hover:text-neutral-950'
            }`}
          >
            {isEn ? `All (${enrichedUsers.length})` : `ሁሉም / All (${enrichedUsers.length})`}
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('online')}
            className={`px-3.5 py-2 rounded-lg text-xs font-extrabold transition-all cursor-pointer whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              filterMode === 'online'
                ? 'bg-[#1DAB61] text-[#042116] shadow-xs'
                : 'text-neutral-700 hover:text-neutral-950'
            }`}
          >
            <span>
              {isEn ? `Online Only (${onlineCount})` : `መስመር ላይ / Online Only (${onlineCount})`}
            </span>
          </button>
        </div>

        <div className="relative w-full sm:w-80">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              isEn
                ? 'Search name, phone, email, role...'
                : 'በስም፣ ስልክ፣ ኢሜይል ወይም ሚና ፈልግ...'
            }
            className="w-full text-xs font-bold bg-neutral-50 border border-neutral-300 rounded-xl py-2.5 pl-9 pr-8 text-neutral-950 placeholder:text-neutral-500 outline-none focus:ring-2 focus:ring-[#1DAB61]/40 focus:border-[#155544]"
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

      {/* Error State */}
      {error && (
        <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs font-bold text-red-800">
          {error}
        </div>
      )}

      {/* Loading State */}
      {isLoading && users.length === 0 ? (
        <div className="space-y-2.5">
          {[1, 2, 3, 4].map((row) => (
            <div
              key={row}
              className="h-14 rounded-xl bg-neutral-100 animate-pulse border border-neutral-200"
            />
          ))}
        </div>
      ) : filteredUsers.length === 0 ? (
        /* Empty State */
        <div className="p-8 rounded-2xl bg-neutral-50 border border-dashed border-neutral-300 text-center space-y-2">
          <UserCheck className="w-8 h-8 text-neutral-400 mx-auto" />
          <p className="text-sm font-extrabold text-neutral-800">
            {filterMode === 'online'
              ? isEn
                ? 'No users are currently online.'
                : 'በአሁኑ ጊዜ መስመር ላይ ያለ ተጠቃሚ የለም።'
              : isEn
              ? 'No user activity records found.'
              : 'ምንም የተመዘገበ የተጠቃሚ እንቅስቃሴ አልተገኘም።'}
          </p>
          <p className="text-xs text-neutral-600">
            {isEn
              ? 'Users appear here automatically as soon as they open the app or sign in.'
              : 'ማንኛውም አባል ወይም አስተዳዳሪ ወደ አፑ ሲገባ ወዲያውኑ እዚህ ይታያል።'}
          </p>
        </div>
      ) : (
        <>
          {/* Desktop Table */}
          <div className="hidden md:block overflow-x-auto rounded-2xl border border-neutral-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#155544] text-white font-extrabold">
                <tr>
                  <th className="py-3 px-4">{isEn ? 'Name' : 'ስም (Name)'}</th>
                  <th className="py-3 px-4">{isEn ? 'Phone / Email' : 'ስልክ / ኢሜይል'}</th>
                  <th className="py-3 px-4">{isEn ? 'Role' : 'ሚና (Role)'}</th>
                  <th className="py-3 px-4">{isEn ? 'Login Method' : 'የመግቢያ ዘዴ'}</th>
                  <th className="py-3 px-4">{isEn ? 'Status' : 'ሁኔታ (Status)'}</th>
                  <th className="py-3 px-4 text-right">
                    {isEn ? 'Last Seen' : 'መጨረሻ የገቡበት (Last Seen)'}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 bg-white">
                {filteredUsers.map((u, idx) => {
                  const roleLabel = getRoleDisplayLabel(u.role, lang);
                  const isGoogle = u.loginMethod === 'google';
                  const formattedTime =
                    u.lastSeenMs > 0 ? formatPaymentDateTime(new Date(u.lastSeenMs)) : '-';
                  const relativeTime = formatRelativeLastSeen(u.lastSeenMs, nowMs, isEn);

                  return (
                    <tr
                      key={u.userId}
                      className={idx % 2 === 0 ? 'bg-white hover:bg-[#5A8FBB]/8' : 'bg-neutral-50/70 hover:bg-[#5A8FBB]/8'}
                    >
                      <td className="py-3 px-4">
                        <div className="font-extrabold text-neutral-950 text-sm">
                          {u.fullName}
                        </div>
                        {u.memberId && (
                          <div className="text-[11px] font-mono font-bold text-[#517DA2]">
                            {u.memberId}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 font-mono tabular-nums text-neutral-800 font-semibold">
                        <div className="space-y-0.5">
                          {u.phone && (
                            <div className="inline-flex items-center gap-1.5">
                              <Phone className="w-3.5 h-3.5 text-[#417E38] shrink-0" />
                              <span>{u.phone}</span>
                            </div>
                          )}
                          {u.email && (
                            <div className="flex items-center gap-1.5 text-[11px] text-neutral-700">
                              <Mail className="w-3.5 h-3.5 text-[#517DA2] shrink-0" />
                              <span className="truncate max-w-[200px]">{u.email}</span>
                            </div>
                          )}
                          {!u.phone && !u.email && (
                            <span className="text-neutral-400">—</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={`inline-block px-2.5 py-1 rounded-lg text-[11px] font-extrabold whitespace-nowrap ${getRoleBadgeClasses(
                            u.role
                          )}`}
                        >
                          {roleLabel}
                        </span>
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-extrabold whitespace-nowrap border ${
                            isGoogle
                              ? 'bg-[#5A8FBB]/15 text-[#071E33] border-[#517DA2]/40'
                              : 'bg-[#155544]/10 text-[#155544] border-[#155544]/30'
                          }`}
                        >
                          {isGoogle ? 'Google Sign-In' : isEn ? 'Phone + PIN' : 'ስልክ + 4-አሃዝ PIN'}
                        </span>
                      </td>

                      <td className="py-3 px-4">
                        {u.effectiveOnline ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-400 text-[11px] font-extrabold whitespace-nowrap">
                            <span className="w-2 h-2 rounded-full bg-emerald-600" />
                            <span>Online</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-200/80 text-neutral-700 border border-neutral-300 text-[11px] font-extrabold whitespace-nowrap">
                            <span className="w-2 h-2 rounded-full bg-neutral-500" />
                            <span>Offline</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right">
                        <div className="font-bold text-neutral-950">
                          {u.effectiveOnline
                            ? isEn
                              ? `Active (${relativeTime})`
                              : `ንቁ (${relativeTime})`
                            : relativeTime}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-neutral-600 mt-0.5 inline-flex items-center gap-1 justify-end">
                          <Clock className="w-3 h-3 text-neutral-400" />
                          <span>{formattedTime}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card List */}
          <div className="md:hidden space-y-3">
            {filteredUsers.map((u) => {
              const roleLabel = getRoleDisplayLabel(u.role, lang);
              const isGoogle = u.loginMethod === 'google';
              const formattedTime =
                u.lastSeenMs > 0 ? formatPaymentDateTime(new Date(u.lastSeenMs)) : '-';
              const relativeTime = formatRelativeLastSeen(u.lastSeenMs, nowMs, isEn);

              return (
                <div
                  key={u.userId}
                  className="p-4 rounded-2xl bg-neutral-50 border border-neutral-200 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-extrabold text-sm text-neutral-950 truncate">
                        {u.fullName}
                      </p>
                      <div className="text-xs font-mono tabular-nums text-neutral-700 mt-0.5 truncate">
                        {u.phone || u.email || u.userId}
                      </div>
                    </div>

                    {u.effectiveOnline ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900 border border-emerald-400 text-[11px] font-extrabold shrink-0">
                        <span className="w-2 h-2 rounded-full bg-emerald-600" />
                        <span>Online</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-neutral-200/80 text-neutral-700 border border-neutral-300 text-[11px] font-extrabold shrink-0">
                        <span className="w-2 h-2 rounded-full bg-neutral-500" />
                        <span>Offline</span>
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold ${getRoleBadgeClasses(
                        u.role
                      )}`}
                    >
                      {roleLabel}
                    </span>
                    <span className="px-2.5 py-1 rounded-lg text-[11px] font-extrabold bg-white border border-neutral-300 text-neutral-800">
                      {isGoogle ? 'Google Sign-In' : isEn ? 'Phone + PIN' : 'ስልክ + 4-አሃዝ PIN'}
                    </span>
                  </div>

                  <div className="pt-2 border-t border-neutral-200 flex items-center justify-between text-[11px]">
                    <span className="font-bold text-neutral-600">
                      {isEn ? 'Last Seen:' : 'መጨረሻ የገቡበት:'}
                    </span>
                    <span className="font-mono tabular-nums font-bold text-neutral-900">
                      {relativeTime} · {formattedTime}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
};
