/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Lock } from 'lucide-react';
import { Header } from './components/Header.tsx';
import { SignatureStudio } from './components/SignatureStudio.tsx';
import { CalendarSchedule } from './components/CalendarSchedule.tsx';
import { PublicStatusPage } from './components/PublicStatusPage.tsx';
import { EmailGuideModal } from './components/EmailGuideModal.tsx';
import { AvailabilitySimulator } from './components/AvailabilitySimulator.tsx';
import { OutlookOooStudio } from './components/OutlookOooStudio.tsx';
import { StudioAuthGate } from './components/StudioAuthGate.tsx';
import { PublicAuthGate } from './components/PublicAuthGate.tsx';
import { OfflineIndicator } from './components/OfflineIndicator.tsx';
import {
  calculateAvailability,
  DEFAULT_SCHEDULE,
  DEFAULT_PROFILE,
  formatTimeShort,
  normalizeAppLang,
  normalizeProfileMode,
  type AppLang,
  type AvailabilityResult,
  type ProfileMode,
  type ScheduleConfig,
  type UserProfile,
  type AnonymizedSlot,
  type AvailableSlot,
  type CalendarSummaryItem,
} from './lib/availability.ts';
import type { SyncedCalendarInfo } from './server/calendarSync.ts';

const LOCAL_STORAGE_KEY = 'dispolive_user_state_v2';
const STUDIO_TOKEN_KEY = 'dispolive_studio_token_v1';
const THEME_STORAGE_KEY = 'dispolive_theme_v1';

export default function App() {
  // Check URL params / path on initial load - default is 'public'
  const [currentTab, setCurrentTab] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const path = window.location.pathname.toLowerCase();
      if (path === '/studio') return 'signature';
      const params = new URLSearchParams(window.location.search);
      const view = params.get('view');
      if (view === 'studio' || view === 'signature') return 'signature';
      if (view === 'simulator' || view === 'simulation') return 'simulator';
      if (view === 'schedule') return 'schedule';
      if (view === 'outlook') return 'outlook';
      if (view === 'guide') return 'guide';
      if (view === 'public') return 'public';
    }
    return 'public';
  });

  const [publicLang, setPublicLang] = useState<AppLang>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const explicit = params.get('lang');
      if (explicit !== null) {
        return normalizeAppLang(explicit);
      }
      const browserLang = navigator.languages?.[0] || navigator.language || '';
      return normalizeAppLang(browserLang, 'fr');
    }
    return 'fr';
  });

  const [urlModeOverride] = useState<ProfileMode | undefined>(() => {
    if (typeof window !== 'undefined') {
      const explicitMode = new URLSearchParams(window.location.search).get('mode');
      if (explicitMode) {
        return normalizeProfileMode(explicitMode);
      }
    }
    return undefined;
  });

  // Sync active tab and public language into URL query string without reloading
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const viewSlug = currentTab === 'signature' ? 'studio' : currentTab;
    params.set('view', viewSlug);
    if (publicLang === 'en') {
      params.set('lang', 'en');
    } else {
      params.delete('lang');
    }
    const nextSearch = params.toString();
    const nextPath =
      window.location.pathname === '/studio' && viewSlug !== 'studio' ? '/' : window.location.pathname;
    const nextUrl = `${nextPath}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }, [currentTab, publicLang]);

  // Studio & Public authentication state (backed by STUDIO_PASSWORD / PUBLIC_PASSWORD in .env)
  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [passwordRequired, setPasswordRequired] = useState<boolean>(true);
  const [ownStudioPasswordConfigured, setOwnStudioPasswordConfigured] = useState<boolean>(false);
  const [isStudioAuthenticated, setIsStudioAuthenticated] = useState<boolean>(false);
  const [publicPasswordRequired, setPublicPasswordRequired] = useState<boolean>(true);
  const [isPublicAuthenticated, setIsPublicAuthenticated] = useState<boolean>(false);
  const [publicToken, setPublicToken] = useState<string>('');
  const [studioToken, setStudioToken] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem(STUDIO_TOKEN_KEY) || '';
    }
    return '';
  });

  // App theme state ('light' | 'dark'), initialized from localStorage or system preference
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'dark') return true;
      if (saved === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    }
    return false;
  });

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', isDark);
    }
    if (typeof window !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    }
  }, [isDark]);

  // Profile & schedule (resolved from env vars or config/*.json via /api/status)
  const [profile, setProfile] = useState<UserProfile>(DEFAULT_PROFILE);
  const [schedule, setSchedule] = useState<ScheduleConfig>(DEFAULT_SCHEDULE);

  const isStudioRoute = currentTab !== 'public';
  const studioLocked = authLoading || (passwordRequired && !isStudioAuthenticated);
  const publicLocked = authLoading || (publicPasswordRequired && !isPublicAuthenticated);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      if (authLoading) {
        document.title = 'DispoLive';
        return;
      }
      if (publicLocked) {
        document.title =
          publicLang === 'en' ? 'DispoLive — Protected Access' : 'DispoLive — Accès protégé';
        return;
      }
      const name = profile?.name?.trim();
      const isEnTitle = (currentTab === 'public' || studioLocked) && publicLang === 'en';
      document.title = name
        ? isEnTitle
          ? `${name} — Live Availability | DispoLive`
          : `${name} — Disponibilité en direct | DispoLive`
        : isEnTitle
        ? 'DispoLive - Live Status & Email Signature Badge'
        : 'DispoLive - Statut & Badge Signature en Temps Réel';
    }
  }, [profile?.name, currentTab, publicLang, studioLocked, publicLocked, authLoading]);

  const [icsUrl, setIcsUrl] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem(`${LOCAL_STORAGE_KEY}_ics`) || '';
    }
    return '';
  });

  const [isSyncing, setIsSyncing] = useState(false);
  const [hasEnvCalendar, setHasEnvCalendar] = useState(false);
  const [envCalendars, setEnvCalendars] = useState<SyncedCalendarInfo[]>([]);
  const [calendarsSummary, setCalendarsSummary] = useState<CalendarSummaryItem[]>([]);
  const [upcomingSlots, setUpcomingSlots] = useState<AnonymizedSlot[]>([]);
  const [upcomingAvailableSlots, setUpcomingAvailableSlots] = useState<AvailableSlot[] | undefined>(undefined);
  const [now, setNow] = useState(new Date());
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [timezone, setTimezone] = useState<string>(DEFAULT_SCHEDULE.timezone || 'Europe/Paris');

  // Current computed availability (initialized with client calculation, refreshed via server status)
  const [availability, setAvailability] = useState<AvailabilityResult>(() => {
    return calculateAvailability(
      new Date(),
      DEFAULT_SCHEDULE,
      [],
      { type: 'auto' },
      DEFAULT_SCHEDULE.timezone || 'Europe/Paris',
      publicLang,
      DEFAULT_PROFILE.mode ?? 'person'
    );
  });

  // Dynamic SVG favicon reflecting live availability color
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const link = document.getElementById('dispolive-favicon') as HTMLLinkElement | null;
    if (!link) return;
    const dot = availability.dotColor || '#10B981';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#0f172a"/><circle cx="32" cy="32" r="21" fill="${dot}" fill-opacity="0.22"/><circle cx="32" cy="32" r="14" fill="${dot}" stroke="#ffffff" stroke-width="2.5"/></svg>`;
    link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }, [availability.dotColor]);

  // Base URL
  const appBaseUrl = typeof window !== 'undefined' ? window.location.origin : '';

  // Check Public & Studio auth session on mount
  const checkAuthStatus = useCallback(async (tokenOverride?: string) => {
    const activeToken = tokenOverride !== undefined ? tokenOverride : studioToken || publicToken;
    try {
      const res = await fetch('/api/public-auth', {
        headers: activeToken ? { Authorization: `Bearer ${activeToken}` } : {},
      });
      if (res.ok) {
        const data = await res.json();
        setPublicPasswordRequired(Boolean(data.publicPasswordRequired));
        setIsPublicAuthenticated(Boolean(data.authenticated));
        setPasswordRequired(Boolean(data.studioPasswordRequired));
        setOwnStudioPasswordConfigured(Boolean(data.ownStudioPasswordConfigured));
        setIsStudioAuthenticated(Boolean(data.studioAuthenticated));
        if (!data.studioAuthenticated && studioToken) {
          sessionStorage.removeItem(STUDIO_TOKEN_KEY);
          setStudioToken('');
        }
        if (!data.authenticated && publicToken) {
          setPublicToken('');
        }
      }
    } catch {
      // Keep locked on network error if password protection expected
    } finally {
      setAuthLoading(false);
    }
  }, [studioToken, publicToken]);

  useEffect(() => {
    checkAuthStatus();
  }, [checkAuthStatus]);

  const fallbackStateRef = useRef({
    schedule,
    timezone,
    mode: profile?.mode ?? 'person',
  });
  useEffect(() => {
    fallbackStateRef.current = {
      schedule,
      timezone,
      mode: profile?.mode ?? 'person',
    };
  }, [schedule, timezone, profile?.mode]);

  // Fetch live status from server (which evaluates schedule.json + private CALENDAR_ICS_URL + process.env.TIMEZONE)
  const fetchServerStatus = useCallback(
    async (forceRefresh = false, langOverride?: AppLang, tokenOverride?: string) => {
      if (tokenOverride === undefined && (authLoading || (publicPasswordRequired && !isPublicAuthenticated))) {
        return;
      }
      const activeLang = langOverride ?? publicLang;
      const effectiveToken = tokenOverride !== undefined ? tokenOverride : studioToken || publicToken;
      try {
        const modeParam = urlModeOverride ? `&mode=${urlModeOverride}` : '';
        const query = `lang=${activeLang}${modeParam}${forceRefresh ? '&refresh=1' : ''}`;
        const endpoint = `/api/status?${query}`;
        const res = await fetch(endpoint, {
          headers: effectiveToken ? { Authorization: `Bearer ${effectiveToken}` } : {},
        });
        if (res.status === 401) {
          setPublicPasswordRequired(true);
          setIsPublicAuthenticated(false);
          setPublicToken('');
          return;
        }
        if (res.ok) {
          const data = await res.json();
          if (data.availability) {
            setAvailability(data.availability);
          }
          if (data.profile) {
            setProfile(data.profile);
          }
          if (data.schedule) {
            setSchedule(data.schedule);
          }
          if (data.upcomingSlots) {
            setUpcomingSlots(data.upcomingSlots);
          }
          if (Array.isArray(data.upcomingAvailableSlots)) {
            setUpcomingAvailableSlots(data.upcomingAvailableSlots);
          }
          if (data.hasEnvCalendar !== undefined) {
            setHasEnvCalendar(data.hasEnvCalendar);
          }
          if (Array.isArray(data.envCalendars)) {
            setEnvCalendars(data.envCalendars);
          }
          if (Array.isArray(data.calendars)) {
            setCalendarsSummary(data.calendars);
          }
          if (data.timezone) {
            setTimezone(data.timezone);
          }
          setLastSyncedAt(new Date());
          setSyncError(null);
        } else {
          setSyncError(
            activeLang === 'en'
              ? 'Server unreachable — showing local regular hours only.'
              : 'Serveur injoignable — affichage basé sur les horaires habituels uniquement.'
          );
        }
      } catch {
        setSyncError(
          activeLang === 'en'
            ? 'Server unreachable — showing local regular hours only.'
            : 'Serveur injoignable — affichage basé sur les horaires habituels uniquement.'
        );
        // Fallback to local computation with timezone
        const fallback = fallbackStateRef.current;
        setAvailability(
          calculateAvailability(
            new Date(),
            fallback.schedule,
            [],
            { type: 'auto' },
            fallback.timezone,
            activeLang,
            urlModeOverride ?? fallback.mode
          )
        );
      }
    },
    [authLoading, publicPasswordRequired, isPublicAuthenticated, publicLang, studioToken, publicToken, urlModeOverride]
  );

  const handlePublicUnlockSuccess = (newToken: string) => {
    setPublicToken(newToken);
    setIsPublicAuthenticated(true);
    if (!ownStudioPasswordConfigured) {
      setIsStudioAuthenticated(true);
    }
    setAuthLoading(false);
    void fetchServerStatus(false, publicLang, newToken || studioToken);
  };

  const handleLockPublic = async () => {
    try {
      await fetch('/api/public-auth', { method: 'DELETE' });
      if (!ownStudioPasswordConfigured && studioToken) {
        await fetch('/api/studio-auth', { method: 'DELETE' });
      }
    } catch {
      // Ignore network errors on logout
    }
    setPublicToken('');
    setIsPublicAuthenticated(false);
    if (!ownStudioPasswordConfigured) {
      sessionStorage.removeItem(STUDIO_TOKEN_KEY);
      setStudioToken('');
      setEnvCalendars([]);
      setIsStudioAuthenticated(false);
    }
    setProfile(DEFAULT_PROFILE);
    setUpcomingSlots([]);
    setUpcomingAvailableSlots(undefined);
    setCalendarsSummary([]);
    setLastSyncedAt(null);
    setSyncError(null);
    setCurrentTab('public');
  };

  const handleStudioUnlockSuccess = (newToken: string) => {
    if (newToken) {
      sessionStorage.setItem(STUDIO_TOKEN_KEY, newToken);
      setStudioToken(newToken);
    }
    setIsStudioAuthenticated(true);
    setIsPublicAuthenticated(true);
    setAuthLoading(false);
    void fetchServerStatus(false, publicLang, newToken);
  };

  const handleLockStudio = async () => {
    try {
      await fetch('/api/studio-auth', { method: 'DELETE' });
    } catch {
      // Ignore network errors on logout
    }
    sessionStorage.removeItem(STUDIO_TOKEN_KEY);
    setStudioToken('');
    setEnvCalendars([]);
    setIsStudioAuthenticated(false);
    if (publicPasswordRequired) {
      await checkAuthStatus('');
    }
    setCurrentTab('public');
  };

  // Initial check, interval polling every 10 seconds, and immediate refresh when tab wakes up
  useEffect(() => {
    if (authLoading || (publicPasswordRequired && !isPublicAuthenticated)) {
      return;
    }
    fetchServerStatus();
    const syncNow = () => {
      setNow(new Date());
      fetchServerStatus();
    };
    const timer = setInterval(syncNow, 10000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncNow();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', syncNow);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', syncNow);
    };
  }, [authLoading, publicPasswordRequired, isPublicAuthenticated, fetchServerStatus]);

  // Persist icsUrl to localStorage
  useEffect(() => {
    localStorage.setItem(`${LOCAL_STORAGE_KEY}_ics`, icsUrl);
  }, [icsUrl]);

  const effectiveStudioToken = studioToken || (!ownStudioPasswordConfigured ? publicToken : '');

  const handleSyncIcs = async (url: string) => {
    setIsSyncing(true);
    try {
      const res = await fetch('/api/fetch-ics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(effectiveStudioToken ? { Authorization: `Bearer ${effectiveStudioToken}` } : {}),
        },
        body: JSON.stringify({ url }),
      });
      if (res.status === 401) {
        setIsStudioAuthenticated(false);
        throw new Error('Session expirée. Veuillez vous reconnecter.');
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erreur lors du téléchargement du calendrier');
      }
      setIcsUrl(url);
      await fetchServerStatus();
    } finally {
      setIsSyncing(false);
    }
  };

  const handleRefreshEnvCalendar = async () => {
    setIsSyncing(true);
    try {
      const res = await fetch('/api/calendar-refresh', {
        method: 'POST',
        headers: effectiveStudioToken ? { Authorization: `Bearer ${effectiveStudioToken}` } : {},
      });
      if (res.status === 401) {
        setIsStudioAuthenticated(false);
        return;
      }
      await fetchServerStatus(true);
    } finally {
      setIsSyncing(false);
    }
  };

  const handleRefreshBadgeGenerator = useCallback(
    async (forceCalendarSync = false) => {
      setNow(new Date());
      if (forceCalendarSync) {
        try {
          const res = await fetch('/api/calendar-refresh', {
            method: 'POST',
            headers: effectiveStudioToken ? { Authorization: `Bearer ${effectiveStudioToken}` } : {},
          });
          if (res.status === 401 && passwordRequired) {
            setIsStudioAuthenticated(false);
            return;
          }
        } catch {
          // Ignore calendar refresh network errors and still refresh status via ?refresh=1
        }
      }
      await fetchServerStatus(forceCalendarSync);
    },
    [fetchServerStatus, passwordRequired, effectiveStudioToken]
  );

  const failedCalendarsCount = envCalendars.filter(c => !c.ok).length;
  const headerLang: AppLang = currentTab === 'public' || studioLocked || publicLocked ? publicLang : 'fr';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans antialiased selection:bg-indigo-500 selection:text-white transition-colors">
      {/* Navigation Header */}
      <Header
        currentTab={currentTab}
        onSelectTab={setCurrentTab}
        availability={availability}
        currentTimeStr={formatTimeShort(now, timezone, headerLang)}
        timezone={timezone}
        profileName={profile.name}
        studioLocked={studioLocked}
        publicLocked={publicLocked}
        passwordRequired={passwordRequired}
        onLockStudio={handleLockStudio}
        isDark={isDark}
        onToggleTheme={() => setIsDark(d => !d)}
        calendarErrorCount={failedCalendarsCount}
        lang={publicLang}
      />

      {/* Main Content Area */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        {currentTab === 'public' && authLoading && (
          <div className="min-h-[50vh] flex items-center justify-center text-xs text-slate-400 dark:text-slate-500">
            {publicLang === 'en' ? 'Checking access...' : "Vérification de l'accès..."}
          </div>
        )}

        {currentTab === 'public' && !authLoading && publicPasswordRequired && !isPublicAuthenticated && (
          <PublicAuthGate
            lang={publicLang}
            onChangeLang={setPublicLang}
            onSuccess={handlePublicUnlockSuccess}
            onGoToStudio={() => setCurrentTab('signature')}
          />
        )}

        {currentTab === 'public' && !authLoading && (!publicPasswordRequired || isPublicAuthenticated) && (
          <PublicStatusPage
            profile={profile}
            availability={availability}
            schedule={schedule}
            timezone={timezone}
            upcomingSlots={upcomingSlots}
            upcomingAvailableSlots={upcomingAvailableSlots}
            calendars={calendarsSummary}
            lang={publicLang}
            onChangeLang={setPublicLang}
            now={now}
            lastSyncedAt={lastSyncedAt}
            syncError={syncError}
            onRefresh={async () => {
              setNow(new Date());
              await fetchServerStatus();
            }}
            onGoToStudio={() => setCurrentTab('signature')}
            publicPasswordRequired={publicPasswordRequired}
            onLockPublic={!isStudioAuthenticated || !ownStudioPasswordConfigured ? handleLockPublic : undefined}
          />
        )}

        {isStudioRoute && authLoading && (
          <div className="min-h-[50vh] flex items-center justify-center text-xs text-slate-400 dark:text-slate-500">
            Vérification de l&apos;accès...
          </div>
        )}

        {isStudioRoute && !authLoading && passwordRequired && !isStudioAuthenticated && (
          <StudioAuthGate
            onSuccess={handleStudioUnlockSuccess}
            onCancelToPublic={() => setCurrentTab('public')}
          />
        )}

        {isStudioRoute && !authLoading && (!passwordRequired || isStudioAuthenticated) && (
          <>
            {!passwordRequired && (
              <div className="mb-6 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2.5">
                <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>
                  Aucun mot de passe défini : ajoutez <code className="font-mono font-bold bg-amber-100 dark:bg-amber-900/60 px-1 py-0.5 rounded">STUDIO_PASSWORD</code> dans votre fichier <code className="font-mono">.env</code> (ou <code className="font-mono font-bold bg-amber-100 dark:bg-amber-900/60 px-1 py-0.5 rounded">PUBLIC_PASSWORD</code> pour protéger aussi la page publique).
                </span>
              </div>
            )}

            {passwordRequired && !ownStudioPasswordConfigured && publicPasswordRequired && (
              <div className="mb-6 p-3.5 rounded-xl bg-indigo-50 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-800/70 text-xs text-indigo-900 dark:text-indigo-200 flex items-center gap-2.5">
                <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>
                  Le Studio est actuellement protégé par <code className="font-mono font-bold bg-indigo-100 dark:bg-indigo-900/60 px-1 py-0.5 rounded">PUBLIC_PASSWORD</code>. Ajoutez <code className="font-mono font-bold bg-indigo-100 dark:bg-indigo-900/60 px-1 py-0.5 rounded">STUDIO_PASSWORD</code> dans <code className="font-mono">.env</code> pour utiliser un mot de passe administrateur distinct.
                </span>
              </div>
            )}

            {currentTab === 'signature' && (
              <SignatureStudio
                availability={availability}
                profile={profile}
                timezone={timezone}
                appBaseUrl={appBaseUrl}
                onGoToSimulator={() => setCurrentTab('simulator')}
                onRefreshLive={handleRefreshBadgeGenerator}
              />
            )}

            {currentTab === 'simulator' && (
              <AvailabilitySimulator
                schedule={schedule}
                profile={profile}
                timezone={timezone}
                upcomingSlots={upcomingSlots}
                calendars={calendarsSummary}
                envCalendars={envCalendars}
                onRefreshEnvCalendar={handleRefreshEnvCalendar}
                isSyncing={isSyncing}
                appBaseUrl={appBaseUrl}
                studioToken={effectiveStudioToken}
                onGoToStudio={() => setCurrentTab('signature')}
              />
            )}

            {currentTab === 'schedule' && (
              <CalendarSchedule
                schedule={schedule}
                profileMode={profile.mode}
                icsUrl={icsUrl}
                onUpdateIcsUrl={setIcsUrl}
                onSyncIcs={handleSyncIcs}
                isSyncing={isSyncing}
                hasEnvCalendar={hasEnvCalendar}
                envCalendars={envCalendars}
                onRefreshEnvCalendar={handleRefreshEnvCalendar}
              />
            )}

            {currentTab === 'outlook' && (
              <OutlookOooStudio
                profile={profile}
                timezone={timezone}
                appBaseUrl={appBaseUrl}
                studioToken={effectiveStudioToken}
              />
            )}

            {currentTab === 'guide' && <EmailGuideModal />}
          </>
        )}
      </main>

      <OfflineIndicator lang={headerLang} />
    </div>
  );
}
