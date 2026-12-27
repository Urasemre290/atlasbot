import { useMemo, useState, type FormEvent } from 'react';
import {
  Search,
  RefreshCw,
  UserPlus,
  Trash2,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import type { ContactItem, SafeAppConfig } from '../types';
import { useT } from '../LanguageContext';

interface ContactsTabProps {
  contacts: ContactItem[];
  config: SafeAppConfig;
  whatsappConnected: boolean;
  onRefreshContacts: () => Promise<void>;
  onToggleWhitelist: (contactId: string, allowed: boolean) => Promise<void>;
  onBulkAction: (mode: 'allow_all' | 'selected_only' | 'clear_all') => Promise<void>;
  onToggleWhitelistMode: (enabled: boolean) => Promise<void>;
  onAddManualContact: (name: string, phone: string, whitelist: boolean) => Promise<string | null>;
  onRemoveManualContact: (contactId: string) => Promise<void>;
}

// Case- and accent-insensitive search (applies to Turkish, German, and Russian as well).
function normalizeSearch(value: string): string {
  return value
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function ContactsTab({
  contacts,
  config,
  whatsappConnected,
  onRefreshContacts,
  onToggleWhitelist,
  onBulkAction,
  onToggleWhitelistMode,
  onAddManualContact,
  onRemoveManualContact,
}: ContactsTabProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const filtered = useMemo(() => {
    const q = normalizeSearch(query);
    const digits = query.replace(/[^\d]/g, '');
    if (!q && !digits) return contacts;
    return contacts.filter((c) => {
      const nameHit = q && normalizeSearch(c.name).includes(q);
      const pushHit = q && c.pushname && normalizeSearch(c.pushname).includes(q);
      const phoneHit = digits.length >= 2 && c.phoneNumber.includes(digits);
      return nameHit || pushHit || phoneHit;
    });
  }, [contacts, query]);

  const whitelistedCount = contacts.filter((c) => c.whitelisted).length;

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefreshContacts();
    } finally {
      setRefreshing(false);
    }
  };

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    setAddError(null);
    setAdding(true);
    try {
      const err = await onAddManualContact(newName, newPhone, true);
      if (err) {
        setAddError(err);
      } else {
        setNewName('');
        setNewPhone('');
        setShowAddForm(false);
      }
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Whitelist Policy Header */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
              {config.whitelistMode ? (
                <ShieldCheck className="w-5 h-5 text-emerald-400" />
              ) : (
                <ShieldOff className="w-5 h-5 text-amber-400" />
              )}
              <span>{t('contactsWlTitle')}</span>
            </h2>
            <p className="text-sm text-slate-400">
              {config.whitelistMode ? t('contactsWlOn') : t('contactsWlOff')}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.whitelistMode}
            onClick={() => onToggleWhitelistMode(!config.whitelistMode)}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 cursor-pointer ${
              config.whitelistMode ? 'bg-emerald-600' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform ${
                config.whitelistMode ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-4 border-t border-slate-800/80">
          <button
            type="button"
            onClick={() => onBulkAction('selected_only')}
            className={`h-9 px-3.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              config.whitelistMode
                ? 'bg-emerald-600/20 border border-emerald-500/40 text-emerald-300'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
            }`}
          >
            {t('contactsOnlySelected')}
          </button>
          <button
            type="button"
            onClick={() => onBulkAction('allow_all')}
            className={`h-9 px-3.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              !config.whitelistMode
                ? 'bg-amber-500/20 border border-amber-500/40 text-amber-200'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-300'
            }`}
          >
            {t('contactsAllowAll')}
          </button>
          <span className="text-xs text-slate-500 ml-auto tabular-nums">
            {t('contactsAllowedCount', { allowed: whitelistedCount, total: contacts.length })}
          </span>
        </div>
      </section>

      {/* Search & Controls */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('contactsSearchPh')}
            className="w-full h-11 pl-10 pr-4 rounded-xl bg-[#111827] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 transition-colors"
          />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAddForm((v) => !v)}
            className="h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>{t('contactsAdd')}</span>
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={refreshing}
            className="h-11 px-4 rounded-xl bg-[#111827] hover:bg-slate-800 border border-slate-800 text-slate-200 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span>{t('contactsRefresh')}</span>
          </button>
        </div>
      </div>

      {/* Manual Add Form */}
      {showAddForm && (
        <form
          onSubmit={handleAdd}
          className="bg-[#111827] border border-slate-700/80 rounded-2xl p-5 space-y-4"
        >
          <div className="text-sm font-semibold text-slate-100">{t('contactsAddTitle')}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={t('contactsNamePh')}
              required
              className="h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            <input
              type="tel"
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder={t('contactsPhonePh')}
              required
              className="h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-700 text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>
          {addError && <div className="text-xs text-red-300">{addError}</div>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="h-9 px-3.5 rounded-lg text-xs text-slate-300 hover:text-slate-100 cursor-pointer"
            >
              {t('commonCancel')}
            </button>
            <button
              type="submit"
              disabled={adding}
              className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer disabled:opacity-60"
            >
              {adding ? t('contactsAdding') : t('contactsSaveAllow')}
            </button>
          </div>
        </form>
      )}

      {/* Contacts Table */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm text-slate-300">
              {contacts.length === 0
                ? whatsappConnected
                  ? t('contactsEmptySynced')
                  : t('contactsEmptyConnect')
                : t('contactsNoMatch')}
            </p>
            {contacts.length === 0 && (
              <button
                type="button"
                onClick={() => setShowAddForm(true)}
                className="h-10 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-sm text-slate-100 cursor-pointer transition-colors"
              >
                {t('contactsAddFirst')}
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-800/70">
            {filtered.map((contact) => (
              <div
                key={contact.id}
                className="flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-slate-800/30 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-sm font-medium text-slate-100 truncate">
                    {contact.name}
                  </div>
                  <div className="text-xs text-slate-400 flex items-center gap-2 mt-0.5">
                    <span className="font-mono tabular-nums">+{contact.phoneNumber}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {contact.source === 'manual' ? t('contactsManual') : t('contactsSourceWa')}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {contact.source === 'manual' && (
                    <button
                      type="button"
                      onClick={() => onRemoveManualContact(contact.id)}
                      aria-label={t('contactsDeleteAria', { name: contact.name })}
                      className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}

                  <span className="text-xs text-slate-400 hidden sm:inline w-12 text-right">
                    {contact.whitelisted ? t('contactsAllowed') : t('commonOff')}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(contact.whitelisted)}
                    aria-label={t('contactsToggleAria', { name: contact.name })}
                    onClick={() => onToggleWhitelist(contact.id, !contact.whitelisted)}
                    className={`relative w-11 h-6 rounded-full transition-colors cursor-pointer ${
                      contact.whitelisted ? 'bg-emerald-600' : 'bg-slate-700'
                    }`}
                  >
                    <span
                      className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                        contact.whitelisted ? 'translate-x-5' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
