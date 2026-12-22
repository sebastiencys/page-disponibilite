import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  DEFAULT_PROFILE,
  DEFAULT_SCHEDULE,
  applyCalendarScheduleDirectives,
  calculateAvailability,
  resolveEffectiveTimezone,
  resolveProfileFromEnv,
  resolveScheduleFromEnv,
} from '../src/lib/availability.ts';
import {
  OUTLOOK_TEMPLATE_MAX_LEN,
  buildGraphAutomaticRepliesPayload,
  buildPowerAutomateEvaluatePayload,
  buildOutlookOooRssXml,
  formatOutlookConfigToEnvLines,
  normalizeBusyFilter,
  normalizeBusyMinHours,
  normalizeDeliveryMode,
  normalizeEveCutoffMode,
  normalizeEveCutoffTime,
  normalizeExternalAudience,
  normalizeOutlookTriggers,
  normalizeTriggerTemplates,
  resolveOutlookOooConfigFromEnv,
  type OutlookOooConfig,
} from '../src/lib/outlookOoo.ts';
import { getSyncedCalendarEvents, hasEnvCalendar } from '../src/server/calendarSync.ts';
import { isRequestStudioAuthenticated, isStudioPasswordRequired } from '../src/server/studioAuth.ts';
import {
  fetchOutlookMailboxReplies,
  getOutlookConnectionSummary,
  getOutlookRssFeedSummary,
  getSessionRefreshTokenForStudioExport,
  getValidOutlookAccessToken,
  isTrustedMutationOrigin,
  syncOutlookAutoReply,
  updateOutlookMailboxReplies,
  verifyCronSecret,
  verifyOutlookRssToken,
} from '../src/server/outlookGraph.ts';
import {
  getImapSmtpSummary,
  syncImapSmtpAutoReplies,
  testImapSmtpConnection,
} from '../src/server/imapResponder.ts';

function firstQueryParam(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return (val[0] || '').trim();
  return typeof val === 'string' ? val.trim() : '';
}

function buildConfigFromBody(raw: unknown): Partial<OutlookOooConfig> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const override: Partial<OutlookOooConfig> = {};
  if (typeof obj.enabled === 'boolean') override.enabled = obj.enabled;
  if (obj.deliveryMode !== undefined) override.deliveryMode = normalizeDeliveryMode(obj.deliveryMode);
  if (obj.triggers !== undefined) override.triggers = normalizeOutlookTriggers(obj.triggers);
  if (obj.busyFilter !== undefined) override.busyFilter = normalizeBusyFilter(obj.busyFilter);
  if (obj.busyMinHours !== undefined) override.busyMinHours = normalizeBusyMinHours(obj.busyMinHours);
  if (obj.eveCutoffMode !== undefined) {
    override.eveCutoffMode = normalizeEveCutoffMode(obj.eveCutoffMode);
  }
  if (obj.eveCutoffTime !== undefined) {
    override.eveCutoffTime = normalizeEveCutoffTime(obj.eveCutoffTime);
  }
  if (typeof obj.template === 'string') {
    override.template = obj.template.slice(0, OUTLOOK_TEMPLATE_MAX_LEN);
  }
  if (typeof obj.internalTemplate === 'string') {
    override.internalTemplate = obj.internalTemplate.slice(0, OUTLOOK_TEMPLATE_MAX_LEN);
  }
  if (obj.triggerTemplates !== undefined) {
    override.triggerTemplates = normalizeTriggerTemplates(
      obj.triggerTemplates,
      OUTLOOK_TEMPLATE_MAX_LEN
    );
  }
  if (obj.externalAudience !== undefined) {
    override.externalAudience = normalizeExternalAudience(obj.externalAudience);
  }
  if (obj.lang === 'fr' || obj.lang === 'en') override.lang = obj.lang;
  return override;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, X-Cron-Secret, X-Requested-With'
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const routeAction = firstQueryParam(req.query.action);
  const effectiveSchedule = resolveScheduleFromEnv(process.env, DEFAULT_SCHEDULE);
  const timezone = resolveEffectiveTimezone(process.env, effectiveSchedule);
  const effectiveProfile = resolveProfileFromEnv(process.env, DEFAULT_PROFILE);

  // Power Automate Evaluation endpoint (/api/outlook-ooo/evaluate -> ?action=evaluate)
  if (routeAction === 'evaluate') {
    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const cronAuthorized = verifyCronSecret(req.headers);
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const manualStudioAllowed =
      studioAuthed &&
      (isStudioPasswordRequired() ||
        (isTrustedMutationOrigin(req.headers) &&
          req.headers['x-requested-with'] === 'DispoLive-Studio'));

    if (!cronAuthorized && !manualStudioAllowed) {
      return res.status(401).json({
        error:
          'Authentification CRON_SECRET (Bearer) ou session Studio requise pour évaluer le répondeur.',
      });
    }

    let evalNow = new Date();
    const rawTestTime = firstQueryParam(req.query.testTime) || firstQueryParam(req.query.time);
    if (rawTestTime) {
      const parsed = new Date(rawTestTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const skipForceRefresh =
      firstQueryParam(req.query.cached) === '1' || firstQueryParam(req.query.cached) === 'true';
    const config = resolveOutlookOooConfigFromEnv(process.env);
    const evalLang = config.lang === 'en' ? 'en' : 'fr';

    const currentEvents = hasEnvCalendar()
      ? (await getSyncedCalendarEvents(undefined, !skipForceRefresh, evalNow)).events
      : [];
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      timezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      { type: 'auto' },
      timezone,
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
      timeZone: timezone,
    });
    return res.status(200).json(payload);
  }

  // Power Automate Standard RSS feed endpoint (/api/outlook-ooo/feed.xml -> ?action=feed)
  if (routeAction === 'feed') {
    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
    if (req.method !== 'GET') {
      return res
        .status(405)
        .send(
          '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>DispoLive Outlook OOO</title><description>Method not allowed</description></channel></rss>'
        );
    }

    const queryToken = firstQueryParam(req.query.token) || undefined;
    const tokenAuthorized = verifyOutlookRssToken(queryToken);
    const cronAuthorized = verifyCronSecret(req.headers);
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const manualStudioAllowed =
      studioAuthed &&
      (isStudioPasswordRequired() ||
        (isTrustedMutationOrigin(req.headers) &&
          req.headers['x-requested-with'] === 'DispoLive-Studio'));

    if (!tokenAuthorized && !cronAuthorized && !manualStudioAllowed) {
      return res
        .status(401)
        .send(
          '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>DispoLive Outlook OOO</title><description>Jeton RSS invalide ou absent. Configurez CRON_SECRET ou OUTLOOK_RSS_TOKEN.</description></channel></rss>'
        );
    }

    let evalNow = new Date();
    const rawTestTime = firstQueryParam(req.query.testTime) || firstQueryParam(req.query.time);
    if (rawTestTime) {
      const parsed = new Date(rawTestTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const skipForceRefresh =
      firstQueryParam(req.query.cached) === '1' || firstQueryParam(req.query.cached) === 'true';
    const config = resolveOutlookOooConfigFromEnv(process.env);
    const evalLang = config.lang === 'en' ? 'en' : 'fr';

    const currentEvents = hasEnvCalendar()
      ? (await getSyncedCalendarEvents(undefined, !skipForceRefresh, evalNow)).events
      : [];
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      timezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      { type: 'auto' },
      timezone,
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
      timeZone: timezone,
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
    return res.status(200).send(xml);
  }

  // Cron & automated sync endpoint (/api/outlook-ooo-sync -> ?action=sync)
  if (routeAction === 'sync') {
    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const cronAuthorized = verifyCronSecret(req.headers);
    const studioAuthed = isRequestStudioAuthenticated(req.headers);
    const manualStudioAllowed =
      studioAuthed &&
      (isStudioPasswordRequired() ||
        (req.method === 'POST' &&
          isTrustedMutationOrigin(req.headers) &&
          req.headers['x-requested-with'] === 'DispoLive-Studio'));

    if (!cronAuthorized && !manualStudioAllowed) {
      return res.status(401).json({
        error:
          'Authentification Cron (CRON_SECRET) ou session Studio requise pour déclencher la synchronisation Outlook.',
      });
    }

    let evalNow = new Date();
    const rawTestTime = firstQueryParam(req.query.testTime);
    if (rawTestTime) {
      const parsed = new Date(rawTestTime);
      if (!isNaN(parsed.getTime())) evalNow = parsed;
    }

    const dryRun = firstQueryParam(req.query.dryRun) === '1' || firstQueryParam(req.query.dryRun) === 'true';
    const force = firstQueryParam(req.query.force) === '1' || firstQueryParam(req.query.force) === 'true';
    const config = resolveOutlookOooConfigFromEnv(process.env);
    const explicitModeParam = firstQueryParam(req.query.mode);
    const explicitMode = explicitModeParam ? normalizeDeliveryMode(explicitModeParam) : config.deliveryMode;
    const evalLang = config.lang === 'en' ? 'en' : 'fr';

    const currentEvents = hasEnvCalendar()
      ? (await getSyncedCalendarEvents(undefined, true, evalNow)).events
      : [];
    const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
      effectiveSchedule,
      currentEvents,
      timezone
    );
    const avail = calculateAvailability(
      evalNow,
      resolvedSchedule,
      resolvedEvents,
      { type: 'auto' },
      timezone,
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
          timeZone: timezone,
          dryRun,
        });
        return res.status(200).json({
          ...imapResult,
          availabilityStatus: avail.status,
          returnDate: avail.nextChangeDate ? avail.nextChangeDate.toISOString() : null,
          timezone,
          syncedAt: new Date().toISOString(),
        });
      }

      if (explicitMode === 'powerautomate') {
        const paPayload = buildPowerAutomateEvaluatePayload({
          now: evalNow,
          availability: avail,
          schedule: resolvedSchedule,
          events: resolvedEvents,
          profile: effectiveProfile,
          config,
          timeZone: timezone,
        });
        return res.status(200).json({
          ...paPayload,
          mode: 'powerautomate',
          action: 'evaluated',
          shouldBeActive: paPayload.active,
          syncedAt: new Date().toISOString(),
        });
      }

      const syncResult = await syncOutlookAutoReply({
        now: evalNow,
        availability: avail,
        schedule: resolvedSchedule,
        events: resolvedEvents,
        profile: effectiveProfile,
        config,
        timeZone: timezone,
        headers: req.headers,
        dryRun,
        force,
      });
      return res.status(200).json({
        ok: syncResult.ok,
        mode: 'graph',
        action: syncResult.action,
        shouldBeActive: syncResult.shouldBeActive,
        matchedTrigger: syncResult.matchedTrigger,
        availabilityStatus: avail.status,
        returnDate: avail.nextChangeDate ? avail.nextChangeDate.toISOString() : null,
        timezone,
        renderedText: syncResult.renderedText,
        accountEmail: syncResult.accountEmail,
        syncedAt: new Date().toISOString(),
      });
    } catch (err: any) {
      return res.status(400).json({ ok: false, error: err?.message || 'Erreur synchronisation Outlook' });
    }
  }

  // Studio Outlook OOO preview & management (/api/outlook-ooo)
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!isRequestStudioAuthenticated(req.headers)) {
    return res.status(401).json({ error: 'Authentification Studio requise' });
  }
  if (req.method === 'POST' && !isTrustedMutationOrigin(req.headers)) {
    return res.status(403).json({ error: 'Origine de requête non autorisée.' });
  }

  const body = req.method === 'POST' && req.body && typeof req.body === 'object' ? req.body : {};
  const bodyOverride = req.method === 'POST' ? buildConfigFromBody(body.config) : undefined;
  const config = resolveOutlookOooConfigFromEnv(process.env, bodyOverride);
  const evalLang = config.lang === 'en' ? 'en' : 'fr';

  const rawTime =
    req.method === 'POST'
      ? typeof body.testTime === 'string'
        ? body.testTime
        : ''
      : firstQueryParam(req.query.time) || firstQueryParam(req.query.testTime);
  let evalNow = new Date();
  if (rawTime) {
    const parsed = new Date(rawTime);
    if (!isNaN(parsed.getTime())) evalNow = parsed;
  }

  const currentEvents = hasEnvCalendar()
    ? (await getSyncedCalendarEvents(undefined, false, evalNow)).events
    : [];
  const { schedule: resolvedSchedule, events: resolvedEvents } = applyCalendarScheduleDirectives(
    effectiveSchedule,
    currentEvents,
    timezone
  );
  const avail = calculateAvailability(
    evalNow,
    resolvedSchedule,
    resolvedEvents,
    { type: 'auto' },
    timezone,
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
    timeZone: timezone,
  });
  const powerAutomatePayload = buildPowerAutomateEvaluatePayload({
    now: evalNow,
    availability: avail,
    schedule: resolvedSchedule,
    events: resolvedEvents,
    profile: effectiveProfile,
    config,
    timeZone: timezone,
  });
  const connection = getOutlookConnectionSummary(req.headers);
  const imapConnection = getImapSmtpSummary();
  const rssFeed = getOutlookRssFeedSummary();

  if (req.method === 'GET') {
    let mailboxSetting: unknown = undefined;
    let mailboxError: string | undefined = undefined;
    const wantMailbox =
      firstQueryParam(req.query.fetchMailbox) === '1' ||
      firstQueryParam(req.query.fetchMailbox) === 'true';
    if (wantMailbox && connection.connected) {
      try {
        const { accessToken } = await getValidOutlookAccessToken(req.headers);
        mailboxSetting = await fetchOutlookMailboxReplies(accessToken);
      } catch (err: any) {
        mailboxError = err?.message || 'Lecture Outlook impossible';
      }
    }
    const wantExport =
      firstQueryParam(req.query.exportEnv) === '1' ||
      firstQueryParam(req.query.exportEnv) === 'true';
    const envExport = wantExport
      ? formatOutlookConfigToEnvLines(
          config,
          getSessionRefreshTokenForStudioExport(req.headers) || undefined
        )
      : undefined;

    const serverConfig = resolveOutlookOooConfigFromEnv(process.env);
    return res.status(200).json({
      config,
      serverConfig,
      connection,
      imapConnection,
      rssFeed,
      availability: avail,
      preview,
      powerAutomatePayload,
      testTime: evalNow.toISOString(),
      timezone,
      ...(mailboxSetting !== undefined ? { mailboxSetting } : {}),
      ...(mailboxError ? { mailboxError } : {}),
      ...(envExport !== undefined ? { envExport } : {}),
    });
  }

  const postAction = typeof body.action === 'string' ? body.action : 'preview';
  if (postAction === 'test_imap') {
    try {
      const testResult = await testImapSmtpConnection();
      return res.status(200).json({
        ok: true,
        imapConnection: getImapSmtpSummary(),
        testResult,
      });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Test de connexion IMAP/SMTP échoué' });
    }
  }

  if (postAction === 'sync') {
    try {
      if (config.deliveryMode === 'imap') {
        const imapResult = await syncImapSmtpAutoReplies({
          now: evalNow,
          availability: avail,
          schedule: resolvedSchedule,
          events: resolvedEvents,
          profile: effectiveProfile,
          config,
          timeZone: timezone,
          dryRun: false,
        });
        return res.status(200).json({
          ok: true,
          config,
          connection,
          imapConnection,
          rssFeed,
          availability: avail,
          preview,
          powerAutomatePayload,
          syncResult: imapResult,
        });
      }

      if (config.deliveryMode === 'powerautomate') {
        return res.status(200).json({
          ok: true,
          config,
          connection,
          imapConnection,
          rssFeed,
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
        });
      }

      const syncResult = await syncOutlookAutoReply({
        now: evalNow,
        availability: avail,
        schedule: resolvedSchedule,
        events: resolvedEvents,
        profile: effectiveProfile,
        config,
        timeZone: timezone,
        headers: req.headers,
        dryRun: false,
        force: Boolean(body.force),
      });
      return res.status(200).json({
        ok: true,
        config,
        connection: getOutlookConnectionSummary(req.headers),
        imapConnection,
        rssFeed,
        availability: avail,
        preview,
        powerAutomatePayload,
        syncResult,
      });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Synchronisation Outlook échouée' });
    }
  }

  if (postAction === 'disable') {
    try {
      const { accessToken, accountEmail } = await getValidOutlookAccessToken(req.headers);
      const updated = await updateOutlookMailboxReplies(accessToken, { status: 'disabled' });
      return res.status(200).json({
        ok: true,
        config,
        connection: getOutlookConnectionSummary(req.headers),
        imapConnection,
        rssFeed,
        availability: avail,
        preview,
        powerAutomatePayload,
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
      });
    } catch (err: any) {
      return res.status(400).json({ error: err?.message || 'Désactivation Outlook échouée' });
    }
  }

  const envExport = body.exportEnv
    ? formatOutlookConfigToEnvLines(
        config,
        getSessionRefreshTokenForStudioExport(req.headers) || undefined
      )
    : undefined;

  return res.status(200).json({
    ok: true,
    config,
    connection,
    imapConnection,
    rssFeed,
    availability: avail,
    preview,
    powerAutomatePayload,
    testTime: evalNow.toISOString(),
    timezone,
    ...(envExport !== undefined ? { envExport } : {}),
  });
}
