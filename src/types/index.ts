/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type GenerationNumber = 3 | 4 | 5 | 6;

export type ContributionType = 'ወርሃዊ' | 'ትውልድ' | 'ልዩ'; // Monthly, Generation, Special

export type ContributionStatus = 'ተከፍሏል' | 'ያልተከፈለ' | 'ከፊል' | 'Pending' | 'Paid'; // Paid, Unpaid, Partial, Pending Admin Approval

export type PaymentMethod =
  | 'የኢትዮጵያ ንግድ ባንክ (CBE)'
  | 'ጥሬ ገንዘብ (Cash)'
  | 'ሌላ'
  | 'ቴሌብር (Telebirr)'
  | 'አዋሽ ባንክ (Awash)'
  | 'Credit Wallet (ቀሪ ሂሳብ)';

export type UserRole = 'admin' | 'family_head' | 'member';

export interface Member {
  id: string; // e.g. MEM001
  fullName: string;
  generation: GenerationNumber;
  familyId: string; // e.g. FA001
  familyName: string;
  phone: string;
  phoneNumber?: string;
  isHead?: boolean;
  photo?: string;
  telegram?: string;
  joinedDate?: string;
  notes?: string;
  isMinor?: boolean; // 18 ዓመት ያልሞላቸው (ከወርሃዊም ከትውልድ ክፍያም ነጻ)
  isSpouse?: boolean; // የአባል የትዳር አጋር (የትውልድ ነጻ፣ ወርሃዊ 100 ብር)
  spouseOfMemberId?: string;
  loginToken?: string; // Unique secure token for member login
  telegramId?: string | number; // Telegram Chat/User ID for notifications
  telegramChatId?: string | number; // Member personal private Telegram Chat ID for complaint replies
  authUid?: string; // Firebase Authentication UID
  walletBalance?: number; // የአባሉ የቀሪ ሂሳብ (Remaining Credit Balance from Batch Payments in ETB)
}

export interface Family {
  id: string; // e.g. FA001
  familyName: string;
  headName: string;
  headMemberId?: string;
  phone: string;
  telegram?: string;
  coHeadName?: string;
  coHeadPhone?: string;
  coHeadTelegram?: string;
  generationRoot?: GenerationNumber;
}

export interface Contribution {
  id: string; // Key e.g. CON-1001
  memberId: string; // Ref ወደ Members (points to beneficiaryId)
  memberName: string;
  familyId: string;
  familyName: string;
  generation: GenerationNumber;
  type: ContributionType;
  ethiopianMonth: number; // 1 = መስከረም ... 12 = ነሐሴ
  ethiopianMonthName: string;
  ethiopianYear: number; // e.g. 2018
  month?: number; // Strict 1-12 field for Firestore querying & aggregations
  year?: number; // Strict e.g. 2018 field for Firestore querying & aggregations
  amount: number;
  paidAmount: number;
  status: ContributionStatus;
  paymentMethod?: PaymentMethod;
  transactionRef?: string;
  datePaid?: string;
  paidAt?: string; // Exact ISO timestamp when payment was recorded
  recordedBy?: string;
  recordedByEmail?: string;
  approvedBy?: string;
  approvedAt?: string;
  intendedStatus?: ContributionStatus;
  receiptNumber?: string;
  notes?: string;
  isInstallment?: boolean; // የትውልድ መዋጮ በከፊል/በየወሩ የሚከፈል
  remainingBalance?: number; // የቀረ የትውልድ ቀሪ እዳ
  // Proxy payment support
  payerId?: string; // The logged-in user's ID
  payerName?: string; // The logged-in user's full name
  beneficiaryId?: string; // The selected member's ID
  beneficiaryName?: string; // The selected member's full name
  isProxyPayment?: boolean; // Whether paid on behalf of someone else
  slipPhoto?: string | null; // Attached receipt image URL or base64
  // Batch Payment Master Receipt linking
  masterReceiptId?: string; // Link to MasterReceipt.id
  masterReceiptNumber?: string; // Human-readable Master Receipt number
}

export type MasterReceiptStatus =
  | 'Pending'
  | 'Partially Allocated'
  | 'Fully Allocated'
  | 'Credited to Wallet';

export interface MasterReceipt {
  id: string; // e.g. MREC-17315...
  receiptNumber: string; // e.g. BATCH-2018-4821
  payerId: string; // Member ID who deposited the lump sum
  payerName: string;
  familyId: string;
  familyName: string;
  totalAmount: number; // Total deposited amount (e.g. 10000)
  allocatedAmount: number; // Total distributed so far
  remainingBalance: number; // totalAmount - allocatedAmount
  paymentMethod: PaymentMethod;
  transactionRef: string;
  slipPhoto?: string | null;
  status: MasterReceiptStatus;
  walletCredited: boolean; // True once payer's walletBalance has been credited
  notes?: string;
  datePaid?: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: 'member' | 'admin';
  recordedByName?: string;
  recordedByEmail?: string;
  approvedBy?: string;
  approvedAt?: string;
  allocationsCount?: number;
}

export interface LeadershipRoleAssignee {
  memberId?: string;
  name?: string;
  phone?: string;
  telegram?: string;
  fullName?: string;
  phoneNumber?: string;
  telegramUsername?: string;
  roleTitle?: string;
}

export interface AssociationLeadership {
  executive: LeadershipRoleAssignee; // የማህበሩ ስራ አስፈፃሚ
  secretary: LeadershipRoleAssignee; // የማህበሩ ጸሀፊ
  financeOfficer: LeadershipRoleAssignee; // የማህበሩ ፋይናንስ ሀላፊ
}

export interface SettingsRates {
  generationPayment: {
    3: number; // 5000
    4: number; // 1000
    5: number; // 500
    6: number; // 200
  };
  monthlyRate: {
    3: number; // 100
    4: number; // 75
    5: number; // 50
    6: number; // 25
  };
  spouseMonthlyRate: number; // 100 ብር
  associationInfo: {
    name: string;
    englishName: string;
    motto: string;
    phone: string;
    email: string;
    telegramChannel: string;
    cbeAccount: string;
    cbeAccountName: string;
    telebirrNumber: string;
    telebirrName: string;
    awashAccount: string;
    awashAccountName: string;
    paymentStartDate: string; // ሀምሌ 01፣ 2018 ዓ.ም
    generationPaymentNote: string;
  };
  leadership: AssociationLeadership;
  automationSettings: {
    reminderDay: number; // 5th of month
    reminderTime: string; // 09:00 AM
    enableTelegramAutoReminders: boolean;
    adminTelegramAlerts: boolean;
    reminderMessageTemplate?: string;
    lastReminderSentMonth?: number;
    lastReminderSentYear?: number;
    lastReminderSentAt?: string;
    lastReminderSentCount?: number;
    lastReminderSentBy?: string;
  };
  paymentStartDate?: string;
  generationPaymentNote?: string;
  gen6Rate200Fixed?: boolean;
}

export interface EthiopianMonthInfo {
  number: number;
  amharic: string;
  english: string;
}

export interface NotificationLog {
  id: string;
  type: 'payment_summary_email' | 'payment_claim_alert' | 'general_notice' | 'payment_reminder';
  recipient: string;
  memberId: string;
  memberName: string;
  subject: string;
  amount: number;
  transactionRef?: string;
  status: 'sent' | 'pending' | 'failed';
  provider: string;
  sentAt: string;
  createdAt: string;
  details?: Record<string, any>;
}

export interface ComplaintRecord {
  id: string;
  memberId?: string;
  memberName?: string;
  firstName?: string;
  category?: string;
  complaintText: string;
  phone?: string;
  telegramChatId?: string | number;
  chatId?: string | number;
  fromId?: string | number;
  adminResponse?: string;
  status: 'open' | 'under_review' | 'resolved' | 'Resolved' | string;
  source?: string;
  isReadByAdmin?: boolean;
  readAt?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  createdAt: string;
  updatedAt?: string;
}

export type AppRoleType =
  | 'super_admin'
  | 'co_admin'
  | 'finance_officer'
  | 'secretary'
  | 'family_head'
  | 'member';

export type PermissionKey =
  | 'manage_monthly_tracking'
  | 'manage_generation_tracking'
  | 'manage_complaints'
  | 'edit_member_contacts'
  | 'register_new_members'
  | 'view_dashboard'
  | 'record_payments'
  | 'manage_members'
  | 'view_payment_lists'
  | 'send_reminders'
  | 'manage_family_heads'
  | 'manage_settings'
  | 'manage_roles';

export type RoleAuthMethod = 'phone' | 'email' | 'both';

export interface RoleAssignment {
  id: string;
  memberId?: string;
  memberName: string;
  phone?: string;
  email?: string;
  authEmail?: string;
  authUid?: string;
  authMethod?: RoleAuthMethod;
  role: AppRoleType;
  roleLabel?: string;
  permissions: PermissionKey[];
  status: 'active' | 'revoked';
  grantedByEmail: string;
  grantedByName?: string;
  grantedAt: string;
  revokedAt?: string;
  revokedByEmail?: string;
  notes?: string;
  updatedAt?: string;
}

export type LoginMethodType = 'phone_pin' | 'google';

export interface UserPresenceRecord {
  userId: string;
  memberId?: string;
  fullName: string;
  phone?: string;
  email?: string;
  role: AppRoleType;
  roleLabel?: string;
  loginMethod: LoginMethodType;
  isOnline: boolean;
  lastSeenMs: number;
  updatedAt?: string;
}

export type DelegatedActivityCategory =
  | 'member_register'
  | 'member_contact_update'
  | 'member_update'
  | 'member_delete'
  | 'family_contact_update'
  | 'payment_record'
  | 'payment_delete'
  | 'complaint_reply'
  | 'complaint_read'
  | 'complaint_delete'
  | 'reminder_dispatch'
  | 'report_share'
  | 'settings_update';

export interface DelegatedActivityRecord {
  id: string;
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
  createdAtMs: number;
  createdAtIso: string;
}

