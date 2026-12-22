/**
 * Pure logic for Outlook Automatic Replies (Out of Office) via Microsoft Graph.
 * Zero network/DOM dependencies — cleanly unit-tested and shared between Studio preview & server sync.
 */

import {
  addDaysToDateStr,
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

export type OutlookOooTrigger = 'holiday' | 'day_off' | 'off_hours' | 'lunch' | 'busy' | 'dnd';
export type OutlookExternalAudience = 'none' | 'contactsOnly' | 'all';
export type OutlookDeliveryMode = 'graph' | 'powerautomate' | 'imap';
export type OutlookBusyFilter = 'all' | 'all_day' | 'min_hours';
export type OutlookEveCutoffMode = 'eve_end' | 'fixed_time' | 'until_return';

export const OUTLOOK_TEMPLATE_MAX_LEN = 32000;

export const OUTLOOK_OOO_TRIGGER_ENV_KEYS: Record<OutlookOooTrigger, string> = {
  holiday: 'OUTLOOK_OOO_TEMPLATE_HOLIDAY',
  day_off: 'OUTLOOK_OOO_TEMPLATE_DAY_OFF',
  off_hours: 'OUTLOOK_OOO_TEMPLATE_OFF_HOURS',
  lunch: 'OUTLOOK_OOO_TEMPLATE_LUNCH',
  busy: 'OUTLOOK_OOO_TEMPLATE_BUSY',
  dnd: 'OUTLOOK_OOO_TEMPLATE_DND',
};

export interface OutlookOooConfig {
  enabled: boolean;
  deliveryMode: OutlookDeliveryMode;
  triggers: OutlookOooTrigger[];
  busyFilter: OutlookBusyFilter;
  busyMinHours: number;
  eveCutoffMode?: OutlookEveCutoffMode;
  eveCutoffTime?: string;
  template: string;
  internalTemplate?: string;
  triggerTemplates?: Partial<Record<OutlookOooTrigger, string>>;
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
  date_du_jour: string;
  heure_actuelle: string;
  statut: string;
  sous_titre: string;
  motif: string;
  nom: string;
  prenom: string;
  nom_famille: string;
  email: string;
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
  triggers: ['holiday', 'day_off'],
  busyFilter: 'all',
  busyMinHours: 4,
  eveCutoffMode: 'eve_end',
  eveCutoffTime: '18:00',
  template: DEFAULT_OUTLOOK_OOO_TEMPLATE_FR,
  externalAudience: 'all',
  lang: 'fr',
};

const VALID_TRIGGERS = new Set<OutlookOooTrigger>([
  'holiday',
  'day_off',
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

export function normalizeEveCutoffMode(raw: unknown): OutlookEveCutoffMode {
  if (typeof raw === 'string') {
    const clean = raw.trim().toLowerCase();
    if (clean === 'fixed_time' || clean === 'fixed' || clean === 'time') return 'fixed_time';
    if (clean === 'until_return' || clean === 'return' || clean === 'none' || clean === 'off') {
      return 'until_return';
    }
    if (clean === 'eve_end' || clean === 'eve' || clean === 'default') return 'eve_end';
  }
  return 'eve_end';
}

export function normalizeEveCutoffTime(raw: unknown): string {
  if (typeof raw !== 'string') return '18:00';
  const clean = raw.trim().replace('h', ':').replace('H', ':');
  const match = clean.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) return '18:00';
  return `${match[1].padStart(2, '0')}:${match[2]}`;
}

export function normalizeTriggerTemplates(
  raw: unknown,
  maxLen: number = OUTLOOK_TEMPLATE_MAX_LEN
): Partial<Record<OutlookOooTrigger, string>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const result: Partial<Record<OutlookOooTrigger, string>> = {};
  for (const trigger of VALID_TRIGGERS) {
    const val = obj[trigger];
    if (typeof val === 'string') {
      const trimmed = val.slice(0, maxLen).trim();
      if (trimmed) {
        result[trigger] = trimmed;
      }
    }
  }
  return result;
}

export function resolveEffectiveTemplateForTrigger(
  config: OutlookOooConfig,
  trigger: OutlookOooTrigger | null | undefined
): string {
  if (trigger && config.triggerTemplates?.[trigger]?.trim()) {
    return config.triggerTemplates[trigger] as string;
  }
  return config.template;
}

export function encodeTemplateBase64Utf8(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeTemplateBase64Utf8(b64: string): string {
  const binary = atob(b64.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Normalizes OUTLOOK_OOO_TEMPLATE / OUTLOOK_OOO_INTERNAL_TEMPLATE values read from .env or Vercel UI:
 * - Decodes "b64:..." UTF-8 Base64 payloads losslessly (recommended for HTML signatures on Vercel)
 * - Repairs over-escaped HTML quotes (\" or \\\") and literal \n / \t sequences pasted into Vercel UI
 */
export function normalizeEnvOutlookTemplate(raw: string): string {
  let val = raw.trim();
  if (!val) return '';

  // Strip surrounding double quotes when the value came from a copied .env assignment
  if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
    const inner = val.slice(1, -1);
    if (
      inner.startsWith('b64:') ||
      /\\+"/.test(inner) ||
      /\\n/.test(inner) ||
      /\\r/.test(inner)
    ) {
      val = inner;
    }
  }

  if (val.startsWith('b64:')) {
    try {
      const decoded = decodeTemplateBase64Utf8(val.slice(4));
      if (decoded.trim()) return decoded.trim();
    } catch {
      // Fall through if malformed Base64
    }
  }

  // Repair literal escaped newlines/tabs stored by Vercel UI
  val = val.replace(/\\+r\\+n/g, '\n').replace(/\\+n/g, '\n').replace(/\\+r/g, '\n').replace(/\\+t/g, '\t');

  // Repair double/triple-escaped quotes inside HTML tags (e.g. style=\"...\" or style=\\\"...\\\")
  if (/<[a-z/!][^>]*\\+"/i.test(val) || /=\\+"/.test(val)) {
    val = val.replace(/\\+"/g, '"').replace(/\\+'/g, "'").replace(/\\\\/g, '\\');
  }

  return val.trim();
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
          if (parsed.eveCutoffMode !== undefined) {
            config.eveCutoffMode = normalizeEveCutoffMode(parsed.eveCutoffMode);
          }
          if (parsed.eveCutoffTime !== undefined) {
            config.eveCutoffTime = normalizeEveCutoffTime(parsed.eveCutoffTime);
          }
          if (typeof parsed.template === 'string' && parsed.template.trim()) {
            config.template = parsed.template;
          }
          if (typeof parsed.internalTemplate === 'string' && parsed.internalTemplate.trim()) {
            config.internalTemplate = parsed.internalTemplate;
          }
          if (parsed.triggerTemplates !== undefined) {
            const norm = normalizeTriggerTemplates(parsed.triggerTemplates);
            if (Object.keys(norm).length > 0) {
              config.triggerTemplates = norm;
            }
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

    if (env.OUTLOOK_OOO_CUTOFF_MODE?.trim()) {
      config.eveCutoffMode = normalizeEveCutoffMode(env.OUTLOOK_OOO_CUTOFF_MODE);
    }

    if (env.OUTLOOK_OOO_CUTOFF_TIME?.trim()) {
      config.eveCutoffTime = normalizeEveCutoffTime(env.OUTLOOK_OOO_CUTOFF_TIME);
    }

    if (env.OUTLOOK_OOO_TEMPLATE?.trim()) {
      config.template = normalizeEnvOutlookTemplate(env.OUTLOOK_OOO_TEMPLATE);
    }

    if (env.OUTLOOK_OOO_INTERNAL_TEMPLATE?.trim()) {
      config.internalTemplate = normalizeEnvOutlookTemplate(env.OUTLOOK_OOO_INTERNAL_TEMPLATE);
    }

    for (const [trigger, envKey] of Object.entries(OUTLOOK_OOO_TRIGGER_ENV_KEYS) as Array<
      [OutlookOooTrigger, string]
    >) {
      const rawVal = env[envKey]?.trim();
      if (rawVal) {
        const normalized = normalizeEnvOutlookTemplate(rawVal);
        if (normalized) {
          config.triggerTemplates = {
            ...(config.triggerTemplates || {}),
            [trigger]: normalized,
          };
        }
      }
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
    if (override.eveCutoffMode !== undefined) {
      config.eveCutoffMode = normalizeEveCutoffMode(override.eveCutoffMode);
    }
    if (override.eveCutoffTime !== undefined) {
      config.eveCutoffTime = normalizeEveCutoffTime(override.eveCutoffTime);
    }
    if (typeof override.template === 'string' && override.template.trim()) {
      config.template = override.template;
    }
    if (typeof override.internalTemplate === 'string') {
      config.internalTemplate = override.internalTemplate.trim()
        ? override.internalTemplate
        : undefined;
    }
    if (override.triggerTemplates !== undefined) {
      const cleaned = normalizeTriggerTemplates(override.triggerTemplates);
      config.triggerTemplates = Object.keys(cleaned).length > 0 ? cleaned : undefined;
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
  status: AvailabilityStatus,
  isWeekdayDayOff?: boolean
): OutlookOooTrigger | null {
  switch (status) {
    case 'HOLIDAY':
      return isWeekdayDayOff ? 'day_off' : 'holiday';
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

export function computeAutoOffCutoffInfo(params: {
  now: Date;
  availability: AvailabilityResult;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  timeZone?: string;
  trigger: OutlookOooTrigger | null;
  config: OutlookOooConfig;
  lang?: AppLang;
}): { date: Date | null; isoUtc: string | null; text: string | null } {
  const { now, availability, schedule, events, trigger, config } = params;
  const lang: AppLang = params.lang || (config.lang === 'en' ? 'en' : 'fr');
  const mode: OutlookEveCutoffMode = normalizeEveCutoffMode(config.eveCutoffMode);

  if ((trigger !== 'holiday' && trigger !== 'day_off') || mode === 'until_return') {
    return { date: null, isoUtc: null, text: null };
  }

  const timeZone = params.timeZone || schedule.timezone || 'Europe/Paris';
  const nextReturnDate =
    availability.nextChangeDate && availability.nextChangeDate.getTime() > now.getTime()
      ? availability.nextChangeDate
      : getNextWorkStart(now, schedule, timeZone, events).date;

  if (!nextReturnDate || isNaN(nextReturnDate.getTime())) {
    return { date: null, isoUtc: null, text: null };
  }

  const returnParts = getZonedDateParts(nextReturnDate, timeZone);
  const returnDateStr = `${returnParts.year}-${String(returnParts.month).padStart(2, '0')}-${String(returnParts.day).padStart(2, '0')}`;
  const eveDateStr = addDaysToDateStr(returnDateStr, -1);

  const cutoffTimeStr =
    mode === 'fixed_time'
      ? normalizeEveCutoffTime(config.eveCutoffTime)
      : getEffectiveDaySchedule(eveDateStr, schedule).end?.trim() || '18:00';

  const cutoffDate = createDateInTimezone(eveDateStr, cutoffTimeStr, timeZone);
  if (isNaN(cutoffDate.getTime())) {
    return { date: null, isoUtc: null, text: null };
  }

  const cParts = getZonedDateParts(cutoffDate, timeZone);
  const dayName = (lang === 'en' ? DAYS_EN : DAYS_FR)[cParts.dayOfWeek];
  const monthName = (lang === 'en' ? MONTHS_EN : MONTHS_FR)[cParts.month - 1];
  const timeShort = formatTimeShort(cutoffDate, timeZone, lang);
  const text =
    lang === 'en'
      ? `${dayName}, ${monthName} ${cParts.day} at ${timeShort}`
      : `${dayName} ${cParts.day} ${monthName} à ${timeShort}`;

  return {
    date: cutoffDate,
    isoUtc: cutoffDate.toISOString(),
    text,
  };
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
  const trigger = mapAvailabilityStatusToTrigger(availability.status, availability.isWeekdayDayOff);
  if (!config.enabled || !trigger) {
    return { active: false, matchedTrigger: null };
  }
  if (!config.triggers.includes(trigger)) {
    return { active: false, matchedTrigger: null };
  }

  // Stop activating holiday / day_off auto-reply based on configured eveCutoffMode
  // (default 'eve_end': Monday off, Tuesday work starts 08:30 -> shuts off starting Monday 17:30).
  if ((trigger === 'holiday' || trigger === 'day_off') && context) {
    const cutoff = computeAutoOffCutoffInfo({
      now: context.now,
      availability,
      schedule: context.schedule,
      events: context.events,
      timeZone: context.timeZone,
      trigger,
      config,
    });
    if (cutoff.date && context.now.getTime() >= cutoff.date.getTime()) {
      return { active: false, matchedTrigger: null };
    }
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

export function splitPersonFullName(fullName: string): { firstName: string; lastName: string } {
  const clean = fullName.trim().replace(/\s+/g, ' ');
  if (!clean) return { firstName: '', lastName: '' };
  const idx = clean.indexOf(' ');
  if (idx === -1) return { firstName: clean, lastName: '' };
  return {
    firstName: clean.slice(0, idx).trim(),
    lastName: clean.slice(idx + 1).trim(),
  };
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
  const fullName = profile.name?.trim() || 'DispoLive';
  const { firstName, lastName } = splitPersonFullName(fullName);
  const nowParts = getZonedDateParts(now, timeZone);
  const nowDayName = (lang === 'en' ? DAYS_EN : DAYS_FR)[nowParts.dayOfWeek];
  const nowMonthName = (lang === 'en' ? MONTHS_EN : MONTHS_FR)[nowParts.month - 1];
  const todayLong =
    lang === 'en'
      ? `${nowDayName}, ${nowMonthName} ${nowParts.day}, ${nowParts.year}`
      : `${nowDayName} ${nowParts.day} ${nowMonthName} ${nowParts.year}`;
  const currentTime = formatTimeShort(now, timeZone, lang);

  return {
    reprise: returnInfo.returnCombined,
    date_reprise: returnInfo.returnDateLong,
    date_reprise_courte: returnInfo.returnDateShort,
    jour_reprise: returnInfo.returnDayName,
    heure_reprise: returnInfo.returnTime || (lang === 'en' ? 'opening' : "l'ouverture"),
    date_du_jour: todayLong,
    heure_actuelle: currentTime,
    statut: availability.title || (lang === 'en' ? 'Away' : 'Absent'),
    sous_titre: availability.subtitle || '',
    motif: extractReasonFromTitle(availability.title || ''),
    nom: fullName,
    prenom: firstName,
    nom_famille: lastName,
    email: profile.email?.trim() || '',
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
  date_du_jour: 'date_du_jour',
  today: 'date_du_jour',
  heure_actuelle: 'heure_actuelle',
  current_time: 'heure_actuelle',
  statut: 'statut',
  status: 'statut',
  sous_titre: 'sous_titre',
  subtitle: 'sous_titre',
  motif: 'motif',
  reason: 'motif',
  nom: 'nom',
  name: 'nom',
  full_name: 'nom',
  nom_complet: 'nom',
  prenom: 'prenom',
  first_name: 'prenom',
  firstname: 'prenom',
  nom_famille: 'nom_famille',
  last_name: 'nom_famille',
  lastname: 'nom_famille',
  surname: 'nom_famille',
  email: 'email',
  courriel: 'email',
  poste: 'poste',
  role: 'poste',
  entreprise: 'entreprise',
  company: 'entreprise',
  lien_agenda: 'lien_agenda',
  booking_url: 'lien_agenda',
};

export function renderOutlookOooTemplate(
  template: string,
  variables: OutlookTemplateVariables,
  opts?: { escapeHtmlValues?: boolean }
): string {
  const safeTemplate = (template || DEFAULT_OUTLOOK_OOO_TEMPLATE_FR).trim();
  const replaced = safeTemplate.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (full, rawKey: string) => {
    const mapped = TAG_ALIASES[rawKey.toLowerCase()];
    if (!mapped) return full;
    const rawVal = variables[mapped] ?? '';
    return opts?.escapeHtmlValues ? escapeOutlookHtml(rawVal) : rawVal;
  });

  if (opts?.escapeHtmlValues) {
    return replaced.trim();
  }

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

export function isHtmlOutlookTemplate(raw: string): boolean {
  if (!raw?.trim()) return false;
  return /<\/?(?:html|body|div|p|br|table|thead|tbody|tfoot|tr|td|th|a|img|span|strong|b|em|i|u|ul|ol|li|h[1-6]|hr)\b[^>]*>/i.test(
    raw
  );
}

/**
 * Extracts the inner markup of a full HTML document (<body>...</body>) if present.
 */
export function extractEmailBodyInnerHtml(rawHtml: string): string {
  const match = rawHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  return (match ? match[1] : rawHtml).trim();
}

/**
 * Sanitizes email/signature HTML so it stays safe for preview and outbound Outlook replies.
 * Preserves tables, links, images (http/https/data:image/*), and inline styles needed by email signatures.
 */
export function sanitizeOutlookEmailHtml(rawHtml: string): string {
  let out = rawHtml
    // Strip HTML comments (including MS Office conditional comments that can hide scripts)
    .replace(/<!--[\s\S]*?-->/g, '')
    // Strip dangerous container elements and their contents
    .replace(
      /<\s*(script|iframe|object|embed|applet|form|svg|math|noscript|textarea|select|button)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
      ''
    )
    // Strip dangling/self-closing dangerous tags
    .replace(
      /<\s*\/?\s*(script|iframe|object|embed|applet|form|input|button|textarea|select|meta|link|base|svg|math)\b[^>]*\/?\s*>/gi,
      ''
    )
    // Strip inline event handlers (onClick, onError, etc.), srcdoc, and formaction
    .replace(
      /\s+(?:on[a-z0-9_-]+|srcdoc|formaction)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,
      ''
    );

  // Neutralize dangerous URL schemes in href/src/background attributes
  out = out.replace(
    /(\s+(?:href|src|background)\s*=\s*)(["']?)([\s\S]*?)\2(?=[\s>/])/gi,
    (_full, prefix: string, quote: string, rawVal: string) => {
      const val = rawVal.trim();
      const compact = val.replace(/[\x00-\x20]+/g, '').toLowerCase();
      const isDangerous =
        compact.startsWith('javascript:') ||
        compact.startsWith('vbscript:') ||
        (compact.startsWith('data:') && !compact.startsWith('data:image/'));
      if (isDangerous) {
        return `${prefix}${quote}#${quote}`;
      }
      return `${prefix}${quote}${rawVal}${quote}`;
    }
  );

  // Neutralize CSS expressions / javascript: URLs inside style attributes
  out = out.replace(
    /(\s+style\s*=\s*)(["'])([\s\S]*?)\2/gi,
    (_full, prefix: string, quote: string, rawStyle: string) => {
      const cleaned = rawStyle
        .replace(/expression\s*\([^)]*\)/gi, '')
        .replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^)]*\)/gi, '')
        .replace(/(?:javascript|vbscript)\s*:/gi, '');
      return `${prefix}${quote}${cleaned}${quote}`;
    }
  );

  return out.trim();
}

export function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#92;/gi, '\\')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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

export function wrapEmailBodyIfNeeded(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) return '';
  if (/<html\b/i.test(trimmed)) return trimmed;
  return `<html><body style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1e293b;">${trimmed}</body></html>`;
}

/**
 * Converts HTML template/signature markup into single-quoted attribute form with no raw
 * double quotes, backslashes, or newlines so Power Automate's RSS summary chip can sit
 * safely inside a JSON string value.
 */
export function makeHtmlJsonSafe(sanitizedHtml: string): string {
  let out = sanitizedHtml
    .replace(/\r\n/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\\/g, '&#92;');
  // Convert double-quoted HTML attributes to single-quoted attributes
  out = out.replace(/=\s*"([^"]*)"/g, (_m, val: string) => `='${val.replace(/'/g, '&#39;')}'`);
  // Encode any remaining literal double quotes in text nodes
  out = out.replace(/"/g, '&#34;');
  return out.trim();
}

/**
 * Appends an imported HTML email signature cleanly to either a plain-text or HTML template.
 */
export function appendHtmlSignatureToTemplate(
  currentTemplate: string,
  rawSignatureHtml: string
): string {
  const cleanSig = sanitizeOutlookEmailHtml(extractEmailBodyInnerHtml(rawSignatureHtml));
  if (!cleanSig) return currentTemplate;

  const base = currentTemplate.trim();
  if (!base) {
    return wrapEmailBodyIfNeeded(cleanSig);
  }

  if (isHtmlOutlookTemplate(base)) {
    const wrappedSig = `<div style="margin-top:16px;">${cleanSig}</div>`;
    if (/<\/body>/i.test(base)) {
      return base.replace(/<\/body>/i, `${wrappedSig}\n</body>`);
    }
    return `${base}\n${wrappedSig}`;
  }

  // Convert plain-text paragraphs into HTML while preserving {{tags}} verbatim
  const paragraphs = base
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .filter(Boolean)
    .map(p => `<p style="margin:0 0 12px 0;">${p.replace(/\n/g, '<br />')}</p>`)
    .join('\n');
  return `${paragraphs}\n<div style="margin-top:16px;">\n${cleanSig}\n</div>`;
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
  isHtml: boolean;
  renderedText: string;
  renderedInternalText: string;
  renderedHtml: string;
  renderedInternalHtml: string;
  autoOffAtUtc: string | null;
  autoOffAtText: string | null;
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

  const { active, matchedTrigger } = shouldTriggerOutlookOoo(availability, config, {
    now,
    schedule,
    events,
    timeZone,
  });
  const candidateTrigger =
    matchedTrigger || mapAvailabilityStatusToTrigger(availability.status, availability.isWeekdayDayOff);
  const extRawTemplate = resolveEffectiveTemplateForTrigger(config, candidateTrigger);

  const extIsHtml = isHtmlOutlookTemplate(extRawTemplate);
  const intRawTemplate = config.internalTemplate?.trim() ? config.internalTemplate : extRawTemplate;
  const intIsHtml = isHtmlOutlookTemplate(intRawTemplate);

  const externalHtml = extIsHtml
    ? wrapEmailBodyIfNeeded(
        renderOutlookOooTemplate(sanitizeOutlookEmailHtml(extRawTemplate), variables, {
          escapeHtmlValues: true,
        })
      )
    : formatReplyMessageHtml(renderOutlookOooTemplate(extRawTemplate, variables));
  const internalHtml = intIsHtml
    ? wrapEmailBodyIfNeeded(
        renderOutlookOooTemplate(sanitizeOutlookEmailHtml(intRawTemplate), variables, {
          escapeHtmlValues: true,
        })
      )
    : formatReplyMessageHtml(renderOutlookOooTemplate(intRawTemplate, variables));

  const renderedText = extIsHtml
    ? stripHtmlToPlainText(externalHtml)
    : renderOutlookOooTemplate(extRawTemplate, variables);
  const renderedInternalText = intIsHtml
    ? stripHtmlToPlainText(internalHtml)
    : renderOutlookOooTemplate(intRawTemplate, variables);

  if (!active) {
    return {
      shouldBeActive: false,
      matchedTrigger: null,
      isHtml: extIsHtml,
      renderedText,
      renderedInternalText,
      renderedHtml: externalHtml,
      renderedInternalHtml: internalHtml,
      autoOffAtUtc: null,
      autoOffAtText: null,
      variables,
      payload: {
        status: 'disabled',
      },
    };
  }

  const autoOffInfo = computeAutoOffCutoffInfo({
    now,
    availability,
    schedule,
    events,
    timeZone,
    trigger: matchedTrigger,
    config,
    lang,
  });

  const endDate =
    availability.nextChangeDate &&
    availability.nextChangeDate.getTime() > now.getTime() + 60_000
      ? availability.nextChangeDate
      : null;

  if (endDate) {
    return {
      shouldBeActive: true,
      matchedTrigger,
      isHtml: extIsHtml,
      renderedText,
      renderedInternalText,
      renderedHtml: externalHtml,
      renderedInternalHtml: internalHtml,
      autoOffAtUtc: autoOffInfo.isoUtc,
      autoOffAtText: autoOffInfo.text,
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
    isHtml: extIsHtml,
    renderedText,
    renderedInternalText,
    renderedHtml: externalHtml,
    renderedInternalHtml: internalHtml,
    autoOffAtUtc: autoOffInfo.isoUtc,
    autoOffAtText: autoOffInfo.text,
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

  return {
    ok: true,
    active: built.shouldBeActive,
    matchedTrigger: built.matchedTrigger,
    isHtml: built.isHtml,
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
    replyHtml: built.renderedHtml,
    internalReplyText: built.renderedInternalText,
    internalReplyHtml: built.renderedInternalHtml,
    externalAudience: params.config.externalAudience,
    scheduledStartUtc: built.payload.scheduledStartDateTime?.dateTime || null,
    scheduledEndUtc: built.payload.scheduledEndDateTime?.dateTime || null,
    autoOffAtUtc: built.autoOffAtUtc,
    autoOffAtText: built.autoOffAtText,
    graphAutomaticRepliesPayload: built.payload,
    timezone: timeZone,
    evaluatedAt: params.now.toISOString(),
  };
}

function serializeEnvTemplateValue(template: string): string {
  // First undo any accidentally pasted over-escaping before exporting
  const clean = normalizeEnvOutlookTemplate(template) || template;
  if (isHtmlOutlookTemplate(clean)) {
    // Use lossless single-line UTF-8 Base64 for HTML templates so Vercel UI never corrupts quotes/backslashes
    return `b64:${encodeTemplateBase64Utf8(clean)}`;
  }
  return clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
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
    `OUTLOOK_OOO_TEMPLATE="${serializeEnvTemplateValue(config.template)}"`,
  ];
  if (config.busyFilter !== 'all') {
    lines.push(`OUTLOOK_OOO_BUSY_FILTER="${config.busyFilter}"`);
    if (config.busyFilter === 'min_hours') {
      lines.push(`OUTLOOK_OOO_BUSY_MIN_HOURS="${config.busyMinHours}"`);
    }
  }
  const cutoffMode = normalizeEveCutoffMode(config.eveCutoffMode);
  if (cutoffMode !== 'eve_end') {
    lines.push(`OUTLOOK_OOO_CUTOFF_MODE="${cutoffMode}"`);
  }
  if (cutoffMode === 'fixed_time') {
    lines.push(`OUTLOOK_OOO_CUTOFF_TIME="${normalizeEveCutoffTime(config.eveCutoffTime)}"`);
  }
  if (config.internalTemplate?.trim()) {
    lines.push(
      `OUTLOOK_OOO_INTERNAL_TEMPLATE="${serializeEnvTemplateValue(config.internalTemplate)}"`
    );
  }
  if (config.triggerTemplates) {
    for (const [trigger, envKey] of Object.entries(OUTLOOK_OOO_TRIGGER_ENV_KEYS) as Array<
      [OutlookOooTrigger, string]
    >) {
      const val = config.triggerTemplates[trigger]?.trim();
      if (val) {
        lines.push(`${envKey}="${serializeEnvTemplateValue(val)}"`);
      }
    }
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
  replyHtml?: string;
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
    ? params.replyHtml?.trim()
      ? makeHtmlJsonSafe(sanitizeOutlookEmailHtml(params.replyHtml))
      : formatReplyMessageHtmlForJson(params.replyText)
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

