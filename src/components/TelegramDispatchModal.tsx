/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Send,
  Phone,
  MessageSquare,
  Copy,
  Check,
  ExternalLink,
  Smartphone,
  Share2,
  FileText,
  Link2,
  Layers,
} from 'lucide-react';
import {
  copyToClipboardSafe,
  getTelegramPhoneUrl,
  getSmsUrl,
  normalizeEthiopianPhone,
  MemberSendMode,
} from '../utils/telegramShare';

interface TelegramDispatchModalProps {
  recipientName: string;
  recipientRole: string; // e.g. "አባል" or "የቤተሰብ ወኪል" or "ስራ አስፈፃሚ" or "ፋይናንስ ሀላፊ"
  initialPhone: string;
  initialTelegram?: string;
  messageText: string;
  directUrl: string;
  reportOnlyText?: string;
  linkOnlyText?: string;
  bothText?: string;
  defaultSendMode?: MemberSendMode;
  onClose: () => void;
  onActionLogged?: (info: {
    channel: string;
    recipientName: string;
    recipientRole: string;
    phone: string;
    sendMode: MemberSendMode;
  }) => void;
}

export const TelegramDispatchModal: React.FC<TelegramDispatchModalProps> = ({
  recipientName,
  recipientRole,
  initialPhone,
  initialTelegram: _initialTelegram,
  messageText,
  directUrl,
  reportOnlyText,
  linkOnlyText,
  bothText,
  defaultSendMode = 'both',
  onClose,
  onActionLogged,
}) => {
  const hasSendModeOptions = Boolean(reportOnlyText !== undefined || linkOnlyText !== undefined);
  const [phoneNumber, setPhoneNumber] = useState(initialPhone || '');
  const [sendMode, setSendMode] = useState<MemberSendMode>(defaultSendMode);
  const [copiedText, setCopiedText] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const loggedChannelsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setSendMode(defaultSendMode);
    loggedChannelsRef.current.clear();
  }, [defaultSendMode, messageText, recipientName]);

  const recordChannelAction = (channel: string) => {
    if (!onActionLogged) return;
    const key = `${channel}_${sendMode}`;
    if (loggedChannelsRef.current.has(key)) return;
    loggedChannelsRef.current.add(key);
    onActionLogged({
      channel,
      recipientName,
      recipientRole,
      phone: phoneNumber || initialPhone || '',
      sendMode,
    });
  };

  const activeMessageText = hasSendModeOptions
    ? sendMode === 'report_only'
      ? reportOnlyText || messageText
      : sendMode === 'link_only'
      ? linkOnlyText || directUrl
      : bothText || messageText
    : messageText;

  const cleanPhone = normalizeEthiopianPhone(phoneNumber);
  const tgPhoneUrl = cleanPhone
    ? `https://t.me/${cleanPhone}?text=${encodeURIComponent(activeMessageText)}`
    : getTelegramPhoneUrl(cleanPhone);
  const smsUrl = getSmsUrl(cleanPhone || phoneNumber, activeMessageText);
  const shareTgUrl =
    hasSendModeOptions && sendMode === 'report_only'
      ? `https://t.me/share/url?text=${encodeURIComponent(activeMessageText)}`
      : `https://t.me/share/url?url=${encodeURIComponent(directUrl)}&text=${encodeURIComponent(activeMessageText)}`;

  const handleCopyText = async () => {
    const ok = await copyToClipboardSafe(activeMessageText);
    if (ok) {
      recordChannelAction('Copy Report Text');
      setCopiedText(true);
      setTimeout(() => setCopiedText(false), 2000);
    }
  };

  const handleCopyLink = async () => {
    const ok = await copyToClipboardSafe(directUrl);
    if (ok) {
      recordChannelAction('Copy Portal Link');
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  };

  const modeHelperText =
    sendMode === 'report_only'
      ? 'የክፍያ ሪፖርቱን ብቻ በTelegram ይልካል (ያለ መግቢያ ሊንክ)'
      : sendMode === 'link_only'
      ? 'የመግቢያ ሊንኩን፣ User ID እና የይለፍ ቃል መመሪያን ብቻ ይልካል'
      : 'ሙሉውን ሪፖርት፣ ሊንክ እና የመግቢያ መረጃ አብሮ ይልካል';

  const modePreviewBadge =
    sendMode === 'report_only'
      ? 'ሪፖርት ብቻ'
      : sendMode === 'link_only'
      ? 'ሊንክና መግቢያ ብቻ'
      : 'ሁለቱንም (ሪፖርት + ሊንክ)';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto no-print">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden border border-neutral-200 animate-in fade-in zoom-in-95 duration-150 my-auto">
        {/* Header */}
        <div className="bg-gradient-to-r from-emerald-900 to-teal-900 text-white px-5 py-4 flex items-center justify-between">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-amber-400 text-emerald-950 flex items-center justify-center font-bold shadow-xs shrink-0">
              <Send className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="font-extrabold text-sm sm:text-base leading-tight truncate">
                ሪፖርት በTelegram / ስልክ ቁጥር መላኪያ
              </h3>
              <p className="text-[11px] text-emerald-200 truncate">
                ለ{recipientName} ({recipientRole})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ዝጋ"
            className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Send Option Selector (Report Only / Link Only / Both) */}
          {hasSendModeOptions && (
            <div className="bg-neutral-50 p-3.5 rounded-xl border border-neutral-200 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-neutral-900">
                  የመላኪያ አማራጭ ይምረጡ (ምን ይላክ?)
                </span>
                <span className="text-[11px] font-bold text-emerald-800">
                  {modePreviewBadge}
                </span>
              </div>

              <div
                role="group"
                aria-label="የመላኪያ አማራጭ"
                className="grid grid-cols-3 gap-1.5 p-1 bg-neutral-200/80 rounded-xl"
              >
                <button
                  type="button"
                  aria-pressed={sendMode === 'report_only'}
                  onClick={() => setSendMode('report_only')}
                  className={`min-h-[42px] px-2.5 py-2 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    sendMode === 'report_only'
                      ? 'bg-[#155544] text-white shadow-xs'
                      : 'text-neutral-800 hover:bg-white/70'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                  <span>ሪፖርት ብቻ</span>
                </button>

                <button
                  type="button"
                  aria-pressed={sendMode === 'link_only'}
                  onClick={() => setSendMode('link_only')}
                  className={`min-h-[42px] px-2.5 py-2 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    sendMode === 'link_only'
                      ? 'bg-[#517DA2] text-white shadow-xs'
                      : 'text-neutral-800 hover:bg-white/70'
                  }`}
                >
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span>ሊንክ ብቻ</span>
                </button>

                <button
                  type="button"
                  aria-pressed={sendMode === 'both'}
                  onClick={() => setSendMode('both')}
                  className={`min-h-[42px] px-2.5 py-2 rounded-lg text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-700 ${
                    sendMode === 'both'
                      ? 'bg-[#83257B] text-white shadow-xs'
                      : 'text-neutral-800 hover:bg-white/70'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5 shrink-0" />
                  <span>ሁለቱንም</span>
                </button>
              </div>

              <p className="text-[11px] font-semibold text-neutral-700">
                {modeHelperText}
              </p>
            </div>
          )}

          {/* Phone Number Input for Admin Command */}
          <div className="bg-neutral-50 p-3.5 rounded-xl border border-neutral-200 space-y-2">
            <label className="flex items-center justify-between text-xs font-bold text-neutral-800">
              <span className="flex items-center gap-1.5">
                <Smartphone className="w-4 h-4 text-emerald-700" />
                የተቀባዩ ስልክ ቁጥር (Phone Number)፡
              </span>
              <span className="text-[10px] font-normal text-neutral-500">በአድሚን ትእዛዝ የሚቀየር</span>
            </label>
            <div className="relative">
              <input
                type="tel"
                inputMode="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="ለምሳሌ፡ 0911234567 ወይም +966..."
                className="w-full pl-9 pr-3 py-2 text-xs font-mono font-bold bg-white rounded-lg border border-neutral-300 focus:outline-none focus:ring-2 focus:ring-emerald-700"
              />
              <Phone className="w-4 h-4 text-neutral-400 absolute left-2.5 top-2.5" />
            </div>
            {cleanPhone && (
              <p className="text-[11px] text-emerald-800 font-semibold flex items-center gap-1">
                <Check className="w-3.5 h-3.5 text-emerald-600" />
                የተረጋገጠ የኢትዮጵያ ቁጥር፡ <span className="font-mono">{cleanPhone}</span>
              </p>
            )}
          </div>

          {/* Action Dispatch Buttons */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-neutral-700">ለመላክ አማራጭ ይምረጡ፡</p>

            {/* 1. Direct Telegram by Phone */}
            <a
              href={tgPhoneUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => recordChannelAction('Telegram Direct Phone')}
              className="w-full flex items-center justify-between p-3 rounded-xl bg-sky-600 hover:bg-sky-500 text-white font-bold text-xs transition-colors shadow-xs group cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Send className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                <div className="text-left">
                  <span className="block leading-tight">በስልክ ቁጥር ወደ Telegram ላክ</span>
                  <span className="text-[10px] text-sky-100 font-normal">
                    {cleanPhone ? `${cleanPhone} ላይ ቴሌግራም ይከፍታል` : 'ቴሌግራም ይከፍታል'}
                  </span>
                </div>
              </div>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" />
            </a>

            {/* 2. Telegram Share with Prefilled Text */}
            <a
              href={shareTgUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => recordChannelAction('Telegram Share')}
              className="w-full flex items-center justify-between p-3 rounded-xl bg-emerald-800 hover:bg-emerald-700 text-white font-bold text-xs transition-colors shadow-xs group cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Share2 className="w-4 h-4 group-hover:scale-105 transition-transform" />
                <div className="text-left">
                  <span className="block leading-tight">በTelegram መተግበሪያ ሼር አድርግ</span>
                  <span className="text-[10px] text-emerald-200 font-normal">
                    {hasSendModeOptions ? modeHelperText : 'ሙሉውን ሪፖርትና ሊንክ ይዞ በTelegram ይልካል'}
                  </span>
                </div>
              </div>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" />
            </a>

            {/* 3. Direct SMS */}
            <a
              href={smsUrl}
              onClick={() => recordChannelAction('SMS')}
              className="w-full flex items-center justify-between p-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-emerald-950 font-bold text-xs transition-colors shadow-xs group cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <MessageSquare className="w-4 h-4" />
                <div className="text-left">
                  <span className="block leading-tight">በቀጥታ በSMS (የስልክ መልእክት) ላክ</span>
                  <span className="text-[10px] text-amber-950/80 font-normal">
                    የስልኩን መደበኛ SMS መተግበሪያ ይከፍታል
                  </span>
                </div>
              </div>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" />
            </a>
          </div>

          {/* Copy Tools */}
          <div className="grid grid-cols-2 gap-2 pt-1 border-t border-neutral-200">
            <button
              type="button"
              onClick={handleCopyText}
              className="py-2.5 px-3 rounded-xl bg-neutral-100 hover:bg-neutral-200 text-neutral-800 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              {copiedText ? (
                <>
                  <Check className="w-4 h-4 text-emerald-600" />
                  <span>ተቀድቷል (Copied!)</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4 text-neutral-600" />
                  <span>{hasSendModeOptions ? 'የተመረጠውን ኮፒ አድርግ' : 'ሙሉ ጽሑፉን ኮፒ አድርግ'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCopyLink}
              className="py-2.5 px-3 rounded-xl bg-neutral-100 hover:bg-neutral-200 text-neutral-800 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
            >
              {copiedLink ? (
                <>
                  <Check className="w-4 h-4 text-emerald-600" />
                  <span>ሊንኩ ተቀድቷል!</span>
                </>
              ) : (
                <>
                  <ExternalLink className="w-4 h-4 text-neutral-600" />
                  <span>ሊንኩን ብቻ ኮፒ አድርግ</span>
                </>
              )}
            </button>
          </div>

          {/* Message Preview */}
          <div className="bg-neutral-50 rounded-xl p-3 border border-neutral-200">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[10px] font-bold text-neutral-600 tracking-wider">
                የሚላከው ጽሑፍ ቅድመ-ዕይታ (Preview)፦
              </span>
              {hasSendModeOptions && (
                <span className="text-[10px] font-extrabold text-emerald-800">
                  {modePreviewBadge}
                </span>
              )}
            </div>
            <div className="max-h-36 overflow-y-auto text-[11px] text-neutral-700 font-sans whitespace-pre-wrap bg-white p-2.5 rounded-lg border border-neutral-200 select-all">
              {activeMessageText}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-neutral-100 border-t border-neutral-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-neutral-300 hover:bg-neutral-400 text-neutral-800 font-bold text-xs transition-colors cursor-pointer"
          >
            ዝጋ (Close)
          </button>
        </div>
      </div>
    </div>
  );
};
