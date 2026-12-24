import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  Clock,
  Calendar as CalendarIcon,
  RotateCcw,
  Sun,
  Moon,
  Sparkles,
  Info,
  Sliders,
  Copy,
  Check,
  ExternalLink,
  ChevronDown,
  ChevronRight,
  Briefcase,
  Coffee,
  MoonStar,
  CalendarCheck2,
  CalendarDays,
  CalendarOff,
  CalendarPlus,
  ArrowRight,
  FlaskConical,
  Plus,
  Trash2,
  Play,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import {
  calculateAvailability,
  applyCalendarScheduleDirectives,
  computePresetDateTime,
  createDateInTimezone,
  getZonedDateParts,
  getEffectiveLunchBreak,
  getEffectiveDaySchedule,
  getClosureForDate,
  getUpcomingClosures,
  getUpcomingOpenings,
  getCalendarDirectiveItems,
  getOffDayLabel,
  type AppLang,
  type ProfileMode,
  type SimulatorPreset,
  type ScheduleConfig,
  type OpeningPeriod,
  type ClosurePeriod,
  type UserProfile,
  type AvailabilityResult,
  type AnonymizedSlot,
  type CalendarEvent,
  type CalendarSummaryItem,
  DEFAULT_SCHEDULE,
  DEFAULT_PROFILE,
} from '../lib/availability.ts';
import { convertScheduleToGranularEnv } from '../lib/envJson.ts';
import {
  renderBadgeSvg,
  type BadgeStyle,
  type BadgeTheme,
} from '../lib/badgeSvg.ts';
import { copyTextToClipboard } from '../lib/clipboard.ts';

interface SimulatorEnvCalendarInfo {
  id: string;
  label: string;
  ok: boolean;
  looksFreeBusyOnly?: boolean;
  directivesCount?: number;
}

interface AvailabilitySimulatorProps {
  schedule?: ScheduleConfig;
  profile?: UserProfile;
  timezone?: string;
  upcomingSlots?: AnonymizedSlot[];
  calendars?: CalendarSummaryItem[];
  envCalendars?: SimulatorEnvCalendarInfo[];
  onRefreshEnvCalendar?: () => Promise<void>;
  isSyncing?: boolean;
  appBaseUrl: string;
  studioToken?: string;
  onGoToStudio?: () => void;
}

export const AvailabilitySimulator: React.FC<AvailabilitySimulatorProps> = ({
  schedule = DEFAULT_SCHEDULE,
  profile = DEFAULT_PROFILE,
  timezone = schedule.timezone || 'Europe/Paris',
  upcomingSlots = [],
  calendars = [],
  envCalendars = [],
  onRefreshEnvCalendar,
  isSyncing = false,
  appBaseUrl,
  studioToken = '',
  onGoToStudio,
}) => {
  // Initialize with current zoned date & time
  const nowParts = useMemo(() => getZonedDateParts(new Date(), timezone), [timezone]);

  const initialDateStr = useMemo(() => {
    const y = nowParts.year;
    const m = String(nowParts.month).padStart(2, '0');
    const d = String(nowParts.day).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, [nowParts]);

  const initialTimeStr = useMemo(() => {
    const h = String(nowParts.hour).padStart(2, '0');
    const min = String(nowParts.minute).padStart(2, '0');
    return `${h}:${min}`;
  }, [nowParts]);

  const [dateStr, setDateStr] = useState<string>(initialDateStr);
  const [timeStr, setTimeStr] = useState<string>(initialTimeStr);
  const [theme, setTheme] = useState<BadgeTheme>('light');
  const [lang, setLang] = useState<AppLang>('fr');
  const [simMode, setSimMode] = useState<ProfileMode>(profile?.mode ?? 'person');
  const [copiedStyle, setCopiedStyle] = useState<string | null>(null);
  const [copiedSandboxEnv, setCopiedSandboxEnv] = useState(false);

  // Temporary Simulator Sandbox rules (non-destructive local testing)
  type SandboxRuleTab = 'opening' | 'closure' | 'event';
  interface SandboxTestEvent {
    id: string;
    dateStr: string;
    startTime: string;
    endTime: string;
    isAllDay: boolean;
    title: string;
    calendarLabel?: string;
  }

  const [isSandboxExpanded, setIsSandboxExpanded] = useState<boolean>(false);
  const [sandboxTab, setSandboxTab] = useState<SandboxRuleTab>('opening');
  const [sandboxOpenings, setSandboxOpenings] = useState<OpeningPeriod[]>([]);
  const [sandboxClosures, setSandboxClosures] = useState<ClosurePeriod[]>([]);
  const [sandboxEvents, setSandboxEvents] = useState<SandboxTestEvent[]>([]);

  const [draftDate, setDraftDate] = useState<string>(initialDateStr);
  const [draftStartTime, setDraftStartTime] = useState<string>('08:30');
  const [draftEndTime, setDraftEndTime] = useState<string>('17:30');
  const [draftLabel, setDraftLabel] = useState<string>('');
  const [draftClosureType, setDraftClosureType] = useState<'vacation' | 'holiday'>('vacation');
  const [draftEventAllDay, setDraftEventAllDay] = useState<boolean>(false);
  const [draftEventCalendar] = useState<string>('');
  const [sandboxError, setSandboxError] = useState<string | null>(null);

  const hasUserChangedModeRef = useRef(false);
  const hasUserChangedDateTimeRef = useRef(false);
  const hasUserChangedDraftDateRef = useRef(false);

  // Keep simulated mode synced when async /api/status resolves profile.mode (e.g. direct ?view=simulator load)
  useEffect(() => {
    if (!hasUserChangedModeRef.current && profile?.mode) {
      setSimMode(profile.mode);
    }
  }, [profile?.mode]);

  // Re-align simulated date/time when server timezone updates asynchronously before user interaction
  useEffect(() => {
    if (!hasUserChangedDateTimeRef.current) {
      setDateStr(initialDateStr);
      setTimeStr(initialTimeStr);
    }
    if (!hasUserChangedDraftDateRef.current) {
      setDraftDate(initialDateStr);
    }
  }, [timezone, initialDateStr, initialTimeStr]);

  // Minutes from 00:00 for the 24h interactive slider
  const sliderMinutes = useMemo(() => {
    const [h, m] = timeStr.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }, [timeStr]);

  const handleSliderChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const totalMinutes = parseInt(e.target.value, 10);
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    hasUserChangedDateTimeRef.current = true;
    setTimeStr(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  };

  // Build target simulated Date
  const simulatedDate = useMemo(() => {
    return createDateInTimezone(dateStr, timeStr, timezone);
  }, [dateStr, timeStr, timezone]);

  const simulatedIso = simulatedDate.toISOString();

  const scheduleWithSandboxRules = useMemo<ScheduleConfig>(() => {
    if (sandboxOpenings.length === 0 && sandboxClosures.length === 0) {
      return schedule;
    }
    return {
      ...schedule,
      openings: [...(schedule.openings || []), ...sandboxOpenings],
      closures: [...(schedule.closures || []), ...sandboxClosures],
    };
  }, [schedule, sandboxOpenings, sandboxClosures]);

  const hasSandboxRules =
    sandboxOpenings.length > 0 || sandboxClosures.length > 0 || sandboxEvents.length > 0;

  const addOneDayStr = (dStr: string): string => {
    const [y, m, d] = dStr.split('-').map(Number);
    const next = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + 1));
    return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
  };

  // Privacy-safe anonymized busy events + user's temporary sandbox test events
  const allSimulatedEvents = useMemo<CalendarEvent[]>(() => {
    const baseEvents: CalendarEvent[] = upcomingSlots.map((slot, idx) => ({
      id: `sim-slot-${idx}`,
      title: slot.label || 'Créneau réservé',
      start: slot.start,
      end: slot.end,
      isBusy: true,
    }));

    const extraEvents: CalendarEvent[] = sandboxEvents.map(evt => {
      if (evt.isAllDay) {
        const nextDate = addOneDayStr(evt.dateStr);
        return {
          id: evt.id,
          title: evt.title || 'Journée occupée (test)',
          start: createDateInTimezone(evt.dateStr, '00:00', timezone).toISOString(),
          end: createDateInTimezone(nextDate, '00:00', timezone).toISOString(),
          isAllDay: true,
          allDayStartDate: evt.dateStr,
          allDayEndDate: nextDate,
          isBusy: true,
          ...(evt.calendarLabel ? { calendarLabel: evt.calendarLabel } : {}),
        };
      }
      return {
        id: evt.id,
        title: evt.title || 'Réunion de test',
        start: createDateInTimezone(evt.dateStr, evt.startTime, timezone).toISOString(),
        end: createDateInTimezone(evt.dateStr, evt.endTime, timezone).toISOString(),
        isAllDay: false,
        isBusy: true,
        ...(evt.calendarLabel ? { calendarLabel: evt.calendarLabel } : {}),
      };
    });

    return [...baseEvents, ...extraEvents];
  }, [upcomingSlots, sandboxEvents, timezone]);

  const resolvedDirectives = useMemo(
    () => applyCalendarScheduleDirectives(scheduleWithSandboxRules, allSimulatedEvents, timezone),
    [scheduleWithSandboxRules, allSimulatedEvents, timezone]
  );

  const effectiveSchedule = resolvedDirectives.schedule;

  const localSimulatedAvailability = useMemo<AvailabilityResult>(() => {
    return calculateAvailability(
      simulatedDate,
      effectiveSchedule,
      resolvedDirectives.events,
      { type: 'auto' },
      timezone,
      lang,
      simMode
    );
  }, [simulatedDate, effectiveSchedule, resolvedDirectives.events, timezone, lang, simMode]);

  const [serverSimulation, setServerSimulation] = useState<{
    iso: string;
    lang: AppLang;
    mode: ProfileMode;
    availability: AvailabilityResult;
    calendars?: CalendarSummaryItem[];
  } | null>(null);

  // Query server /api/status?time=...&lang=...&mode=... when no local sandbox rules override it
  useEffect(() => {
    if (hasSandboxRules) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/status?time=${encodeURIComponent(simulatedIso)}&lang=${lang}&mode=${simMode}`,
          {
            signal: controller.signal,
            headers: studioToken ? { Authorization: `Bearer ${studioToken}` } : {},
          }
        );
        if (res.ok) {
          const data = await res.json();
          if (data.availability) {
            setServerSimulation({
              iso: simulatedIso,
              lang,
              mode: simMode,
              availability: data.availability,
              calendars: Array.isArray(data.calendars) ? data.calendars : undefined,
            });
          }
        }
      } catch {
        // Ignore aborts / offline fallback gracefully uses localSimulatedAvailability
      }
    }, 60);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [simulatedIso, lang, simMode, studioToken, hasSandboxRules]);

  const simulatedAvailability = useMemo<AvailabilityResult>(() => {
    if (
      !hasSandboxRules &&
      serverSimulation &&
      serverSimulation.iso === simulatedIso &&
      serverSimulation.lang === lang &&
      serverSimulation.mode === simMode
    ) {
      return serverSimulation.availability;
    }
    return localSimulatedAvailability;
  }, [hasSandboxRules, serverSimulation, simulatedIso, lang, simMode, localSimulatedAvailability]);

  const simulatedCalendars = useMemo<CalendarSummaryItem[]>(() => {
    if (!hasSandboxRules && serverSimulation && serverSimulation.iso === simulatedIso && serverSimulation.calendars) {
      return serverSimulation.calendars;
    }
    return calendars;
  }, [hasSandboxRules, serverSimulation, simulatedIso, calendars]);

  // Simulation day analysis info
  const simulatedParts = useMemo(() => {
    return getZonedDateParts(simulatedDate, timezone);
  }, [simulatedDate, timezone]);

  const simulatedDateStr = useMemo(() => {
    const y = simulatedParts.year;
    const m = String(simulatedParts.month).padStart(2, '0');
    const d = String(simulatedParts.day).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }, [simulatedParts]);

  const activeClosure = useMemo(
    () => getClosureForDate(simulatedDateStr, effectiveSchedule),
    [simulatedDateStr, effectiveSchedule]
  );

  const firstUpcomingClosure = useMemo(() => {
    const upcoming = getUpcomingClosures(new Date(), effectiveSchedule, timezone, 365);
    if (upcoming.length > 0) return upcoming[0];
    const configured = effectiveSchedule.closures?.[0];
    if (!configured?.startDate) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(configured.startDate)) {
      return { startDate: configured.startDate, label: configured.label || 'Fermeture' };
    }
    return null;
  }, [effectiveSchedule, timezone]);

  const firstUpcomingOpening = useMemo(() => {
    const upcoming = getUpcomingOpenings(new Date(), effectiveSchedule, timezone, 365);
    if (upcoming.length > 0) return upcoming[0];
    const configured = effectiveSchedule.openings?.[0];
    if (!configured?.startDate) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(configured.startDate)) {
      return { startDate: configured.startDate, label: configured.label || 'Ouverture exceptionnelle' };
    }
    return null;
  }, [effectiveSchedule, timezone]);

  const calendarDirectiveItems = useMemo(
    () => getCalendarDirectiveItems(schedule),
    [schedule]
  );

  const daySchedule = useMemo(
    () => getEffectiveDaySchedule(simulatedDateStr, effectiveSchedule),
    [simulatedDateStr, effectiveSchedule]
  );
  const dayLunchBreak = useMemo(
    () => getEffectiveLunchBreak(effectiveSchedule, simulatedParts.dayOfWeek),
    [effectiveSchedule, simulatedParts.dayOfWeek]
  );
  const dayNames = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  const currentDayName = dayNames[simulatedParts.dayOfWeek];

  // Quick preset shortcuts (100% computed in target timezone)
  const applyPreset = (presetType: SimulatorPreset) => {
    hasUserChangedDateTimeRef.current = presetType !== 'now';
    const next = computePresetDateTime(
      presetType,
      new Date(),
      dateStr,
      timezone,
      firstUpcomingClosure?.startDate,
      effectiveSchedule,
      firstUpcomingOpening?.startDate
    );
    setDateStr(next.dateStr);
    setTimeStr(next.timeStr);
  };

  const handleSelectSandboxTab = (tab: SandboxRuleTab) => {
    setSandboxTab(tab);
    setSandboxError(null);
    if (tab === 'opening') {
      setDraftStartTime('08:30');
      setDraftEndTime('17:30');
    } else if (tab === 'event') {
      setDraftStartTime('10:00');
      setDraftEndTime('11:00');
    }
  };

  const handleJumpToSimulationDate = (targetDate: string, targetTime: string = '10:00') => {
    hasUserChangedDateTimeRef.current = true;
    setDateStr(targetDate);
    setTimeStr(targetTime);
  };

  const handleAddSandboxItem = (e: React.FormEvent) => {
    e.preventDefault();
    setSandboxError(null);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draftDate)) {
      setSandboxError('Veuillez choisir une date valide.');
      return;
    }

    if (sandboxTab === 'opening') {
      if (draftStartTime >= draftEndTime) {
        setSandboxError('L’heure de début doit précéder l’heure de fin.');
        return;
      }
      const nextOpening: OpeningPeriod = {
        startDate: draftDate,
        start: draftStartTime,
        end: draftEndTime,
        label: draftLabel.trim() || 'Travail exceptionnel',
      };
      setSandboxOpenings(prev => [...prev, nextOpening]);
      setDraftLabel('');
      handleJumpToSimulationDate(draftDate, '10:00');
      return;
    }

    if (sandboxTab === 'closure') {
      const nextClosure: ClosurePeriod = {
        startDate: draftDate,
        type: draftClosureType,
        label: draftLabel.trim() || (draftClosureType === 'holiday' ? 'Jour férié' : 'Congé exceptionnel'),
      };
      setSandboxClosures(prev => [...prev, nextClosure]);
      setDraftLabel('');
      handleJumpToSimulationDate(draftDate, '10:00');
      return;
    }

    if (!draftEventAllDay && draftStartTime >= draftEndTime) {
      setSandboxError('L’heure de début de la réunion doit précéder l’heure de fin.');
      return;
    }

    const newEvent: SandboxTestEvent = {
      id: `sandbox-evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      dateStr: draftDate,
      startTime: draftStartTime,
      endTime: draftEndTime,
      isAllDay: draftEventAllDay,
      title: draftLabel.trim() || (draftEventAllDay ? 'Journée bloquée (test)' : 'Réunion de test'),
      calendarLabel: draftEventCalendar.trim() || undefined,
    };
    setSandboxEvents(prev => [...prev, newEvent]);
    setDraftLabel('');

    if (draftEventAllDay) {
      handleJumpToSimulationDate(draftDate, '10:00');
    } else {
      // Jump cleanly inside the meeting window so BUSY priority is immediately visible
      const [sh, sm] = draftStartTime.split(':').map(Number);
      const [eh, em] = draftEndTime.split(':').map(Number);
      const midMins = Math.floor(((sh * 60 + sm) + (eh * 60 + em)) / 2);
      const mh = String(Math.floor(midMins / 60)).padStart(2, '0');
      const mm = String(midMins % 60).padStart(2, '0');
      handleJumpToSimulationDate(draftDate, `${mh}:${mm}`);
    }
  };

  const sandboxEnvSnippet = useMemo(() => {
    if (sandboxOpenings.length === 0 && sandboxClosures.length === 0) return '';
    const { lines } = convertScheduleToGranularEnv(scheduleWithSandboxRules, timezone);
    return lines
      .filter(l => l.startsWith('SCHEDULE_OPENINGS=') || l.startsWith('SCHEDULE_CLOSURES='))
      .join('\n');
  }, [scheduleWithSandboxRules, timezone, sandboxOpenings.length, sandboxClosures.length]);

  const handleCopySandboxEnv = async () => {
    if (!sandboxEnvSnippet) return;
    await copyTextToClipboard(sandboxEnvSnippet);
    setCopiedSandboxEnv(true);
    setTimeout(() => setCopiedSandboxEnv(false), 2000);
  };

  // SVGs for the 4 variants
  const badges = useMemo(() => {
    const opts = {
      theme,
      lang,
      mode: simMode,
      name: profile.name || DEFAULT_PROFILE.name,
      role: profile.role || DEFAULT_PROFILE.role,
      company: profile.company || DEFAULT_PROFILE.company,
    };

    const todayCount = Math.max(0, Math.floor(simulatedAvailability.todayAppointmentsCount ?? 0));
    const hasTodayRdvs = todayCount > 0;
    const isShopSim = simMode === 'shop';

    const pillSvg = renderBadgeSvg(simulatedAvailability, { ...opts, style: 'pill' });
    const signatureSvg = renderBadgeSvg(simulatedAvailability, { ...opts, style: 'signature' });
    const cardSvg = renderBadgeSvg(simulatedAvailability, { ...opts, style: 'card' });
    const dotSvg = renderBadgeSvg(simulatedAvailability, { ...opts, style: 'dot' });

    return [
      {
        id: 'pill' as BadgeStyle,
        title: '1. Pill Moderne',
        badgeType: hasTodayRdvs ? 'Capsule 3 Lignes' : 'Capsule 2 Lignes',
        dimensions: hasTodayRdvs ? '400 × 70 px' : '400 × 54 px',
        description: isShopSim
          ? "Format capsule fluide affichant le statut, l'horaire et le nombre de réservations du jour si > 0."
          : "Format capsule fluide affichant le statut, l'horaire et le nombre de RDV du jour si > 0.",
        svg: pillSvg,
      },
      {
        id: 'signature' as BadgeStyle,
        title: '2. Signature Complète',
        badgeType: 'Bannière Tout-en-un',
        dimensions: hasTodayRdvs ? '480 × 132 px' : '480 × 114 px',
        description: 'Bannière complète intégrant avatar, coordonnées et cartouche de statut (2 ou 3 lignes).',
        svg: signatureSvg,
      },
      {
        id: 'card' as BadgeStyle,
        title: '3. Carte Compacte',
        badgeType: hasTodayRdvs ? 'Widget Encadré 3 Lignes' : 'Widget Encadré 2 Lignes',
        dimensions: hasTodayRdvs ? '380 × 118 px' : '380 × 100 px',
        description: 'Widget encadré élégant avec en-tête et conteneur de statut bicolore (2 ou 3 lignes).',
        svg: cardSvg,
      },
      {
        id: 'dot' as BadgeStyle,
        title: '4. Point Minimaliste',
        badgeType: hasTodayRdvs
          ? isShopSim
            ? 'Pastille + Compteur rés.'
            : 'Pastille + Compteur RDV'
          : 'Pastille Discrète',
        dimensions: hasTodayRdvs
          ? todayCount >= 100
            ? '46 × 38 px'
            : todayCount >= 10
            ? '44 × 38 px'
            : '42 × 38 px'
          : '36 × 36 px',
        description: isShopSim
          ? 'Point indicateur pulsant avec pastille affichant le nombre de réservations prévues le jour-même.'
          : 'Point indicateur pulsant avec pastille affichant le nombre de RDV prévus le jour-même.',
        svg: dotSvg,
      },
    ];
  }, [simulatedAvailability, theme, lang, profile, simMode]);

  const handleCopySvg = async (styleId: string, svg: string) => {
    await copyTextToClipboard(svg);
    setCopiedStyle(styleId);
    setTimeout(() => setCopiedStyle(null), 2000);
  };

  const buildCommonParams = () => {
    const iso = simulatedDate.toISOString();
    const langParam = lang === 'en' ? '&lang=en' : '';
    const modeParam = simMode !== (profile?.mode ?? 'person') ? `&mode=${simMode}` : '';
    return `time=${encodeURIComponent(iso)}&name=${encodeURIComponent(profile.name || DEFAULT_PROFILE.name)}&role=${encodeURIComponent(profile.role || DEFAULT_PROFILE.role)}&company=${encodeURIComponent(profile.company || DEFAULT_PROFILE.company)}${langParam}${modeParam}`;
  };

  const getSimulatedPngUrl = (style: BadgeStyle) => {
    return `${appBaseUrl}/api/badge.png?style=${style}&theme=${theme}&${buildCommonParams()}`;
  };

  const getSimulatedSvgUrl = (style: BadgeStyle) => {
    return `${appBaseUrl}/api/badge.svg?style=${style}&theme=${theme}&${buildCommonParams()}`;
  };

  const getSimulatedJsonUrl = () => {
    return `${appBaseUrl}/api/badge.json?${buildCommonParams()}`;
  };

  return (
    <div className="space-y-8 pb-16">
      {/* Top Banner */}
      <div className="bg-gradient-to-r from-indigo-900 via-indigo-800 to-slate-900 text-white rounded-3xl p-6 sm:p-8 shadow-xl relative overflow-hidden">
        <div className="absolute right-0 top-0 -mt-10 -mr-10 w-80 h-80 rounded-full bg-indigo-500/10 blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              Simulateur de Disponibilité
            </h1>
            <p className="text-indigo-100/90 text-sm sm:text-base leading-relaxed">
              {simMode === 'shop'
                ? "Testez n'importe quel jour ou heure de la semaine pour observer comment vos badges réagiront automatiquement (réservations d'agenda prioritaires, heures d'ouverture, pause déjeuner, soirées, week-ends)."
                : "Testez n'importe quel jour ou heure de la semaine pour observer comment vos badges réagiront automatiquement (réunions d'agenda prioritaires, heures de bureau, pause déjeuner, soirées, week-ends)."}
            </p>
          </div>

          {onGoToStudio && (
            <button
              onClick={onGoToStudio}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-white hover:bg-indigo-50 text-indigo-900 rounded-xl font-semibold text-sm transition-all shadow-md self-start md:self-auto cursor-pointer"
            >
              <Sparkles className="w-4 h-4 text-indigo-600" />
              <span>Retour au Studio</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Control Panel: Date, Time & Quick Presets */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-6 shadow-xs space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Paramètres de la simulation</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Fuseau horaire : <span className="font-semibold text-slate-700 dark:text-slate-200">{timezone}</span>
              </p>
            </div>
          </div>

          {/* Mode & Language Selectors */}
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  hasUserChangedModeRef.current = true;
                  setSimMode('person');
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  simMode === 'person'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Personne
              </button>
              <button
                type="button"
                onClick={() => {
                  hasUserChangedModeRef.current = true;
                  setSimMode('shop');
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  simMode === 'shop'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Boutique
              </button>
            </div>

            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setLang('fr')}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  lang === 'fr'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                FR
              </button>
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  lang === 'en'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                EN
              </button>
            </div>
          </div>
        </div>

        {/* Inputs row */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
          {/* Date Picker */}
          <div className="md:col-span-4 space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <CalendarIcon className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Date simulée</span>
            </label>
            <input
              type="date"
              value={dateStr}
              onChange={e => {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) return;
                hasUserChangedDateTimeRef.current = true;
                setDateStr(e.target.value);
              }}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 dark:focus:border-indigo-400 transition-all tabular-nums"
            />
          </div>

          {/* Time Picker */}
          <div className="md:col-span-3 space-y-1.5">
            <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <Clock className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Heure simulée</span>
            </label>
            <input
              type="time"
              value={timeStr}
              onChange={e => {
                if (!/^\d{2}:\d{2}$/.test(e.target.value)) return;
                hasUserChangedDateTimeRef.current = true;
                setTimeStr(e.target.value);
              }}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 dark:focus:border-indigo-400 transition-all font-mono tabular-nums"
            />
          </div>

          {/* Quick Presets Buttons */}
          <div className="md:col-span-5 space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              Situations types (1 clic)
            </label>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => applyPreset('morning')}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer"
                title="10h00 : Matinée au bureau"
              >
                <Briefcase className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                <span>10h00 Travail</span>
              </button>
              <button
                type="button"
                onClick={() => applyPreset('lunch')}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer"
                title="12h45 : Pause déjeuner"
              >
                <Coffee className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                <span>12h45 Déjeuner</span>
              </button>
              <button
                type="button"
                onClick={() => applyPreset('evening')}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer"
                title="20h30 : Soirée / Hors horaires"
              >
                <MoonStar className="w-3 h-3 text-slate-600 dark:text-slate-400" />
                <span>20h30 Soirée</span>
              </button>
              <button
                type="button"
                onClick={() => applyPreset('weekend')}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:text-indigo-700 dark:hover:text-indigo-300 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer"
                title={simMode === 'shop' ? 'Samedi 14h30 : Week-end / Boutique' : 'Samedi 14h30 : Week-end'}
              >
                <CalendarDays className="w-3 h-3 text-purple-600 dark:text-purple-400" />
                <span>Week-end</span>
              </button>
              {firstUpcomingOpening && (
                <button
                  type="button"
                  onClick={() => applyPreset('opening')}
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 rounded-lg transition-colors cursor-pointer"
                  title={
                    firstUpcomingOpening.label
                      ? `Tester l'ouverture exceptionnelle : ${firstUpcomingOpening.label} (${firstUpcomingOpening.startDate})`
                      : `Tester l'ouverture exceptionnelle (${firstUpcomingOpening.startDate})`
                  }
                >
                  <CalendarCheck2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                  <span>Ouverture excep.</span>
                </button>
              )}
              {firstUpcomingClosure && (
                <button
                  type="button"
                  onClick={() => applyPreset('closure')}
                  className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium bg-violet-50 dark:bg-violet-950/60 hover:bg-violet-100 dark:hover:bg-violet-900/70 text-violet-700 dark:text-violet-300 rounded-lg transition-colors cursor-pointer"
                  title={
                    firstUpcomingClosure.label
                      ? `Tester la fermeture : ${firstUpcomingClosure.label} (${firstUpcomingClosure.startDate})`
                      : `Tester la fermeture (${firstUpcomingClosure.startDate})`
                  }
                >
                  <CalendarOff className="w-3 h-3 text-violet-600 dark:text-violet-400" />
                  <span>Férié / Congés</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => applyPreset('now')}
                className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg transition-colors shadow-2xs cursor-pointer"
                title="Réinitialiser à maintenant"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Maintenant</span>
              </button>
            </div>
          </div>
        </div>

        {/* 24h Interactive Slider */}
        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
              <span>Défilement continu sur la journée :</span>
            </span>
            <span className="font-mono font-bold text-indigo-600 dark:text-indigo-300 text-sm bg-indigo-50 dark:bg-indigo-950/60 px-2 py-0.5 rounded-md border border-indigo-100 dark:border-indigo-800/70">
              {timeStr}
            </span>
          </div>
          <input
            type="range"
            min="0"
            max="1439"
            step="15"
            value={sliderMinutes}
            onChange={handleSliderChange}
            className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-indigo-600 dark:accent-indigo-400"
          />
          <div className="flex justify-between text-[10px] text-slate-400 dark:text-slate-500 font-mono">
            <span>00h00</span>
            <span>06h00</span>
            <span>12h00</span>
            <span>18h00</span>
            <span>23h59</span>
          </div>
        </div>
      </div>

      {/* Sandbox: Temporary Date Exceptions & Test Meetings */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setIsSandboxExpanded(prev => !prev)}
            aria-expanded={isSandboxExpanded}
            className="flex items-start gap-3 text-left flex-1 min-w-0 cursor-pointer group"
          >
            <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <FlaskConical className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                  Bac à sable : exceptions de dates &amp; réunions de test
                </h2>
                {hasSandboxRules && (
                  <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 tabular-nums">
                    {sandboxOpenings.length + sandboxClosures.length + sandboxEvents.length} active(s)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Simulez un jour travaillé exceptionnel, un jour off ou un événement d’agenda (y compris avec les balises <code className="font-mono">[Travail]</code> / <code className="font-mono">[Congés]</code> / <code className="font-mono">[Off]</code>) sans modifier votre serveur. Les réunions réelles gardent toujours la priorité au 1er plan.
              </p>
            </div>
          </button>

          <div className="flex items-center gap-2 shrink-0 self-start sm:self-auto">
            {hasSandboxRules && (
              <button
                type="button"
                onClick={() => {
                  setSandboxOpenings([]);
                  setSandboxClosures([]);
                  setSandboxEvents([]);
                  setSandboxError(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-red-50 dark:hover:bg-red-950/50 text-slate-700 dark:text-slate-200 hover:text-red-700 dark:hover:text-red-300 rounded-lg border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Tout effacer</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsSandboxExpanded(prev => !prev)}
              aria-expanded={isSandboxExpanded}
              aria-label={isSandboxExpanded ? 'Replier le bac à sable' : 'Déplier le bac à sable'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 rounded-lg border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer"
            >
              <span>{isSandboxExpanded ? 'Replier' : 'Déplier'}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform ${isSandboxExpanded ? 'rotate-180' : ''}`}
              />
            </button>
          </div>
        </div>

        {isSandboxExpanded && (
        <div className="space-y-5 pt-4 mt-4 border-t border-slate-100 dark:border-slate-800">

        {envCalendars.some(c => c.ok && c.looksFreeBusyOnly) && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800/70 text-xs text-amber-950 dark:text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 leading-relaxed">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>
                <strong>Agenda sans titres visibles (« Disponible / Occupé » uniquement) :</strong> votre flux iCal masque les libellés <code className="font-mono font-semibold">[Travail]</code> et <code className="font-mono font-semibold">[Off]</code>. Activez <strong>« Peut afficher les titres / tous les détails »</strong> sur Outlook (ou l’<strong>Adresse secrète iCal</strong> sur Google), ou utilisez sur Outlook les statuts <strong>« Travaille ailleurs »</strong> (ouvrir un jour off) et <strong>« Absent(e) du bureau »</strong> (jour de congé).
              </span>
            </div>
            {onRefreshEnvCalendar && (
              <button
                type="button"
                onClick={() => void onRefreshEnvCalendar()}
                disabled={isSyncing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white shrink-0 self-start sm:self-auto cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                <span>{isSyncing ? 'Synchro...' : 'Actualiser'}</span>
              </button>
            )}
          </div>
        )}

        {calendarDirectiveItems.length > 0 && (
          <div className="p-3.5 rounded-xl bg-slate-50/90 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/70 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Balises détectées dans l’agenda (.ics)
                </span>
                <span className="px-1.5 py-0.5 rounded-md text-[11px] font-bold bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200 tabular-nums">
                  {calendarDirectiveItems.length}
                </span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Exemples actifs issus de votre calendrier — cliquez sur Tester pour prévisualiser
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {calendarDirectiveItems.map((item, idx) => {
                const isOpening = item.kind === 'opening';
                const tagBadge = isOpening
                  ? '[Travail]'
                  : item.closureType === 'holiday'
                  ? '[Férié]'
                  : '[Congés]';
                const dateDisplay =
                  item.endDate && item.endDate !== item.startDate
                    ? `${item.startDate} → ${item.endDate}`
                    : item.startDate;
                const hoursDisplay =
                  !item.isAllDay && item.start && item.end
                    ? `${item.start.replace(':', 'h')}–${item.end.replace(':', 'h')}`
                    : 'Journée entière';

                return (
                  <div
                    key={`ics-dir-${item.kind}-${item.startDate}-${item.start || 'allday'}-${idx}`}
                    className={`inline-flex flex-wrap items-center gap-1.5 pl-2.5 pr-1.5 py-1.5 rounded-xl border text-xs ${
                      isOpening
                        ? 'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                        : 'bg-violet-50/80 dark:bg-violet-950/35 border-violet-200 dark:border-violet-800/70 text-violet-900 dark:text-violet-200'
                    }`}
                  >
                    {isOpening ? (
                      <CalendarCheck2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    ) : (
                      <CalendarOff className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                    )}
                    <code
                      className={`font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded-md ${
                        isOpening
                          ? 'bg-emerald-100/90 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200'
                          : 'bg-violet-100/90 dark:bg-violet-900/60 text-violet-800 dark:text-violet-200'
                      }`}
                    >
                      {tagBadge}
                    </code>
                    <span className="font-mono font-semibold tabular-nums">{dateDisplay}</span>
                    <span className="font-mono text-[11px] opacity-80">({hoursDisplay})</span>
                    {item.label && <span className="font-medium">{item.label}</span>}
                    <button
                      type="button"
                      onClick={() => handleJumpToSimulationDate(item.startDate, item.suggestedTestTime)}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 border text-[11px] font-semibold cursor-pointer ${
                        isOpening
                          ? 'text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-700 hover:bg-emerald-100 dark:hover:bg-emerald-900/60'
                          : 'text-violet-700 dark:text-violet-300 border-violet-200 dark:border-violet-700 hover:bg-violet-100 dark:hover:bg-violet-900/60'
                      }`}
                      title={`Positionner le simulateur sur le ${item.startDate} à ${item.suggestedTestTime.replace(':', 'h')}`}
                    >
                      <Play className="w-2.5 h-2.5" />
                      <span>Tester</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Rule type tabs */}
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => handleSelectSandboxTab('opening')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              sandboxTab === 'opening'
                ? 'bg-white dark:bg-slate-700 text-emerald-700 dark:text-emerald-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <CalendarCheck2 className="w-3.5 h-3.5" />
            <span>Jour travaillé exceptionnel</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectSandboxTab('closure')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              sandboxTab === 'closure'
                ? 'bg-white dark:bg-slate-700 text-violet-700 dark:text-violet-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <CalendarOff className="w-3.5 h-3.5" />
            <span>Fermeture / congé</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectSandboxTab('event')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
              sandboxTab === 'event'
                ? 'bg-white dark:bg-slate-700 text-red-700 dark:text-red-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <CalendarPlus className="w-3.5 h-3.5" />
            <span>Réunion / événement (1er plan)</span>
          </button>
        </div>

        {/* Add form */}
        <form onSubmit={handleAddSandboxItem} className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-3 space-y-1">
            <label htmlFor="sandbox-date" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block">
              Date
            </label>
            <input
              id="sandbox-date"
              type="date"
              value={draftDate}
              onChange={e => {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) return;
                hasUserChangedDraftDateRef.current = true;
                setDraftDate(e.target.value);
              }}
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100 tabular-nums"
            />
          </div>

          {sandboxTab === 'closure' ? (
            <div className="sm:col-span-3 space-y-1">
              <label htmlFor="sandbox-closure-type" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block">
                Type
              </label>
              <select
                id="sandbox-closure-type"
                value={draftClosureType}
                onChange={e => setDraftClosureType(e.target.value === 'holiday' ? 'holiday' : 'vacation')}
                className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-medium text-slate-900 dark:text-slate-100"
              >
                <option value="vacation">Congé / Absence</option>
                <option value="holiday">Jour férié</option>
              </select>
            </div>
          ) : (
            <div className="sm:col-span-4 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  {sandboxTab === 'opening' && simMode === 'shop'
                    ? 'Horaires d’ouverture'
                    : 'Plage horaire'}
                </span>
                {sandboxTab === 'event' && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draftEventAllDay}
                      onChange={e => setDraftEventAllDay(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    <span>Journée entière</span>
                  </label>
                )}
              </div>
              {sandboxTab === 'event' && draftEventAllDay ? (
                <div className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                  Occupe toute la journée travaillée
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <input
                    aria-label="Heure de début"
                    type="time"
                    value={draftStartTime}
                    onChange={e => setDraftStartTime(e.target.value)}
                    className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-slate-100 tabular-nums"
                  />
                  <span className="text-xs text-slate-400">→</span>
                  <input
                    aria-label="Heure de fin"
                    type="time"
                    value={draftEndTime}
                    onChange={e => setDraftEndTime(e.target.value)}
                    className="w-full px-2.5 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-mono text-slate-900 dark:text-slate-100 tabular-nums"
                  />
                </div>
              )}
            </div>
          )}

          <div className={`${sandboxTab === 'closure' ? 'sm:col-span-4' : 'sm:col-span-3'} space-y-1`}>
            <label htmlFor="sandbox-label" className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block">
              Libellé (optionnel)
            </label>
            <input
              id="sandbox-label"
              type="text"
              value={draftLabel}
              onChange={e => setDraftLabel(e.target.value)}
              placeholder={
                sandboxTab === 'opening'
                  ? 'Ex : Travail exceptionnel'
                  : sandboxTab === 'closure'
                  ? 'Ex : Jour off exceptionnel'
                  : 'Ex : Point client ou [Travail] / [Congés]'
              }
              className="w-full px-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
          </div>

          <div className="sm:col-span-2">
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white transition-colors shadow-2xs cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Ajouter</span>
            </button>
          </div>
        </form>

        {sandboxError && (
          <p className="text-xs font-medium text-red-600 dark:text-red-400" role="alert">
            {sandboxError}
          </p>
        )}

        {/* Active sandbox rules list */}
        {hasSandboxRules && (
          <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <div className="flex flex-wrap gap-2">
              {sandboxOpenings.map((item, idx) => (
                <div
                  key={`sb-open-${item.startDate}-${idx}`}
                  className="inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/70 text-xs text-emerald-900 dark:text-emerald-200"
                >
                  <CalendarCheck2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="font-mono font-semibold tabular-nums">{item.startDate}</span>
                  {item.start && item.end && (
                    <span className="font-mono text-[11px] opacity-85">
                      ({item.start.replace(':', 'h')}–{item.end.replace(':', 'h')})
                    </span>
                  )}
                  <span className="font-medium">{item.label || 'Travail exceptionnel'}</span>
                  <button
                    type="button"
                    onClick={() => handleJumpToSimulationDate(item.startDate, '10:00')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700 text-[11px] font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-900/60 cursor-pointer"
                    title="Positionner le simulateur sur ce jour"
                  >
                    <Play className="w-2.5 h-2.5" />
                    <span>Tester</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxOpenings(prev => prev.filter((_, i) => i !== idx))}
                    aria-label="Supprimer cette ouverture"
                    className="p-1 rounded-md text-emerald-700/70 dark:text-emerald-300/70 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}

              {sandboxClosures.map((item, idx) => (
                <div
                  key={`sb-close-${item.startDate}-${idx}`}
                  className="inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-xl bg-violet-50 dark:bg-violet-950/40 border border-violet-200 dark:border-violet-800/70 text-xs text-violet-900 dark:text-violet-200"
                >
                  <CalendarOff className="w-3.5 h-3.5 text-violet-600 dark:text-violet-400 shrink-0" />
                  <span className="font-mono font-semibold tabular-nums">{item.startDate}</span>
                  <span className="font-medium">{item.label || 'Jour off'}</span>
                  <button
                    type="button"
                    onClick={() => handleJumpToSimulationDate(item.startDate, '10:00')}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 text-violet-700 dark:text-violet-300 border border-violet-200 dark:border-violet-700 text-[11px] font-semibold hover:bg-violet-100 dark:hover:bg-violet-900/60 cursor-pointer"
                    title="Positionner le simulateur sur ce jour"
                  >
                    <Play className="w-2.5 h-2.5" />
                    <span>Tester</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxClosures(prev => prev.filter((_, i) => i !== idx))}
                    aria-label="Supprimer cette fermeture"
                    className="p-1 rounded-md text-violet-700/70 dark:text-violet-300/70 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}

              {sandboxEvents.map(item => (
                <div
                  key={item.id}
                  className="inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/70 text-xs text-red-900 dark:text-red-200"
                >
                  <CalendarPlus className="w-3.5 h-3.5 text-red-600 dark:text-red-400 shrink-0" />
                  <span className="font-mono font-semibold tabular-nums">{item.dateStr}</span>
                  <span className="font-mono text-[11px] opacity-85">
                    {item.isAllDay ? 'Journée entière' : `${item.startTime.replace(':', 'h')}–${item.endTime.replace(':', 'h')}`}
                  </span>
                  <span className="font-medium">{item.title}</span>
                  <button
                    type="button"
                    onClick={() => handleJumpToSimulationDate(item.dateStr, item.isAllDay ? '10:00' : item.startTime)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white dark:bg-slate-800 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-700 text-[11px] font-semibold hover:bg-red-100 dark:hover:bg-red-900/60 cursor-pointer"
                    title="Positionner le simulateur sur cet événement"
                  >
                    <Play className="w-2.5 h-2.5" />
                    <span>Tester</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSandboxEvents(prev => prev.filter(e => e.id !== item.id))}
                    aria-label="Supprimer cet événement de test"
                    className="p-1 rounded-md text-red-700/70 dark:text-red-300/70 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>

            {sandboxEnvSnippet && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                    Variables <code className="font-mono">.env</code> correspondantes (pour appliquer définitivement après vos tests) :
                  </span>
                  <button
                    type="button"
                    onClick={handleCopySandboxEnv}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-white dark:bg-slate-900 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-slate-200 dark:border-slate-700 cursor-pointer"
                  >
                    {copiedSandboxEnv ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedSandboxEnv ? 'Copié !' : 'Copier pour .env'}</span>
                  </button>
                </div>
                <pre className="text-[11px] font-mono text-slate-800 dark:text-slate-200 overflow-x-auto whitespace-pre-wrap break-all">
                  {sandboxEnvSnippet}
                </pre>
              </div>
            )}
          </div>
        )}
        </div>
        )}
      </div>

      {/* Status Diagnostic Card */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Résultat du calcul automatique
              </span>
              {hasSandboxRules && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800">
                  <FlaskConical className="w-3 h-3" />
                  Mode bac à sable actif
                </span>
              )}
            </div>
            <div className="flex items-center gap-3">
              <span className="relative flex h-3.5 w-3.5">
                <span
                  className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75"
                  style={{ backgroundColor: simulatedAvailability.dotColor }}
                />
                <span
                  className="relative inline-flex rounded-full h-3.5 w-3.5"
                  style={{ backgroundColor: simulatedAvailability.dotColor }}
                />
              </span>
              <h3
                className="text-lg sm:text-xl font-bold tracking-tight"
                style={{ color: simulatedAvailability.badgeColor }}
              >
                {simulatedAvailability.title}
              </h3>
            </div>
            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
              Sous-titre affiché : <strong className="text-slate-800 dark:text-slate-100">{simulatedAvailability.subtitle}</strong>
              {' • '}
              <span className="text-xs font-semibold text-indigo-600 dark:text-indigo-400">
                {(() => {
                  const count = simulatedAvailability.todayAppointmentsCount ?? 0;
                  const allDay = simulatedAvailability.todayAllDayAppointmentsCount ?? 0;
                  const isShopSim = simMode === 'shop';
                  if (count <= 0) {
                    return isShopSim
                      ? '0 réservation ce jour (badges compacts à 2 lignes)'
                      : '0 RDV ce jour (badges compacts à 2 lignes)';
                  }
                  const noun = isShopSim
                    ? `réservation${count > 1 ? 's' : ''}`
                    : 'RDV';
                  if (allDay > 0) {
                    return `${count} ${noun} (${allDay === count ? 'journée entière' : 'dont journée entière'} • badges en 3 lignes + pastille)`;
                  }
                  return `${count} ${noun} ce jour (badges en 3 lignes + pastille)`;
                })()}
              </span>
            </p>
            {simulatedCalendars.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {simulatedCalendars.map(cal => (
                  <span
                    key={cal.id}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border ${
                      cal.isBusyNow
                        ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/70'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <span>{cal.label}</span>
                    <span className="font-bold">{cal.todayAppointmentsCount}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Quick Context Pills */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
              <CalendarIcon className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>{currentDayName} {simulatedParts.day}/{simulatedParts.month}/{simulatedParts.year}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
              <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              <span>{timeStr} ({timezone.split('/')[1]?.replace('_', ' ') || timezone})</span>
            </span>
          </div>
        </div>

        {/* Explain Rule Matrix */}
        <div
          className={`grid grid-cols-1 gap-3 text-xs ${
            (effectiveSchedule.bufferMinutes || 0) > 0 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'
          }`}
        >
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-700/80 space-y-1">
            <span className="text-slate-400 dark:text-slate-400 block font-medium">1. Horaires du jour ({currentDayName})</span>
            <span className="font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
              {activeClosure
                ? `${getOffDayLabel(simMode, 'fr')}${activeClosure.label ? ` — ${activeClosure.label}` : activeClosure.fromCalendar ? '' : ` — ${activeClosure.type === 'holiday' ? 'Jour férié' : simMode === 'shop' ? 'Fermeture' : 'Congés'}`}${activeClosure.fromCalendar ? ' (via agenda)' : ''}`
                : daySchedule.opening
                ? `${daySchedule.start} - ${daySchedule.end}${daySchedule.opening.label || daySchedule.opening.fromCalendar ? ` (${[daySchedule.opening.label, daySchedule.opening.fromCalendar ? 'via agenda' : ''].filter(Boolean).join(' • ')})` : ''}`
                : daySchedule.enabled
                ? `${daySchedule.start} - ${daySchedule.end}`
                : simMode === 'shop'
                ? getOffDayLabel('shop', 'fr', simulatedParts.dayOfWeek)
                : `${getOffDayLabel('person', 'fr', simulatedParts.dayOfWeek)} (Jour non travaillé)`}
            </span>
          </div>
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-700/80 space-y-1">
            <span className="text-slate-400 dark:text-slate-400 block font-medium">
              2. Pause déjeuner ({currentDayName})
            </span>
            <span className="font-semibold text-slate-800 dark:text-slate-100 tabular-nums">
              {dayLunchBreak.enabled
                ? `${dayLunchBreak.start} - ${dayLunchBreak.end}${dayLunchBreak.isCustomForDay ? ' (spécifique)' : ''}`
                : 'Désactivée'}
            </span>
          </div>
          <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-700/80 space-y-1">
            <span className="text-slate-400 dark:text-slate-400 block font-medium">
              {simMode === 'shop' ? '3. Boutique ouverte ?' : '3. Heures de bureau actives ?'}
            </span>
            <span className={`font-semibold ${simulatedAvailability.isWorkTime ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-300'}`}>
              {simulatedAvailability.isWorkTime
                ? '✓ Oui (Période active)'
                : simMode === 'shop'
                ? '✗ Non (Fermé)'
                : '✗ Non (En dehors des horaires)'}
            </span>
          </div>
          {(effectiveSchedule.bufferMinutes || 0) > 0 && (
            <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/80 dark:border-slate-700/80 space-y-1">
              <span className="text-slate-400 dark:text-slate-400 block font-medium">
                {simMode === 'shop' ? '4. Marge entre créneaux' : '4. Marge autour des RDV'}
              </span>
              <span className="font-semibold text-indigo-700 dark:text-indigo-300 tabular-nums">
                ±{effectiveSchedule.bufferMinutes} min avant / après
              </span>
            </div>
          )}
        </div>
      </div>

      {/* The 4 Badge Variants Presentation */}
      <div className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 tracking-tight">
              Aperçu des 4 variantes de badge prévues
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Tous les rendus sont calculés en temps réel avec vos polices officielles Plus Jakarta Sans.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex flex-wrap items-center gap-1 bg-slate-200/75 dark:bg-slate-800 p-1 rounded-xl border border-slate-200/80 dark:border-slate-700/80">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  theme === 'light'
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Sun className="w-3.5 h-3.5 text-amber-500" />
                <span>Clair</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  theme === 'dark'
                    ? 'bg-slate-900 dark:bg-slate-950 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <Moon className="w-3.5 h-3.5 text-indigo-400" />
                <span>Sombre</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('transparent')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  theme === 'transparent'
                    ? 'bg-white dark:bg-slate-700 text-indigo-700 dark:text-indigo-200 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span>Transparent</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('transparent-dark')}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  theme === 'transparent-dark'
                    ? 'bg-slate-900 text-indigo-200 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <span>Transp. nuit</span>
              </button>
            </div>

            <a
              href={getSimulatedJsonUrl()}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-white dark:bg-slate-800 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 text-slate-700 dark:text-slate-200 hover:text-indigo-700 dark:hover:text-indigo-300 rounded-xl border border-slate-200/80 dark:border-slate-700 transition-colors shadow-2xs"
              title="Tester la sortie texte JSON simulée via l'API"
            >
              <span>Tester en JSON</span>
              <ExternalLink className="w-3 h-3 text-indigo-500 dark:text-indigo-400" />
            </a>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {badges.map(b => {
            const pngUrl = getSimulatedPngUrl(b.id);
            const svgUrl = getSimulatedSvgUrl(b.id);
            const isCopied = copiedStyle === b.id;

            return (
              <div
                key={b.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs hover:border-slate-300 dark:hover:border-slate-700 transition-all p-5 flex flex-col justify-between gap-4"
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <h3 className="font-bold text-sm text-slate-900 dark:text-slate-100 flex items-center gap-2">
                      <span>{b.title}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 rounded-md font-semibold">
                        {b.dimensions}
                      </span>
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{b.description}</p>
                  </div>
                </div>

                {/* Badge SVG Visual Preview Container */}
                <div
                  className={`p-6 rounded-xl border flex items-center justify-center min-h-[140px] transition-colors ${
                    theme === 'dark'
                      ? 'bg-slate-950 border-slate-800'
                      : theme === 'transparent-dark'
                      ? 'bg-[radial-gradient(#334155_1px,transparent_1px)] [background-size:12px_12px] bg-slate-900 border-slate-700'
                      : theme === 'transparent'
                      ? 'bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:12px_12px] bg-slate-100/70 dark:bg-slate-200 border-slate-300 dark:border-slate-700'
                      : 'bg-slate-50/70 dark:bg-slate-100 border-slate-200/80 dark:border-slate-700'
                  }`}
                >
                  <div
                    className="max-w-full overflow-hidden flex items-center justify-center drop-shadow-xs"
                    dangerouslySetInnerHTML={{ __html: b.svg }}
                  />
                </div>

                {/* Actions Footer */}
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500">
                    Type : {b.badgeType}
                  </span>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopySvg(b.id, b.svg)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer"
                      title="Copier le code SVG de ce badge"
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span className="text-emerald-700 dark:text-emerald-300">Copié !</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                          <span>Copier SVG</span>
                        </>
                      )}
                    </button>

                    <a
                      href={svgUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 rounded-lg transition-colors cursor-pointer"
                      title="Générer et afficher le SVG simulé via l'API"
                    >
                      <span>Tester en SVG</span>
                      <ExternalLink className="w-3 h-3 text-slate-500 dark:text-slate-400" />
                    </a>

                    <a
                      href={pngUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-indigo-50 dark:bg-indigo-950/60 hover:bg-indigo-100 dark:hover:bg-indigo-900/70 text-indigo-700 dark:text-indigo-300 rounded-lg transition-colors cursor-pointer"
                      title="Générer et afficher le PNG simulé via l'API"
                    >
                      <span>Tester en PNG</span>
                      <ExternalLink className="w-3 h-3 text-indigo-500 dark:text-indigo-400" />
                    </a>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
