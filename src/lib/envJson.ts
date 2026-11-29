import {
  normalizeProfileMode,
  sanitizeOptionalContactField,
  type DayOfWeek,
  type ProfileMode,
  type ScheduleConfig,
} from './availability.ts';

export type EnvJsonVarName = 'PERSONAL_JSON' | 'SCHEDULE_JSON';

export type EnvJsonConvertResult =
  | {
      ok: true;
      envVarName: EnvJsonVarName;
      minifiedValue: string;
      envLine: string;
      charCount: number;
    }
  | {
      ok: false;
      error: string;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function escapeSingleQuotesForEnvJson(minifiedJson: string): string {
  // \u0027 is standard RFC 8259 JSON and prevents breaking single-quoted values in .env / shell
  return minifiedJson.replace(/'/g, '\\u0027');
}

function sanitizePersonalObject(raw: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if ('name' in raw) {
    result.name = sanitizeOptionalContactField(raw.name);
  }
  if ('role' in raw) {
    result.role = sanitizeOptionalContactField(raw.role);
  }
  if ('company' in raw) {
    result.company = sanitizeOptionalContactField(raw.company);
  }
  if ('email' in raw) {
    result.email = sanitizeOptionalContactField(raw.email);
  }
  if ('bookingUrl' in raw) {
    result.bookingUrl = sanitizeOptionalContactField(raw.bookingUrl);
  }
  if ('mode' in raw && raw.mode !== undefined && raw.mode !== null) {
    const mode: ProfileMode = normalizeProfileMode(raw.mode, 'person');
    result.mode = mode;
  }
  return result;
}

const RECOGNIZED_SCHEDULE_KEYS = ['timezone', 'days', 'lunchBreak', 'bufferMinutes', 'closures', 'openings'];
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_EXPR_REGEX = /^(?:\d{4}-)?(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function parseHhMmToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

function isValidCalendarDateExpr(expr: string): boolean {
  if (!DATE_EXPR_REGEX.test(expr)) return false;
  const parts = expr.split('-').map(Number);
  const year = parts.length === 3 ? parts[0] : 2024;
  const month = parts.length === 3 ? parts[1] : parts[0];
  const day = parts.length === 3 ? parts[2] : parts[1];
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function validateScheduleObject(raw: Record<string, unknown>): string | null {
  if ('timezone' in raw && raw.timezone !== undefined) {
    if (typeof raw.timezone !== 'string' || !raw.timezone.trim() || !isValidTimeZone(raw.timezone.trim())) {
      return 'Fuseau horaire IANA invalide dans "timezone" (ex. "Europe/Paris", "Indian/Reunion").';
    }
  }

  if ('days' in raw && raw.days !== undefined) {
    if (!isPlainObject(raw.days)) {
      return 'Le champ "days" doit être un objet indexé de "0" (dimanche) à "6" (samedi).';
    }
    for (const [dayKey, dayConf] of Object.entries(raw.days)) {
      if (!/^[0-6]$/.test(dayKey)) {
        return `Clé de jour invalide dans "days" : "${dayKey}" (attendu : "0" à "6").`;
      }
      if (!isPlainObject(dayConf)) {
        return `Configuration invalide pour le jour "${dayKey}" dans "days".`;
      }
      if ('enabled' in dayConf && dayConf.enabled !== undefined && typeof dayConf.enabled !== 'boolean') {
        return `Le champ "enabled" du jour "${dayKey}" doit être un booléen (true/false).`;
      }
      if ('start' in dayConf && dayConf.start !== undefined) {
        if (typeof dayConf.start !== 'string' || !TIME_HHMM_REGEX.test(dayConf.start)) {
          return `Heure de début invalide pour le jour "${dayKey}" : format HH:mm attendu (ex. "09:00").`;
        }
      }
      if ('end' in dayConf && dayConf.end !== undefined) {
        if (typeof dayConf.end !== 'string' || !TIME_HHMM_REGEX.test(dayConf.end)) {
          return `Heure de fin invalide pour le jour "${dayKey}" : format HH:mm attendu (ex. "18:00").`;
        }
      }
      if (
        dayConf.enabled !== false &&
        typeof dayConf.start === 'string' &&
        typeof dayConf.end === 'string' &&
        parseHhMmToMinutes(dayConf.start) >= parseHhMmToMinutes(dayConf.end)
      ) {
        return `Plage horaire invalide pour le jour "${dayKey}" : l’heure de début (${dayConf.start}) doit précéder l’heure de fin (${dayConf.end}).`;
      }
    }
  }

  if ('lunchBreak' in raw && raw.lunchBreak !== undefined) {
    if (!isPlainObject(raw.lunchBreak)) {
      return 'Le champ "lunchBreak" doit être un objet.';
    }
    const lb = raw.lunchBreak;
    if ('enabled' in lb && lb.enabled !== undefined && typeof lb.enabled !== 'boolean') {
      return 'Le champ "lunchBreak.enabled" doit être un booléen (true/false).';
    }
    if ('start' in lb && lb.start !== undefined) {
      if (typeof lb.start !== 'string' || !TIME_HHMM_REGEX.test(lb.start)) {
        return 'Heure de début invalide dans "lunchBreak.start" : format HH:mm attendu (ex. "12:30").';
      }
    }
    if ('end' in lb && lb.end !== undefined) {
      if (typeof lb.end !== 'string' || !TIME_HHMM_REGEX.test(lb.end)) {
        return 'Heure de fin invalide dans "lunchBreak.end" : format HH:mm attendu (ex. "13:30").';
      }
    }
    if (
      lb.enabled === true &&
      typeof lb.start === 'string' &&
      typeof lb.end === 'string' &&
      parseHhMmToMinutes(lb.start) >= parseHhMmToMinutes(lb.end)
    ) {
      return `Pause déjeuner invalide : l’heure de début (${lb.start}) doit précéder l’heure de fin (${lb.end}).`;
    }
    if ('days' in lb && lb.days !== undefined) {
      if (!isPlainObject(lb.days)) {
        return 'Le champ "lunchBreak.days" doit être un objet indexé de "0" à "6".';
      }
      for (const [dayKey, ov] of Object.entries(lb.days)) {
        if (!/^[0-6]$/.test(dayKey)) {
          return `Clé de jour invalide dans "lunchBreak.days" : "${dayKey}" (attendu : "0" à "6").`;
        }
        if (!isPlainObject(ov)) {
          return `Configuration invalide dans "lunchBreak.days.${dayKey}".`;
        }
        if ('enabled' in ov && ov.enabled !== undefined && typeof ov.enabled !== 'boolean') {
          return `Le champ "enabled" de "lunchBreak.days.${dayKey}" doit être un booléen.`;
        }
        if ('start' in ov && ov.start !== undefined) {
          if (typeof ov.start !== 'string' || !TIME_HHMM_REGEX.test(ov.start)) {
            return `Heure de début invalide dans "lunchBreak.days.${dayKey}" : format HH:mm attendu.`;
          }
        }
        if ('end' in ov && ov.end !== undefined) {
          if (typeof ov.end !== 'string' || !TIME_HHMM_REGEX.test(ov.end)) {
            return `Heure de fin invalide dans "lunchBreak.days.${dayKey}" : format HH:mm attendu.`;
          }
        }
        if (
          ov.enabled !== false &&
          typeof ov.start === 'string' &&
          typeof ov.end === 'string' &&
          parseHhMmToMinutes(ov.start) >= parseHhMmToMinutes(ov.end)
        ) {
          return `Pause déjeuner invalide pour le jour "${dayKey}" : l’heure de début (${ov.start}) doit précéder l’heure de fin (${ov.end}).`;
        }
      }
    }
  }

  if ('bufferMinutes' in raw && raw.bufferMinutes !== undefined) {
    if (
      typeof raw.bufferMinutes !== 'number' ||
      !Number.isFinite(raw.bufferMinutes) ||
      raw.bufferMinutes < 0 ||
      raw.bufferMinutes > 240
    ) {
      return 'Le champ "bufferMinutes" doit être un nombre compris entre 0 et 240 minutes.';
    }
  }

  if ('closures' in raw && raw.closures !== undefined) {
    if (!Array.isArray(raw.closures)) {
      return 'Le champ "closures" doit être un tableau de périodes de fermeture.';
    }
    for (let i = 0; i < raw.closures.length; i++) {
      const c = raw.closures[i];
      if (!isPlainObject(c)) {
        return `Fermeture #${i + 1} invalide dans "closures" : objet attendu.`;
      }
      if (typeof c.startDate !== 'string' || !isValidCalendarDateExpr(c.startDate.trim())) {
        return `Date "startDate" invalide dans closures[${i}] (format YYYY-MM-DD ou MM-DD attendu).`;
      }
      if ('endDate' in c && c.endDate !== undefined && c.endDate !== '') {
        if (typeof c.endDate !== 'string' || !isValidCalendarDateExpr(c.endDate.trim())) {
          return `Date "endDate" invalide dans closures[${i}] (format YYYY-MM-DD ou MM-DD attendu).`;
        }
        const s = c.startDate.trim();
        const e = c.endDate.trim();
        if (s.length === e.length && s > e) {
          return `Période invalide dans closures[${i}] : startDate (${s}) est postérieure à endDate (${e}).`;
        }
      }
      if ('type' in c && c.type !== undefined && c.type !== 'holiday' && c.type !== 'vacation') {
        return `Type de fermeture invalide dans closures[${i}] (attendu : "holiday" ou "vacation").`;
      }
      if ('annual' in c && c.annual !== undefined && typeof c.annual !== 'boolean') {
        return `Le champ "annual" dans closures[${i}] doit être un booléen (true/false).`;
      }
    }
  }

  if ('openings' in raw && raw.openings !== undefined) {
    if (!Array.isArray(raw.openings)) {
      return 'Le champ "openings" doit être un tableau d’ouvertures exceptionnelles.';
    }
    for (let i = 0; i < raw.openings.length; i++) {
      const o = raw.openings[i];
      if (!isPlainObject(o)) {
        return `Ouverture #${i + 1} invalide dans "openings" : objet attendu.`;
      }
      if (typeof o.startDate !== 'string' || !isValidCalendarDateExpr(o.startDate.trim())) {
        return `Date "startDate" invalide dans openings[${i}] (format YYYY-MM-DD ou MM-DD attendu).`;
      }
      if ('endDate' in o && o.endDate !== undefined && o.endDate !== '') {
        if (typeof o.endDate !== 'string' || !isValidCalendarDateExpr(o.endDate.trim())) {
          return `Date "endDate" invalide dans openings[${i}] (format YYYY-MM-DD ou MM-DD attendu).`;
        }
        const s = o.startDate.trim();
        const e = o.endDate.trim();
        if (s.length === e.length && s > e) {
          return `Période invalide dans openings[${i}] : startDate (${s}) est postérieure à endDate (${e}).`;
        }
      }
      if ('start' in o && o.start !== undefined && o.start !== '') {
        if (typeof o.start !== 'string' || !TIME_HHMM_REGEX.test(o.start.trim())) {
          return `Heure de début invalide dans openings[${i}] : format HH:mm attendu (ex. "08:30").`;
        }
      }
      if ('end' in o && o.end !== undefined && o.end !== '') {
        if (typeof o.end !== 'string' || !TIME_HHMM_REGEX.test(o.end.trim())) {
          return `Heure de fin invalide dans openings[${i}] : format HH:mm attendu (ex. "17:30").`;
        }
      }
      if (
        typeof o.start === 'string' &&
        o.start.trim() &&
        typeof o.end === 'string' &&
        o.end.trim() &&
        parseHhMmToMinutes(o.start.trim()) >= parseHhMmToMinutes(o.end.trim())
      ) {
        return `Plage horaire invalide dans openings[${i}] : l’heure de début (${o.start}) doit précéder l’heure de fin (${o.end}).`;
      }
      if ('annual' in o && o.annual !== undefined && typeof o.annual !== 'boolean') {
        return `Le champ "annual" dans openings[${i}] doit être un booléen (true/false).`;
      }
    }
  }

  return null;
}

/**
 * Validates and transforms any formatted JSON string into a single-line env-safe value
 * and `VAR='...'` line ready for `.env` or Vercel Environment Variables.
 */
export function convertJsonToEnvOutput(
  rawInput: string,
  envVarName: EnvJsonVarName
): EnvJsonConvertResult {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error: 'Collez un contenu JSON valide pour générer la variable d’environnement.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: any) {
    return {
      ok: false,
      error: `JSON invalide : ${err?.message || 'vérifiez la syntaxe (guillemets doubles, virgules).'}`,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      error: 'Le JSON doit être un objet ({ ... }), pas un tableau ni une valeur simple.',
    };
  }

  let normalizedObj: Record<string, unknown>;
  if (envVarName === 'PERSONAL_JSON') {
    normalizedObj = sanitizePersonalObject(parsed);
    if (Object.keys(normalizedObj).length === 0) {
      return {
        ok: false,
        error:
          'Aucune clé reconnue trouvée (attendu : name, role, company, email, bookingUrl, mode).',
      };
    }
  } else {
    const hasScheduleKey = RECOGNIZED_SCHEDULE_KEYS.some(key => key in parsed);
    if (!hasScheduleKey) {
      return {
        ok: false,
        error:
          'Aucune clé d’horaires reconnue (attendu : timezone, days, lunchBreak, bufferMinutes, closures, openings).',
      };
    }
    const scheduleError = validateScheduleObject(parsed);
    if (scheduleError) {
      return {
        ok: false,
        error: scheduleError,
      };
    }
    normalizedObj = parsed;
  }

  const minifiedValue = escapeSingleQuotesForEnvJson(JSON.stringify(normalizedObj));
  const envLine = `${envVarName}='${minifiedValue}'`;

  return {
    ok: true,
    envVarName,
    minifiedValue,
    envLine,
    charCount: minifiedValue.length,
  };
}

const DAY_ORDER_MON_FIRST: DayOfWeek[] = [1, 2, 3, 4, 5, 6, 0];
const DAY_SHORT_CODE: Record<DayOfWeek, string> = {
  0: 'sun',
  1: 'mon',
  2: 'tue',
  3: 'wed',
  4: 'thu',
  5: 'fri',
  6: 'sat',
};

function formatDoubleQuotedEnvValue(val: string): string {
  if (!val.includes('"')) {
    return `"${val}"`;
  }
  if (!val.includes("'")) {
    return `'${val}'`;
  }
  return val.replace(/[\r\n]+/g, ' ');
}

function formatWorkDaysCompact(enabledDays: DayOfWeek[]): string {
  if (enabledDays.length === 0) return 'none';
  if (
    enabledDays.length === 5 &&
    enabledDays[0] === 1 &&
    enabledDays[1] === 2 &&
    enabledDays[2] === 3 &&
    enabledDays[3] === 4 &&
    enabledDays[4] === 5
  ) {
    return 'mon-fri';
  }
  if (
    enabledDays.length === 6 &&
    enabledDays[0] === 1 &&
    enabledDays[1] === 2 &&
    enabledDays[2] === 3 &&
    enabledDays[3] === 4 &&
    enabledDays[4] === 5 &&
    enabledDays[5] === 6
  ) {
    return 'mon-sat';
  }
  if (enabledDays.length === 7) {
    return 'mon-sun';
  }
  return enabledDays.map(d => DAY_SHORT_CODE[d]).join(',');
}

export interface GranularScheduleEnvResult {
  lines: string[];
  envBlock: string;
}

/**
 * Exports an active ScheduleConfig as minimal, clean granular `SCHEDULE_*` environment variables
 * that round-trip identically when parsed by `resolveScheduleFromEnv`.
 */
export function convertScheduleToGranularEnv(
  schedule: ScheduleConfig,
  effectiveTimezone?: string
): GranularScheduleEnvResult {
  const lines: string[] = [];
  const tz = (effectiveTimezone || schedule.timezone || 'Europe/Paris').trim();
  lines.push(`SCHEDULE_TIMEZONE=${formatDoubleQuotedEnvValue(tz)}`);

  const enabledDays = DAY_ORDER_MON_FIRST.filter(d => Boolean(schedule.days?.[d]?.enabled));
  lines.push(`SCHEDULE_WORK_DAYS=${formatDoubleQuotedEnvValue(formatWorkDaysCompact(enabledDays))}`);

  // Pick the most common start-end range among enabled days (fallback Monday/any day)
  const rangeCounts = new Map<string, number>();
  const candidates = enabledDays.length > 0 ? enabledDays : DAY_ORDER_MON_FIRST;
  for (const day of candidates) {
    const dConf = schedule.days?.[day];
    if (!dConf) continue;
    const range = `${dConf.start || '09:00'}-${dConf.end || '18:00'}`;
    rangeCounts.set(range, (rangeCounts.get(range) || 0) + 1);
  }
  let defaultRange = '09:00-18:00';
  let bestCount = -1;
  for (const [range, count] of rangeCounts.entries()) {
    if (count > bestCount) {
      bestCount = count;
      defaultRange = range;
    }
  }
  lines.push(`SCHEDULE_HOURS=${formatDoubleQuotedEnvValue(defaultRange)}`);

  // Emit per-day exceptions only when an enabled day differs from defaultRange
  for (const day of DAY_ORDER_MON_FIRST) {
    const dConf = schedule.days?.[day];
    if (!dConf || !dConf.enabled) continue;
    const dayRange = `${dConf.start}-${dConf.end}`;
    if (dayRange !== defaultRange) {
      lines.push(
        `SCHEDULE_HOURS_${DAY_SHORT_CODE[day].toUpperCase()}=${formatDoubleQuotedEnvValue(dayRange)}`
      );
    }
  }

  // Global lunch break
  const lunch = schedule.lunchBreak;
  if (lunch && lunch.enabled) {
    lines.push(`SCHEDULE_LUNCH_HOURS=${formatDoubleQuotedEnvValue(`${lunch.start}-${lunch.end}`)}`);
    const label = lunch.label?.trim();
    if (label && label !== 'Pause déjeuner') {
      lines.push(`SCHEDULE_LUNCH_LABEL=${formatDoubleQuotedEnvValue(label)}`);
    }
  } else {
    lines.push('SCHEDULE_LUNCH_HOURS="off"');
  }

  // Per-day lunch overrides
  if (lunch?.days) {
    for (const day of DAY_ORDER_MON_FIRST) {
      const ov = lunch.days[day];
      if (!ov) continue;
      const suffix = DAY_SHORT_CODE[day].toUpperCase();
      if (ov.enabled === false) {
        lines.push(`SCHEDULE_LUNCH_HOURS_${suffix}="off"`);
      } else if (ov.start || ov.end || ov.enabled === true) {
        const s = ov.start?.trim() || lunch.start;
        const e = ov.end?.trim() || lunch.end;
        if (ov.enabled === true || s !== lunch.start || e !== lunch.end) {
          lines.push(`SCHEDULE_LUNCH_HOURS_${suffix}=${formatDoubleQuotedEnvValue(`${s}-${e}`)}`);
        }
      }
      const ovLabel = ov.label?.trim();
      if (ovLabel && ovLabel !== lunch.label) {
        lines.push(`SCHEDULE_LUNCH_LABEL_${suffix}=${formatDoubleQuotedEnvValue(ovLabel)}`);
      }
    }
  }

  // Buffer minutes (emit when > 0, or if explicitly 0 omit to keep output compact unless needed?Wait: if base schedule has buffer>0 and effective is 0, keeping 0 when >0 vs always?Wait: omitting 0 works cleanly on fresh env, emitting always or >0: wait—let's check! What if config/schedule.json has 0? Emitting SCHEDULE_BUFFER_MINUTES when > 0 keeps minimal .env; if someone had base schedule.json with 15 and wanted 0 they'd set 0, so omitting when 0 matches standard .env.example style OR we can emit only when > 0!)
  const bufferMinutes =
    typeof schedule.bufferMinutes === 'number' && Number.isFinite(schedule.bufferMinutes) && schedule.bufferMinutes > 0
      ? Math.round(schedule.bufferMinutes)
      : 0;
  if (bufferMinutes > 0) {
    lines.push(`SCHEDULE_BUFFER_MINUTES="${bufferMinutes}"`);
  }

  // Closures (static rules only; calendar-derived directives come dynamically from synced ICS)
  if (Array.isArray(schedule.closures) && schedule.closures.length > 0) {
    const serialized = schedule.closures
      .filter(c => c && !c.fromCalendar && typeof c.startDate === 'string' && c.startDate.trim())
      .map(c => {
        const start = c.startDate.trim();
        const end = c.endDate?.trim();
        const dateExpr = end && end !== start ? `${start}..${end}` : start;
        const tokens = [dateExpr];
        const cleanLabel = c.label?.replace(/[|;]/g, ' ').trim();
        if (cleanLabel) tokens.push(cleanLabel);
        if (c.type === 'holiday' || c.type === 'vacation') tokens.push(c.type);
        if (c.annual) tokens.push('annual');
        return tokens.join('|');
      });
    if (serialized.length > 0) {
      lines.push(`SCHEDULE_CLOSURES=${formatDoubleQuotedEnvValue(serialized.join('; '))}`);
    }
  }

  // Exceptional openings (static rules only; calendar-derived directives come dynamically from synced ICS)
  if (Array.isArray(schedule.openings) && schedule.openings.length > 0) {
    const serializedOpenings = schedule.openings
      .filter(o => o && !o.fromCalendar && typeof o.startDate === 'string' && o.startDate.trim())
      .map(o => {
        const start = o.startDate.trim();
        const end = o.endDate?.trim();
        const dateExpr = end && end !== start ? `${start}..${end}` : start;
        const tokens = [dateExpr];
        const rangeStart = o.start?.trim();
        const rangeEnd = o.end?.trim();
        if (rangeStart && rangeEnd) {
          tokens.push(`${rangeStart}-${rangeEnd}`);
        }
        const cleanLabel = o.label?.replace(/[|;]/g, ' ').trim();
        if (cleanLabel) tokens.push(cleanLabel);
        if (o.annual) tokens.push('annual');
        return tokens.join('|');
      });
    if (serializedOpenings.length > 0) {
      lines.push(`SCHEDULE_OPENINGS=${formatDoubleQuotedEnvValue(serializedOpenings.join('; '))}`);
    }
  }

  return {
    lines,
    envBlock: lines.join('\n'),
  };
}

/**
 * Exports a UserProfile as clean granular `PROFILE_*` environment variables
 * that round-trip identically when parsed by `resolveProfileFromEnv`.
 */
export function convertProfileToGranularEnv(profile: {
  name?: string;
  role?: string;
  company?: string;
  email?: string;
  bookingUrl?: string;
  mode?: ProfileMode;
}): GranularScheduleEnvResult {
  const name = sanitizeOptionalContactField(profile.name);
  const role = sanitizeOptionalContactField(profile.role);
  const company = sanitizeOptionalContactField(profile.company);
  const email = sanitizeOptionalContactField(profile.email);
  const bookingUrl = sanitizeOptionalContactField(profile.bookingUrl);
  const mode = normalizeProfileMode(profile.mode, 'person');

  const lines = [
    `PROFILE_NAME=${formatDoubleQuotedEnvValue(name)}`,
    `PROFILE_ROLE=${formatDoubleQuotedEnvValue(role)}`,
    `PROFILE_COMPANY=${formatDoubleQuotedEnvValue(company)}`,
    `PROFILE_EMAIL=${formatDoubleQuotedEnvValue(email)}`,
    `PROFILE_BOOKING_URL=${formatDoubleQuotedEnvValue(bookingUrl)}`,
    `PROFILE_MODE=${formatDoubleQuotedEnvValue(mode)}`,
  ];

  return {
    lines,
    envBlock: lines.join('\n'),
  };
}


