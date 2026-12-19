import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOutlookAuthorizeUrl,
  consumeOutlookOAuthState,
  exchangeOutlookAuthorizationCode,
  syncOutlookAutoReply,
  verifyCronSecret,
  resolveOutlookRssFeedToken,
  verifyOutlookRssToken,
  getOutlookRssFeedSummary,
  sanitizeTenantId,
  getOutlookRedirectUri,
  renderOutlookOAuthCallbackHtml,
} from './outlookGraph.ts';
import {
  calculateAvailability,
  applyCalendarScheduleDirectives,
  type ScheduleConfig,
  type CalendarEvent,
} from '../lib/availability.ts';
import { DEFAULT_OUTLOOK_OOO_CONFIG } from '../lib/outlookOoo.ts';

const TEST_SCHEDULE: ScheduleConfig = {
  timezone: 'Europe/Paris',
  days: {
    0: { enabled: false, start: '08:30', end: '17:30' },
    1: { enabled: true, start: '08:30', end: '17:30' },
    2: { enabled: true, start: '08:30', end: '17:30' },
    3: { enabled: true, start: '08:30', end: '17:30' },
    4: { enabled: true, start: '08:30', end: '17:30' },
    5: { enabled: true, start: '08:30', end: '17:30' },
    6: { enabled: false, start: '08:30', end: '17:30' },
  },
  lunchBreak: { enabled: true, start: '12:30', end: '13:30', label: 'Pause déjeuner' },
  bufferMinutes: 0,
};

test('sanitizeTenantId prevents path injection and getOutlookRedirectUri uses APP_URL', () => {
  assert.equal(sanitizeTenantId('my-tenant.onmicrosoft.com'), 'my-tenant.onmicrosoft.com');
  assert.equal(sanitizeTenantId('../evil/path'), 'common');
  assert.equal(
    getOutlookRedirectUri({ APP_URL: 'https://demo.run.app/' }),
    'https://demo.run.app/api/outlook-oauth/callback'
  );
  assert.equal(
    getOutlookRedirectUri({ APP_URL: 'MY_APP_URL', VERCEL_PROJECT_PRODUCTION_URL: 'dispo.vercel.app' }),
    'https://dispo.vercel.app/api/outlook-oauth/callback'
  );
});

test('verifyCronSecret compares Bearer and X-Cron-Secret headers securely', () => {
  assert.equal(verifyCronSecret({}, 'cron-abc-123'), false);
  assert.equal(verifyCronSecret({ authorization: 'Bearer wrong' }, 'cron-abc-123'), false);
  assert.equal(verifyCronSecret({ authorization: 'Bearer cron-abc-123' }, 'cron-abc-123'), true);
  assert.equal(verifyCronSecret({ 'x-cron-secret': 'cron-abc-123' }, 'cron-abc-123'), true);
});

test('resolveOutlookRssFeedToken derives a read-only token distinct from CRON_SECRET and supports OUTLOOK_RSS_TOKEN', () => {
  assert.equal(resolveOutlookRssFeedToken({}).source, 'none');
  assert.equal(verifyOutlookRssToken('anything', {}), false);

  const derivedEnv = { CRON_SECRET: 'master-cron-secret-999' };
  const derived = resolveOutlookRssFeedToken(derivedEnv);
  assert.equal(derived.source, 'derived');
  assert.notEqual(derived.token, 'master-cron-secret-999');
  assert.equal(verifyOutlookRssToken(derived.token, derivedEnv), true);
  assert.equal(verifyOutlookRssToken('master-cron-secret-999', derivedEnv), false);
  assert.equal(
    getOutlookRssFeedSummary(derivedEnv).path.includes('master-cron-secret-999'),
    false
  );

  const explicitEnv = { CRON_SECRET: 'master-cron-secret-999', OUTLOOK_RSS_TOKEN: 'rss-only-xyz' };
  assert.equal(resolveOutlookRssFeedToken(explicitEnv).source, 'env');
  assert.equal(verifyOutlookRssToken('rss-only-xyz', explicitEnv), true);
  assert.equal(verifyOutlookRssToken(derived.token, explicitEnv), false);
});

test('createOutlookAuthorizeUrl and consumeOutlookOAuthState enforce single-use browser-bound nonce', () => {
  const { url, nonce, state } = createOutlookAuthorizeUrl({
    OUTLOOK_CLIENT_ID: 'client-123',
    OUTLOOK_TENANT_ID: 'common',
    APP_URL: 'https://example.run.app',
  });

  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://login.microsoftonline.com');
  assert.equal(parsed.searchParams.get('client_id'), 'client-123');
  assert.equal(
    parsed.searchParams.get('redirect_uri'),
    'https://example.run.app/api/outlook-oauth/callback'
  );
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');

  // Wrong nonce rejected AND state burned
  const { state: state2, nonce: nonce2 } = createOutlookAuthorizeUrl({
    OUTLOOK_CLIENT_ID: 'client-123',
    APP_URL: 'https://example.run.app',
  });
  assert.equal(consumeOutlookOAuthState(state2, 'wrong-nonce'), null);
  assert.equal(consumeOutlookOAuthState(state2, nonce2), null);

  // Valid state+nonce succeeds once, then burned
  assert.ok(consumeOutlookOAuthState(state, nonce));
  assert.equal(consumeOutlookOAuthState(state, nonce), null);
});

test('exchangeOutlookAuthorizationCode and syncOutlookAutoReply coordinate Graph mailbox updates idempotently', async () => {
  const env = {
    OUTLOOK_CLIENT_ID: 'client-abc',
    OUTLOOK_CLIENT_SECRET: 'secret-xyz',
    OUTLOOK_TENANT_ID: 'common',
    APP_URL: 'https://app.example.com',
  };
  const { state, nonce } = createOutlookAuthorizeUrl(env);

  let mailboxState: Record<string, any> = { status: 'disabled' };
  let patchCount = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/oauth2/v2.0/token')) {
      return new Response(
        JSON.stringify({
          access_token: 'access-tok-1',
          refresh_token: 'refresh-tok-1',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/v1.0/me?$select=')) {
      return new Response(
        JSON.stringify({ displayName: 'Alice Martin', mail: 'alice@outlook.com' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.endsWith('/v1.0/me/mailboxSettings/automaticRepliesSetting')) {
      return new Response(JSON.stringify(mailboxState), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/v1.0/me/mailboxSettings') && init?.method === 'PATCH') {
      patchCount++;
      const body = JSON.parse(String(init.body));
      mailboxState = body.automaticRepliesSetting;
      return new Response(JSON.stringify({ automaticRepliesSetting: mailboxState }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('Not Found', { status: 404 });
  };

  const exchanged = await exchangeOutlookAuthorizationCode({
    code: 'auth-code-999',
    state,
    cookieNonce: nonce,
    env,
    fetchImpl: mockFetch,
  });
  assert.equal(exchanged.accountEmail, 'alice@outlook.com');

  const events: CalendarEvent[] = [
    {
      id: 'hol-1',
      title: '[Congés] Pont',
      start: '2026-12-17T00:00:00+01:00',
      end: '2026-12-18T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: true,
    },
  ];
  const nowHoliday = new Date('2026-12-17T10:00:00+01:00');
  const { schedule, events: rem } = applyCalendarScheduleDirectives(
    TEST_SCHEDULE,
    events,
    'Europe/Paris'
  );
  const availHoliday = calculateAvailability(nowHoliday, schedule, rem, undefined, 'Europe/Paris', 'fr');

  const syncHeaders = { cookie: `dispolive_outlook_session=${exchanged.sessionId}` };
  const firstSync = await syncOutlookAutoReply({
    now: nowHoliday,
    availability: availHoliday,
    schedule,
    events: rem,
    profile: { name: 'Alice Martin' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday'] },
    timeZone: 'Europe/Paris',
    headers: syncHeaders,
    env,
    fetchImpl: mockFetch,
  });
  assert.equal(firstSync.action, 'enabled');
  assert.equal(patchCount, 1);

  // Second run 5 minutes later should NOT re-PATCH Outlook (preserves sender history)
  const secondSync = await syncOutlookAutoReply({
    now: new Date('2026-12-17T10:05:00+01:00'),
    availability: availHoliday,
    schedule,
    events: rem,
    profile: { name: 'Alice Martin' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday'] },
    timeZone: 'Europe/Paris',
    headers: syncHeaders,
    env,
    fetchImpl: mockFetch,
  });
  assert.equal(secondSync.action, 'unchanged');
  assert.equal(patchCount, 1);

  // When back at work on Friday morning, sync disables Outlook OOO
  const nowWork = new Date('2026-12-18T09:00:00+01:00');
  const availWork = calculateAvailability(nowWork, schedule, rem, undefined, 'Europe/Paris', 'fr');
  const thirdSync = await syncOutlookAutoReply({
    now: nowWork,
    availability: availWork,
    schedule,
    events: rem,
    profile: { name: 'Alice Martin' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday'] },
    timeZone: 'Europe/Paris',
    headers: syncHeaders,
    env,
    fetchImpl: mockFetch,
  });
  assert.equal(thirdSync.action, 'disabled');
  assert.equal(patchCount, 2);
});

test('renderOutlookOAuthCallbackHtml never embeds tokens or unescaped script payloads', () => {
  const htmlErr = renderOutlookOAuthCallbackHtml(false, '</script><script>alert(1)</script>');
  assert.ok(!htmlErr.includes('</script><script>'));
  assert.ok(htmlErr.includes('OUTLOOK_OAUTH_ERROR'));

  const htmlOk = renderOutlookOAuthCallbackHtml(true);
  assert.ok(htmlOk.includes('OUTLOOK_OAUTH_SUCCESS'));
  assert.ok(htmlOk.includes('window.location.origin'));
});
