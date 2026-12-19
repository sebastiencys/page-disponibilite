/**
 * Pure logic for Outlook Automatic Replies (Out of Office) via Microsoft Graph.
 * Zero network/DOM dependencies — cleanly unit-tested and shared between Studio preview & server sync.
 */

import {
  formatTimeShort,
  getNextWorkStart,
  getZonedDateParts,
  getEffectiveDaySchedule,
  createDateInTimezone,
  normalizeEventsForSchedule,
  type AppLang,
  type AvailabilityResult,
  type AvailabilityStatus,
  type CalendarEvent,
  type ScheduleConfig,
  type UserProfile,
} from './availability.ts';

export type OutlookOooTrigger = 'holiday' | 'off_hours' | 'lunch' | 'busy' | 'dnd';
export type OutlookExternalAudience = 'none' | 'contactsOnly' | 'all';
export type OutlookDeliveryMode = 'graph' | 'powerautomate' | 'imap';
export type OutlookBusyFilter = 'all' | 'all_day' | 'min_hours';

export interface OutlookOooConfig {
  enabled: boolean;
  deliveryMode: OutlookDeliveryMode;
  triggers: OutlookOooTrigger[];
  busyFilter: OutlookBusyFilter;
  busyMinHours: number;
  template: string;
  internalTemplate?: string;
  externalAudience: OutlookExternalAudience;
  lang?: AppLang;
}

export interface OutlookReturnInfo {
  hasReturnDate: boolean;
  returnDateIso: string | null;
  returnDateLong: string;
  returnDateShort: string;
  returnDayName: string;
  returnTime: string;
  returnCombined: string;
}

export interface OutlookTemplateVariables {
  reprise: string;
  date_reprise: string;
  date_reprise_courte: string;
  jour_reprise: string;
  heure_reprise: string;
  statut: string;
  sous_titre: string;
  motif: string;
  nom: string;
  poste: string;
  entreprise: string;
  lien_agenda: string;
}

export interface GraphDateTimeTimeZone {
  dateTime: string; // e.g. "2026-12-17T18:00:00"
  timeZone: string; // e.g. "UTC"
}

export interface GraphAutomaticRepliesSetting {
  status: 'disabled' | 'alwaysEnabled' | 'scheduled';
  externalAudience?: OutlookExternalAudience;
  scheduledStartDateTime?: GraphDateTimeTimeZone;
  scheduledEndDateTime?: GraphDateTimeTimeZone;
  internalReplyMessage?: string;
  externalReplyMessage?: string;
}

export const DEFAULT_OUTLOOK_OOO_TEMPLATE_FR = `Bonjour,

Je suis actuellement indisponible ({{statut}}).
Ma reprise est prévue le {{date_reprise}} à {{heure_reprise}}.

Je prendrai connaissance de votre message dès mon retour.

Cordialement,
{{nom}}`;

export const DEFAULT_OUTLOOK_OOO_TEMPLATE_EN = `Hello,

I am currently away ({{statut}}).
I will be back on {{date_reprise}} at {{heure_reprise}}.

I will respond to your message as soon as I return.

Best regards,
{{nom}}`;

export const DEFAULT_OUTLOOK_OOO_CONFIG: OutlookOooConfig = {
  enabled: false,
  deliveryMode: 'graph',
  triggers: ['holiday'],
  busyFilter: 'all',
  busyMinHours: 4,
  template: DEFAULT_OUTLOOK_OOO_TEMPLATE_FR,
  externalAudience: 'all',
  lang: 'fr',
};

const VALID_TRIGGERS = new Set<OutlookOooTrigger>([
  'holiday',
  'off_hours',
  'lunch',
  'busy',
  'dnd',
]);

export function normalizeOutlookTriggers(raw: unknown): OutlookOooTrigger[] {
  let items: unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    items = raw
      .split(/[,;\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
  }

  const deduped: OutlookOooTrigger[] = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase() as OutlookOooTrigger;
    if (VALID_TRIGGERS.has(clean) && !deduped.includes(clean)) {
      deduped.push(clean);
    }
  }

  return deduped.length > 0 ? deduped : ['holiday'];
}

export function normalizeExternalAudience(raw: unknown): OutlookExternalAudience {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'none') return 'none';
    if (clean === 'contactsonly' || clean === 'contacts_only' || clean === 'contacts') {
      return 'contactsOnly';
    }
    if (clean === 'all') return 'all';
  }
  return 'all';
}

function parseEnvBool(raw: unknown): boolean | undefined {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') return undefined;
  const clean = raw.trim().toLowerCase();
  if (!clean) return undefined;
  if (/^(true|1|on|yes|oui)$/i.test(clean)) return true;
  if (/^(false|0|off|no|non)$/i.test(clean)) return false;
  return undefined;
}

export function normalizeDeliveryMode(raw: unknown): OutlookDeliveryMode {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'powerautomate' || clean === 'power_automate' || clean === 'pa' || clean === 'webhook') {
      return 'powerautomate';
    }
    if (clean === 'imap' || clean === 'smtp' || clean === 'imap_smtp') {
      return 'imap';
    }
    if (clean === 'graph' || clean === 'oauth') {
      return 'graph';
    }
  }
  return 'graph';
}

export function normalizeBusyFilter(raw: unknown): OutlookBusyFilter {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'all_day' || clean === 'allday' || clean === 'fullday' || clean === 'journee') {
      return 'all_day';
    }
    if (clean === 'min_hours' || clean === 'minhours' || clean === 'duration') {
      return 'min_hours';
    }
  }
  return 'all';
}

export function normalizeBusyMinHours(raw: unknown): number {
  const num =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim()
      ? Number(raw.trim().replace(',', '.'))
      : NaN;
  if (!Number.isFinite(num) || num <= 0) return 4;
  return Math.min(24, Math.max(0.25, Math.round(num * 4) / 4));
}

export function resolveOutlookOooConfigFromEnv(
  env: Record<string, string | undefined> | undefined = typeof process !== 'undefined'
    ? (process.env as Record<string, string | undefined>)
    : undefined,
  override?: Partial<OutlookOooConfig> | null
): OutlookOooConfig {
  let config: OutlookOooConfig = {
    ...DEFAULT_OUTLOOK_OOO_CONFIG,
    triggers: [...DEFAULT_OUTLOOK_OOO_CONFIG.triggers],
  };

  if (env) {
    const rawJson = env.OUTLOOK_OOO_JSON?.trim();
    if (rawJson) {
      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          if (typeof parsed.enabled === 'boolean') config.enabled = parsed.enabled;
          if (parsed.deliveryMode !== undefined) {
            config.deliveryMode = normalizeDeliveryMode(parsed.deliveryMode);
          }
          if (parsed.triggers !== undefined) config.triggers = normalizeOutlookTriggers(parsed.triggers);
          if (parsed.busyFilter !== undefined) config.busyFilter = normalizeBusyFilter(parsed.busyFilter);
          if (parsed.busyMinHours !== undefined) {
            config.busyMinHours = normalizeBusyMinHours(parsed.busyMinHours);
          }
          if (typeof parsed.template === 'string' && parsed.template.trim()) {
            config.template = parsed.template;
          }
          if (typeof parsed.internalTemplate === 'string' && parsed.internalTemplate.trim()) {
            config.internalTemplate = parsed.internalTemplate;
          }
          if (parsed.externalAudience !== undefined) {
            config.externalAudience = normalizeExternalAudience(parsed.externalAudience);
          }
          if (parsed.lang === 'en' || parsed.lang === 'fr') {
            config.lang = parsed.lang;
          }
        }
      } catch {
        // Ignore malformed OUTLOOK_OOO_JSON
      }
    }

    const envEnabled = parseEnvBool(env.OUTLOOK_OOO_ENABLED);
    if (envEnabled !== undefined) config.enabled = envEnabled;

    if (env.OUTLOOK_OOO_MODE?.trim()) {
      config.deliveryMode = normalizeDeliveryMode(env.OUTLOOK_OOO_MODE);
    }

    if (env.OUTLOOK_OOO_TRIGGERS?.trim()) {
      config.triggers = normalizeOutlookTriggers(env.OUTLOOK_OOO_TRIGGERS);
    }

    if (env.OUTLOOK_OOO_BUSY_FILTER?.trim()) {
      config.busyFilter = normalizeBusyFilter(env.OUTLOOK_OOO_BUSY_FILTER);
    }

    if (env.OUTLOOK_OOO_BUSY_MIN_HOURS?.trim()) {
      config.busyMinHours = normalizeBusyMinHours(env.OUTLOOK_OOO_BUSY_MIN_HOURS);
    }

    if (env.OUTLOOK_OOO_TEMPLATE?.trim()) {
      config.template = env.OUTLOOK_OOO_TEMPLATE.replace(/\\n/g, '\n');
    }

    if (env.OUTLOOK_OOO_INTERNAL_TEMPLATE?.trim()) {
      config.internalTemplate = env.OUTLOOK_OOO_INTERNAL_TEMPLATE.replace(/\\n/g, '\n');
    }

    if (env.OUTLOOK_OOO_EXTERNAL_AUDIENCE?.trim()) {
      config.externalAudience = normalizeExternalAudience(env.OUTLOOK_OOO_EXTERNAL_AUDIENCE);
    }

    if (env.OUTLOOK_OOO_LANG === 'en' || env.OUTLOOK_OOO_LANG === 'fr') {
      config.lang = env.OUTLOOK_OOO_LANG;
    }
  }

  if (override) {
    if (typeof override.enabled === 'boolean') config.enabled = override.enabled;
    if (override.deliveryMode !== undefined) {
      config.deliveryMode = normalizeDeliveryMode(override.deliveryMode);
    }
    if (override.triggers !== undefined) config.triggers = normalizeOutlookTriggers(override.triggers);
    if (override.busyFilter !== undefined) config.busyFilter = normalizeBusyFilter(override.busyFilter);
    if (override.busyMinHours !== undefined) {
      config.busyMinHours = normalizeBusyMinHours(override.busyMinHours);
    }
    if (typeof override.template === 'string' && override.template.trim()) {
      config.template = override.template;
    }
    if (typeof override.internalTemplate === 'string') {
      config.internalTemplate = override.internalTemplate.trim()
        ? override.internalTemplate
        : undefined;
    }
    if (override.externalAudience !== undefined) {
      config.externalAudience = normalizeExternalAudience(override.externalAudience);
    }
    if (override.lang === 'en' || override.lang === 'fr') {
      config.lang = override.lang;
    }
  }

  return config;
}

export function mapAvailabilityStatusToTrigger(
  status: AvailabilityStatus
): OutlookOooTrigger | null {
  switch (status) {
    case 'HOLIDAY':
      return 'holiday';
    case 'OFF_HOURS':
      return 'off_hours';
    case 'LUNCH':
    case 'OVERRIDE_BREAK':
      return 'lunch';
    case 'BUSY':
    case 'OVERRIDE_BUSY':
      return 'busy';
    case 'OVERRIDE_DND':
      return 'dnd';
    case 'AVAILABLE':
    case 'OVERRIDE_AVAILABLE':
    default:
      return null;
  }
}

export function doesBusyMeetingMatchFilter(params: {
  now: Date;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  timeZone: string;
  busyFilter: OutlookBusyFilter;
  busyMinHours: number;
}): boolean {
  const { now, schedule, events, timeZone, busyFilter, busyMinHours } = params;
  if (busyFilter === 'all') return true;

  const bufferMs = (schedule.bufferMinutes || 0) * 60 * 1000;
  const nowMs = now.getTime();
  const normalized = normalizeEventsForSchedule(events, schedule, timeZone);

  const zoned = getZonedDateParts(now, timeZone);
  const todayDateStr = `${zoned.year}-${String(zoned.month).padStart(2, '0')}-${String(zoned.day).padStart(2, '0')}`;
  const daySchedule = getEffectiveDaySchedule(todayDateStr, schedule);
  const workStartStr = daySchedule.start?.trim() || '09:00';
  const workEndStr = daySchedule.end?.trim() || '18:00';
  const workStartMs = createDateInTimezone(todayDateStr, workStartStr, timeZone).getTime();
  const workEndMs = createDateInTimezone(todayDateStr, workEndStr, timeZone).getTime();

  const activeBusyEvents = normalized.filter(evt => {
    if (evt.isBusy === false) return false;
    const s = new Date(evt.start).getTime();
    const e = new Date(evt.end).getTime();
    if (isNaN(s) || isNaN(e) || e <= s) return false;
    return nowMs >= s - bufferMs && nowMs < e + bufferMs;
  });

  if (activeBusyEvents.length === 0) {
    return false;
  }

  if (busyFilter === 'all_day') {
    return activeBusyEvents.some(evt => {
      if (evt.isAllDay) return true;
      const s = new Date(evt.start).getTime();
      const e = new Date(evt.end).getTime();
      if (workEndMs > workStartMs && daySchedule.enabled) {
        return s <= workStartMs && e >= workEndMs;
      }
      return e - s >= 7 * 3_600_000;
    });
  }

  // busyFilter === 'min_hours'
  const thresholdMs = normalizeBusyMinHours(busyMinHours) * 3_600_000;
  // Also check raw overlapping events so multi-day timed/all-day durations reflect true total span
  const rawMatch = events.some(evt => {
    if (evt.isBusy === false) return false;
    const s = new Date(evt.start).getTime();
    const e = new Date(evt.end).getTime();
    if (isNaN(s) || isNaN(e) || e <= s) return false;
    const activeNow = evt.isAllDay
      ? activeBusyEvents.some(a => a.id === evt.id || a.id.startsWith(`${evt.id}_day`))
      : nowMs >= s - bufferMs && nowMs < e + bufferMs;
    return activeNow && e - s >= thresholdMs;
  });
  if (rawMatch) return true;

  return activeBusyEvents.some(evt => {
    const s = new Date(evt.start).getTime();
    const e = new Date(evt.end).getTime();
    return e - s >= thresholdMs;
  });
}

export function shouldTriggerOutlookOoo(
  availability: AvailabilityResult,
  config: OutlookOooConfig,
  context?: {
    now: Date;
    schedule: ScheduleConfig;
    events: CalendarEvent[];
    timeZone?: string;
  }
): { active: boolean; matchedTrigger: OutlookOooTrigger | null } {
  const trigger = mapAvailabilityStatusToTrigger(availability.status);
  if (!config.enabled || !trigger) {
    return { active: false, matchedTrigger: null };
  }
  if (!config.triggers.includes(trigger)) {
    return { active: false, matchedTrigger: null };
  }

  if (trigger === 'busy' && config.busyFilter !== 'all') {
    if (availability.status === 'OVERRIDE_BUSY') {
      // Manual busy override has no calendar meeting duration; treat as non-matching unless 'all'
      return { active: false, matchedTrigger: null };
    }
    if (context) {
      const matched = doesBusyMeetingMatchFilter({
        now: context.now,
        schedule: context.schedule,
        events: context.events,
        timeZone: context.timeZone || context.schedule.timezone || 'Europe/Paris',
        busyFilter: config.busyFilter,
        busyMinHours: config.busyMinHours,
      });
      return matched ? { active: true, matchedTrigger: trigger } : { active: false, matchedTrigger: null };
    }
  }

  return { active: true, matchedTrigger: trigger };
}

const MONTHS_FR = [
  'janvier',
  'février',
  'mars',
  'avril',
  'mai',
  'juin',
  'juillet',
  'août',
  'septembre',
  'octobre',
  'novembre',
  'décembre',
];

const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const DAYS_FR = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const DAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function resolveOutlookReturnInfo(
  now: Date,
  availability: AvailabilityResult,
  schedule: ScheduleConfig,
  events: CalendarEvent[],
  timeZone: string = schedule.timezone || 'Europe/Paris',
  lang: AppLang = 'fr'
): OutlookReturnInfo {
  let targetDate: Date | null =
    availability.nextChangeDate && availability.nextChangeDate.getTime() > now.getTime()
      ? new Date(availability.nextChangeDate.getTime())
      : null;

  // If currently AVAILABLE or missing nextChangeDate, check next work start as helpful fallback for preview
  if (!targetDate) {
    const nextWork = getNextWorkStart(now, schedule, timeZone, events, undefined, lang);
    if (nextWork.date.getTime() > now.getTime()) {
      targetDate = nextWork.date;
    }
  }

  if (!targetDate || isNaN(targetDate.getTime())) {
    const unknownText = lang === 'en' ? 'shortly' : 'prochainement';
    return {
      hasReturnDate: false,
      returnDateIso: null,
      returnDateLong: unknownText,
      returnDateShort: unknownText,
      returnDayName: unknownText,
      returnTime: '',
      returnCombined: unknownText,
    };
  }

  const parts = getZonedDateParts(targetDate, timeZone);
  const dayName = (lang === 'en' ? DAYS_EN : DAYS_FR)[parts.dayOfWeek];
  const monthName = (lang === 'en' ? MONTHS_EN : MONTHS_FR)[parts.month - 1];
  const dd = String(parts.day).padStart(2, '0');
  const mm = String(parts.month).padStart(2, '0');
  const timeStr = formatTimeShort(targetDate, timeZone, lang);

  const returnDateLong =
    lang === 'en'
      ? `${dayName}, ${monthName} ${parts.day}, ${parts.year}`
      : `${dayName} ${parts.day} ${monthName} ${parts.year}`;

  const returnDateShort =
    lang === 'en' ? `${mm}/${dd}/${parts.year}` : `${dd}/${mm}/${parts.year}`;

  const returnCombined =
    lang === 'en'
      ? `${returnDateLong} at ${timeStr}`
      : `${returnDateLong} à ${timeStr}`;

  return {
    hasReturnDate: true,
    returnDateIso: targetDate.toISOString(),
    returnDateLong,
    returnDateShort,
    returnDayName: dayName,
    returnTime: timeStr,
    returnCombined,
  };
}

export function extractReasonFromTitle(title: string): string {
  const match = title.match(/\(([^)]+)\)\s*$/);
  if (match && match[1].trim()) {
    return match[1].trim();
  }
  return title.trim();
}

export function buildOutlookTemplateVariables(
  now: Date,
  availability: AvailabilityResult,
  schedule: ScheduleConfig,
  events: CalendarEvent[],
  profile: Partial<UserProfile>,
  timeZone: string = schedule.timezone || 'Europe/Paris',
  lang: AppLang = 'fr'
): OutlookTemplateVariables {
  const returnInfo = resolveOutlookReturnInfo(
    now,
    availability,
    schedule,
    events,
    timeZone,
    lang
  );

  return {
    reprise: returnInfo.returnCombined,
    date_reprise: returnInfo.returnDateLong,
    date_reprise_courte: returnInfo.returnDateShort,
    jour_reprise: returnInfo.returnDayName,
    heure_reprise: returnInfo.returnTime || (lang === 'en' ? 'opening' : "l'ouverture"),
    statut: availability.title || (lang === 'en' ? 'Away' : 'Absent'),
    sous_titre: availability.subtitle || '',
    motif: extractReasonFromTitle(availability.title || ''),
    nom: profile.name?.trim() || 'DispoLive',
    poste: profile.role?.trim() || '',
    entreprise: profile.company?.trim() || '',
    lien_agenda: profile.bookingUrl?.trim() || '',
  };
}

const TAG_ALIASES: Record<string, keyof OutlookTemplateVariables> = {
  reprise: 'reprise',
  return: 'reprise',
  date_reprise: 'date_reprise',
  return_date: 'date_reprise',
  date_reprise_courte: 'date_reprise_courte',
  return_date_short: 'date_reprise_courte',
  jour_reprise: 'jour_reprise',
  return_day: 'jour_reprise',
  heure_reprise: 'heure_reprise',
  return_time: 'heure_reprise',
  statut: 'statut',
  status: 'statut',
  sous_titre: 'sous_titre',
  subtitle: 'sous_titre',
  motif: 'motif',
  reason: 'motif',
  nom: 'nom',
  name: 'nom',
  poste: 'poste',
  role: 'poste',
  entreprise: 'entreprise',
  company: 'entreprise',
  lien_agenda: 'lien_agenda',
  booking_url: 'booking_url' as never,
};

// Fix alias mapping cleanly
TAG_ALIASES.booking_url = 'lien_agenda';

export function renderOutlookOooTemplate(
  template: string,
  variables: OutlookTemplateVariables
): string {
  const safeTemplate = (template || DEFAULT_OUTLOOK_OOO_TEMPLATE_FR).trim();
  const replaced = safeTemplate.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (full, rawKey: string) => {
    const mapped = TAG_ALIASES[rawKey.toLowerCase()];
    if (!mapped) return full;
    return variables[mapped] ?? '';
  });

  // Clean up redundant spaces before punctuation / blank lines created by empty optional tags
  return replaced
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeOutlookHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatReplyMessageHtml(plainText: string): string {
  const escaped = escapeOutlookHtml(plainText.trim());
  const paragraphs = escaped.split(/\n{2,}/).filter(Boolean);
  if (paragraphs.length === 0) return '';
  const body = paragraphs
    .map(p => `<p style="margin:0 0 12px 0;">${p.replace(/\n/g, '<br />')}</p>`)
    .join('');
  return `<html><body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1e293b;">${body}</body></html>`;
}

function toGraphUtcDateTimeString(date: Date): string {
  return date.toISOString().slice(0, 19);
}

export function buildGraphAutomaticRepliesPayload(params: {
  now: Date;
  availability: AvailabilityResult;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  profile: Partial<UserProfile>;
  config: OutlookOooConfig;
  timeZone?: string;
}): {
  shouldBeActive: boolean;
  matchedTrigger: OutlookOooTrigger | null;
  renderedText: string;
  renderedInternalText: string;
  variables: OutlookTemplateVariables;
  payload: GraphAutomaticRepliesSetting;
} {
  const {
    now,
    availability,
    schedule,
    events,
    profile,
    config,
    timeZone = schedule.timezone || 'Europe/Paris',
  } = params;
  const lang: AppLang = config.lang === 'en' ? 'en' : 'fr';
  const variables = buildOutlookTemplateVariables(
    now,
    availability,
    schedule,
    events,
    profile,
    timeZone,
    lang
  );

  const renderedText = renderOutlookOooTemplate(config.template, variables);
  const renderedInternalText = config.internalTemplate?.trim()
    ? renderOutlookOooTemplate(config.internalTemplate, variables)
    : renderedText;

  const { active, matchedTrigger } = shouldTriggerOutlookOoo(availability, config, {
    now,
    schedule,
    events,
    timeZone,
  });
  if (!active) {
    return {
      shouldBeActive: false,
      matchedTrigger: null,
      renderedText,
      renderedInternalText,
      variables,
      payload: {
        status: 'disabled',
      },
    };
  }

  const externalHtml = formatReplyMessageHtml(renderedText);
  const internalHtml = formatReplyMessageHtml(renderedInternalText);

  const endDate =
    availability.nextChangeDate &&
    availability.nextChangeDate.getTime() > now.getTime() + 60_000
      ? availability.nextChangeDate
      : null;

  if (endDate) {
    return {
      shouldBeActive: true,
      matchedTrigger,
      renderedText,
      renderedInternalText,
      variables,
      payload: {
        status: 'scheduled',
        externalAudience: config.externalAudience,
        scheduledStartDateTime: {
          dateTime: toGraphUtcDateTimeString(now),
          timeZone: 'UTC',
        },
        scheduledEndDateTime: {
          dateTime: toGraphUtcDateTimeString(endDate),
          timeZone: 'UTC',
        },
        internalReplyMessage: internalHtml,
        externalReplyMessage: externalHtml,
      },
    };
  }

  return {
    shouldBeActive: true,
    matchedTrigger,
    renderedText,
    renderedInternalText,
    variables,
    payload: {
      status: 'alwaysEnabled',
      externalAudience: config.externalAudience,
      internalReplyMessage: internalHtml,
      externalReplyMessage: externalHtml,
    },
  };
}

function normalizeGraphReplyTextForCompare(htmlOrText: string | undefined): string {
  if (!htmlOrText) return '';
  return htmlOrText
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n+/g, '\n')
    .trim();
}

function parseGraphDateMs(dt?: GraphDateTimeTimeZone): number | null {
  if (!dt?.dateTime) return null;
  const raw = dt.dateTime.trim();
  // Normalize UTC timestamps returned by Graph (e.g. "2026-12-21T07:30:00.0000000")
  const cleanIso = raw.replace(/\.\d+$/, '');
  const isoWithZ =
    !dt.timeZone || dt.timeZone.toUpperCase() === 'UTC'
      ? cleanIso.endsWith('Z')
        ? cleanIso
        : `${cleanIso}Z`
      : cleanIso;
  const ms = new Date(isoWithZ).getTime();
  return isNaN(ms) ? null : ms;
}

/**
 * Checks whether Outlook's current AutomaticRepliesSetting already reflects the desired state,
 * avoiding redundant PATCH calls that could reset Exchange's per-sender replied history.
 */
export function isGraphAutomaticRepliesEquivalent(
  current: GraphAutomaticRepliesSetting | null | undefined,
  desired: GraphAutomaticRepliesSetting,
  nowMs: number = Date.now()
): boolean {
  if (!current) return false;
  if (current.status !== desired.status) return false;
  if (desired.status === 'disabled') return true;

  if (
    desired.externalAudience &&
    current.externalAudience &&
    current.externalAudience !== desired.externalAudience
  ) {
    return false;
  }

  const curInt = normalizeGraphReplyTextForCompare(current.internalReplyMessage);
  const desInt = normalizeGraphReplyTextForCompare(desired.internalReplyMessage);
  const curExt = normalizeGraphReplyTextForCompare(current.externalReplyMessage);
  const desExt = normalizeGraphReplyTextForCompare(desired.externalReplyMessage);
  if (curInt !== desInt || curExt !== desExt) {
    return false;
  }

  if (desired.status === 'scheduled') {
    const curStart = parseGraphDateMs(current.scheduledStartDateTime);
    const curEnd = parseGraphDateMs(current.scheduledEndDateTime);
    const desEnd = parseGraphDateMs(desired.scheduledEndDateTime);
    if (curStart === null || curEnd === null || desEnd === null) return false;
    // Current schedule must still be active now, and end time must match within 2 minutes
    if (curStart > nowMs + 60_000) return false;
    if (Math.abs(curEnd - desEnd) > 120_000) return false;
  }

  return true;
}

export function buildPowerAutomateEvaluatePayload(params: {
  now: Date;
  availability: AvailabilityResult;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  profile: Partial<UserProfile>;
  config: OutlookOooConfig;
  timeZone?: string;
}) {
  const timeZone = params.timeZone || params.schedule.timezone || 'Europe/Paris';
  const lang: AppLang = params.config.lang === 'en' ? 'en' : 'fr';
  const built = buildGraphAutomaticRepliesPayload({ ...params, timeZone });
  const returnInfo = resolveOutlookReturnInfo(
    params.now,
    params.availability,
    params.schedule,
    params.events,
    timeZone,
    lang
  );
  const subjectPrefix = lang === 'en' ? 'Automatic reply' : 'Réponse automatique';
  const statusTitle = built.variables.statut;
  const replySubject = `${subjectPrefix} : ${statusTitle}`;
  const replyHtml = formatReplyMessageHtml(built.renderedText);

  return {
    ok: true,
    active: built.shouldBeActive,
    matchedTrigger: built.matchedTrigger,
    availabilityStatus: params.availability.status,
    statusTitle,
    reason: built.variables.motif,
    returnDate: returnInfo.returnDateIso,
    returnDateText: returnInfo.returnDateLong,
    returnDateShort: returnInfo.returnDateShort,
    returnTimeText: built.variables.heure_reprise,
    returnCombined: returnInfo.returnCombined,
    replySubject,
    replyText: built.renderedText,
    replyHtml,
    internalReplyText: built.renderedInternalText,
    internalReplyHtml: formatReplyMessageHtml(built.renderedInternalText),
    externalAudience: params.config.externalAudience,
    scheduledStartUtc: built.payload.scheduledStartDateTime?.dateTime || null,
    scheduledEndUtc: built.payload.scheduledEndDateTime?.dateTime || null,
    graphAutomaticRepliesPayload: built.payload,
    timezone: timeZone,
    evaluatedAt: params.now.toISOString(),
  };
}

export function formatOutlookConfigToEnvLines(
  config: OutlookOooConfig,
  refreshToken?: string
): string {
  const lines = [
    `OUTLOOK_OOO_ENABLED="${config.enabled ? 'true' : 'false'}"`,
    `OUTLOOK_OOO_MODE="${config.deliveryMode}"`,
    `OUTLOOK_OOO_TRIGGERS="${config.triggers.join(',')}"`,
    `OUTLOOK_OOO_EXTERNAL_AUDIENCE="${config.externalAudience}"`,
    `OUTLOOK_OOO_TEMPLATE="${config.template.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`,
  ];
  if (config.busyFilter !== 'all') {
    lines.push(`OUTLOOK_OOO_BUSY_FILTER="${config.busyFilter}"`);
    if (config.busyFilter === 'min_hours') {
      lines.push(`OUTLOOK_OOO_BUSY_MIN_HOURS="${config.busyMinHours}"`);
    }
  }
  if (config.internalTemplate?.trim()) {
    lines.push(
      `OUTLOOK_OOO_INTERNAL_TEMPLATE="${config.internalTemplate.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`
    );
  }
  if (refreshToken) {
    lines.push(`OUTLOOK_REFRESH_TOKEN="${refreshToken}"`);
  }
  return lines.join('\n');
}

export function escapeXml(raw: string): string {
  return raw
    // Strip illegal XML 1.0 control characters
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Formats plain text as inline HTML safe to interpolate directly inside a JSON string value
 * (e.g. Power Automate's Office 365 Outlook Graph PATCH body without extra replace() expressions).
 * Uses single-quoted HTML attributes and encodes literal double quotes, backslashes, and newlines.
 */
export function formatReplyMessageHtmlForJson(plainText: string): string {
  const cleaned = plainText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\t/g, ' ')
    .trim();
  const escaped = escapeOutlookHtml(cleaned)
    .replace(/\\/g, '&#92;')
    .replace(/&quot;/g, '&#34;')
    .replace(/"/g, '&#34;');
  const paragraphs = escaped.split(/\n{2,}/).filter(Boolean);
  if (paragraphs.length === 0) return '';
  const body = paragraphs
    .map(p => `<p style='margin:0 0 12px 0;'>${p.replace(/\n/g, '<br />')}</p>`)
    .join('');
  return `<html><body style='font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1e293b;'>${body}</body></html>`;
}

export function sanitizeRssLinkUrl(rawUrl: string | undefined): string {
  if (!rawUrl?.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    // Strip any query/hash secrets if someone passes an internal URL
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function stableHexFingerprint(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export interface OutlookRssFeedPayload {
  active: boolean;
  externalAudience: OutlookExternalAudience;
  replyText: string;
  replySubject: string;
  statusTitle: string;
  evaluatedAt: string;
  linkUrl?: string;
  lang?: AppLang;
}

export function buildOutlookOooRssXml(params: OutlookRssFeedPayload): string {
  const lang: AppLang = params.lang === 'en' ? 'en' : 'fr';
  const itemTitle = params.active ? 'OOO_ON' : 'OOO_OFF';
  const descriptionRaw = params.active
    ? formatReplyMessageHtmlForJson(params.replyText)
    : lang === 'en'
    ? `Auto-reply inactive (${params.statusTitle || 'Open'})`
    : `Répondeur inactif (${params.statusTitle || 'En ligne'})`;
  const descriptionClean = descriptionRaw.replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '&#92;');
  const safeLink = sanitizeRssLinkUrl(params.linkUrl);
  const pubDate = (() => {
    const d = new Date(params.evaluatedAt);
    return isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
  })();
  const guid = `dispolive-ooo:${params.active ? 'on' : 'off'}:${params.externalAudience}:${stableHexFingerprint(descriptionClean)}`;

  const channelLinkTag = safeLink ? `\n    <link>${escapeXml(safeLink)}</link>` : '';
  const itemLinkTag = safeLink ? `\n      <link>${escapeXml(safeLink)}</link>` : '';

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml('DispoLive Outlook OOO')}</title>${channelLinkTag}
    <description>${escapeXml(
      lang === 'en'
        ? 'Automatic reply status for Microsoft Outlook (Power Automate Standard RSS connector)'
        : 'Statut du répondeur automatique Outlook (connecteur RSS standard gratuit Power Automate)'
    )}</description>
    <language>${lang}</language>
    <lastBuildDate>${escapeXml(pubDate)}</lastBuildDate>
    <item>
      <title>${escapeXml(itemTitle)}</title>${itemLinkTag}
      <description>${escapeXml(descriptionClean)}</description>
      <category>${escapeXml(params.externalAudience)}</category>
      <guid isPermaLink="false">${escapeXml(guid)}</guid>
      <pubDate>${escapeXml(pubDate)}</pubDate>
    </item>
  </channel>
</rss>`;
}

