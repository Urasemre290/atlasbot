import { useMemo, useState } from 'react';
import { Search, ChevronDown, ChevronUp } from 'lucide-react';
import type { AuditLogEntry } from '../types';
import { useLocale, useT } from '../LanguageContext';
import type { TranslationKey } from '../i18n';

interface AuditLogTabProps {
  logs: AuditLogEntry[];
}

type FilterType = 'all' | 'approved_sent' | 'pending' | 'cancelled' | 'error' | 'blocked';

const STATUS_META: Record<AuditLogEntry['status'], { labelKey: TranslationKey; color: string }> = {
  approved_sent: { labelKey: 'commonSent', color: 'text-emerald-400' },
  pending: { labelKey: 'commonPending', color: 'text-amber-400' },
  cancelled: { labelKey: 'commonCancelled', color: 'text-slate-400' },
  blocked: { labelKey: 'commonBlocked', color: 'text-amber-300' },
  error: { labelKey: 'commonError', color: 'text-red-400' },
  info: { labelKey: 'commonInfo', color: 'text-slate-300' },
};

const FILTERS: Array<{ id: FilterType; labelKey: TranslationKey }> = [
  { id: 'all', labelKey: 'commonFilterAll' },
  { id: 'approved_sent', labelKey: 'commonFilterSent' },
  { id: 'pending', labelKey: 'commonFilterPending' },
  { id: 'cancelled', labelKey: 'commonFilterCancelled' },
  { id: 'blocked', labelKey: 'commonFilterBlocked' },
  { id: 'error', labelKey: 'commonFilterErrors' },
];

export function AuditLogTab({ logs }: AuditLogTabProps) {
  const t = useT();
  const locale = useLocale();
  const [filter, setFilter] = useState<FilterType>('all');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (filter !== 'all' && entry.status !== filter) return false;
      if (!q) return true;
      return (
        entry.command.toLowerCase().includes(q) ||
        (entry.contactName || '').toLowerCase().includes(q) ||
        (entry.phoneNumber || '').toLowerCase().includes(q) ||
        (entry.messageText || '').toLowerCase().includes(q) ||
        entry.model.toLowerCase().includes(q)
      );
    });
  }, [logs, filter, search]);

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-[#111827] border border-slate-800/80 rounded-xl overflow-x-auto">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                filter === f.id
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {t(f.labelKey)}
            </button>
          ))}
        </div>

        <div className="relative md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('logSearchPlaceholder')}
            className="w-full h-10 pl-9 pr-3.5 rounded-xl bg-[#111827] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-400">
            {t('commonNoLogs')}
          </div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {filtered.map((entry) => {
              const meta = STATUS_META[entry.status] || STATUS_META.info;
              const isExpanded = expandedId === entry.id;
              const date = new Date(entry.timestamp);
              return (
                <div key={entry.id} className="hover:bg-slate-800/20 transition-colors">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                    className="w-full text-left px-5 py-3.5 flex items-center justify-between gap-4 cursor-pointer"
                  >
                    <div className="min-w-0 flex-1 grid grid-cols-1 sm:grid-cols-12 gap-1 sm:gap-4 items-center">
                      <div className="sm:col-span-2 text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        {date.toLocaleTimeString(locale, {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                        <span className="hidden md:inline text-slate-600 ml-2">
                          {date.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' })}
                        </span>
                      </div>
                      <div className="sm:col-span-6 min-w-0">
                        <div className="text-sm text-slate-100 truncate">
                          {entry.contactName ? `${entry.contactName} — ${entry.command}` : entry.command}
                        </div>
                        <div className="text-xs text-slate-500 truncate mt-0.5">
                          {entry.provider} / {entry.model}
                          <span aria-hidden="true"> · </span>
                          {entry.source === 'self-chat'
                            ? t('sourceSelfChat')
                            : entry.source === 'system'
                              ? t('sourceSystem')
                              : t('sourceWebPanel')}
                        </div>
                      </div>
                      <div className={`sm:col-span-4 sm:text-right text-xs font-medium ${meta.color}`}>
                        {t(meta.labelKey)}
                      </div>
                    </div>
                    <div className="text-slate-500 shrink-0">
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4" />
                      ) : (
                        <ChevronDown className="w-4 h-4" />
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="px-5 pb-4 pt-1 text-xs text-slate-300 space-y-2 border-t border-slate-800/50 bg-[#0B0F17]/50">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2">
                        <div>
                          <span className="text-slate-500">{t('logDate')} </span>
                          <span className="font-mono tabular-nums">
                            {date.toLocaleString(locale)}
                          </span>
                        </div>
                        {entry.phoneNumber && (
                          <div>
                            <span className="text-slate-500">{t('logPhone')} </span>
                            <span className="font-mono tabular-nums">+{entry.phoneNumber}</span>
                          </div>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-500">{t('logCommand')} </span>
                        <span>{entry.command}</span>
                      </div>
                      {entry.messageText && (
                        <div>
                          <span className="text-slate-500">{t('logMessageText')} </span>
                          <span className="text-slate-200 whitespace-pre-wrap">{entry.messageText}</span>
                        </div>
                      )}
                      {entry.errorDetail && (
                        <div className="text-red-300">
                          <span className="text-red-400 font-medium">{t('logErrorDetail')} </span>
                          <span>{entry.errorDetail}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
