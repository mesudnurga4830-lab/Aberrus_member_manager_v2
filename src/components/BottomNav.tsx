/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import {
  Home,
  CreditCard,
  Receipt,
  User,
  Users,
  BellRing,
  MessageSquareWarning,
  ShieldCheck,
} from 'lucide-react';
import { UserRole } from '../types';

interface BottomNavProps {
  currentTab: string;
  onSelectTab: (tab: string) => void;
  userRole: UserRole;
  lang?: 'am' | 'en';
  unreadComplaintsCount?: number;
  allowedTabs?: string[];
  defaultLandingTab?: string;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  currentTab,
  onSelectTab,
  userRole,
  lang = 'am',
  unreadComplaintsCount = 0,
  allowedTabs,
  defaultLandingTab,
}) => {
  const isEn = lang === 'en';
  const homeTab =
    defaultLandingTab ||
    (userRole === 'member' ? 'portal' : userRole === 'family_head' ? 'heads' : 'dashboard');

  const isAllowed = (tabId: string) =>
    !allowedTabs ? true : allowedTabs.includes(tabId);

  const candidateItems: Array<{
    id: string;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    match: string[];
    badge?: number;
  }> = [
    {
      id: homeTab,
      label: isEn ? 'Home' : 'መነሻ',
      icon: Home,
      match: [homeTab],
    },
  ];

  if (homeTab !== 'complaints' && isAllowed('complaints')) {
    candidateItems.push({
      id: 'complaints',
      label: isEn ? 'Complaints' : 'ቅሬታዎች',
      icon: MessageSquareWarning,
      match: ['complaints'],
      badge: unreadComplaintsCount,
    });
  }

  if (homeTab !== 'contributions' && isAllowed('contributions')) {
    candidateItems.push({
      id: 'contributions',
      label: isEn ? 'Payments' : 'ክፍያዎች',
      icon: CreditCard,
      match: ['contributions'],
    });
  }

  if (homeTab !== 'unpaid' && isAllowed('unpaid')) {
    candidateItems.push({
      id: 'unpaid',
      label: isEn ? 'Lists' : 'ዝርዝር',
      icon: Receipt,
      match: ['unpaid'],
    });
  }

  if (homeTab !== 'reminders' && isAllowed('reminders')) {
    candidateItems.push({
      id: 'reminders',
      label: isEn ? 'Reminders' : 'ማሳሰቢያ',
      icon: BellRing,
      match: ['reminders'],
    });
  }

  if (homeTab !== 'members' && isAllowed('members')) {
    candidateItems.push({
      id: 'members',
      label: isEn ? 'Members' : 'አባላት',
      icon: Users,
      match: ['members'],
    });
  }

  if (homeTab !== 'heads' && isAllowed('heads')) {
    candidateItems.push({
      id: 'heads',
      label: isEn ? 'Families' : 'ቤተሰቦች',
      icon: ShieldCheck,
      match: ['heads'],
    });
  }

  if (homeTab !== 'portal' && isAllowed('portal')) {
    candidateItems.push({
      id: 'portal',
      label: isEn ? 'Profile' : 'መገለጫ',
      icon: User,
      match: ['portal'],
    });
  }

  // Deduplicate by id & cap at 5 tabs cleanly
  const items = candidateItems
    .filter((item, idx, arr) => arr.findIndex((x) => x.id === item.id) === idx)
    .slice(0, 5);

  return (
    <nav
      className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-[#FFFFFF] border-t border-[#E0E0E0] shadow-[0_-2px_10px_rgba(0,0,0,0.06)] px-2 py-1 flex items-center justify-around no-print"
      aria-label="Mobile navigation"
    >
      {items.map((item, idx) => {
        const Icon = item.icon;
        const isActive = item.match.includes(currentTab);
        const badgeCount =
          typeof item.badge === 'number'
            ? item.badge
            : idx === 0 && userRole === 'admin' && isAllowed('complaints')
            ? unreadComplaintsCount
            : 0;

        return (
          <button
            key={`${item.id}-${idx}`}
            onClick={() => onSelectTab(item.id)}
            className={`flex-1 py-1.5 px-2 flex flex-col items-center justify-center gap-1 transition-all relative ${
              isActive ? 'text-[#1B5E20] font-bold' : 'text-[#757575] hover:text-[#212121]'
            }`}
          >
            <div className="relative">
              <Icon className="w-5 h-5" />
              {badgeCount > 0 && (
                <span className="absolute -top-1.5 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-extrabold flex items-center justify-center shadow-xs">
                  {badgeCount > 9 ? '9+' : badgeCount}
                </span>
              )}
            </div>
            <span className="text-[11px] leading-tight font-medium tracking-tight truncate max-w-full">
              {item.label}
            </span>
            {isActive && (
              <span className="absolute bottom-0 w-8 h-[3px] bg-[#FFD700] rounded-full" />
            )}
          </button>
        );
      })}
    </nav>
  );
};
