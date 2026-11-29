/**
 * Server API routes for DispoLive.
 * Compatible with both Vite connect middleware (dev) and Express (prod).
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { parse } from 'node:url';
import {
  calculateAvailability,
  applyCalendarScheduleDirectives,
  getAnonymizedUpcomingSlots,
  getAnonymizedBusySlotsForDate,
  getAvailableSlotsForDate,
  getUpcomingAvailableSlots,
  getCalendarSummaries,
  formatTimeShort,
  getZonedDateParts,
  normalizeAppLang,
  normalizeProfileMode,
  resolveProfileFromEnv,
  resolveScheduleFromEnv,
  resolveEffectiveTimezone,
  DEFAULT_SCHEDULE,
  DEFAULT_PROFILE,
  type ProfileMode,
  type ScheduleConfig,
  type CalendarEvent,
  type ManualOverride,
} from '../lib/availability.ts';
import {
  renderBadgeSvg,
  renderBadgePng,
  buildBadgeTextPayload,
  normalizeBadgeStyle,
  normalizeBadgeTheme,
  ensureFontsLoaded,
} from '../lib/badgeRenderer.ts';
import { parseIcsEvents } from '../lib/icalParser.ts';
import {
  hasEnvCalendar,
  getSyncedCalendarEvents,
  ExternalCalendarUrlError,
  IcsTooLargeError,
  fetchSafeExternalIcs,
  type SyncedCalendarInfo,
} from './calendarSync.ts';
import {
  computeSemanticWeakEtag,
  buildBadgeImageEtag,
  matchesIfNoneMatch,
} from './etag.ts';
import {
  isStudioPasswordRequired,
  verifyStudioPassword,
  createStudioSessionToken,
  isRequestStudioAuthenticated,
  isHttpsRequest,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  extractClientIp,
  checkAuthRateLimit,
  recordAuthFailure,
  clearAuthFailures,
} from './studioAuth.ts';

export interface UserState {
  name: string;
  role: string;
  company: string;
  email: string;
  bookingUrl: string;
  mode: ProfileMode;
  schedule: ScheduleConfig;
  events: CalendarEvent[];
  override: ManualOverride;
  icsUrl?: string;
}

// In-memory global state (seeded from read-only personal.json & schedule.json)
export const globalStore: UserState = {
  name: DEFAULT_PROFILE.name,
  role: DEFAULT_PROFILE.role,
  company: DEFAULT_PROFILE.company,
  email: DEFAULT_PROFILE.email,
  bookingUrl: DEFAULT_PROFILE.bookingUrl,
  mode: DEFAULT_PROFILE.mode ?? 'person',
  schedule: DEFAULT_SCHEDULE,
  override: { type: 'auto' },
  events: [],
};

const MAX_JSON_BODY_BYTES = 64 * 1024;

class PayloadTooLargeError extends Error {
  statusCode = 413;
  constructor() {
    super('Requête trop volumineuse (max 64 Ko).');
  }
}

function readBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks: Buffer[] = [];
    let aborted = false;

    req.on('data', (chunk: Buffer | string) => {
      if (aborted) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (!aborted) {
        resolve(Buffer.concat(chunks).toString('utf8'));
      }
    });
    req.on('error', err => {
      if (!aborted) reject(err);
    });
  });
}

async function resolveCurrentCalendarState(
  targetTime?: Date,
  forceRefresh = false
): Promise<{ events: CalendarEvent[]; calendars: SyncedCalendarInfo[] }> {
  if (hasEnvCalendar() || globalStore.icsUrl) {
    const { events, calendars } = await getSyncedCalendarEvents(
      globalStore.icsUrl,
      forceRefresh,
      targetTime
    );
    if (events && events.length > 0) {
      return { events, calendars };
    }
    if (calendars.length > 0) {
      const anyOk = calendars.some(c => c.ok);
      return { events: anyOk ? events : globalStore.events, calendars };
    }
  }
  return { events: globalStore.events, calendars: [] };
}

async function resolveCurrentEvents(targetTime?: Date): Promise<CalendarEvent[]> {
  const { events } = await resolveCurrentCalendarState(targetTime);
  return events;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const urlObj = parse(req.url || '', true);
  const pathname = urlObj.pathname || '';
  const query = urlObj.query;

  const isApiOrBadgeRoute =
    pathname.startsWith('/api/') || /^\/badge(?:\.(?:png|svg|json))?$/i.test(pathname);
  if (!isApiOrBadgeRoute) {
    return false;
  }

  // Set CORS and baseline security headers for API endpoints
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }

  const isHead = req.method === 'HEAD';
  const secureCookie = isHttpsRequest(req.headers, Boolean((req.socket as any)?.encrypted));

  // Studio authentication endpoint (password stored in process.env.STUDIO_PASSWORD)
  if (pathname === '/api/studio-auth') {
    const passwordRequired = isStudioPasswordRequired();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET') {
      const authenticated = isRequestStudioAuthenticated(req.headers);
      res.statusCode = 200;
      res.end(JSON.stringify({ passwordRequired, authenticated }));
      return true;
    }

    if (req.method === 'DELETE') {
      res.setHeader('Set-Cookie', buildClearSessionCookieHeader(secureCookie));
      res.statusCode = 200;
      res.end(JSON.stringify({ authenticated: false, passwordRequired }));
      return true;
    }

    if (req.method === 'POST') {
      if (!passwordRequired) {
        res.statusCode = 200;
        res.end(JSON.stringify({ authenticated: true, passwordRequired: false, token: '' }));
        return true;
      }

      const clientIp = extractClientIp(req.headers, req.socket?.remoteAddress);
      const rateCheck = checkAuthRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            authenticated: false,
            passwordRequired: true,
            error: `Trop de tentatives. Réessayez dans ${rateCheck.retryAfterSeconds} s.`,
          })
        );
        return true;
      }

      try {
        const bodyStr = await readBody(req);
        const data = JSON.parse(bodyStr || '{}');
        const candidate = typeof data.password === 'string' ? data.password : '';
        if (!verifyStudioPassword(candidate)) {
          const failure = recordAuthFailure(clientIp);
          if (!failure.allowed) {
            res.setHeader('Retry-After', String(failure.retryAfterSeconds));
            res.statusCode = 429;
            res.end(
              JSON.stringify({
                authenticated: false,
                passwordRequired: true,
                error: `Trop de tentatives. Réessayez dans ${failure.retryAfterSeconds} s.`,
              })
            );
            return true;
          }
          res.statusCode = 401;
          res.end(
            JSON.stringify({
              authenticated: false,
              passwordRequired: true,
              error: 'Mot de passe incorrect.',
            })
          );
          return true;
        }

        clearAuthFailures(clientIp);
        const token = createStudioSessionToken();
        res.setHeader('Set-Cookie', buildSessionCookieHeader(token, undefined, secureCookie));
        res.statusCode = 200;
        res.end(JSON.stringify({ authenticated: true, passwordRequired: true, token }));
        return true;
      } catch (err: any) {
        res.statusCode = err instanceof PayloadTooLargeError ? 413 : 400;
        res.end(JSON.stringify({ error: err instanceof PayloadTooLargeError ? err.message : 'Requête invalide' }));
        return true;
      }
    }
  }

  if (pathname === '/api/studio-logout' && req.method === 'POST') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Set-Cookie', buildClearSessionCookieHeader(secureCookie));
    res.statusCode = 200;
    res.end(JSON.stringify({ authenticated: false, passwordRequired: isStudioPasswordRequired() }));
    return true;
  }

  // Calendar info endpoint (Studio-protected when STUDIO_PASSWORD is set)
  if (pathname === '/api/calendar-info') {
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }
    const { events, calendars } = await resolveCurrentCalendarState();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        hasEnvCalendar: hasEnvCalendar(),
        eventCount: events.length,
        calendars,
      })
    );
    return true;
  }

  // Force refresh calendar endpoint (Studio-protected when STUDIO_PASSWORD is set)
  if (pathname === '/api/calendar-refresh' && req.method === 'POST') {
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }
    const { events, fromCache, lastSync, calendars } = await getSyncedCalendarEvents(
      globalStore.icsUrl,
      true
    );
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: true,
        count: events.length,
        fromCache,
        lastSync: lastSync ? lastSync.toISOString() : null,
        calendars,
      })
    );
    return true;
  }

  const effectiveSchedule = resolveScheduleFromEnv(process.env, globalStore.schedule);
  const serverTimezone = resolveEffectiveTimezone(process.env, effectiveSchedule);

  // Healthcheck / ICS warm-up endpoint (detailed source metadata restricted to authenticated Studio sessions)
  if (pathname === '/api/health') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (isHead) {
      res.end();
      return true;
    }
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const { calendars } = await resolveCurrentCalendarState();
    const allCalendarsHealthy = calendars.every(c => c.ok);
    res.end(
      JSON.stringify({
        ok: true,
        status: 'healthy',
        timestamp: new Date().toISOString(),
        timezone: serverTimezone,
        hasEnvCalendar: hasEnvCalendar(),
        calendarsCount: calendars.length,
        allCalendarsHealthy,
        ...(studioAuthed ? { calendars } : {}),
      })
    );
    return true;
  }

  const effectiveProfile = resolveProfileFromEnv(process.env, {
    name: globalStore.name,
    role: globalStore.role,
    company: globalStore.company,
    email: globalStore.email,
    bookingUrl: globalStore.bookingUrl,
    mode: globalStore.mode,
  });
  const requestMode = normalizeProfileMode(query.mode, effectiveProfile.mode ?? 'person');

  const badgeStyle = normalizeBadgeStyle(query.style, 'pill');
  const badgeTheme = normalizeBadgeTheme(query.theme, 'light');
  const badgeLang = normalizeAppLang(query.lang, 'fr');
  const badgeName = sanitizeQueryField(query.name, effectiveProfile.name, 120, false);
  const badgeRole = sanitizeQueryField(query.role, effectiveProfile.role, 120, true);
  const badgeCompany = sanitizeQueryField(query.company, effectiveProfile.company, 120, true);
  const queryFormat = typeof query.format === 'string' ? query.format.trim().toLowerCase() : '';

  // 1. Dynamic SVG Badge
  if (
    pathname === '/api/badge.svg' ||
    pathname === '/badge.svg' ||
    ((pathname === '/api/badge' || pathname === '/badge') && queryFormat === 'svg')
  ) {
    if (isHead) {
      serveSvg(res, '', true);
      return true;
    }

    let now = new Date();
    if (query.time && typeof query.time === 'string') {
      const parsed = new Date(query.time);
      if (!isNaN(parsed.getTime())) now = parsed;
    }

    const currentEvents = await resolveCurrentEvents(now);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      now,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      badgeLang,
      requestMode
    );

    const badgeOptions = {
      style: badgeStyle,
      theme: badgeTheme,
      name: badgeName,
      role: badgeRole,
      company: badgeCompany,
      lang: badgeLang,
      mode: requestMode,
    };
    const etag = buildBadgeImageEtag('svg', avail, badgeOptions);
    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      serveNotModified(res, etag, 'image/svg+xml; charset=utf-8');
      return true;
    }

    const svg = renderBadgeSvg(avail, badgeOptions);
    serveSvg(res, svg, false, etag);
    return true;
  }

  // 2. Dynamic JSON Badge (text version of the badge info with semantic ETag)
  if (
    pathname === '/api/badge.json' ||
    pathname === '/badge.json' ||
    ((pathname === '/api/badge' || pathname === '/badge') && queryFormat === 'json')
  ) {
    if (isHead) {
      serveJson(res, null, true);
      return true;
    }

    let now = new Date();
    if (query.time && typeof query.time === 'string') {
      const parsed = new Date(query.time);
      if (!isNaN(parsed.getTime())) now = parsed;
    }

    const { events: currentEvents, calendars: syncedCalendars } =
      await resolveCurrentCalendarState(now);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      now,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      badgeLang,
      requestMode
    );
    const calendarSummaries = getCalendarSummaries(
      now,
      resolvedEvents,
      resolvedSchedule,
      serverTimezone,
      syncedCalendars.map(c => ({ id: c.id, label: c.label }))
    );

    const payload = buildBadgeTextPayload(avail, {
      name: badgeName,
      role: badgeRole,
      company: badgeCompany,
      timezone: serverTimezone,
      now,
      lang: badgeLang,
      mode: requestMode,
      calendars: calendarSummaries,
    });

    const etag = computeSemanticWeakEtag({ ...payload, updatedAt: undefined });
    serveJsonWithEtag(req, res, payload, etag);
    return true;
  }

  // 3. Dynamic PNG Badge (also default when calling /api/badge without extension)
  if (
    pathname === '/api/badge.png' ||
    pathname === '/badge.png' ||
    pathname === '/api/badge' ||
    pathname === '/badge'
  ) {
    if (isHead) {
      servePng(res, Buffer.alloc(0), true);
      return true;
    }

    let now = new Date();
    if (query.time && typeof query.time === 'string') {
      const parsed = new Date(query.time);
      if (!isNaN(parsed.getTime())) now = parsed;
    }
    const currentEvents = await resolveCurrentEvents(now);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      now,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      badgeLang,
      requestMode
    );

    const badgeOptions = {
      style: badgeStyle,
      theme: badgeTheme,
      name: badgeName,
      role: badgeRole,
      company: badgeCompany,
      lang: badgeLang,
      mode: requestMode,
    };
    const etag = buildBadgeImageEtag('png', avail, badgeOptions);
    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      serveNotModified(res, etag, 'image/png');
      return true;
    }

    await ensureFontsLoaded();
    const png = renderBadgePng(avail, badgeOptions);

    servePng(res, png, false, etag);
    return true;
  }

  // 4. Current Live Status (JSON) — also supports ?time=<ISO>, ?lang=fr|en, ?refresh=1, and semantic ETag
  if (pathname === '/api/status') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (isHead) {
      res.statusCode = 200;
      res.end();
      return true;
    }

    let now = new Date();
    if (query.time && typeof query.time === 'string') {
      const parsed = new Date(query.time);
      if (!isNaN(parsed.getTime())) now = parsed;
    }
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const forceRefresh =
      (query.refresh === '1' || query.refresh === 'true') && studioAuthed;

    const { events: currentEvents, calendars: syncedCalendars } =
      await resolveCurrentCalendarState(now, forceRefresh);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      now,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      badgeLang,
      requestMode
    );
    const upcomingSlots = getAnonymizedUpcomingSlots(
      resolvedEvents,
      now,
      8,
      resolvedSchedule,
      serverTimezone,
      badgeLang
    );
    const upcomingAvailableSlots = getUpcomingAvailableSlots(
      resolvedEvents,
      now,
      14,
      24,
      resolvedSchedule,
      serverTimezone
    );
    const calendarSummaries = getCalendarSummaries(
      now,
      resolvedEvents,
      resolvedSchedule,
      serverTimezone,
      syncedCalendars.map(c => ({ id: c.id, label: c.label }))
    );

    const zonedNow = getZonedDateParts(now, serverTimezone);
    const todayDateStr = `${zonedNow.year}-${String(zonedNow.month).padStart(2, '0')}-${String(zonedNow.day).padStart(2, '0')}`;
    const includeDaySlots = query.daySlots === '1' || query.daySlots === 'true';

    const statusPayload = {
      now: now.toISOString(),
      timezone: serverTimezone,
      lang: badgeLang,
      availability: avail,
      hasEnvCalendar: hasEnvCalendar(),
      calendars: calendarSummaries,
      envCalendars: studioAuthed ? syncedCalendars : [],
      upcomingSlots,
      upcomingAvailableSlots,
      ...(includeDaySlots
        ? {
            dayAvailableSlots: getAvailableSlotsForDate(
              todayDateStr,
              resolvedEvents,
              resolvedSchedule,
              serverTimezone,
              undefined,
              true
            ),
            dayBusySlots: getAnonymizedBusySlotsForDate(
              todayDateStr,
              resolvedEvents,
              resolvedSchedule,
              serverTimezone,
              badgeLang,
              true
            ),
          }
        : {}),
      schedule: resolvedSchedule,
      profile: {
        name: effectiveProfile.name,
        role: effectiveProfile.role,
        company: effectiveProfile.company,
        email: effectiveProfile.email,
        bookingUrl: effectiveProfile.bookingUrl,
        mode: requestMode,
      },
    };
    const etag = computeSemanticWeakEtag({
      ...statusPayload,
      now: undefined,
      localMinute: formatTimeShort(now, serverTimezone, badgeLang),
      localDate: `${zonedNow.year}-${zonedNow.month}-${zonedNow.day}`,
    });
    res.setHeader('ETag', etag);
    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      res.statusCode = 304;
      res.end();
      return true;
    }

    res.statusCode = 200;
    res.end(JSON.stringify(statusPayload));
    return true;
  }

  // 4. Sync client state to server store (profile is read-only from personal.json)
  if (pathname === '/api/sync' && req.method === 'POST') {
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }
    try {
      const bodyStr = await readBody(req);
      const data = JSON.parse(bodyStr);
      // Profile fields are strictly read-only and loaded from config/personal.json
      // Override is locked to { type: 'auto' } for security & integrity
      globalStore.override = { type: 'auto' };
      if (data.icsUrl !== undefined) globalStore.icsUrl = data.icsUrl;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, updated: new Date().toISOString() }));
      return true;
    } catch (err: any) {
      res.statusCode = err instanceof PayloadTooLargeError ? 413 : 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: err.message || 'Invalid JSON' }));
      return true;
    }
  }

  // 5. Fetch & parse remote iCal link (data-minimized response: count only, no private event titles)
  if (pathname === '/api/fetch-ics' && req.method === 'POST') {
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }
    try {
      const bodyStr = await readBody(req);
      let url: unknown;
      try {
        ({ url } = JSON.parse(bodyStr || '{}'));
      } catch {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'JSON invalide' }));
        return true;
      }
      if (!url || typeof url !== 'string') {
        res.statusCode = 400;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'URL requise' }));
        return true;
      }

      const icsText = await fetchSafeExternalIcs(url);
      const events = parseIcsEvents(icsText, serverTimezone);

      globalStore.events = events;
      globalStore.icsUrl = url;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: true, count: events.length }));
      return true;
    } catch (err: any) {
      res.statusCode =
        err instanceof PayloadTooLargeError || err instanceof IcsTooLargeError
          ? 413
          : err instanceof ExternalCalendarUrlError
          ? 400
          : 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: err.message }));
      return true;
    }
  }

  // Not an API request handled here
  return false;
}

function serveNotModified(res: ServerResponse, etag: string, contentType: string) {
  res.statusCode = 304;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('ETag', etag);
  res.end();
}

function serveSvg(res: ServerResponse, svgContent: string, headOnly = false, etag?: string) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  // Email clients aggressive cache prevention
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  if (etag) {
    res.setHeader('ETag', etag);
  }
  res.end(headOnly ? undefined : svgContent);
}

function servePng(res: ServerResponse, pngBuffer: Buffer, headOnly = false, etag?: string) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/png');
  if (!headOnly) {
    res.setHeader('Content-Length', pngBuffer.length);
  }
  // Email clients aggressive cache prevention
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  if (etag) {
    res.setHeader('ETag', etag);
  }
  res.end(headOnly ? undefined : pngBuffer);
}

function sanitizeQueryField(
  val: unknown,
  fallback: string,
  maxLen = 120,
  allowEmpty = false
): string {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim().slice(0, maxLen);
  if (!trimmed && !allowEmpty) return fallback;
  return trimmed;
}

function serveJson(res: ServerResponse, payload: unknown, headOnly = false) {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.end(headOnly ? undefined : JSON.stringify(payload, null, 2));
}

function serveJsonWithEtag(
  req: IncomingMessage,
  res: ServerResponse,
  payload: unknown,
  etag: string
) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate, max-age=0, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('ETag', etag);

  if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }

  res.statusCode = 200;
  res.end(JSON.stringify(payload, null, 2));
}
