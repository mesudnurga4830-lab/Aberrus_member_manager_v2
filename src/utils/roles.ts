/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { AppRoleType, Member, PermissionKey, RoleAssignment, UserRole } from '../types';
import { MASTER_ADMIN } from './adminAuth';

export interface PermissionDefinition {
  key: PermissionKey;
  number?: number;
  labelAm: string;
  labelEn: string;
  descriptionAm: string;
  category: 'core_responsibility' | 'advanced_admin' | 'legacy';
}

/**
 * 5 Separated Core Responsibilities requested for granular delegation:
 * 1. Monthly unpaid/paid tracking + member & family-head reports/reminders
 * 2. Generation unpaid/paid tracking + member & family-head reports/reminders
 * 3. Member complaints & appeals follow-up and replying
 * 4. Member phone & Telegram account filling & updating
 * 5. New member registration
 */
export const SEPARATED_RESPONSIBILITIES: PermissionDefinition[] = [
  {
    key: 'manage_monthly_tracking',
    number: 1,
    labelAm: '1. ወርሃዊ ክፍያ ክትትል፣ ሪፖርት እና ማሳሰቢያ',
    labelEn: '1. Monthly Payment Tracking & Reminders',
    descriptionAm:
      'ወርሃዊ ክፍያ የከፈሉ እና ያልከፈሉ አባላትን ተመልክቶ ላልከፈሉ አባላት እና ለቤተሰብ ተወካዮች ተከታትሎ ሪፖርት እና ማሳሰቢያ ይልካል።',
    category: 'core_responsibility',
  },
  {
    key: 'manage_generation_tracking',
    number: 2,
    labelAm: '2. የትውልድ መዋጮ ክትትል፣ ሪፖርት እና ማሳሰቢያ',
    labelEn: '2. Generation Payment Tracking & Reminders',
    descriptionAm:
      'የትውልድ መዋጮ የከፈሉ እና ያልከፈሉ አባላትን ተመልክቶ ላልከፈሉ አባላት እና ለቤተሰብ ተወካዮች ተከታትሎ ሪፖርት እና ማሳሰቢያ ይልካል።',
    category: 'core_responsibility',
  },
  {
    key: 'manage_complaints',
    number: 3,
    labelAm: '3. የአባላት ቅሬታ እና አቤቱታ መከታተል እና መመለስ',
    labelEn: '3. Complaints & Appeals Handling',
    descriptionAm:
      'ከአባላት የሚላኩ ቅሬታ እና አቤቱታዎችን ተከታትሎ መልስ ይሰጣል (ሌሎች ክፍሎችን አያይም)።',
    category: 'core_responsibility',
  },
  {
    key: 'edit_member_contacts',
    number: 4,
    labelAm: '4. የአባላት ስልክ እና ቴሌግራም አካውንት ማስተካከል',
    labelEn: '4. Member Phone & Telegram Updater',
    descriptionAm:
      'የአባላትን ስልክ ቁጥር እና ቴሌግራም አካውንት ብቻ አስተካክሎ ይሞላል እና አፕዴት ያደርጋል።',
    category: 'core_responsibility',
  },
  {
    key: 'register_new_members',
    number: 5,
    labelAm: '5. አዲስ አባል መመዝገብ',
    labelEn: '5. New Member Registrar',
    descriptionAm:
      'አዲስ አባል ብቻ ይመዘግባል (የክፍያ መዝገብ ወይም የሌላ ክፍል ዝርዝር አያይም)።',
    category: 'core_responsibility',
  },
];

export const ADVANCED_ADMIN_PERMISSIONS: PermissionDefinition[] = [
  {
    key: 'view_dashboard',
    labelAm: 'አጠቃላይ ዳሽቦርድ እና የገቢ ማጠቃለያ',
    labelEn: 'Full Financial Dashboard',
    descriptionAm: 'የገቢ ማጠቃለያ ዳሽቦርድን፣ አመራር እና የፋይናንስ ሪፖርቶችን ማየት',
    category: 'advanced_admin',
  },
  {
    key: 'record_payments',
    labelAm: 'ክፍያ መመዝገብ እና ደረሰኝ ማስተዳደር',
    labelEn: 'Record Payments',
    descriptionAm: 'ወርሃዊ/የትውልድ ክፍያ መመዝገብ እና የጅምላ ደረሰኝ ማስተዳደር (በዋና አድሚን የሚጸድቅ)',
    category: 'advanced_admin',
  },
  {
    key: 'manage_members',
    labelAm: 'ሙሉ የአባላት አስተዳደር (Edit/Delete/Bulk)',
    labelEn: 'Full Member Management',
    descriptionAm: 'ሁሉንም የአባላት መረጃ ማስተካከል፣ መሰረዝ እና የቤተሰብ ዛፍ ማየት',
    category: 'advanced_admin',
  },
  {
    key: 'manage_family_heads',
    labelAm: 'ሙሉ የቤተሰብ ወኪሎች ገጽ',
    labelEn: 'Full Family Heads Portal',
    descriptionAm: 'የሁሉንም ቤተሰቦች ወርሃዊ እና የትውልድ ወኪል ገጽ በሙሉ ማየት',
    category: 'advanced_admin',
  },
  {
    key: 'manage_settings',
    labelAm: 'ተመኖች እና ቅንብሮች ማስተካከያ',
    labelEn: 'Settings & Rates',
    descriptionAm: 'የመዋጮ ተመኖችን እና የማህበሩን ቅንብሮች ማስተካከል',
    category: 'advanced_admin',
  },
];

export const ALL_PERMISSIONS: PermissionDefinition[] = [
  ...SEPARATED_RESPONSIBILITIES,
  ...ADVANCED_ADMIN_PERMISSIONS,
];

export const ALL_GRANTABLE_PERMISSION_KEYS: PermissionKey[] = ALL_PERMISSIONS.map((p) => p.key);

export const ALL_PERMISSION_KEYS: PermissionKey[] = [
  ...ALL_GRANTABLE_PERMISSION_KEYS,
  'view_payment_lists',
  'send_reminders',
  'manage_roles',
];

export interface RolePresetDefinition {
  id: string;
  role: AppRoleType;
  labelAm: string;
  labelEn: string;
  descriptionAm: string;
  defaultPermissions: PermissionKey[];
}

export const ROLE_PRESETS: RolePresetDefinition[] = [
  {
    id: 'monthly_tracker',
    role: 'secretary',
    labelAm: '1. የወርሃዊ ክፍያ ተከታታይ',
    labelEn: 'Monthly Tracker',
    descriptionAm: 'ወርሃዊ የከፈሉ/ያልከፈሉትን ተከታትሎ ለአባላት እና ለቤተሰብ ወኪሎች ሪፖርትና ማሳሰቢያ ይልካል',
    defaultPermissions: ['manage_monthly_tracking'],
  },
  {
    id: 'generation_tracker',
    role: 'finance_officer',
    labelAm: '2. የትውልድ መዋጮ ተከታታይ',
    labelEn: 'Generation Tracker',
    descriptionAm: 'የትውልድ መዋጮ የከፈሉ/ያልከፈሉትን ተከታትሎ ለአባላት እና ለቤተሰብ ወኪሎች ሪፖርትና ማሳሰቢያ ይልካል',
    defaultPermissions: ['manage_generation_tracking'],
  },
  {
    id: 'complaints_officer',
    role: 'secretary',
    labelAm: '3. የቅሬታ እና አቤቱታ ተከታታይ',
    labelEn: 'Complaints Officer',
    descriptionAm: 'ከአባላት የሚላኩ ቅሬታዎችን እና አቤቱታዎችን ብቻ ተመልክቶ መልስ ይሰጣል',
    defaultPermissions: ['manage_complaints'],
  },
  {
    id: 'contact_updater',
    role: 'secretary',
    labelAm: '4. የስልክ እና ቴሌግራም አስተካካይ',
    labelEn: 'Contact Updater',
    descriptionAm: 'የአባላትን ስልክ ቁጥር እና ቴሌግራም አካውንት ብቻ ይሞላል እና ያስተካክላል',
    defaultPermissions: ['edit_member_contacts'],
  },
  {
    id: 'member_registrar',
    role: 'secretary',
    labelAm: '5. የአዲስ አባል መዝጋቢ',
    labelEn: 'Member Registrar',
    descriptionAm: 'አዲስ አባላትን ብቻ ይመዘግባል (ክፍያ ወይም ሌላ ክፍል አያይም)',
    defaultPermissions: ['register_new_members'],
  },
  {
    id: 'co_admin',
    role: 'co_admin',
    labelAm: 'ተባባሪ አስተዳዳሪ (Co-Admin)',
    labelEn: 'Co-Admin',
    descriptionAm: 'ከሚና አስተዳደር በስተቀር ሁሉንም 5ቱን ሀላፊነቶች እና ክፍያ/ዳሽቦርድ ያከናውናል',
    defaultPermissions: [
      'manage_monthly_tracking',
      'manage_generation_tracking',
      'manage_complaints',
      'edit_member_contacts',
      'register_new_members',
      'view_dashboard',
      'record_payments',
      'manage_members',
      'manage_family_heads',
      'manage_settings',
    ],
  },
  {
    id: 'family_head',
    role: 'family_head',
    labelAm: 'የቤተሰብ ወኪል (Family Head)',
    labelEn: 'Family Head',
    descriptionAm: 'የቤተሰብ ወኪሎች ገጽን በመጠቀም የቤተሰብ አባላትን እና ክፍያን ይከታተላል',
    defaultPermissions: ['manage_family_heads'],
  },
];

export function getPermissionDisplayLabel(key: PermissionKey): string {
  const found = ALL_PERMISSIONS.find((p) => p.key === key);
  if (found) return found.labelAm;
  if (key === 'view_payment_lists') return 'የከፈሉ/ያልከፈሉ ስም ዝርዝር (Legacy)';
  if (key === 'send_reminders') return 'የቴሌግራም ማሳሰቢያ (Legacy)';
  if (key === 'manage_roles') return 'ሚና እና ፍቃድ አስተዳደር (Super Admin)';
  return key;
}

export function getRoleDisplayLabel(
  role: AppRoleType,
  lang: 'am' | 'en' = 'am',
  customRoleLabel?: string
): string {
  if (customRoleLabel && customRoleLabel.trim() && role !== 'super_admin' && role !== 'member') {
    return customRoleLabel.trim();
  }
  switch (role) {
    case 'super_admin':
      return lang === 'en' ? 'Super Admin' : 'ሱፐር አድሚን (ዋና አስተዳዳሪ)';
    case 'co_admin':
      return lang === 'en' ? 'Co-Admin' : 'ተባባሪ አስተዳዳሪ';
    case 'finance_officer':
      return lang === 'en' ? 'Finance / Tracking Officer' : 'የክፍያ ክትትል ሀላፊ';
    case 'secretary':
      return lang === 'en' ? 'Delegated Officer' : 'የተወከለ ሀላፊ';
    case 'family_head':
      return lang === 'en' ? 'Family Representative' : 'የቤተሰብ ወኪል';
    default:
      return lang === 'en' ? 'Member' : 'አባል';
  }
}

export function deriveCustomRoleLabelFromPermissions(perms: PermissionKey[]): string {
  const separated = SEPARATED_RESPONSIBILITIES.filter((r) => perms.includes(r.key));
  if (separated.length === 1 && perms.length === 1) {
    return separated[0].labelAm;
  }
  if (separated.length > 1 && perms.length <= 5 && !perms.includes('view_dashboard')) {
    return `የተወከለ ሀላፊ (${separated.map((s) => `#${s.number}`).join(' + ')})`;
  }
  if (perms.includes('view_dashboard') && perms.includes('record_payments')) {
    return 'ተባባሪ አስተዳዳሪ';
  }
  if (perms.includes('manage_family_heads') && perms.length === 1) {
    return 'የቤተሰብ ወኪል';
  }
  return 'የተወከለ ሀላፊ';
}

export interface EffectiveAccess {
  isMasterAdmin: boolean;
  appRole: AppRoleType;
  userRole: UserRole;
  permissions: PermissionKey[];
  assignment: RoleAssignment | null;
}

function normalizePhoneDigits(phone?: string): string {
  if (!phone) return '';
  const digits = String(phone).replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : digits;
}

export function resolveEffectiveAccess(params: {
  authEmail?: string | null;
  authUid?: string | null;
  matchedMember?: Member | null;
  roleAssignments: RoleAssignment[];
}): EffectiveAccess {
  const { authEmail, authUid, matchedMember, roleAssignments } = params;
  const cleanEmail = String(authEmail || '').trim().toLowerCase();

  // Super Admin check (immutable & exclusive)
  if (cleanEmail && cleanEmail === MASTER_ADMIN.email.toLowerCase()) {
    return {
      isMasterAdmin: true,
      appRole: 'super_admin',
      userRole: 'admin',
      permissions: [...ALL_PERMISSION_KEYS],
      assignment: null,
    };
  }

  const matchedMemberPhoneTail = normalizePhoneDigits(matchedMember?.phone);
  const dummyPhoneTail = cleanEmail.endsWith('@abarrus.local')
    ? normalizePhoneDigits(cleanEmail.replace(/@abarrus\.local$/i, ''))
    : '';

  const matchesAssignment = (a: RoleAssignment): boolean => {
    if (!a || a.status !== 'active' || a.role === 'member') return false;
    if (!Array.isArray(a.permissions) || a.permissions.length === 0) return false;

    const method = a.authMethod || (a.phone && a.email ? 'both' : a.email && !a.phone ? 'email' : 'phone');
    const isPhoneLogin = cleanEmail.endsWith('@abarrus.local');
    const isGoogleLogin = Boolean(cleanEmail && !isPhoneLogin);

    // Enforce granted auth method strictly when specified
    if (method === 'phone' && isGoogleLogin) {
      return false;
    }
    if (method === 'email' && isPhoneLogin) {
      return false;
    }

    if (authUid && a.authUid && a.authUid === authUid) return true;

    if (cleanEmail) {
      if ((method === 'email' || method === 'both') && a.email && a.email.trim().toLowerCase() === cleanEmail) {
        return true;
      }
      if ((method === 'phone' || method === 'both') && a.authEmail && a.authEmail.trim().toLowerCase() === cleanEmail) {
        return true;
      }
    }

    const aPhoneTail = normalizePhoneDigits(a.phone);
    if ((method === 'phone' || method === 'both') && aPhoneTail) {
      if (dummyPhoneTail && aPhoneTail === dummyPhoneTail) return true;
      if (isPhoneLogin && matchedMemberPhoneTail && aPhoneTail === matchedMemberPhoneTail) {
        return true;
      }
    }

    if (matchedMember && isPhoneLogin && a.memberId && a.memberId === matchedMember.id) {
      return true;
    }
    return false;
  };

  const matchingAssignments = roleAssignments.filter(matchesAssignment);

  if (matchingAssignments.length === 0) {
    return {
      isMasterAdmin: false,
      appRole: 'member',
      userRole: 'member',
      permissions: [],
      assignment: null,
    };
  }

  const primaryAssignment = matchingAssignments[0];
  // Merge permissions from any active matching assignments, NEVER allowing manage_roles for non-Super-Admin
  const mergedPermsSet = new Set<PermissionKey>();
  matchingAssignments.forEach((a) => {
    a.permissions.forEach((p) => {
      if (p !== 'manage_roles') {
        mergedPermsSet.add(p);
      }
    });
  });

  const perms = Array.from(mergedPermsSet);
  if (perms.length === 0) {
    return {
      isMasterAdmin: false,
      appRole: 'member',
      userRole: 'member',
      permissions: [],
      assignment: null,
    };
  }

  const hasAdminSpacePerm = perms.some((p) =>
    [
      'manage_monthly_tracking',
      'manage_generation_tracking',
      'manage_complaints',
      'edit_member_contacts',
      'register_new_members',
      'view_dashboard',
      'record_payments',
      'manage_members',
      'view_payment_lists',
      'send_reminders',
      'manage_settings',
    ].includes(p)
  );

  const userRole: UserRole =
    primaryAssignment.role === 'family_head' && !hasAdminSpacePerm
      ? 'family_head'
      : 'admin';

  return {
    isMasterAdmin: false,
    appRole: primaryAssignment.role === 'super_admin' ? 'co_admin' : primaryAssignment.role,
    userRole,
    permissions: perms,
    assignment: primaryAssignment,
  };
}

export function hasAppPermission(
  permissions: PermissionKey[],
  key: PermissionKey,
  isMasterAdmin: boolean
): boolean {
  if (isMasterAdmin) return true;
  if (key === 'manage_roles') return false;
  return permissions.includes(key);
}

// Granular responsibility checks
export function canTrackMonthly(access: {
  isMasterAdmin?: boolean;
  permissions?: PermissionKey[];
}): boolean {
  if (access.isMasterAdmin) return true;
  const p = access.permissions || [];
  return (
    p.includes('manage_monthly_tracking') ||
    p.includes('view_payment_lists') ||
    p.includes('send_reminders')
  );
}

export function canTrackGeneration(access: {
  isMasterAdmin?: boolean;
  permissions?: PermissionKey[];
}): boolean {
  if (access.isMasterAdmin) return true;
  const p = access.permissions || [];
  return p.includes('manage_generation_tracking') || p.includes('view_payment_lists');
}

export function canHandleComplaints(access: {
  isMasterAdmin?: boolean;
  permissions?: PermissionKey[];
}): boolean {
  if (access.isMasterAdmin) return true;
  return Boolean(access.permissions?.includes('manage_complaints'));
}

export function canEditMemberContacts(access: {
  isMasterAdmin?: boolean;
  permissions?: PermissionKey[];
}): boolean {
  if (access.isMasterAdmin) return true;
  const p = access.permissions || [];
  return p.includes('edit_member_contacts') || p.includes('manage_members');
}

export function canRegisterNewMembers(access: {
  isMasterAdmin?: boolean;
  permissions?: PermissionKey[];
}): boolean {
  if (access.isMasterAdmin) return true;
  const p = access.permissions || [];
  return p.includes('register_new_members') || p.includes('manage_members');
}

export function canFullManageMembers(access: {
  isMasterAdmin?: boolean;
  permissions?: PermissionKey[];
}): boolean {
  if (access.isMasterAdmin) return true;
  return Boolean(access.permissions?.includes('manage_members'));
}

export function canSendPaymentReminders(params: {
  isMasterAdmin?: boolean;
  appRole?: AppRoleType;
  permissions?: PermissionKey[];
}): boolean {
  if (params.isMasterAdmin) return true;
  const p = params.permissions || [];
  return (
    p.includes('manage_monthly_tracking') ||
    p.includes('manage_generation_tracking') ||
    p.includes('send_reminders')
  );
}

export function getAllowedTabsForAccess(
  access: EffectiveAccess,
  hasMemberProfile: boolean
): string[] {
  if (access.isMasterAdmin) {
    return [
      'dashboard',
      'portal',
      'heads',
      'members',
      'tree',
      'contributions',
      'unpaid',
      'reminders',
      'complaints',
      'leadership',
      'corrections',
      'automations',
      'roles',
      'online_users',
      'activities',
    ];
  }

  if (access.userRole === 'member' || access.permissions.length === 0) {
    return ['portal'];
  }

  const tabs = new Set<string>();
  const has = (k: PermissionKey) => access.permissions.includes(k);

  // Full Financial Dashboard (ONLY if explicitly granted view_dashboard)
  if (has('view_dashboard')) {
    tabs.add('dashboard');
    tabs.add('leadership');
  }

  // #3 Complaints & Appeals -> strictly isolated 'complaints' tab (NEVER leaks 'dashboard')
  if (has('manage_complaints')) {
    tabs.add('complaints');
  }

  // #1 Monthly Tracking & #2 Generation Tracking -> scoped unpaid lists, reminders, and scoped family-head reports
  if (canTrackMonthly(access) || canTrackGeneration(access)) {
    tabs.add('unpaid');
    tabs.add('reminders');
    tabs.add('heads');
  }

  // Family Heads full portal if explicitly granted
  if (has('manage_family_heads')) {
    tabs.add('heads');
  }

  // #4 Contact updater & #5 New member registrar -> scoped 'members' tab
  if (canEditMemberContacts(access) || canRegisterNewMembers(access)) {
    tabs.add('members');
  }

  if (has('manage_members')) {
    tabs.add('members');
    tabs.add('tree');
  }

  if (has('record_payments')) {
    tabs.add('contributions');
  }

  if (hasMemberProfile) {
    tabs.add('portal');
  }

  return Array.from(tabs);
}

export function getDefaultLandingTab(access: EffectiveAccess): string {
  if (access.isMasterAdmin) return 'dashboard';
  if (access.permissions.includes('view_dashboard')) return 'dashboard';
  if (access.permissions.includes('manage_complaints')) return 'complaints';
  if (access.permissions.includes('record_payments')) return 'contributions';
  if (canTrackMonthly(access) || canTrackGeneration(access)) return 'unpaid';
  if (canEditMemberContacts(access) || canRegisterNewMembers(access)) return 'members';
  if (access.permissions.includes('manage_family_heads')) return 'heads';
  return 'portal';
}
