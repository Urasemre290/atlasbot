import { useEffect, useState } from 'react';
import { Globe, Check, ArrowRight, Sparkles, X } from 'lucide-react';
import {
  SUPPORTED_LANGUAGES,
  detectSystemLanguage,
  t,
  type AppLanguage,
} from '../i18n';

interface LanguageScreenProps {
  value: AppLanguage;
  onChange: (lang: AppLanguage) => void;
  onConfirm: (lang: AppLanguage) => void;
  mode?: 'onboarding' | 'modal';
  onClose?: () => void;
}

export function LanguageScreen({
  value,
  onChange,
  onConfirm,
  mode = 'onboarding',
  onClose,
}: LanguageScreenProps) {
  const [detected, setDetected] = useState<AppLanguage>('en');
  const [selected, setSelected] = useState<AppLanguage>(value || 'en');

  useEffect(() => {
    const sys = detectSystemLanguage();
    setDetected(sys);
  }, []);

  useEffect(() => {
    setSelected(value);
  }, [value]);

  const handleSelect = (code: AppLanguage) => {
    setSelected(code);
    onChange(code);
  };

  const detectedMeta =
    SUPPORTED_LANGUAGES.find((item) => item.code === detected) ?? SUPPORTED_LANGUAGES[0];

  const content = (
    <div className="w-full max-w-xl bg-[#111827] border border-slate-800/80 rounded-2xl p-6 sm:p-8 shadow-2xl space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-semibold text-slate-100">
              {mode === 'modal' ? t(selected, 'langModalTitle') : t(selected, 'langScreenTitle')}
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 mt-0.5">
              {mode === 'modal' ? t(selected, 'langModalDesc') : t(selected, 'langScreenSubtitle')}
            </p>
          </div>
        </div>
        {mode === 'modal' && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label={t(selected, 'commonClose')}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-900/80 border border-slate-800 text-xs text-slate-300">
        <span className="inline-flex items-center gap-2">
          <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
          <span>{t(selected, 'langDetectedPrefix')}:</span>
        </span>
        <span className="font-medium text-emerald-300">
          {detectedMeta.flag} {detectedMeta.nativeName} ({detectedMeta.code.toUpperCase()})
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {SUPPORTED_LANGUAGES.map((lang) => {
          const active = selected === lang.code;
          const isDetected = detected === lang.code;
          return (
            <button
              key={lang.code}
              type="button"
              onClick={() => handleSelect(lang.code)}
              className={`group text-left p-4 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 ${
                active
                  ? 'bg-emerald-500/10 border-emerald-500 text-slate-100'
                  : 'bg-[#0B0F17] border-slate-800 text-slate-300 hover:border-slate-700 hover:bg-slate-900/60'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="text-2xl leading-none" aria-hidden="true">
                  {lang.flag}
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-slate-100 truncate">
                    {lang.nativeName}
                  </div>
                  <div className="text-xs text-slate-400 flex items-center gap-1.5">
                    <span>{lang.englishName}</span>
                    {isDetected && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-medium">
                        AUTO
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <div
                className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 ${
                  active
                    ? 'bg-emerald-500 border-emerald-500 text-slate-950'
                    : 'border-slate-700 text-transparent'
                }`}
              >
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-end gap-3 pt-2">
        <button
          type="button"
          onClick={() => onConfirm(selected)}
          className="h-11 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
        >
          <span>{t(selected, 'langContinue')}</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  if (mode === 'modal') {
    return (
      <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
        {content}
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex items-center justify-center p-6">
      {content}
    </div>
  );
}
