import { useState, type FormEvent } from 'react';
import {
  QrCode,
  RefreshCw,
  LogOut,
  CheckCircle2,
  AlertTriangle,
  Wifi,
  Copy,
  Check,
  Smartphone,
  Terminal,
  Power,
  ExternalLink,
  Hash,
} from 'lucide-react';
import type { NetworkInfo, SafeAppConfig, WhatsAppStatusSnapshot } from '../types';
import { useLocale, useRichT, useT } from '../LanguageContext';
import type { TranslationKey } from '../i18n';

interface ConnectionTabProps {
  status: WhatsAppStatusSnapshot;
  config: SafeAppConfig;
  networkInfo: NetworkInfo | null;
  onReconnect: () => Promise<void>;
  /** Starts a connection via QR or phone number; returns the error text if there is one. */
  onConnect: (method: 'qr' | 'phone', phone?: string) => Promise<string | null>;
  onLogout: () => Promise<void>;
  onToggleBot: (active: boolean) => Promise<void>;
}

const STATE_META: Record<
  WhatsAppStatusSnapshot['state'],
  { labelKey: TranslationKey; color: string }
> = {
  connected: { labelKey: 'connState_connected', color: 'text-emerald-400' },
  authenticated: { labelKey: 'connState_authenticated', color: 'text-emerald-400' },
  qr_ready: { labelKey: 'connState_qr_ready', color: 'text-amber-400' },
  pairing_code_ready: { labelKey: 'connState_pairing_code_ready', color: 'text-amber-400' },
  initializing: { labelKey: 'connState_initializing', color: 'text-amber-400' },
  disconnected: { labelKey: 'connState_disconnected', color: 'text-slate-400' },
  error: { labelKey: 'connState_error', color: 'text-red-400' },
  unavailable: { labelKey: 'connState_unavailable', color: 'text-amber-400' },
};

export function ConnectionTab({
  status,
  config,
  networkInfo,
  onReconnect,
  onConnect,
  onLogout,
  onToggleBot,
}: ConnectionTabProps) {
  const t = useT();
  const tr = useRichT();
  const locale = useLocale();
  const [busy, setBusy] = useState<'reconnect' | 'logout' | 'bot' | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [connecting, setConnecting] = useState<'qr' | 'phone' | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const phoneIsValid = (digits: string) => /^[1-9]\d{7,14}$/.test(digits);

  const startQr = async () => {
    setConnecting('qr');
    setConnectError(null);
    const err = await onConnect('qr');
    setConnecting(null);
    if (err) {
      setConnectError(err);
    } else {
      setChooserOpen(false);
    }
  };

  const submitPhone = async (e: FormEvent) => {
    e.preventDefault();
    const digits = phoneInput.replace(/\D/g, '');
    if (!phoneIsValid(digits)) {
      setPhoneError(t('connPhoneInvalid'));
      return;
    }
    setPhoneError(null);
    setConnecting('phone');
    setConnectError(null);
    const err = await onConnect('phone', digits);
    setConnecting(null);
    if (err) {
      setConnectError(err);
    } else {
      setChooserOpen(false);
      setPhoneInput('');
    }
  };

  const cancelPairing = async () => {
    setBusy('logout');
    try {
      await onLogout();
    } finally {
      setBusy(null);
    }
  };

  // Connection method selection: when idle, after an error, or if the user wants to change the method
  const showChooser =
    chooserOpen || status.state === 'disconnected' || status.state === 'error';

  const meta = STATE_META[status.state] || STATE_META.disconnected;
  const stateLabel = t(meta.labelKey);

  const handleReconnect = async () => {
    setBusy('reconnect');
    try {
      await onReconnect();
    } finally {
      setBusy(null);
    }
  };

  const handleLogout = async () => {
    if (!confirmLogout) {
      setConfirmLogout(true);
      return;
    }
    setBusy('logout');
    setConfirmLogout(false);
    try {
      await onLogout();
    } finally {
      setBusy(null);
    }
  };

  const copyText = (url: string) => {
    void navigator.clipboard?.writeText(url);
    setCopiedUrl(url);
    setTimeout(() => setCopiedUrl((cur) => (cur === url ? null : cur)), 1800);
  };

  const handleToggleBot = async () => {
    setBusy('bot');
    try {
      await onToggleBot(!config.botActive);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Master Bot Active Control */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            {t('connBotTitle', {
              state: config.botActive ? t('botActive') : t('botPaused'),
            })}
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            {config.botActive ? t('connBotOnDesc') : t('connBotOffDesc')}
          </p>
        </div>
        <button
          type="button"
          onClick={handleToggleBot}
          disabled={busy !== null}
          className={`h-11 px-5 rounded-xl text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
            config.botActive
              ? 'border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300'
              : 'bg-emerald-600 hover:bg-emerald-500 text-white'
          }`}
        >
          <Power className="w-4 h-4" />
          <span>{config.botActive ? t('botPauseBtn') : t('botStartBtn')}</span>
        </button>
      </section>

      {/* Main Connection Stage */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 md:p-8">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-800/80">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {t('connCenterTitle')}
            </h2>
            <p className="text-sm text-slate-400 mt-1 flex flex-wrap items-center gap-1.5">
              <span>
                {t('connStatusLabel')}{' '}
                <span className={`font-medium ${meta.color}`}>{stateLabel}</span>
              </span>
              <span aria-hidden="true">·</span>
              <a
                href="https://web.whatsapp.com"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-emerald-400 hover:text-emerald-300 transition-colors"
              >
                <span>web.whatsapp.com</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              {status.lastSyncAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {t('connLastSync', {
                      time: new Date(status.lastSyncAt).toLocaleTimeString(locale),
                    })}
                  </span>
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReconnect}
              disabled={busy !== null}
              className="h-10 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-4 h-4 ${busy === 'reconnect' ? 'animate-spin' : ''}`} />
              <span>{t('connReconnect')}</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              disabled={busy !== null}
              className={`h-10 px-4 rounded-lg text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60 ${
                confirmLogout
                  ? 'bg-red-600 hover:bg-red-500 text-white'
                  : 'border border-slate-700 hover:border-red-500/50 text-slate-300 hover:text-red-300'
              }`}
            >
              <LogOut className="w-4 h-4" />
              <span>{confirmLogout ? t('connConfirmQ') : t('connResetSession')}</span>
            </button>
          </div>
        </div>

        {/* Dynamic Stage Body */}
        <div className="pt-8 flex flex-col items-center text-center">
          {status.state === 'connected' ? (
            <div className="max-w-md w-full space-y-5">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <div>
                <h3 className="text-xl font-semibold text-slate-100">
                  {status.connectedName || t('connAccountFallback')}
                </h3>
                <p className="text-sm font-mono tabular-nums text-emerald-400 mt-1">
                  +{status.connectedNumber || t('connNumberPending')}
                </p>
              </div>
              <p className="text-sm text-slate-400 leading-relaxed">
                {tr('connSessionNote', {
                  folder: <span className="font-mono text-slate-300">.wa_auth</span>,
                  site: <span className="text-slate-200">web.whatsapp.com</span>,
                })}
              </p>
            </div>
          ) : status.state === 'pairing_code_ready' && status.pairingCode && !showChooser ? (
            <div className="space-y-5 max-w-md w-full">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
                <Hash className="w-7 h-7" />
              </div>
              <h3 className="text-base font-semibold text-slate-100">{t('connPairTitle')}</h3>
              <div className="inline-block px-6 py-4 rounded-2xl bg-[#0B0F17] border border-slate-700">
                <span className="font-mono text-3xl sm:text-4xl tracking-[0.25em] text-emerald-300 tabular-nums select-all">
                  {status.pairingCode}
                </span>
              </div>
              <p className="text-sm text-slate-400 leading-relaxed">{t('connPairSteps')}</p>
              <p className="text-xs text-slate-500">{t('connPairExpiry')}</p>
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setChooserOpen(true)}
                  className="h-10 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium cursor-pointer transition-colors"
                >
                  {t('connPairNew')}
                </button>
                <button
                  type="button"
                  onClick={cancelPairing}
                  disabled={busy !== null}
                  className="h-10 px-4 rounded-lg border border-slate-700 hover:border-red-500/50 text-slate-300 hover:text-red-300 text-sm font-medium cursor-pointer transition-colors disabled:opacity-60"
                >
                  {t('connPairCancel')}
                </button>
              </div>
            </div>
          ) : showChooser ? (
            <div className="max-w-2xl w-full space-y-5 text-left">
              <div className="text-center space-y-1">
                <h3 className="text-base font-semibold text-slate-100">{t('connChooseTitle')}</h3>
                <p className="text-sm text-slate-400">{t('connChooseDesc')}</p>
              </div>

              {(connectError || (status.state === 'error' && status.lastError)) && (
                <p className="text-sm text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg p-3">
                  {connectError || status.lastError}
                </p>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={startQr}
                  disabled={connecting !== null}
                  className="p-5 rounded-2xl bg-[#0B0F17] border border-slate-800 hover:border-emerald-500/40 text-left transition-colors cursor-pointer disabled:opacity-60 space-y-2"
                >
                  <div className="flex items-center gap-2 text-slate-100 font-medium">
                    {connecting === 'qr' ? (
                      <RefreshCw className="w-4 h-4 animate-spin text-emerald-400" />
                    ) : (
                      <QrCode className="w-4 h-4 text-emerald-400" />
                    )}
                    <span>{t('connMethodQr')}</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{t('connMethodQrDesc')}</p>
                </button>

                <form
                  onSubmit={submitPhone}
                  className="p-5 rounded-2xl bg-[#0B0F17] border border-slate-800 space-y-3"
                >
                  <div className="flex items-center gap-2 text-slate-100 font-medium">
                    <Smartphone className="w-4 h-4 text-emerald-400" />
                    <span>{t('connMethodPhone')}</span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">{t('connMethodPhoneDesc')}</p>
                  <div>
                    <label htmlFor="conn-phone" className="block text-xs text-slate-300 mb-1">
                      {t('connPhoneLabel')}
                    </label>
                    <input
                      id="conn-phone"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="off"
                      value={phoneInput}
                      onChange={(e) => {
                        setPhoneInput(e.target.value.replace(/\D/g, ''));
                        setPhoneError(null);
                      }}
                      placeholder={t('connPhonePh')}
                      className="w-full h-11 px-3.5 rounded-lg bg-[#111827] border border-slate-800 text-sm font-mono text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">{t('connPhoneHint')}</p>
                    {phoneError && <p className="text-xs text-red-300 mt-1">{phoneError}</p>}
                  </div>
                  <button
                    type="submit"
                    disabled={connecting !== null || phoneInput.length === 0}
                    className="h-10 w-full rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-60"
                  >
                    {connecting === 'phone' && <RefreshCw className="w-4 h-4 animate-spin" />}
                    <span>{t('connPhoneSubmit')}</span>
                  </button>
                </form>
              </div>
            </div>
          ) : status.state === 'qr_ready' && status.qrDataUrl ? (
            <div className="space-y-5">
              <div className="inline-block p-3 bg-white rounded-2xl shadow-lg">
                <img
                  src={status.qrDataUrl}
                  alt={t('connQrAlt')}
                  className="w-64 h-64 sm:w-72 sm:h-72 block"
                />
              </div>
              <div className="max-w-md mx-auto space-y-2">
                <h3 className="text-base font-semibold text-slate-100">
                  {t('connQrTitle')}
                </h3>
                <p className="text-sm text-slate-400 leading-relaxed">
                  {tr('connQrSteps', {
                    settings: <span className="text-slate-200">{t('connQrMenuSettings')}</span>,
                    linked: <span className="text-slate-200">{t('connQrMenuLinked')}</span>,
                    linkDevice: <span className="text-slate-200">{t('connQrMenuLink')}</span>,
                    site: <span className="text-slate-200">web.whatsapp.com</span>,
                  })}
                </p>
                {status.qrUpdatedAt && (
                  <p className="text-xs text-slate-500 tabular-nums">
                    {t('connQrUpdated', {
                      time: new Date(status.qrUpdatedAt).toLocaleTimeString(locale),
                    })}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setChooserOpen(true)}
                  className="text-xs text-emerald-400 hover:text-emerald-300 cursor-pointer"
                >
                  {t('connSwitchToPhone')}
                </button>
              </div>
            </div>
          ) : status.state === 'unavailable' ? (
            <div className="max-w-xl w-full text-left space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0 mt-0.5">
                  <Terminal className="w-5 h-5" />
                </div>
                <div className="space-y-2">
                  <h3 className="text-base font-semibold text-slate-100">
                    {t('connEngineTitle')}
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">{status.engineNote}</p>
                </div>
              </div>
            </div>
          ) : status.state === 'initializing' || status.state === 'authenticated' ? (
            <div className="space-y-4 py-8">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-800/80 flex items-center justify-center text-emerald-400">
                <QrCode className="w-7 h-7 animate-pulse" />
              </div>
              <h3 className="text-base font-medium text-slate-100">
                {status.state === 'authenticated' ? t('connAuthDone') : t('connConnecting')}
              </h3>
              <p className="text-sm text-slate-400 max-w-sm mx-auto">
                {t('connQrSoon')}
              </p>
              {status.lastError && (
                <p className="text-xs text-amber-300 max-w-sm mx-auto">{status.lastError}</p>
              )}
            </div>
          ) : (
            <div className="space-y-4 py-6 max-w-md">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-slate-800/80 flex items-center justify-center text-slate-300">
                <AlertTriangle className="w-7 h-7 text-amber-400" />
              </div>
              <h3 className="text-base font-semibold text-slate-100">{t('connNotConnected')}</h3>
              <button
                type="button"
                onClick={() => setChooserOpen(true)}
                className="h-11 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{t('connStart')}</span>
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Local Network Access Card */}
      {networkInfo && (
        <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6">
          <div className="flex items-center gap-2.5 mb-4">
            <Wifi className="w-4 h-4 text-emerald-400 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-100">{t('connLanTitle')}</h3>
          </div>
          <p className="text-xs text-slate-400 mb-4">
            {tr('connLanDesc', {
              address: (
                <span className="font-mono text-slate-300">0.0.0.0:{networkInfo.port}</span>
              ),
            })}
          </p>
          <div className="divide-y divide-slate-800/80 border border-slate-800/80 rounded-xl overflow-hidden">
            {[
              { label: t('connThisComputer'), url: networkInfo.localhostUrl },
              ...networkInfo.lanUrls.map((url, idx) => ({
                label: `${t('connLanWifi')}${networkInfo.lanUrls.length > 1 ? ` ${idx + 1}` : ''}`,
                url,
              })),
            ].map((item) => (
              <div
                key={item.url}
                className="flex items-center justify-between gap-3 px-4 py-3 bg-[#0B0F17]"
              >
                <div className="min-w-0">
                  <div className="text-xs text-slate-400">{item.label}</div>
                  <div className="text-sm font-mono text-slate-100 truncate">{item.url}</div>
                </div>
                <button
                  type="button"
                  onClick={() => copyText(item.url)}
                  className="h-9 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                >
                  {copiedUrl === item.url ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>{t('connCopied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>{t('connCopy')}</span>
                    </>
                  )}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
