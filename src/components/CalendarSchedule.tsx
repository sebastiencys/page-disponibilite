import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Coffee,
  RefreshCw,
  Link as LinkIcon,
  AlertCircle,
  CheckCircle,
  HelpCircle,
  ShieldCheck,
  Lock,
  FileCode,
  CalendarOff,
  CalendarCheck2,
  X,
} from 'lucide-react';
import {
  getEffectiveLunchBreak,
  formatTimeShort,
  getOffDayLabel,
  type ProfileMode,
  type ScheduleConfig,
  type DayOfWeek,
} from '../lib/availability.ts';
import { convertScheduleToGranularEnv } from '../lib/envJson.ts';
import { EnvJsonConverter } from './EnvJsonConverter.tsx';

interface EnvCalendarDisplay {
  id: string;
  label: string;
  envVar: string;
  eventCount: number;
  fromCache: boolean;
  lastSync: string | null;
  ok: boolean;
  error?: string;
  looksFreeBusyOnly?: boolean;
  directivesCount?: number;
}

interface CalendarScheduleProps {
  schedule: ScheduleConfig;
  profileMode?: ProfileMode;
  icsUrl: string;
  onUpdateIcsUrl: (url: string) => void;
  onSyncIcs: (url: string) => Promise<void>;
  isSyncing: boolean;
  hasEnvCalendar: boolean;
  envCalendars?: EnvCalendarDisplay[];
  onRefreshEnvCalendar: () => Promise<void>;
}

const DAYS_META: { key: DayOfWeek; label: string }[] = [
  { key: 1, label: 'Lundi' },
  { key: 2, label: 'Mardi' },
  { key: 3, label: 'Mercredi' },
  { key: 4, label: 'Jeudi' },
  { key: 5, label: 'Vendredi' },
  { key: 6, label: 'Samedi' },
  { key: 0, label: 'Dimanche' },
];

export const CalendarSchedule: React.FC<CalendarScheduleProps> = ({
  schedule,
  profileMode = 'person',
  icsUrl,
  onUpdateIcsUrl,
  onSyncIcs,
  isSyncing,
  hasEnvCalendar,
  envCalendars = [],
  onRefreshEnvCalendar,
}) => {
  const [syncStatus, setSyncStatus] = useState<string | null>(null);
  const [showIcsHelp, setShowIcsHelp] = useState(false);
  const syncStatusTimeoutRef = useRef<number | null>(null);
  const icsHelpCloseButtonRef = useRef<HTMLButtonElement | null>(null);
  const icsHelpPrevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (syncStatusTimeoutRef.current !== null) {
        window.clearTimeout(syncStatusTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!showIcsHelp) return;
    icsHelpPrevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      icsHelpCloseButtonRef.current?.focus();
    }, 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowIcsHelp(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
      icsHelpPrevFocusRef.current?.focus();
    };
  }, [showIcsHelp]);

  const granularEnvOutput = useMemo(
    () => convertScheduleToGranularEnv(schedule, schedule.timezone),
    [schedule]
  );

  const staticScheduleForEnv = useMemo<ScheduleConfig>(() => {
    const staticClosures = Array.isArray(schedule.closures)
      ? schedule.closures.filter(c => !c.fromCalendar)
      : undefined;
    const staticOpenings = Array.isArray(schedule.openings)
      ? schedule.openings.filter(o => !o.fromCalendar)
      : undefined;
    return {
      ...schedule,
      ...(staticClosures && staticClosures.length > 0 ? { closures: staticClosures } : { closures: undefined }),
      ...(staticOpenings && staticOpenings.length > 0 ? { openings: staticOpenings } : { openings: undefined }),
    };
  }, [schedule]);

  const handleSyncSubmit = async () => {
    if (!icsUrl) return;
    if (syncStatusTimeoutRef.current !== null) {
      window.clearTimeout(syncStatusTimeoutRef.current);
      syncStatusTimeoutRef.current = null;
    }
    try {
      setSyncStatus('Synchronisation en cours...');
      await onSyncIcs(icsUrl);
      setSyncStatus('Synchronisation réussie ! Les disponibilités sont synchronisées.');
      syncStatusTimeoutRef.current = window.setTimeout(() => {
        setSyncStatus(null);
        syncStatusTimeoutRef.current = null;
      }, 4000);
    } catch (err: any) {
      setSyncStatus(`Erreur : ${err.message || 'Impossible de charger ce calendrier'}`);
    }
  };

  return (
    <div className="space-y-8 max-w-7xl mx-auto pb-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: Schedule & Working Days (Fixed via Env / JSON) */}
        <div className="lg:col-span-6 space-y-6">
          {/* Working Days Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <Clock className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  {profileMode === 'shop' ? "Jours & Horaires d'Ouverture" : 'Jours & Horaires de Travail'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {profileMode === 'shop'
                    ? 'Déterminent quand le voyant passe automatiquement en mode « Fermé ».'
                    : 'Déterminent quand le voyant passe automatiquement en mode « Hors horaires ».'}
                </p>
              </div>

              {/* JSON / Env Badge */}
              <div
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[11px] font-mono font-medium border border-slate-200 dark:border-slate-700 shrink-0"
                title="Configurable via SCHEDULE_* / SCHEDULE_JSON (.env) ou config/schedule.json"
              >
                <FileCode className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                SCHEDULE_* / JSON
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2">
              <Lock className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
              <span>
                Ces horaires sont <strong>protégés côté serveur</strong> via <code className="font-mono font-semibold text-slate-800 dark:text-slate-100">SCHEDULE_JSON</code> ou les variables granulaires <code className="font-mono font-semibold text-slate-800 dark:text-slate-100">SCHEDULE_*</code> dans <code className="font-mono">.env</code> (ou <code className="font-mono">config/schedule.json</code>).
              </span>
            </div>

            <EnvJsonConverter
              envVarName="SCHEDULE_JSON"
              title="Exporter ou convertir les horaires"
              description="Collez votre fichier schedule.json (même multi-lignes) pour le compresser en SCHEDULE_JSON, ou basculez vers l'export granulaire SCHEDULE_*."
              currentObject={staticScheduleForEnv}
              granularEnvOutput={granularEnvOutput}
              placeholder={`{\n  "timezone": "Europe/Paris",\n  "days": {\n    "1": { "enabled": false, "start": "08:30", "end": "17:30" }\n  },\n  "lunchBreak": { "enabled": true, "start": "12:30", "end": "13:30", "label": "Pause déjeuner" },\n  "openings": [{ "startDate": "2026-12-14", "start": "08:30", "end": "17:30", "label": "Travail exceptionnel" }],\n  "closures": [{ "startDate": "2026-12-17", "label": "Congé", "type": "vacation" }]\n}`}
            />

            <div className="space-y-2.5">
              {DAYS_META.map(({ key, label }) => {
                const dayConf = schedule.days[key];
                return (
                  <div
                    key={key}
                    className={`flex items-center justify-between p-3 rounded-xl border transition-all ${
                      dayConf.enabled
                        ? 'border-indigo-100 dark:border-indigo-900/60 bg-indigo-50/20 dark:bg-indigo-950/30'
                        : 'border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/30 opacity-60'
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={`w-2.5 h-2.5 rounded-full ${
                          dayConf.enabled ? 'bg-indigo-600 dark:bg-indigo-400' : 'bg-slate-300 dark:bg-slate-600'
                        }`}
                      />
                      <span className="text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100">
                        {label}
                      </span>
                    </div>

                    {dayConf.enabled ? (
                      <div className="text-xs font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700">
                        {dayConf.start.replace(':', 'h')} - {dayConf.end.replace(':', 'h')}
                      </div>
                    ) : (
                      <span className="text-xs text-slate-400 dark:text-slate-500 font-medium italic">
                        {getOffDayLabel(profileMode, 'fr', key)}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 text-xs">
              <span className="text-slate-600 dark:text-slate-300 font-medium">
                {profileMode === 'shop' ? 'Marge de battement entre créneaux' : 'Marge de battement autour des RDV'} (<code className="font-mono text-[11px]">bufferMinutes</code>)
              </span>
              <span className="font-mono font-semibold tabular-nums text-slate-800 dark:text-slate-100 bg-white dark:bg-slate-900 px-2.5 py-0.5 rounded-md border border-slate-200 dark:border-slate-700">
                {(schedule.bufferMinutes || 0) > 0 ? `±${schedule.bufferMinutes} min` : '0 min'}
              </span>
            </div>
          </div>

          {/* Lunch Break Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Coffee className="w-5 h-5 text-amber-500" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">Pause Déjeuner Quotidienne</h3>
              </div>
              <span
                className="text-[11px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700"
                title="Configurable via SCHEDULE_LUNCH_* / SCHEDULE_JSON (.env) ou config/schedule.json"
              >
                SCHEDULE_* / JSON
              </span>
            </div>

            {schedule.lunchBreak.enabled ? (
              <div className="p-3 rounded-xl bg-amber-50/60 dark:bg-amber-950/40 border border-amber-200/80 dark:border-amber-800/60 flex items-center justify-between text-xs">
                <div className="text-slate-700 dark:text-amber-100 font-medium">Plage de pause habituelle :</div>
                <div className="font-mono font-bold text-amber-900 dark:text-amber-200 bg-white dark:bg-slate-900 px-3 py-1 rounded-md border border-amber-200 dark:border-amber-800/70">
                  {schedule.lunchBreak.start.replace(':', 'h')} à {schedule.lunchBreak.end.replace(':', 'h')}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 italic">Aucune pause déjeuner globale configurée.</p>
            )}

            {(() => {
              const customLunchDays = DAYS_META.map(({ key, label }) => {
                const eff = getEffectiveLunchBreak(schedule, key);
                return schedule.days[key]?.enabled && eff.isCustomForDay
                  ? { key, label, eff }
                  : null;
              }).filter(Boolean) as { key: DayOfWeek; label: string; eff: ReturnType<typeof getEffectiveLunchBreak> }[];

              if (customLunchDays.length === 0) return null;

              return (
                <div className="space-y-2 pt-1">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                    Horaires spécifiques (prioritaires)
                  </div>
                  <div className="space-y-1.5">
                    {customLunchDays.map(({ key, label, eff }) => (
                      <div
                        key={key}
                        className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 text-xs"
                      >
                        <span className="font-semibold text-slate-700 dark:text-slate-200">{label}</span>
                        {eff.enabled ? (
                          <span className="font-mono font-semibold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 px-2.5 py-0.5 rounded border border-amber-200 dark:border-amber-800/60">
                            {eff.start.replace(':', 'h')} à {eff.end.replace(':', 'h')}
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500 italic">Pas de pause</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })()}
          </div>

          {/* Holidays & Closures Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarOff className="w-5 h-5 text-violet-500 dark:text-violet-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {profileMode === 'shop' ? 'Fermetures & Jours fériés' : 'Jours fériés & Congés'}
                </h3>
              </div>
              <span
                className="text-[11px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700"
                title="Configurable via SCHEDULE_CLOSURES / SCHEDULE_JSON (.env) ou config/schedule.json"
              >
                SCHEDULE_* / JSON
              </span>
            </div>

            {Array.isArray(schedule.closures) && schedule.closures.length > 0 ? (
              <div className="space-y-2">
                {schedule.closures.map((closure, idx) => {
                  const rangeLabel =
                    closure.endDate && closure.endDate !== closure.startDate
                      ? `${closure.startDate} → ${closure.endDate}`
                      : closure.startDate;
                  const fallbackLabel = closure.fromCalendar
                    ? ''
                    : closure.type === 'holiday'
                    ? 'Jour férié'
                    : profileMode === 'shop'
                    ? 'Fermeture'
                    : 'Congés';
                  const displayLabel = closure.label?.trim() || fallbackLabel;
                  return (
                    <div
                      key={`${closure.startDate}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-violet-50/70 dark:bg-violet-950/30 border border-violet-200/80 dark:border-violet-800/60 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {displayLabel && (
                          <span className="font-semibold text-violet-950 dark:text-violet-100 truncate">
                            {displayLabel}
                          </span>
                        )}
                        {closure.fromCalendar && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-100 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200 shrink-0">
                            Via agenda
                          </span>
                        )}
                        {closure.annual && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-100 dark:bg-violet-900/70 text-violet-700 dark:text-violet-300 shrink-0">
                            Annuel
                          </span>
                        )}
                      </div>
                      <span className="font-mono font-semibold tabular-nums text-violet-800 dark:text-violet-200 bg-white dark:bg-slate-900 px-2.5 py-0.5 rounded-md border border-violet-200 dark:border-violet-800/70 shrink-0">
                        {rangeLabel}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Aucune fermeture planifiée. Créez simplement un événement journée entière nommé{' '}
                <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-200">
                  [Congés]
                </code>{' '}
                ou{' '}
                <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-200">
                  [Off]
                </code>{' '}
                directement dans votre agenda (sans toucher au <code className="font-mono">.env</code>), ou configurez{' '}
                <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-200">
                  SCHEDULE_CLOSURES
                </code>
                .
              </p>
            )}
          </div>

          {/* Exceptional Openings Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarCheck2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  {profileMode === 'shop' ? 'Ouvertures exceptionnelles' : 'Jours travaillés exceptionnels'}
                </h3>
              </div>
              <span
                className="text-[11px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 px-2 py-0.5 rounded border border-slate-200 dark:border-slate-700"
                title="Configurable via SCHEDULE_OPENINGS / SCHEDULE_JSON (.env) ou config/schedule.json"
              >
                SCHEDULE_OPENINGS / JSON
              </span>
            </div>

            {Array.isArray(schedule.openings) && schedule.openings.length > 0 ? (
              <div className="space-y-2">
                {schedule.openings.map((opening, idx) => {
                  const rangeLabel =
                    opening.endDate && opening.endDate !== opening.startDate
                      ? `${opening.startDate} → ${opening.endDate}`
                      : opening.startDate;
                  const hoursLabel =
                    opening.start && opening.end && !(opening.start === '00:00' && (opening.end === '23:59' || opening.end === '24:00'))
                      ? `${opening.start.replace(':', 'h')} - ${opening.end.replace(':', 'h')}`
                      : null;
                  const fallbackLabel = opening.fromCalendar
                    ? ''
                    : profileMode === 'shop'
                    ? 'Ouverture exceptionnelle'
                    : 'Jour travaillé exceptionnel';
                  const displayLabel = opening.label?.trim() || fallbackLabel;
                  return (
                    <div
                      key={`${opening.startDate}-${idx}`}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {displayLabel && (
                          <span className="font-semibold text-emerald-950 dark:text-emerald-100 truncate">
                            {displayLabel}
                          </span>
                        )}
                        {opening.fromCalendar && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-100 dark:bg-indigo-900/70 text-indigo-700 dark:text-indigo-200 shrink-0">
                            Via agenda
                          </span>
                        )}
                        {opening.annual && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 dark:bg-emerald-900/70 text-emerald-700 dark:text-emerald-300 shrink-0">
                            Annuel
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {hoursLabel && (
                          <span className="font-mono font-semibold tabular-nums text-emerald-800 dark:text-emerald-200 bg-white dark:bg-slate-900 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/70">
                            {hoursLabel}
                          </span>
                        )}
                        <span className="font-mono font-semibold tabular-nums text-emerald-800 dark:text-emerald-200 bg-white dark:bg-slate-900 px-2.5 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800/70">
                          {rangeLabel}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Aucune ouverture exceptionnelle planifiée. Créez directement dans votre agenda un événement nommé{' '}
                <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-200">
                  [Travail]
                </code>{' '}
                ou{' '}
                <code className="font-mono bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-200">
                  [Ouvert]
                </code>{' '}
                (horaire ou journée entière, même en mode « Libre »), sans toucher au <code className="font-mono">.env</code>. Les réunions en cours gardent toujours la priorité au 1er plan.
              </p>
            )}
          </div>
        </div>

        {/* Right Column: Calendar Connection with Secret URL Protection */}
        <div className="lg:col-span-6 space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6 shadow-xs space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <LinkIcon className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                Lien de Calendrier (iCal / Webcal)
              </h2>
              <button
                type="button"
                onClick={() => setShowIcsHelp(true)}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 flex items-center gap-1 font-medium cursor-pointer shrink-0"
              >
                <HelpCircle className="w-3.5 h-3.5" />
                Où trouver ce lien ?
              </button>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Pour calculer automatiquement votre statut en fonction de vos vrais rendez-vous, 
              le serveur analyse votre flux iCal. <strong>Aucun titre de rendez-vous n'est stocké ni exposé au public</strong>.
            </p>

            {/* Direct calendar directives tip */}
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 space-y-1.5">
              <div className="font-bold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <CalendarCheck2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                Pilotage direct depuis votre agenda (sans éditer le .env)
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                Utilisez un <strong>libellé seul</strong> (<code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1 py-0.5 rounded border border-slate-200 dark:border-slate-700">Travail</code>,{' '}
                <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1 py-0.5 rounded border border-slate-200 dark:border-slate-700">Off</code>,{' '}
                <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1 py-0.5 rounded border border-slate-200 dark:border-slate-700">Congés</code>,{' '}
                <code className="font-mono font-semibold bg-white dark:bg-slate-900 px-1 py-0.5 rounded border border-slate-200 dark:border-slate-700">Férié</code>) ou <strong>entre crochets</strong> avec précision/horaires (ex.{' '}
                <code className="font-mono">[Travail 08:30-17:30]</code>,{' '}
                <code className="font-mono">[Off] RTT</code>,{' '}
                <code className="font-mono">[Congés] Formation</code>). Pour afficher un titre public sur un RDV occupé : <code className="font-mono">[Formation] Expert médical</code>, <code className="font-mono">[RDV] RDV famille</code> (sans crochets, rien n&apos;est exposé). Liste complète dans <strong>Guide &amp; Astuces</strong>.
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                Important : les balises texte nécessitent un flux iCal avec titres visibles. Si votre organisation masque les titres (« Disponible/Occupé » uniquement), vous pouvez utiliser côté Outlook les statuts <strong>« Travaille ailleurs »</strong> (jour normalement off) et <strong>« Absent(e) du bureau »</strong> (jour de congé).
              </p>
            </div>

            {/* Secure Env Banner */}
            {hasEnvCalendar ? (
              <div className="p-5 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-xs text-emerald-950 dark:text-emerald-100 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="font-bold text-sm text-emerald-950 dark:text-emerald-100 flex items-center gap-1.5">
                      <Lock className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                      {envCalendars.length > 1
                        ? `${envCalendars.length} agendas`
                        : "Lien d'agenda"}
                    </div>
                  </div>
                </div>

                {envCalendars.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {envCalendars.map(cal => (
                      <div
                        key={cal.envVar}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/80 dark:bg-slate-900/80 border border-emerald-200/80 dark:border-emerald-800/60"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full ${
                              cal.ok ? 'bg-emerald-500' : 'bg-amber-500'
                            }`}
                          />
                          <span className="font-bold text-slate-900 dark:text-slate-100">
                            {cal.label}
                          </span>
                          <code className="text-[10px] font-mono bg-emerald-100/80 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 px-1.5 py-0.5 rounded">
                            {cal.envVar}
                          </code>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                          <span className={!cal.ok ? 'text-amber-700 dark:text-amber-300 font-semibold' : ''}>
                            {cal.ok
                              ? `${cal.eventCount} événements`
                              : `Erreur de synchro${cal.error ? ` (${cal.error})` : ''}`}
                          </span>
                          {cal.ok && cal.looksFreeBusyOnly && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 dark:bg-amber-900/60 text-amber-800 dark:text-amber-200">
                              Titres masqués (Occupé uniquement)
                            </span>
                          )}
                          {cal.ok && !cal.looksFreeBusyOnly && (cal.directivesCount ?? 0) > 0 && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-100 dark:bg-indigo-900/60 text-indigo-700 dark:text-indigo-200">
                              {cal.directivesCount} balise{(cal.directivesCount ?? 0) > 1 ? 's' : ''} agenda
                            </span>
                          )}
                          {cal.lastSync && (
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                              à {formatTimeShort(new Date(cal.lastSync), schedule.timezone || 'Europe/Paris')}
                              {cal.fromCache ? ' (cache)' : ' (live)'}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {envCalendars.some(c => c.ok && c.looksFreeBusyOnly) && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/50 border border-amber-300 dark:border-amber-800/70 text-[11px] text-amber-950 dark:text-amber-100 flex items-start gap-2.5 leading-relaxed">
                    <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <strong>Titres d’événements masqués par votre fournisseur d’agenda :</strong> ce flux iCal ne renvoie que des libellés génériques (« Disponible » / « Occupé »). Les balises <code className="font-mono font-semibold">[Travail]</code> et <code className="font-mono font-semibold">[Off]</code> ne peuvent donc pas être lues. Dans Outlook/M365, publiez le calendrier avec <strong>« Peut afficher les titres et les emplacements »</strong> (ou <strong>« tous les détails »</strong>) ; sur Google, utilisez l’<strong>Adresse secrète au format iCal</strong>. Sinon, sur Outlook sans titres, utilisez le statut <strong>« Travaille ailleurs »</strong> pour ouvrir un jour off et <strong>« Absent(e) du bureau »</strong> pour poser un congé.
                    </div>
                  </div>
                )}

                <div className="text-[11px] text-emerald-800/90 dark:text-emerald-300/90 bg-emerald-100/60 dark:bg-emerald-900/30 rounded-lg px-3 py-2">
                  Astuce multi-agenda : ajoutez des variables suffixées comme{' '}
                  <code className="font-mono font-semibold">CALENDAR_ICS_URL_PRO</code> ou{' '}
                  <code className="font-mono font-semibold">CALENDAR_ICS_URL_PERSO</code> (et en option{' '}
                  <code className="font-mono font-semibold">CALENDAR_ICS_LABEL_PRO</code>) dans <code className="font-mono">.env</code>.
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-emerald-200 dark:border-emerald-800/60">
                  <span className="text-[11px] text-emerald-700 dark:text-emerald-300 font-medium">
                    Synchronisation automatique active en arrière-plan
                  </span>
                  <button
                    type="button"
                    onClick={onRefreshEnvCalendar}
                    disabled={isSyncing}
                    className="px-3.5 py-1.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all shadow-xs"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                    {isSyncing ? 'Actualisation...' : 'Actualiser maintenant'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800/70 text-xs text-indigo-950 dark:text-indigo-100 space-y-2">
                <div className="font-bold flex items-center gap-1.5 text-indigo-950 dark:text-indigo-100">
                  <Lock className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  Recommandation sécurité (variable d'environnement) :
                </div>
                <p className="text-indigo-900 dark:text-indigo-200 text-xs leading-relaxed">
                  Pour ne pas exposer vos liens de calendrier, définissez <code className="bg-indigo-100 dark:bg-indigo-900/80 px-1 py-0.5 rounded font-mono font-bold text-indigo-950 dark:text-indigo-100">CALENDAR_ICS_URL="votre_lien_secret"</code> ou plusieurs agendas nommés (<code className="bg-indigo-100 dark:bg-indigo-900/80 px-1 py-0.5 rounded font-mono font-bold">CALENDAR_ICS_URL_PRO</code>, <code className="bg-indigo-100 dark:bg-indigo-900/80 px-1 py-0.5 rounded font-mono font-bold">CALENDAR_ICS_URL_PERSO</code>) dans <code>.env</code> ou sur <strong>Vercel</strong>.
                </p>
              </div>
            )}

            {!hasEnvCalendar && (
              <div className="space-y-2 pt-2">
                <div className="text-xs font-medium text-slate-700 dark:text-slate-300">Ou tester avec une URL manuelle :</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={icsUrl}
                    onChange={e => onUpdateIcsUrl(e.target.value)}
                    placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"
                    className="flex-1 text-xs sm:text-sm px-3.5 py-2.5 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                  />
                  <button
                    onClick={handleSyncSubmit}
                    disabled={isSyncing || !icsUrl}
                    className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-xl text-xs font-semibold flex items-center gap-2 cursor-pointer shadow-xs transition-all shrink-0"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                    {isSyncing ? 'Chargement...' : 'Synchroniser'}
                  </button>
                </div>
              </div>
            )}

            {syncStatus && (
              <div
                role="status"
                aria-live="polite"
                className={`p-3 rounded-lg text-xs font-medium flex items-center gap-2 ${
                  syncStatus.startsWith('Erreur')
                    ? 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900/70'
                    : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/70'
                }`}
              >
                {syncStatus.startsWith('Erreur') ? (
                  <AlertCircle className="w-4 h-4" />
                ) : (
                  <CheckCircle className="w-4 h-4" />
                )}
                {syncStatus}
              </div>
            )}

          </div>
        </div>
      </div>

      {showIcsHelp && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setShowIcsHelp(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="ics-help-modal-title"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-lg bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                  <HelpCircle className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="ics-help-modal-title"
                    className="text-base font-bold text-slate-900 dark:text-slate-100"
                  >
                    Où trouver mon lien iCal (.ics) ?
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Google Calendar et Outlook / Microsoft 365
                  </p>
                </div>
              </div>
              <button
                ref={icsHelpCloseButtonRef}
                type="button"
                onClick={() => setShowIcsHelp(false)}
                aria-label="Fermer la fenêtre d'aide"
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-200 space-y-4">
              <div className="space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  Google Calendar :
                </div>
                <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300 ml-1 leading-relaxed">
                  <li>Ouvrez Google Calendar &gt; <strong>⋮</strong> à côté de votre agenda &gt; <strong>Paramètres et partage</strong>.</li>
                  <li>Dans <strong>Intégrer l&apos;agenda</strong>, copiez <strong>« Adresse secrète au format iCal »</strong>.</li>
                </ol>
              </div>
              <div className="space-y-1.5 pt-3 border-t border-slate-200 dark:border-slate-700">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                  Outlook / Microsoft 365 :
                </div>
                <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300 ml-1 leading-relaxed">
                  <li>Ouvrez Outlook Web &gt; <strong>Paramètres</strong> &gt; <strong>Calendrier</strong> &gt; <strong>Calendriers partagés</strong> &gt; <strong>Publier un calendrier</strong>.</li>
                  <li>Sélectionnez votre calendrier et l’autorisation <strong>« Peut afficher tous les détails »</strong> (ou <strong>« Peut afficher les titres et les emplacements »</strong>) pour que <code className="font-mono">[Travail]</code> / <code className="font-mono">[Off]</code> soient lus, puis copiez le lien <strong>ICS</strong> dans <code className="font-mono">CALENDAR_ICS_URL</code>.</li>
                </ol>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowIcsHelp(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-900 dark:bg-indigo-600 hover:bg-indigo-600 dark:hover:bg-indigo-500 text-white transition-colors cursor-pointer"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
