import React, { useState } from 'react';
import { Lock, Eye, EyeOff, ShieldCheck, AlertCircle, KeyRound, Settings } from 'lucide-react';
import type { AppLang } from '../lib/availability.ts';

interface PublicAuthGateProps {
  lang?: AppLang;
  onChangeLang?: (lang: AppLang) => void;
  onSuccess: (token: string) => void;
  onGoToStudio?: () => void;
}

export const PublicAuthGate: React.FC<PublicAuthGateProps> = ({
  lang = 'fr',
  onChangeLang,
  onSuccess,
  onGoToStudio,
}) => {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isEn = lang === 'en';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError(
        isEn
          ? 'Please enter the access password.'
          : 'Veuillez saisir le mot de passe d’accès.'
      );
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/public-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok || !data.authenticated) {
        setError(
          data.error ||
            (isEn ? 'Incorrect password.' : 'Mot de passe incorrect.')
        );
        return;
      }
      setPassword('');
      onSuccess(data.token || '');
    } catch {
      setError(
        isEn
          ? 'Unable to verify password right now.'
          : 'Impossible de vérifier le mot de passe pour le moment.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-8rem)] flex items-center justify-center px-2 py-10">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-xl dark:shadow-none p-7 sm:p-8 space-y-6 relative">
        {onChangeLang && (
          <div className="flex justify-end">
            <div
              role="group"
              aria-label={isEn ? 'Page language' : 'Langue de la page'}
              className="inline-flex items-center gap-0.5 bg-slate-100 dark:bg-slate-800/90 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700"
            >
              {(['fr', 'en'] as AppLang[]).map(opt => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => onChangeLang(opt)}
                  aria-pressed={lang === opt}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold uppercase transition-all cursor-pointer whitespace-nowrap ${
                    lang === opt
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-2xs'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-800/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto shadow-xs">
            <Lock className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-extrabold text-slate-900 dark:text-slate-50 tracking-tight">
              {isEn ? 'Protected Availability Page' : 'Page de disponibilité protégée'}
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
              {isEn
                ? 'This schedule is protected by a password. Enter the access password to view live availability and upcoming slots.'
                : 'Cette page est protégée par mot de passe. Saisissez le mot de passe d’accès pour consulter la disponibilité en direct et les prochains créneaux.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="public-password-input"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              {isEn ? 'Access password' : 'Mot de passe'}
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
                <KeyRound className="w-4 h-4 text-slate-400" />
              </div>
              <input
                id="public-password-input"
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={e => {
                  setPassword(e.target.value);
                  if (error) setError(null);
                }}
                autoFocus
                autoComplete="current-password"
                placeholder="••••••••••••"
                className="w-full pl-10 pr-11 py-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25 focus:border-indigo-600 dark:focus:border-indigo-400 transition-all"
              />
              <button
                type="button"
                onClick={() => setShowPassword(v => !v)}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                aria-label={
                  showPassword
                    ? isEn
                      ? 'Hide password'
                      : 'Masquer le mot de passe'
                    : isEn
                    ? 'Show password'
                    : 'Afficher le mot de passe'
                }
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900/70 text-xs font-medium text-red-700 dark:text-red-300 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white rounded-xl text-sm font-semibold shadow-md shadow-indigo-100 dark:shadow-none transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>
              {isSubmitting
                ? isEn
                  ? 'Verifying...'
                  : 'Vérification...'
                : isEn
                ? 'View availability'
                : 'Accéder à la page'}
            </span>
          </button>
        </form>

        {onGoToStudio && (
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-center">
            <button
              type="button"
              onClick={onGoToStudio}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-700 dark:text-slate-500 dark:hover:text-slate-300 transition-colors cursor-pointer"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>{isEn ? 'Owner / Studio access' : 'Accès propriétaire / Studio'}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
