/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import {
  loginOrRegisterMemberWithPhone,
  googleSignIn,
  normalizePhoneNumber,
  saveMemberToFirestore,
} from '../firebase';
import { Member } from '../types';
import {
  Phone,
  AlertCircle,
  CheckCircle2,
  Send,
  ArrowRight,
  ShieldCheck,
  Eye,
  EyeOff,
  RefreshCw,
  Compass,
  HeartHandshake,
  Users,
} from 'lucide-react';
import confetti from 'canvas-confetti';

interface MemberLoginViewProps {
  onLoginSuccess: (member: Member) => void;
  onAdminGoogleLoginSuccess?: (user: any) => void;
  lang?: 'am' | 'en';
  initialPhone?: string;
  externalAuthError?: string | null;
}

const PURPOSE_ITEMS_AM = [
  {
    num: '01',
    title: 'የቤተሰብ አንድነትን ማጠናከር',
    desc: 'መላውን የአበሩስ ቤተሰብ በጋራ ፍቅር፣ በመከባበር እና በጽኑ አንድነት ማሰባሰብ።',
  },
  {
    num: '02',
    title: 'ትውልዶችን ማስተሳሰር',
    desc: 'ቀደምት ወላጆችን ከአዲሱ ትውልድ ጋር በታሪክ፣ በባህል እና በዝምድና ሰንሰለት ማገናኘት።',
  },
  {
    num: '03',
    title: 'በደስታና በችግር ጊዜ መረዳዳት',
    desc: 'በማንኛውም የሕይወት ምዕራፍ — በደስታ ማድመቅ፣ በችግርም አለኝታ ሆኖ መደጋገፍ።',
  },
  {
    num: '04',
    title: 'የትምህርት እና የጤና ድጋፎችን ማድረግ',
    desc: 'ለቤተሰብ አባላት ብሩህ ነገን የሚገነቡ የትምህርትና የጤና ድጋፎችን ማመቻቸት።',
  },
];

const VISION_ITEMS_AM = [
  {
    num: '01',
    text: 'ይህን የቤተሰብ አንድነት ማህበር በሂደት ወደ አክሲዮን ማህበርነት ማሸጋገር።',
  },
  {
    num: '02',
    text: 'አሁን ያለውንና ቀጣይ ትውልድን የማህበራዊ እና የኢኮኖሚያዊ ተጠቃሚ ማድረግ።',
  },
  {
    num: '03',
    text: 'ተበታትኖ እና ሳይተዋወቅ የኖረውን የቤተሰብ አባላት በመሰብሰብ የደስታና የሀዘን ተካፋይ ማድረግ።',
  },
  {
    num: '04',
    text: 'በቀጣይ የሚወለዱ የቤተሰብ አባላት ትውልዶችን ተከታትሎ በመመዝገብ አሁን ባለው ትውልድ ላይ የደረሰውን መበታተንና እርስ በርስ መረሳሳት በቀጣይ ትውልድ ላይ እንዳይደርስ መከላከል።',
  },
];

const PURPOSE_ITEMS_EN = [
  {
    num: '01',
    title: 'Strengthening Family Unity',
    desc: 'Uniting the entire Abarrus lineage through shared affection, respect, and solidarity.',
  },
  {
    num: '02',
    title: 'Connecting Generations',
    desc: 'Bridging elders and rising generations in living heritage and kinship.',
  },
  {
    num: '03',
    title: 'Mutual Support in Joy & Hardship',
    desc: 'Standing together in celebration and offering steadfast support in times of need.',
  },
  {
    num: '04',
    title: 'Education & Health Support',
    desc: 'Empowering family members through meaningful educational and healthcare initiatives.',
  },
];

const VISION_ITEMS_EN = [
  {
    num: '01',
    text: 'Gradually transforming this family unity association into a sustainable share company (አክሲዮን ማህበር).',
  },
  {
    num: '02',
    text: 'Empowering both current and future generations socially and economically.',
  },
  {
    num: '03',
    text: 'Reuniting dispersed family members who have grown apart so everyone shares in joys and sorrows together.',
  },
  {
    num: '04',
    text: 'Continuously registering newborn generations so that separation and forgetting one another never repeat in the future.',
  },
];

export const MemberLoginView: React.FC<MemberLoginViewProps> = ({
  onLoginSuccess,
  onAdminGoogleLoginSuccess,
  lang = 'am',
  externalAuthError = null,
}) => {
  const [activeTab, setActiveTab] = useState<'member' | 'admin'>('member');

  // Member Login Inputs - must start completely empty
  const [phoneInput, setPhoneInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Image resilience state
  const [logoError, setLogoError] = useState(false);
  const [photo1Error, setPhoto1Error] = useState(false);
  const [photo2Error, setPhoto2Error] = useState(false);

  // Status & Feedback
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);

  const isEn = lang === 'en';
  const displayedError = errorMessage || externalAuthError;
  const purposeItems = isEn ? PURPOSE_ITEMS_EN : PURPOSE_ITEMS_AM;
  const visionItems = isEn ? VISION_ITEMS_EN : VISION_ITEMS_AM;

  // Handle Member Login with Phone + Default 4-digit password
  const handleMemberLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = normalizePhoneNumber(phoneInput.trim());
    if (!clean) return;

    setIsLoading(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const result = await loginOrRegisterMemberWithPhone(clean, passwordInput.trim());

      if (!result.member.phone) {
        result.member.phone = clean;
        (result.member as any).phoneNumber = clean;
      }
      if (result.member.authUid !== result.user.uid) {
        result.member.authUid = result.user.uid;
        await saveMemberToFirestore(result.member);
      }

      try {
        confetti({
          particleCount: 50,
          spread: 60,
          origin: { y: 0.6 },
          colors: ['#134736', '#EA6A15', '#196A9E'],
        });
      } catch {}

      if (result.isNewRegistration) {
        setSuccessNotice(
          isEn
            ? 'Welcome! Your account has been registered with default password (last 4 digits).'
            : 'እንኳን ደህና መጡ! አካውንትዎ በነባሪ የይለፍ ቃል (የስልክዎ የመጨረሻ 4 አሃዞች) ተመዝግቧል።'
        );
      } else {
        setSuccessNotice(
          isEn ? `Welcome back, ${result.member.fullName}!` : `እንኳን ደህና መጡ ${result.member.fullName}!`
        );
      }

      setTimeout(() => {
        onLoginSuccess(result.member);
      }, 700);
    } catch (err: any) {
      console.error('Member login error:', err);
      setErrorMessage(
        err.message ||
          (isEn
            ? 'Login failed. Please verify your phone number and password.'
            : 'መግባት አልተቻለም። እባክዎ ስልክ ቁጥርዎን እና የይለፍ ቃልዎን ያረጋግጡ።')
      );
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Admin Google Sign-In
  const handleGoogleSignIn = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    setSuccessNotice(null);

    try {
      const res = await googleSignIn();
      if (res?.user) {
        try {
          confetti({
            particleCount: 50,
            spread: 70,
            origin: { y: 0.6 },
            colors: ['#134736', '#EA6A15', '#196A9E'],
          });
        } catch {}

        setSuccessNotice(
          isEn
            ? `Google account signed in (${res.user.email}). Verifying permissions...`
            : `በGoogle አካውንት ገብተዋል (${res.user.email})፤ ፍቃድዎ እየተረጋገጠ ነው...`
        );

        setTimeout(() => {
          if (onAdminGoogleLoginSuccess) {
            onAdminGoogleLoginSuccess(res.user);
          }
        }, 400);
      }
    } catch (err: any) {
      console.error('Google sign in error:', err);
      if (err?.code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'vercel.app';
        setErrorMessage(
          isEn
            ? `This domain (${host}) is not listed in Firebase Authentication -> Authorized domains.`
            : `ይህ ዶሜይን (${host}) በFirebase Console -> Authentication -> Settings -> Authorized domains ውስጥ ስላልተጨመረ Google መግቢያ ተገድቧል።`
        );
      } else {
        setErrorMessage(
          err.message ||
            (isEn ? 'Google Sign-In failed. Please try again.' : 'በGoogle መግባት አልተሳካም። እባክዎ እንደገና ይሞክሩ።')
        );
      }
    } finally {
      setIsLoading(false);
    }
  };

  const cleanDigits = phoneInput.replace(/\D/g, '');
  const suggestedDefaultPass = cleanDigits.length >= 4 ? cleanDigits.slice(-4) : '••••';

  return (
    <div className="w-full py-2 sm:py-4 page-fade-in">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* RIGHT COLUMN (Mobile first for instant access): AUTHENTICATION PORTAL */}
        <div className="order-1 lg:order-2 lg:col-span-5 lg:sticky lg:top-6">
          <div className="bg-[#FFFDF8] rounded-2xl border border-[#134736]/20 shadow-xl overflow-hidden">
            {/* Logo-inspired Header Banner: Deep Forest Green -> Vibrant Blue + Vibrant Orange Seam */}
            <div className="bg-gradient-to-br from-[#0F3A2C] via-[#134736] to-[#196A9E] text-white px-6 py-5 border-b-4 border-[#EA6A15]">
              <div className="flex items-center gap-4">
                <div className="w-16 h-16 rounded-full p-0.5 bg-gradient-to-tr from-[#EA6A15] via-[#F6A142] to-[#196A9E] shadow-md shrink-0">
                  {!logoError ? (
                    <img
                      src="/abarrus_logo.jpg"
                      alt={isEn ? 'Abarrus Unity Association Logo' : 'የአበሩስ አንድነት ማህበር አርማ'}
                      referrerPolicy="no-referrer"
                      onError={() => setLogoError(true)}
                      className="w-full h-full rounded-full object-cover bg-[#FBF5E8]"
                    />
                  ) : (
                    <div className="w-full h-full rounded-full bg-[#FBF5E8] text-[#134736] flex items-center justify-center font-black text-xl">
                      አበ
                    </div>
                  )}
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold tracking-wide text-[#FBC58D]">
                    {isEn ? 'Official Member & Admin Portal' : 'ይፋዊ የአባላትና የአስተዳደር ገጽ'}
                  </p>
                  <h2 className="text-xl font-extrabold text-white leading-snug mt-0.5">
                    {isEn ? 'Abarrus Portal Login' : 'የአበሩስ አንድነት ማህበር መግቢያ'}
                  </h2>
                  <p className="text-xs text-[#E4F2FA] mt-0.5">
                    {isEn ? 'Asya Mesud Family App' : 'አሲያ መስኡድ የቤተሰብ መተግበሪያ'}
                  </p>
                </div>
              </div>
            </div>

            <div className="p-5 sm:p-6 space-y-5">
              {/* Dual Segmented Tabs: Member Login vs Google Sign-In */}
              <div
                role="tablist"
                aria-label={isEn ? 'Login method' : 'የመግቢያ ዘዴ'}
                className="grid grid-cols-2 gap-1.5 p-1 bg-[#F3E8D0] rounded-xl border border-[#134736]/12"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'member'}
                  onClick={() => {
                    setActiveTab('member');
                    setErrorMessage(null);
                    setSuccessNotice(null);
                  }}
                  className={`min-h-[42px] py-2 px-3 text-xs font-extrabold rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#134736] ${
                    activeTab === 'member'
                      ? 'bg-[#134736] text-white shadow-xs'
                      : 'text-[#134736] hover:bg-[#FFFDF8]/70'
                  }`}
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span>{isEn ? 'Member Login' : 'የአባላት መግቢያ'}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'admin'}
                  onClick={() => {
                    setActiveTab('admin');
                    setErrorMessage(null);
                    setSuccessNotice(null);
                  }}
                  className={`min-h-[42px] py-2 px-3 text-xs font-extrabold rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#196A9E] ${
                    activeTab === 'admin'
                      ? 'bg-[#196A9E] text-white shadow-xs'
                      : 'text-[#144E75] hover:bg-[#FFFDF8]/70'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>{isEn ? 'Google Sign-In' : 'Google Sign-In (አድሚን)'}</span>
                </button>
              </div>

              {/* Feedback messages */}
              {displayedError && (
                <div
                  role="alert"
                  className="p-3.5 bg-rose-50 border border-rose-300 rounded-xl text-xs text-rose-900 flex items-start gap-2.5 animate-in fade-in"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-700" />
                  <span className="leading-relaxed font-semibold">{displayedError}</span>
                </div>
              )}

              {successNotice && (
                <div
                  role="status"
                  className="p-3.5 bg-[#ECF7F1] border border-[#134736]/30 rounded-xl text-xs text-[#0F3A2C] flex items-start gap-2.5 animate-in fade-in"
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#134736]" />
                  <span className="leading-relaxed font-semibold">{successNotice}</span>
                </div>
              )}

              {/* TAB 1: MEMBER LOGIN WITH PHONE & DEFAULT 4-DIGIT PASSWORD */}
              {activeTab === 'member' ? (
                <form onSubmit={handleMemberLogin} className="space-y-4">
                  <div>
                    <label
                      htmlFor="member-phone-input"
                      className="text-xs font-extrabold text-[#134736] block mb-1.5"
                    >
                      {isEn ? 'Phone Number:' : 'ስልክ ቁጥር (Phone Number)፡'}
                    </label>
                    <div className="relative">
                      <input
                        id="member-phone-input"
                        type="tel"
                        inputMode="tel"
                        required
                        placeholder={
                          isEn ? 'e.g. 0912345678 or +966501234567' : 'ለምሳሌ፦ 0912345678 ወይም +966501234567'
                        }
                        value={phoneInput}
                        onChange={(e) => setPhoneInput(e.target.value)}
                        className="w-full text-sm font-mono font-semibold bg-[#FBF5E8] border border-[#134736]/25 rounded-xl py-3 pl-3.5 pr-10 text-[#132A22] placeholder:text-[#6B6251] focus:ring-2 focus:ring-[#196A9E] focus:border-[#196A9E] outline-none transition-colors"
                      />
                      <Phone className="w-4 h-4 text-[#196A9E] absolute right-3.5 top-3.5" />
                    </div>
                    <p className="text-[11px] text-[#4E4739] mt-1.5 leading-relaxed font-medium">
                      {isEn
                        ? 'In Ethiopia, enter starting with 09... From abroad, include your country code (e.g. +966...)'
                        : 'ኢትዮጵያ ውስጥ ካሉ በ09... ይጻፉ። ከውጭ ሀገር ካሉ የአገር ኮድዎን ጨምረው ይጻፉ (ለምሳሌ +966...)'}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="member-password-input"
                        className="text-xs font-extrabold text-[#134736]"
                      >
                        {isEn
                          ? 'Password (Default: Last 4 digits):'
                          : 'የይለፍ ቃል (ነባሪ፦ የመጨረሻ 4 አሃዞች)፡'}
                      </label>
                      {phoneInput.trim().length >= 4 && (
                        <span className="text-[11px] font-mono font-extrabold text-[#B84304]">
                          ነባሪ፦ {suggestedDefaultPass}
                        </span>
                      )}
                    </div>
                    <div className="relative">
                      <input
                        id="member-password-input"
                        type={showPassword ? 'text' : 'password'}
                        placeholder={
                          isEn
                            ? `Last 4 digits (e.g. ${suggestedDefaultPass})`
                            : `የስልክዎ የመጨረሻ 4 አሃዞች (ለምሳሌ፦ ${suggestedDefaultPass})`
                        }
                        value={passwordInput}
                        onChange={(e) => setPasswordInput(e.target.value)}
                        className="w-full text-sm font-mono font-semibold bg-[#FBF5E8] border border-[#134736]/25 rounded-xl py-3 pl-3.5 pr-11 text-[#132A22] placeholder:text-[#6B6251] focus:ring-2 focus:ring-[#196A9E] focus:border-[#196A9E] outline-none transition-colors"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-3 top-2.5 p-1 text-[#196A9E] hover:text-[#134736] cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                    <p className="text-[11px] text-[#4E4739] mt-1.5 leading-relaxed font-medium">
                      {isEn
                        ? 'First-time login? Your account is created automatically using the last 4 digits of your phone number.'
                        : 'ለመጀመሪያ ጊዜ ሲገቡ ማህበሩ በስልክዎ የመጨረሻ 4 አሃዞች አካውንትዎን በራስ-ሰር ያዘጋጅልዎታል።'}
                    </p>
                  </div>

                  <button
                    type="submit"
                    disabled={isLoading || !phoneInput.trim()}
                    className="w-full min-h-[46px] py-3 px-5 bg-[#134736] hover:bg-[#0D3528] text-white text-sm font-extrabold rounded-xl shadow-md hover:shadow-lg transition-all cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#EA6A15]"
                  >
                    {isLoading ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-[#F8A24A]" />
                        <span>{isEn ? 'Authenticating...' : 'እየተረጋገጠ ነው...'}</span>
                      </>
                    ) : (
                      <>
                        <span>{isEn ? 'Log In / Register' : 'ግባ / ተመዝገብ'}</span>
                        <ArrowRight className="w-4 h-4 text-[#F8A24A]" />
                      </>
                    )}
                  </button>
                </form>
              ) : (
                /* TAB 2: GOOGLE SIGN-IN FOR ADMIN */
                <div className="space-y-4">
                  <div className="p-4 bg-[#FBF5E8] rounded-xl border border-[#196A9E]/25 text-xs text-[#132A22] space-y-1.5">
                    <div className="flex items-center gap-2 font-extrabold text-[#14517A]">
                      <ShieldCheck className="w-4 h-4 text-[#196A9E] shrink-0" />
                      <span>
                        {isEn
                          ? 'Authorized Association Admin Access'
                          : 'የአበሩስ አንድነት ማህበር አስተዳዳሪ መግቢያ'}
                      </span>
                    </div>
                    <p className="leading-relaxed text-[#3F3A2F] font-medium">
                      {isEn
                        ? 'Sign in using the Master Admin account or any Google account granted a role by the Admin.'
                        : 'በዋና አስተዳዳሪ ወይም በአድሚን የስራ ሚና/ፍቃድ በተሰጠው የGoogle አካውንት ይግቡ።'}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={handleGoogleSignIn}
                    disabled={isLoading}
                    className="w-full min-h-[46px] py-3 px-4 bg-white hover:bg-[#FBF5E8] text-[#132A22] border-2 border-[#196A9E]/40 hover:border-[#196A9E] rounded-xl font-extrabold text-sm shadow-xs flex items-center justify-center gap-3 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#196A9E]"
                  >
                    {isLoading ? (
                      <>
                        <RefreshCw className="w-4 h-4 animate-spin text-[#196A9E]" />
                        <span>{isEn ? 'Connecting to Google...' : 'ወደ Google በመገናኘት ላይ...'}</span>
                      </>
                    ) : (
                      <>
                        <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                          <path
                            fill="#4285F4"
                            d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                          />
                          <path
                            fill="#34A853"
                            d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                          />
                          <path
                            fill="#EA4335"
                            d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                          />
                        </svg>
                        <span>{isEn ? 'Sign In with Google' : 'በGoogle አካውንት ግባ'}</span>
                      </>
                    )}
                  </button>
                </div>
              )}

              {/* Telegram Helper Notice */}
              <div className="pt-4 border-t border-[#134736]/12">
                <div className="p-3.5 bg-[#F4E9D2]/70 rounded-xl border border-[#EA6A15]/25 text-xs space-y-1.5">
                  <div className="flex items-center gap-2 text-[#134736] font-extrabold">
                    <Send className="w-4 h-4 text-[#196A9E] shrink-0" />
                    <span>
                      {isEn
                        ? 'Need help or your login link?'
                        : 'እርዳታ ወይም የመግቢያ ሊንክ ይፈልጋሉ?'}
                    </span>
                  </div>
                  <p className="leading-relaxed text-[#3F3A2F] font-medium">
                    {isEn
                      ? 'Open our official Telegram bot and send /start, or sign in directly using your registered phone number.'
                      : 'በቴሌግራም ቦት (/start) የተላከሎትን ሊንክ በቀጥታ በመጫን ወይም የተመዘገበበትን ስልክ ቁጥር በማስገባት በቀላሉ መግባት ይችላሉ።'}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* LEFT COLUMN: HERITAGE STORYTELLING, PHOTOS, PURPOSE (ዓላማ) & VISION (ራዕይ) */}
        <div className="order-2 lg:order-1 lg:col-span-7 space-y-6">
          {/* 1. Heritage Masthead on Deep Forest Green + Vibrant Blue + Orange Radiance */}
          <section className="rounded-2xl overflow-hidden border border-[#134736]/20 shadow-lg bg-[#FFFDF8]">
            <div className="h-1.5 w-full bg-gradient-to-r from-[#134736] via-[#196A9E] to-[#EA6A15]" />

            <div className="p-5 sm:p-7 bg-gradient-to-br from-[#FFFDF8] via-[#FBF5E8] to-[#F3E9D2]/70">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 sm:gap-5">
                <div className="w-20 h-20 rounded-full p-1 bg-gradient-to-br from-[#196A9E] via-[#134736] to-[#EA6A15] shadow-md shrink-0">
                  {!logoError ? (
                    <img
                      src="/abarrus_logo.jpg"
                      alt={isEn ? 'Abarrus Unity Association Crest' : 'የአበሩስ አንድነት ማህበር አርማ'}
                      referrerPolicy="no-referrer"
                      onError={() => setLogoError(true)}
                      className="w-full h-full rounded-full object-cover bg-[#FBF5E8]"
                    />
                  ) : (
                    <div className="w-full h-full rounded-full bg-[#134736] text-[#FBF5E8] flex items-center justify-center font-black text-2xl">
                      አበ
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-[#B84304]">
                    <span>{isEn ? 'Family Heritage' : 'የቤተሰብ ቅርስ'}</span>
                    <span aria-hidden="true" className="text-[#196A9E]">·</span>
                    <span className="text-[#14517A]">
                      {isEn ? 'Generational Unity' : 'የትውልድ አንድነት'}
                    </span>
                    <span aria-hidden="true" className="text-[#134736]">·</span>
                    <span className="text-[#134736]">
                      {isEn ? 'Since Hamle 2018 E.C.' : 'ሀምሌ 2018 ዓ.ም'}
                    </span>
                  </div>

                  <h1 className="text-2xl sm:text-3xl font-extrabold text-[#134736] tracking-tight text-balance">
                    {isEn ? 'Abarrus Unity Association' : 'የአበሩስ አንድነት ማህበር'}
                  </h1>

                  <p className="text-sm text-[#3F3A2F] leading-relaxed max-w-2xl font-medium">
                    {isEn
                      ? 'A living covenant of family love, mutual care, and shared prosperity — linking past, present, and coming generations.'
                      : 'ትናንትን በፍቅር፣ ዛሬን በመረዳዳት፣ ነገን ደግሞ በጠንካራ ኢኮኖሚያዊና ማህበራዊ ትስስር የሚያገናኝ የቤተሰብ አንድነት ቃል ኪዳን።'}
                  </p>
                </div>
              </div>

              {/* 2. Authentic Community Gathering Photo Duo */}
              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <figure className="relative rounded-xl overflow-hidden border border-[#134736]/20 bg-[#134736] aspect-[4/3] shadow-sm group">
                  {!photo1Error ? (
                    <img
                      src="/assets/aistudio/20261129_175902_3b21f9b2.jpg"
                      alt={
                        isEn
                          ? 'Abarrus mothers and sisters gathered over traditional Ethiopian coffee fellowship'
                          : 'የአበሩስ ቤተሰብ እናቶችና እህቶች በቡና እና በፍቅር መሰባሰብ'
                      }
                      referrerPolicy="no-referrer"
                      onError={() => setPhoto1Error(true)}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-[#FBF5E8]">
                      <HeartHandshake className="w-8 h-8 text-[#F8A24A] mb-2" />
                      <span className="text-xs font-bold">የቤተሰብ ፍቅርና የቡና ቁርኝት</span>
                    </div>
                  )}
                  <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B2D22]/90 via-[#0B2D22]/55 to-transparent p-3.5 pt-10">
                    <p className="text-xs font-extrabold text-[#FFFDF8] leading-snug">
                      {isEn
                        ? 'Warmth & Sisterhood'
                        : 'የቤተሰብ ፍቅርና የቡና ቁርኝት'}
                    </p>
                    <p className="text-[11px] text-[#F9D3A5] font-medium mt-0.5">
                      {isEn
                        ? 'Sharing joy, tradition, and lifelong care'
                        : 'በደስታና በችግር ጊዜ አብሮነት'}
                    </p>
                  </figcaption>
                </figure>

                <figure className="relative rounded-xl overflow-hidden border border-[#196A9E]/25 bg-[#14517A] aspect-[4/3] shadow-sm group">
                  {!photo2Error ? (
                    <img
                      src="/assets/aistudio/20261129_175936_0d848fbc.jpg"
                      alt={
                        isEn
                          ? 'Multi-generational Abarrus family council uniting elders and youth'
                          : 'የአበሩስ ታላላቅ አባቶች፣ እናቶችና ወጣቶች የጋራ የቤተሰብ ስብሰባ'
                      }
                      referrerPolicy="no-referrer"
                      onError={() => setPhoto2Error(true)}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-4 text-center text-[#FBF5E8]">
                      <Users className="w-8 h-8 text-[#F8A24A] mb-2" />
                      <span className="text-xs font-bold">የትውልዶች የጋራ መሰባሰብ</span>
                    </div>
                  )}
                  <figcaption className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0D334D]/90 via-[#0D334D]/55 to-transparent p-3.5 pt-10">
                    <p className="text-xs font-extrabold text-[#FFFDF8] leading-snug">
                      {isEn
                        ? 'Generations United'
                        : 'የትውልዶች መሰባሰብና ምክክር'}
                    </p>
                    <p className="text-[11px] text-[#CFE9FA] font-medium mt-0.5">
                      {isEn
                        ? 'Elders and youth walking forward together'
                        : 'አባቶች፣ እናቶችና ወጣቶች በአንድ መድረክ'}
                    </p>
                  </figcaption>
                </figure>
              </div>
            </div>
          </section>

          {/* 3. Woven Institutional Charter: Purpose (ሀ) & Vision (ለ) */}
          <section className="rounded-2xl bg-[#FFFDF8] border border-[#134736]/20 shadow-md overflow-hidden">
            <div className="p-5 sm:p-7 space-y-6">
              {/* Purpose Section (ሀ) ዓላማ) */}
              <div className="space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-3 border-b border-[#134736]/15">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-[#134736] text-[#F8A24A] flex items-center justify-center shrink-0">
                      <HeartHandshake className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[11px] font-extrabold text-[#B84304]">
                        {isEn ? 'Part A · Core Charter' : 'ሀ) የማህበሩ ዓላማ'}
                      </p>
                      <h2 className="text-lg sm:text-xl font-extrabold text-[#134736]">
                        {isEn ? 'Our Purpose & Pillars of Solidarity' : 'ማህበሩ የተቋቋመበት ዓላማ'}
                      </h2>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {purposeItems.map((item) => (
                    <div
                      key={item.num}
                      className="p-4 rounded-xl bg-[#FBF5E8] border border-[#134736]/12 space-y-1.5"
                    >
                      <div className="flex items-baseline gap-2.5">
                        <span className="font-mono tabular-nums text-sm font-black text-[#D6570A]">
                          {item.num}.
                        </span>
                        <h3 className="text-sm font-extrabold text-[#134736] leading-snug">
                          {item.title}
                        </h3>
                      </div>
                      <p className="text-xs text-[#3F3A2F] leading-relaxed pl-7 font-medium">
                        {item.desc}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {/* Hairline Editorial Bridge */}
              <div className="border-t border-[#134736]/15 pt-5">
                {/* Vision Section (ለ) ራዕይ) */}
                <div className="space-y-4">
                  <div className="flex items-center gap-2.5 pb-3 border-b border-[#196A9E]/20">
                    <div className="w-9 h-9 rounded-xl bg-[#196A9E] text-white flex items-center justify-center shrink-0">
                      <Compass className="w-5 h-5 text-[#FBC58D]" />
                    </div>
                    <div>
                      <p className="text-[11px] font-extrabold text-[#14517A]">
                        {isEn ? 'Part B · Long-Term Horizon' : 'ለ) የማህበሩ ራዕይ'}
                      </p>
                      <h2 className="text-lg sm:text-xl font-extrabold text-[#134736]">
                        {isEn ? 'Our Vision for Coming Generations' : 'ለዛሬና ለቀጣይ ትውልድ የምናልመው ራዕይ'}
                      </h2>
                    </div>
                  </div>

                  <ol className="divide-y divide-[#134736]/12">
                    {visionItems.map((v) => (
                      <li key={v.num} className="py-3 first:pt-1 last:pb-1 flex items-start gap-3">
                        <span className="font-mono tabular-nums text-sm font-black text-[#196A9E] mt-0.5 shrink-0">
                          {v.num}.
                        </span>
                        <p className="text-xs sm:text-[13px] text-[#132A22] leading-relaxed font-semibold">
                          {v.text}
                        </p>
                      </li>
                    ))}
                  </ol>
                </div>
              </div>

              {/* Quiet Closing Covenant Line */}
              <div className="pt-4 border-t border-[#EA6A15]/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <p className="font-bold text-[#134736]">
                  {isEn
                    ? 'Together in heritage, education, health, and shared prosperity.'
                    : 'በአንድነት፣ በመረዳዳት እና በትውልድ ትስስር — ወደ ዘላቂ የጋራ ብልጽግና።'}
                </p>
                <span className="font-mono font-extrabold text-[#B84304] whitespace-nowrap">
                  {isEn ? 'Abarrus Unity Association' : 'የአበሩስ አንድነት ማህበር'}
                </span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
