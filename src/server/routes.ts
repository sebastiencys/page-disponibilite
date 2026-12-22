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
  isOwnStudioPasswordConfigured,
  isPublicPasswordRequired,
  verifyStudioPassword,
  verifyPublicPassword,
  createStudioSessionToken,
  createPublicSessionToken,
  isRequestStudioAuthenticated,
  isRequestPublicAuthenticated,
  isHttpsRequest,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  buildPublicSessionCookieHeader,
  buildClearPublicSessionCookieHeader,
  extractClientIp,
  checkAuthRateLimit,
  recordAuthFailure,
  clearAuthFailures,
} from './studioAuth.ts';

import {
  OUTLOOK_TEMPLATE_MAX_LEN,
  resolveOutlookOooConfigFromEnv,
  normalizeOutlookTriggers,
  normalizeExternalAudience,
  normalizeDeliveryMode,
  normalizeBusyFilter,
  normalizeBusyMinHours,
  normalizeEveCutoffMode,
  normalizeEveCutoffTime,
  normalizeTriggerTemplates,
  buildGraphAutomaticRepliesPayload,
  buildPowerAutomateEvaluatePayload,
  buildOutlookOooRssXml,
  formatOutlookConfigToEnvLines,
  type OutlookOooConfig,
} from '../lib/outlookOoo.ts';
import {
  OUTLOOK_STATE_COOKIE_NAME,
  OUTLOOK_SESSION_COOKIE_NAME,
  buildOAuthCookieHeader,
  getCookieFromHeaders,
  createOutlookAuthorizeUrl,
  exchangeOutlookAuthorizationCode,
  deleteOutlookSessionFromHeaders,
  getOutlookConnectionSummary,
  getSessionRefreshTokenForStudioExport,
  getValidOutlookAccessToken,
  fetchOutlookMailboxReplies,
  updateOutlookMailboxReplies,
  syncOutlookAutoReply,
  verifyCronSecret,
  verifyOutlookRssToken,
  getOutlookRssFeedSummary,
  isTrustedMutationOrigin,
  renderOutlookOAuthCallbackHtml,
} from './outlookGraph.ts';
import {
  getImapSmtpSummary,
  syncImapSmtpAutoReplies,
  testImapSmtpConnection,
} from './imapResponder.ts';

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
  outlookOooConfig?: Partial<OutlookOooConfig>;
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

  const isProtectedOrAuthRoute =
    pathname === '/api/studio-auth' ||
    pathname === '/api/studio-logout' ||
    pathname === '/api/public-auth' ||
    pathname === '/api/calendar-info' ||
    pathname === '/api/calendar-refresh' ||
    pathname === '/api/fetch-ics' ||
    pathname === '/api/sync' ||
    pathname.startsWith('/api/outlook-') ||
    (pathname === '/api/status' && isPublicPasswordRequired());

  // Set CORS and baseline security headers for API endpoints
  if (!isProtectedOrAuthRoute) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, If-None-Match, X-Cron-Secret, X-Requested-With'
  );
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

  // Public page authentication endpoint (password stored in process.env.PUBLIC_PASSWORD)
  if (pathname === '/api/public-auth') {
    const publicPasswordRequired = isPublicPasswordRequired();
    const studioPasswordRequired = isStudioPasswordRequired();
    const ownStudioPasswordConfigured = isOwnStudioPasswordConfigured();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET') {
      const authenticated = isRequestPublicAuthenticated(req.headers);
      const studioAuthenticated = isRequestStudioAuthenticated(req.headers);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          publicPasswordRequired,
          authenticated,
          studioPasswordRequired,
          ownStudioPasswordConfigured,
          studioAuthenticated,
        })
      );
      return true;
    }

    if (req.method === 'DELETE') {
      res.setHeader('Set-Cookie', buildClearPublicSessionCookieHeader(secureCookie));
      res.statusCode = 200;
      res.end(JSON.stringify({ authenticated: false, publicPasswordRequired }));
      return true;
    }

    if (req.method === 'POST') {
      if (!publicPasswordRequired) {
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            authenticated: true,
            publicPasswordRequired: false,
            token: '',
          })
        );
        return true;
      }

      const clientIp = `public:${extractClientIp(req.headers, req.socket?.remoteAddress)}`;
      const rateCheck = checkAuthRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
        res.statusCode = 429;
        res.end(
          JSON.stringify({
            authenticated: false,
            publicPasswordRequired: true,
            error: `Trop de tentatives. Réessayez dans ${rateCheck.retryAfterSeconds} s.`,
          })
        );
        return true;
      }

      try {
        const bodyStr = await readBody(req);
        const data = JSON.parse(bodyStr || '{}');
        const candidate = typeof data.password === 'string' ? data.password : '';
        if (!verifyPublicPassword(candidate)) {
          const failure = recordAuthFailure(clientIp);
          if (!failure.allowed) {
            res.setHeader('Retry-After', String(failure.retryAfterSeconds));
            res.statusCode = 429;
            res.end(
              JSON.stringify({
                authenticated: false,
                publicPasswordRequired: true,
                error: `Trop de tentatives. Réessayez dans ${failure.retryAfterSeconds} s.`,
              })
            );
            return true;
          }
          res.statusCode = 401;
          res.end(
            JSON.stringify({
              authenticated: false,
              publicPasswordRequired: true,
              error: 'Mot de passe incorrect.',
            })
          );
          return true;
        }

        clearAuthFailures(clientIp);
        const token = createPublicSessionToken();
        res.setHeader('Set-Cookie', buildPublicSessionCookieHeader(token, undefined, secureCookie));
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            authenticated: true,
            publicPasswordRequired: true,
            token,
          })
        );
        return true;
      } catch (err: any) {
        res.statusCode = err instanceof PayloadTooLargeError ? 413 : 400;
        res.end(
          JSON.stringify({
            error: err instanceof PayloadTooLargeError ? err.message : 'Requête invalide',
          })
        );
        return true;
      }
    }
  }

  // Studio authentication endpoint (password stored in process.env.STUDIO_PASSWORD, or fallback PUBLIC_PASSWORD)
  if (pathname === '/api/studio-auth') {
    const passwordRequired = isStudioPasswordRequired();
    const ownStudioPasswordConfigured = isOwnStudioPasswordConfigured();
    const publicPasswordRequired = isPublicPasswordRequired();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET') {
      const authenticated = isRequestStudioAuthenticated(req.headers);
      const publicAuthenticated = isRequestPublicAuthenticated(req.headers);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          passwordRequired,
          ownStudioPasswordConfigured,
          authenticated,
          publicPasswordRequired,
          publicAuthenticated,
        })
      );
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

      const clientIp = `studio:${extractClientIp(req.headers, req.socket?.remoteAddress)}`;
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
    if (!isRequestPublicAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.end(
        isHead
          ? undefined
          : JSON.stringify({
              error: 'Mot de passe requis pour consulter cette page.',
              publicAuthRequired: true,
            })
      );
      return true;
    }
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

  // 6. Outlook OAuth 2.0 (Authorize URL, Callback, Session disconnect)
  if (pathname === '/api/outlook-oauth/url' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }
    try {
      const { url, cookieValue, redirectUri } = createOutlookAuthorizeUrl();
      res.setHeader(
        'Set-Cookie',
        buildOAuthCookieHeader(OUTLOOK_STATE_COOKIE_NAME, cookieValue, {
          path: '/api/outlook-oauth',
          maxAge: 600,
          secure: secureCookie,
        })
      );
      res.statusCode = 200;
      res.end(JSON.stringify({ url, redirectUri }));
      return true;
    } catch (err: any) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: err?.message || 'Configuration OAuth Outlook incomplète' }));
      return true;
    }
  }

  if (
    (pathname === '/api/outlook-oauth/callback' || pathname === '/api/outlook-oauth/callback/') &&
    req.method === 'GET'
  ) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    const clearStateCookie = buildOAuthCookieHeader(OUTLOOK_STATE_COOKIE_NAME, '', {
      path: '/api/outlook-oauth',
      maxAge: 0,
      secure: secureCookie,
    });

    if (query.error) {
      const errDesc =
        typeof query.error_description === 'string' && query.error_description.trim()
          ? query.error_description
          : String(query.error);
      res.setHeader('Set-Cookie', clearStateCookie);
      res.statusCode = 400;
      res.end(renderOutlookOAuthCallbackHtml(false, errDesc));
      return true;
    }

    const code = typeof query.code === 'string' ? query.code.trim() : '';
    const state = typeof query.state === 'string' ? query.state.trim() : '';
    if (!code || !state) {
      res.setHeader('Set-Cookie', clearStateCookie);
      res.statusCode = 400;
      res.end(renderOutlookOAuthCallbackHtml(false, 'Paramètres OAuth incomplets (code ou state manquant).'));
      return true;
    }

    const cookieNonce = getCookieFromHeaders(req.headers, OUTLOOK_STATE_COOKIE_NAME);
    try {
      const exchanged = await exchangeOutlookAuthorizationCode({
        code,
        state,
        cookieNonce,
      });
      const sessionCookie = buildOAuthCookieHeader(
        OUTLOOK_SESSION_COOKIE_NAME,
        exchanged.sessionId,
        {
          path: '/api',
          maxAge: 30 * 24 * 3600,
          secure: secureCookie,
        }
      );
      res.setHeader('Set-Cookie', [clearStateCookie, sessionCookie]);
      res.statusCode = 200;
      res.end(renderOutlookOAuthCallbackHtml(true));
      return true;
    } catch (err: any) {
      res.setHeader('Set-Cookie', clearStateCookie);
      res.statusCode = 400;
      res.end(renderOutlookOAuthCallbackHtml(false, err?.message || 'Échec de connexion Outlook'));
      return true;
    }
  }

  if (pathname === '/api/outlook-oauth/session' && req.method === 'DELETE') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }
    if (!isTrustedMutationOrigin(req.headers)) {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: 'Origine de requête non autorisée.' }));
      return true;
    }
    deleteOutlookSessionFromHeaders(req.headers);
    res.setHeader(
      'Set-Cookie',
      buildOAuthCookieHeader(OUTLOOK_SESSION_COOKIE_NAME, '', {
        path: '/api',
        maxAge: 0,
        secure: secureCookie,
      })
    );
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, connected: false }));
    return true;
  }

  // 7. Outlook Automatic Replies Studio Preview, Config & Manual Sync
  if (pathname === '/api/outlook-ooo' && (req.method === 'GET' || req.method === 'POST')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (!isRequestStudioAuthenticated(req.headers)) {
      res.statusCode = 401;
      res.end(JSON.stringify({ error: 'Authentification Studio requise' }));
      return true;
    }

    if (req.method === 'POST' && !isTrustedMutationOrigin(req.headers)) {
      res.statusCode = 403;
      res.end(JSON.stringify({ error: 'Origine de requête non autorisée.' }));
      return true;
    }

    let postData: Record<string, any> = {};
    if (req.method === 'POST') {
      try {
        const bodyStr = await readBody(req);
        postData = JSON.parse(bodyStr || '{}') || {};
      } catch (err: any) {
        res.statusCode = err instanceof PayloadTooLargeError ? 413 : 400;
        res.end(JSON.stringify({ error: err?.message || 'JSON invalide' }));
        return true;
      }

      if (postData.config && typeof postData.config === 'object' && !Array.isArray(postData.config)) {
        const raw = postData.config as Record<string, unknown>;
        const nextOverride: Partial<OutlookOooConfig> = {
          ...(globalStore.outlookOooConfig || {}),
        };
        if (typeof raw.enabled === 'boolean') nextOverride.enabled = raw.enabled;
        if (raw.deliveryMode !== undefined) {
          nextOverride.deliveryMode = normalizeDeliveryMode(raw.deliveryMode);
        }
        if (raw.triggers !== undefined) nextOverride.triggers = normalizeOutlookTriggers(raw.triggers);
        if (raw.busyFilter !== undefined) nextOverride.busyFilter = normalizeBusyFilter(raw.busyFilter);
        if (raw.busyMinHours !== undefined) {
          nextOverride.busyMinHours = normalizeBusyMinHours(raw.busyMinHours);
        }
        if (raw.eveCutoffMode !== undefined) {
          nextOverride.eveCutoffMode = normalizeEveCutoffMode(raw.eveCutoffMode);
        }
        if (raw.eveCutoffTime !== undefined) {
          nextOverride.eveCutoffTime = normalizeEveCutoffTime(raw.eveCutoffTime);
        }
        if (typeof raw.template === 'string') {
          nextOverride.template = raw.template.slice(0, OUTLOOK_TEMPLATE_MAX_LEN);
        }
        if (typeof raw.internalTemplate === 'string') {
          nextOverride.internalTemplate = raw.internalTemplate.slice(0, OUTLOOK_TEMPLATE_MAX_LEN);
        }
        if (raw.triggerTemplates !== undefined) {
          nextOverride.triggerTemplates = normalizeTriggerTemplates(
            raw.triggerTemplates,
            OUTLOOK_TEMPLATE_MAX_LEN
          );
        }
        if (raw.externalAudience !== undefined) {
          nextOverride.externalAudience = normalizeExternalAudience(raw.externalAudience);
        }
        if (raw.lang === 'fr' || raw.lang === 'en') {
          nextOverride.lang = raw.lang;
        }
        globalStore.outlookOooConfig = nextOverride;
      }
    }

    const rawTime =
      req.method === 'POST'
        ? postData.testTime
        : typeof query.time === 'string'
        ? query.time
        : typeof query.testTime === 'string'
        ? query.testTime
        : undefined;
    let evalNow = new Date();
    if (typeof rawTime === 'string' && rawTime.trim()) {
      const parsed = new Date(rawTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const config = resolveOutlookOooConfigFromEnv(process.env, globalStore.outlookOooConfig);
    const evalLang = config.lang === 'en' ? 'en' : 'fr';
    const currentEvents = await resolveCurrentEvents(evalNow);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      evalLang,
      effectiveProfile.mode ?? 'person'
    );
    const preview = buildGraphAutomaticRepliesPayload({
      now: evalNow,
      availability: avail,
      schedule: resolvedSchedule,
      events: resolvedEvents,
      profile: effectiveProfile,
      config,
      timeZone: serverTimezone,
    });
    const connection = getOutlookConnectionSummary(req.headers);
    const imapConnection = getImapSmtpSummary();
    const rssFeed = getOutlookRssFeedSummary();
    const powerAutomatePayload = buildPowerAutomateEvaluatePayload({
      now: evalNow,
      availability: avail,
      schedule: resolvedSchedule,
      events: resolvedEvents,
      profile: effectiveProfile,
      config,
      timeZone: serverTimezone,
    });

    if (req.method === 'GET') {
      let mailboxSetting: unknown = undefined;
      let mailboxError: string | undefined = undefined;
      const wantMailbox = query.fetchMailbox === '1' || query.fetchMailbox === 'true';
      if (wantMailbox && connection.connected) {
        try {
          const { accessToken } = await getValidOutlookAccessToken(req.headers);
          mailboxSetting = await fetchOutlookMailboxReplies(accessToken);
        } catch (err: any) {
          mailboxError = err?.message || 'Lecture Outlook impossible';
        }
      }
      const wantExport = query.exportEnv === '1' || query.exportEnv === 'true';
      const envExport = wantExport
        ? formatOutlookConfigToEnvLines(
            config,
            getSessionRefreshTokenForStudioExport(req.headers) || undefined
          )
        : undefined;

      const serverConfig = resolveOutlookOooConfigFromEnv(process.env);
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          config,
          serverConfig,
          connection,
          imapConnection,
          rssFeed,
          availability: avail,
          preview,
          powerAutomatePayload,
          testTime: evalNow.toISOString(),
          timezone: serverTimezone,
          ...(mailboxSetting !== undefined ? { mailboxSetting } : {}),
          ...(mailboxError ? { mailboxError } : {}),
          ...(envExport !== undefined ? { envExport } : {}),
        })
      );
      return true;
    }

    const action = typeof postData.action === 'string' ? postData.action : 'preview';
    if (action === 'test_imap') {
      try {
        const testRes = await testImapSmtpConnection();
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            imapConnection: getImapSmtpSummary(),
            testResult: testRes,
          })
        );
        return true;
      } catch (err: any) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: err?.message || 'Test de connexion IMAP/SMTP échoué' }));
        return true;
      }
    }

    if (action === 'sync') {
      try {
        if (config.deliveryMode === 'imap') {
          const imapResult = await syncImapSmtpAutoReplies({
            now: evalNow,
            availability: avail,
            schedule: resolvedSchedule,
            events: resolvedEvents,
            profile: effectiveProfile,
            config,
            timeZone: serverTimezone,
            dryRun: false,
          });
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ok: true,
              config,
              connection,
              imapConnection,
              availability: avail,
              preview,
              powerAutomatePayload,
              syncResult: imapResult,
            })
          );
          return true;
        }

        if (config.deliveryMode === 'powerautomate') {
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ok: true,
              config,
              connection,
              imapConnection,
              availability: avail,
              preview,
              powerAutomatePayload,
              syncResult: {
                ok: true,
                mode: 'powerautomate',
                action: 'evaluated',
                shouldBeActive: powerAutomatePayload.active,
                matchedTrigger: powerAutomatePayload.matchedTrigger,
                renderedText: powerAutomatePayload.replyText,
              },
            })
          );
          return true;
        }

        const syncResult = await syncOutlookAutoReply({
          now: evalNow,
          availability: avail,
          schedule: resolvedSchedule,
          events: resolvedEvents,
          profile: effectiveProfile,
          config,
          timeZone: serverTimezone,
          headers: req.headers,
          dryRun: false,
          force: Boolean(postData.force),
        });
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            config,
            connection: getOutlookConnectionSummary(req.headers),
            imapConnection,
            availability: avail,
            preview,
            powerAutomatePayload,
            syncResult,
          })
        );
        return true;
      } catch (err: any) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: err?.message || 'Synchronisation Outlook échouée' }));
        return true;
      }
    }

    if (action === 'disable') {
      try {
        const { accessToken, accountEmail } = await getValidOutlookAccessToken(req.headers);
        const updated = await updateOutlookMailboxReplies(accessToken, { status: 'disabled' });
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ok: true,
            config,
            connection: getOutlookConnectionSummary(req.headers),
            availability: avail,
            preview,
            syncResult: {
              ok: true,
              action: 'disabled',
              shouldBeActive: false,
              matchedTrigger: null,
              renderedText: preview.renderedText,
              payload: updated,
              currentMailboxSetting: updated,
              accountEmail,
            },
          })
        );
        return true;
      } catch (err: any) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: err?.message || 'Désactivation Outlook échouée' }));
        return true;
      }
    }

    const envExport = postData.exportEnv
      ? formatOutlookConfigToEnvLines(
          config,
          getSessionRefreshTokenForStudioExport(req.headers) || undefined
        )
      : undefined;

    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        config,
        connection,
        imapConnection,
        rssFeed,
        availability: avail,
        preview,
        powerAutomatePayload,
        testTime: evalNow.toISOString(),
        timezone: serverTimezone,
        ...(envExport !== undefined ? { envExport } : {}),
      })
    );
    return true;
  }

  // 7b. Power Automate Evaluation Endpoint (JSON status + pre-rendered reply, secured by CRON_SECRET or Studio session)
  if (pathname === '/api/outlook-ooo/evaluate' && (req.method === 'GET' || req.method === 'POST')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    const cronAuthorized = verifyCronSecret(req.headers);
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const manualStudioAllowed =
      studioAuthed &&
      (isStudioPasswordRequired() ||
        (isTrustedMutationOrigin(req.headers) &&
          req.headers['x-requested-with'] === 'DispoLive-Studio'));

    if (!cronAuthorized && !manualStudioAllowed) {
      res.statusCode = 401;
      res.end(
        JSON.stringify({
          error:
            'Authentification CRON_SECRET (Bearer) ou session Studio requise pour évaluer le répondeur.',
        })
      );
      return true;
    }

    let evalNow = new Date();
    const rawTestTime = typeof query.testTime === 'string' ? query.testTime : typeof query.time === 'string' ? query.time : '';
    if (rawTestTime.trim()) {
      const parsed = new Date(rawTestTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const skipForceRefresh = query.cached === '1' || query.cached === 'true';
    const config = resolveOutlookOooConfigFromEnv(process.env, globalStore.outlookOooConfig);
    const evalLang = config.lang === 'en' ? 'en' : 'fr';

    const { events: currentEvents } = await resolveCurrentCalendarState(evalNow, !skipForceRefresh);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      evalLang,
      effectiveProfile.mode ?? 'person'
    );

    const payload = buildPowerAutomateEvaluatePayload({
      now: evalNow,
      availability: avail,
      schedule: resolvedSchedule,
      events: resolvedEvents,
      profile: effectiveProfile,
      config,
      timeZone: serverTimezone,
    });
    res.statusCode = 200;
    res.end(JSON.stringify(payload));
    return true;
  }

  // 7c. Power Automate Standard RSS Feed Endpoint (free non-Premium connector, read-only derived token)
  if (pathname === '/api/outlook-ooo/feed.xml' && req.method === 'GET') {
    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const queryToken = typeof query.token === 'string' ? query.token : undefined;
    const tokenAuthorized = verifyOutlookRssToken(queryToken);
    const cronAuthorized = verifyCronSecret(req.headers);
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const manualStudioAllowed =
      studioAuthed &&
      (isStudioPasswordRequired() ||
        (isTrustedMutationOrigin(req.headers) &&
          req.headers['x-requested-with'] === 'DispoLive-Studio'));

    if (!tokenAuthorized && !cronAuthorized && !manualStudioAllowed) {
      res.statusCode = 401;
      res.end(
        '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>DispoLive Outlook OOO</title><description>Jeton RSS invalide ou absent. Configurez CRON_SECRET ou OUTLOOK_RSS_TOKEN.</description></channel></rss>'
      );
      return true;
    }

    let evalNow = new Date();
    const rawTestTime =
      typeof query.testTime === 'string'
        ? query.testTime
        : typeof query.time === 'string'
        ? query.time
        : '';
    if (rawTestTime.trim()) {
      const parsed = new Date(rawTestTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const skipForceRefresh = query.cached === '1' || query.cached === 'true';
    const config = resolveOutlookOooConfigFromEnv(process.env, globalStore.outlookOooConfig);
    const evalLang = config.lang === 'en' ? 'en' : 'fr';

    const { events: currentEvents } = await resolveCurrentCalendarState(evalNow, !skipForceRefresh);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      evalLang,
      effectiveProfile.mode ?? 'person'
    );
    const payload = buildPowerAutomateEvaluatePayload({
      now: evalNow,
      availability: avail,
      schedule: resolvedSchedule,
      events: resolvedEvents,
      profile: effectiveProfile,
      config,
      timeZone: serverTimezone,
    });

    const xml = buildOutlookOooRssXml({
      active: payload.active,
      externalAudience: payload.externalAudience,
      replyText: payload.replyText,
      replyHtml: payload.replyHtml,
      replySubject: payload.replySubject,
      statusTitle: payload.statusTitle,
      evaluatedAt: payload.evaluatedAt,
      linkUrl: effectiveProfile.bookingUrl || undefined,
      lang: evalLang,
    });
    res.statusCode = 200;
    res.end(xml);
    return true;
  }

  // 8. Cron / Automated Outlook OOO Sync Endpoint (supports Graph OAuth, Power Automate, or IMAP/SMTP)
  if (pathname === '/api/outlook-ooo-sync' && (req.method === 'GET' || req.method === 'POST')) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    const cronAuthorized = verifyCronSecret(req.headers);
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const manualStudioAllowed =
      studioAuthed &&
      (isStudioPasswordRequired() ||
        (req.method === 'POST' &&
          isTrustedMutationOrigin(req.headers) &&
          req.headers['x-requested-with'] === 'DispoLive-Studio'));

    if (!cronAuthorized && !manualStudioAllowed) {
      res.statusCode = 401;
      res.end(
        JSON.stringify({
          error:
            'Authentification Cron (CRON_SECRET) ou session Studio requise pour déclencher la synchronisation Outlook.',
        })
      );
      return true;
    }

    let evalNow = new Date();
    if (typeof query.testTime === 'string' && query.testTime.trim()) {
      const parsed = new Date(query.testTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const dryRun = query.dryRun === '1' || query.dryRun === 'true';
    const force = query.force === '1' || query.force === 'true';
    const config = resolveOutlookOooConfigFromEnv(process.env, globalStore.outlookOooConfig);
    const explicitMode = typeof query.mode === 'string' && query.mode.trim()
      ? normalizeDeliveryMode(query.mode)
      : config.deliveryMode;
    const evalLang = config.lang === 'en' ? 'en' : 'fr';

    const { events: currentEvents } = await resolveCurrentCalendarState(evalNow, true);
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      serverTimezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      globalStore.override,
      serverTimezone,
      evalLang,
      effectiveProfile.mode ?? 'person'
    );

    try {
      if (explicitMode === 'imap') {
        const imapResult = await syncImapSmtpAutoReplies({
          now: evalNow,
          availability: avail,
          schedule: resolvedSchedule,
          events: resolvedEvents,
          profile: effectiveProfile,
          config,
          timeZone: serverTimezone,
          dryRun,
        });
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ...imapResult,
            availabilityStatus: avail.status,
            returnDate: avail.nextChangeDate ? avail.nextChangeDate.toISOString() : null,
            timezone: serverTimezone,
            syncedAt: new Date().toISOString(),
          })
        );
        return true;
      }

      if (explicitMode === 'powerautomate') {
        const paPayload = buildPowerAutomateEvaluatePayload({
          now: evalNow,
          availability: avail,
          schedule: resolvedSchedule,
          events: resolvedEvents,
          profile: effectiveProfile,
          config,
          timeZone: serverTimezone,
        });
        res.statusCode = 200;
        res.end(
          JSON.stringify({
            ...paPayload,
            mode: 'powerautomate',
            action: 'evaluated',
            shouldBeActive: paPayload.active,
            syncedAt: new Date().toISOString(),
          })
        );
        return true;
      }

      const syncResult = await syncOutlookAutoReply({
        now: evalNow,
        availability: avail,
        schedule: resolvedSchedule,
        events: resolvedEvents,
        profile: effectiveProfile,
        config,
        timeZone: serverTimezone,
        headers: req.headers,
        dryRun,
        force,
      });
      res.statusCode = 200;
      res.end(
        JSON.stringify({
          ok: syncResult.ok,
          mode: 'graph',
          action: syncResult.action,
          shouldBeActive: syncResult.shouldBeActive,
          matchedTrigger: syncResult.matchedTrigger,
          availabilityStatus: avail.status,
          returnDate: avail.nextChangeDate ? avail.nextChangeDate.toISOString() : null,
          timezone: serverTimezone,
          renderedText: syncResult.renderedText,
          accountEmail: syncResult.accountEmail,
          syncedAt: new Date().toISOString(),
        })
      );
      return true;
    } catch (err: any) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Erreur synchronisation Outlook' }));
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
