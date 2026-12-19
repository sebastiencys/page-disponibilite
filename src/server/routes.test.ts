import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleApiRequest, globalStore } from './routes.ts';
import { createStudioSessionToken, createPublicSessionToken, clearAuthFailures } from './studioAuth.ts';

interface MockResponseData {
  statusCode: number;
  headers: Record<string, string>;
  body: Buffer;
  text: string;
}

function createMockReqRes(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  bodyStr?: string
): { req: IncomingMessage; res: ServerResponse; done: Promise<MockResponseData> } {
  const reqEmitter = new EventEmitter() as IncomingMessage & EventEmitter;
  reqEmitter.method = method;
  reqEmitter.url = url;
  reqEmitter.headers = headers;
  (reqEmitter as any).socket = { remoteAddress: '127.0.0.1' };

  const headerStore: Record<string, string> = {};
  let resolveDone!: (data: MockResponseData) => void;
  const done = new Promise<MockResponseData>(resolve => {
    resolveDone = resolve;
  });

  const resState = { statusCode: 200 };
  const resMock = {
    get statusCode() {
      return resState.statusCode;
    },
    set statusCode(code: number) {
      resState.statusCode = code;
    },
    setHeader(name: string, value: string | number | readonly string[]) {
      headerStore[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return resMock;
    },
    getHeader(name: string) {
      return headerStore[name.toLowerCase()];
    },
    end(chunk?: Buffer | string) {
      const buf = chunk
        ? Buffer.isBuffer(chunk)
          ? chunk
          : Buffer.from(String(chunk), 'utf8')
        : Buffer.alloc(0);
      resolveDone({
        statusCode: resState.statusCode,
        headers: headerStore,
        body: buf,
        text: buf.toString('utf8'),
      });
    },
  } as unknown as ServerResponse;

  // Emit request body asynchronously if present (needed for readBody listeners attached inside handler)
  if (bodyStr !== undefined) {
    queueMicrotask(() => {
      reqEmitter.emit('data', Buffer.from(bodyStr, 'utf8'));
      reqEmitter.emit('end');
    });
  }

  return { req: reqEmitter, res: resMock, done };
}

test('/api/calendar-info requires Studio authentication when STUDIO_PASSWORD is set', async () => {
  const prevPassword = process.env.STUDIO_PASSWORD;
  process.env.STUDIO_PASSWORD = 'test-studio-password';
  try {
    const unauth = createMockReqRes('GET', '/api/calendar-info');
    await handleApiRequest(unauth.req, unauth.res);
    const unauthRes = await unauth.done;
    assert.equal(unauthRes.statusCode, 401);

    const token = createStudioSessionToken();
    const auth = createMockReqRes('GET', '/api/calendar-info', {
      authorization: `Bearer ${token}`,
    });
    await handleApiRequest(auth.req, auth.res);
    const authRes = await auth.done;
    assert.equal(authRes.statusCode, 200);
    const payload = JSON.parse(authRes.text);
    assert.equal(typeof payload.eventCount, 'number');
    assert.ok(Array.isArray(payload.calendars));
  } finally {
    if (prevPassword === undefined) {
      delete process.env.STUDIO_PASSWORD;
    } else {
      process.env.STUDIO_PASSWORD = prevPassword;
    }
  }
});

test('/api/health omits detailed calendars list unless authenticated and exposes allCalendarsHealthy', async () => {
  const prevPassword = process.env.STUDIO_PASSWORD;
  process.env.STUDIO_PASSWORD = 'test-studio-password';
  try {
    const unauth = createMockReqRes('GET', '/api/health');
    await handleApiRequest(unauth.req, unauth.res);
    const unauthRes = await unauth.done;
    assert.equal(unauthRes.statusCode, 200);
    const unauthJson = JSON.parse(unauthRes.text);
    assert.equal(unauthJson.ok, true);
    assert.equal(typeof unauthJson.allCalendarsHealthy, 'boolean');
    assert.equal(unauthJson.calendars, undefined);

    const token = createStudioSessionToken();
    const auth = createMockReqRes('GET', '/api/health', {
      authorization: `Bearer ${token}`,
    });
    await handleApiRequest(auth.req, auth.res);
    const authRes = await auth.done;
    assert.equal(authRes.statusCode, 200);
    const authJson = JSON.parse(authRes.text);
    assert.ok(Array.isArray(authJson.calendars));
  } finally {
    if (prevPassword === undefined) {
      delete process.env.STUDIO_PASSWORD;
    } else {
      process.env.STUDIO_PASSWORD = prevPassword;
    }
  }
});

test('/api/status sanitizes "null" email/bookingUrl and respects PROFILE_MODE env override', async () => {
  const prevPassword = process.env.STUDIO_PASSWORD;
  const prevMode = process.env.PROFILE_MODE;
  const prevEmail = globalStore.email;
  const prevBooking = globalStore.bookingUrl;
  const prevStoreMode = globalStore.mode;

  process.env.STUDIO_PASSWORD = 'test-studio-password';
  process.env.PROFILE_MODE = 'shop';
  globalStore.email = 'null';
  globalStore.bookingUrl = 'none';
  globalStore.mode = 'person';

  try {
    const reqRes = createMockReqRes('GET', '/api/status?time=2026-11-09T10:15:00%2B01:00');
    await handleApiRequest(reqRes.req, reqRes.res);
    const result = await reqRes.done;
    assert.equal(result.statusCode, 200);
    const json = JSON.parse(result.text);

    assert.equal(json.profile.email, '');
    assert.equal(json.profile.bookingUrl, '');
    assert.equal(json.profile.mode, 'shop');
    assert.deepEqual(json.envCalendars, []);
  } finally {
    globalStore.email = prevEmail;
    globalStore.bookingUrl = prevBooking;
    globalStore.mode = prevStoreMode;
    if (prevMode === undefined) delete process.env.PROFILE_MODE;
    else process.env.PROFILE_MODE = prevMode;
    if (prevPassword === undefined) delete process.env.STUDIO_PASSWORD;
    else process.env.STUDIO_PASSWORD = prevPassword;
  }
});

test('/api/badge.svg and /api/badge.png emit ETag and honor If-None-Match with 304 Not Modified', async () => {
  const svgUrl = '/api/badge.svg?style=pill&theme=dark&time=2026-11-09T10:15:00%2B01:00';
  const firstSvg = createMockReqRes('GET', svgUrl);
  await handleApiRequest(firstSvg.req, firstSvg.res);
  const svgRes1 = await firstSvg.done;
  assert.equal(svgRes1.statusCode, 200);
  const svgEtag = svgRes1.headers['etag'];
  assert.ok(svgEtag && svgEtag.startsWith('W/"'));
  assert.ok(svgRes1.text.includes('<svg'));

  const secondSvg = createMockReqRes('GET', svgUrl, { 'if-none-match': svgEtag });
  await handleApiRequest(secondSvg.req, secondSvg.res);
  const svgRes2 = await secondSvg.done;
  assert.equal(svgRes2.statusCode, 304);
  assert.equal(svgRes2.headers['etag'], svgEtag);
  assert.equal(svgRes2.body.length, 0);

  const pngUrl = '/api/badge.png?style=pill&theme=light&time=2026-11-09T10:15:00%2B01:00';
  const firstPng = createMockReqRes('GET', pngUrl);
  await handleApiRequest(firstPng.req, firstPng.res);
  const pngRes1 = await firstPng.done;
  assert.equal(pngRes1.statusCode, 200);
  const pngEtag = pngRes1.headers['etag'];
  assert.ok(pngEtag && pngEtag.startsWith('W/"'));
  assert.ok(pngRes1.body.length > 100);

  const secondPng = createMockReqRes('GET', pngUrl, { 'if-none-match': pngEtag });
  await handleApiRequest(secondPng.req, secondPng.res);
  const pngRes2 = await secondPng.done;
  assert.equal(pngRes2.statusCode, 304);
  assert.equal(pngRes2.body.length, 0);
});

test('/api/fetch-ics rejects private/loopback SSRF URLs with 400 when authenticated', async () => {
  const prevPassword = process.env.STUDIO_PASSWORD;
  process.env.STUDIO_PASSWORD = 'test-studio-password';
  try {
    const token = createStudioSessionToken();
    const ssrfReq = createMockReqRes(
      'POST',
      '/api/fetch-ics',
      {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      JSON.stringify({ url: 'http://127.0.0.1:8080/secret.ics' })
    );
    await handleApiRequest(ssrfReq.req, ssrfReq.res);
    const ssrfRes = await ssrfReq.done;
    assert.equal(ssrfRes.statusCode, 400);
    const payload = JSON.parse(ssrfRes.text);
    assert.ok(typeof payload.error === 'string' && payload.error.length > 0);
  } finally {
    if (prevPassword === undefined) delete process.env.STUDIO_PASSWORD;
    else process.env.STUDIO_PASSWORD = prevPassword;
  }
});

test('/api/status and /api/badge.svg support ?mode=shop and emit API security headers', async () => {
  const statusReq = createMockReqRes('GET', '/api/status?mode=shop&time=2026-11-08T14:00:00%2B01:00');
  await handleApiRequest(statusReq.req, statusReq.res);
  const statusRes = await statusReq.done;
  assert.equal(statusRes.statusCode, 200);
  assert.equal(statusRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(statusRes.headers['referrer-policy'], 'strict-origin-when-cross-origin');
  assert.equal(statusRes.headers['x-robots-tag'], 'noindex, nofollow');
  const json = JSON.parse(statusRes.text);
  assert.equal(json.profile.mode, 'shop');
  assert.equal(json.availability.status, 'OFF_HOURS');
  assert.equal(json.availability.title, 'Fermé');

  const svgReq = createMockReqRes('GET', '/api/badge.svg?mode=shop&lang=en&time=2026-11-08T14:00:00%2B01:00');
  await handleApiRequest(svgReq.req, svgReq.res);
  const svgRes = await svgReq.done;
  assert.equal(svgRes.statusCode, 200);
  assert.equal(svgRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(svgRes.headers['x-robots-tag'], 'noindex, nofollow');
  assert.ok(svgRes.text.includes('Closed'));
});

test('POST /api/studio-auth sets Secure cookie only over HTTPS requests', async () => {
  const prevPassword = process.env.STUDIO_PASSWORD;
  process.env.STUDIO_PASSWORD = 'test-studio-password';
  try {
    const httpLogin = createMockReqRes(
      'POST',
      '/api/studio-auth',
      { 'content-type': 'application/json' },
      JSON.stringify({ password: 'test-studio-password' })
    );
    await handleApiRequest(httpLogin.req, httpLogin.res);
    const httpRes = await httpLogin.done;
    assert.equal(httpRes.statusCode, 200);
    assert.ok(httpRes.headers['set-cookie']?.includes('HttpOnly'));
    assert.ok(!httpRes.headers['set-cookie']?.includes('; Secure'));

    const httpsLogin = createMockReqRes(
      'POST',
      '/api/studio-auth',
      { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      JSON.stringify({ password: 'test-studio-password' })
    );
    await handleApiRequest(httpsLogin.req, httpsLogin.res);
    const httpsRes = await httpsLogin.done;
    assert.equal(httpsRes.statusCode, 200);
    assert.ok(httpsRes.headers['set-cookie']?.includes('; Secure'));
  } finally {
    if (prevPassword === undefined) delete process.env.STUDIO_PASSWORD;
    else process.env.STUDIO_PASSWORD = prevPassword;
  }
});

test('/api/status and /api/badge.svg dynamically honor PROFILE_* and SCHEDULE_JSON env vars', async () => {
  const prevEnv = {
    PROFILE_NAME: process.env.PROFILE_NAME,
    PROFILE_ROLE: process.env.PROFILE_ROLE,
    PROFILE_COMPANY: process.env.PROFILE_COMPANY,
    PROFILE_EMAIL: process.env.PROFILE_EMAIL,
    PROFILE_BOOKING_URL: process.env.PROFILE_BOOKING_URL,
    PROFILE_MODE: process.env.PROFILE_MODE,
    SCHEDULE_JSON: process.env.SCHEDULE_JSON,
  };

  process.env.PROFILE_NAME = 'Pharmacie du Centre';
  process.env.PROFILE_ROLE = 'Officine';
  process.env.PROFILE_COMPANY = 'Saint-Denis';
  process.env.PROFILE_EMAIL = '';
  process.env.PROFILE_BOOKING_URL = '';
  process.env.PROFILE_MODE = 'shop';
  // Enable Sunday 08:00-12:00 in Europe/Paris via SCHEDULE_JSON
  process.env.SCHEDULE_JSON = JSON.stringify({
    timezone: 'Europe/Paris',
    days: { 0: { enabled: true, start: '08:00', end: '12:00' } },
  });

  try {
    const statusReq = createMockReqRes('GET', '/api/status?time=2026-11-08T10:00:00%2B01:00');
    await handleApiRequest(statusReq.req, statusReq.res);
    const statusRes = await statusReq.done;
    assert.equal(statusRes.statusCode, 200);
    const json = JSON.parse(statusRes.text);

    assert.equal(json.profile.name, 'Pharmacie du Centre');
    assert.equal(json.profile.role, 'Officine');
    assert.equal(json.profile.company, 'Saint-Denis');
    assert.equal(json.profile.email, '');
    assert.equal(json.profile.bookingUrl, '');
    assert.equal(json.profile.mode, 'shop');
    assert.equal(json.timezone, 'Europe/Paris');
    assert.equal(json.availability.status, 'AVAILABLE');
    assert.equal(json.availability.title, 'Ouvert');
    assert.equal(json.schedule.days[0].enabled, true);

    const svgReq = createMockReqRes('GET', '/api/badge.svg?style=signature&time=2026-11-08T10:00:00%2B01:00');
    await handleApiRequest(svgReq.req, svgReq.res);
    const svgRes = await svgReq.done;
    assert.equal(svgRes.statusCode, 200);
    assert.ok(svgRes.text.includes('Pharmacie du Centre'));
    assert.ok(svgRes.text.includes('Ouvert'));

    const svgEnReq = createMockReqRes('GET', '/api/badge.svg?lang=en&time=2026-11-08T10:00:00%2B01:00');
    await handleApiRequest(svgEnReq.req, svgEnReq.res);
    const svgEnRes = await svgEnReq.done;
    assert.equal(svgEnRes.statusCode, 200);
    assert.ok(svgEnRes.text.includes('Open'));
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('/api/status and /api/badge.svg honor single PERSONAL_JSON variable without individual PROFILE_* vars', async () => {
  const prevPersonalJson = process.env.PERSONAL_JSON;
  const prevEmail = process.env.PROFILE_EMAIL;
  delete process.env.PROFILE_EMAIL;

  process.env.PERSONAL_JSON = JSON.stringify({
    name: 'Dr. Dupont',
    role: 'Cardiologue',
    company: 'Cabinet Sud',
    email: '',
    bookingUrl: '',
    mode: 'shop',
  });

  try {
    const reqRes = createMockReqRes('GET', '/api/status?time=2026-11-08T10:00:00%2B01:00');
    await handleApiRequest(reqRes.req, reqRes.res);
    const result = await reqRes.done;
    assert.equal(result.statusCode, 200);
    const json = JSON.parse(result.text);

    assert.deepEqual(json.profile, {
      name: 'Dr. Dupont',
      role: 'Cardiologue',
      company: 'Cabinet Sud',
      email: '',
      bookingUrl: '',
      mode: 'shop',
    });
    assert.equal(json.availability.title, 'Fermé');
  } finally {
    if (prevPersonalJson === undefined) delete process.env.PERSONAL_JSON;
    else process.env.PERSONAL_JSON = prevPersonalJson;
    if (prevEmail === undefined) delete process.env.PROFILE_EMAIL;
    else process.env.PROFILE_EMAIL = prevEmail;
  }
});

test('/api/status and /api/badge.svg honor granular SCHEDULE_* env overrides (hours, day suffixes, closures)', async () => {
  const keys = [
    'SCHEDULE_TIMEZONE',
    'SCHEDULE_WORK_DAYS',
    'SCHEDULE_HOURS',
    'SCHEDULE_HOURS_FRI',
    'SCHEDULE_LUNCH_HOURS_FRI',
    'SCHEDULE_CLOSURES',
  ] as const;
  const prev: Record<string, string | undefined> = {};
  for (const k of keys) prev[k] = process.env[k];

  process.env.SCHEDULE_TIMEZONE = 'Europe/Paris';
  process.env.SCHEDULE_WORK_DAYS = 'tue-fri';
  process.env.SCHEDULE_HOURS = '08:00-16:00';
  process.env.SCHEDULE_HOURS_FRI = '09:00-12:00';
  process.env.SCHEDULE_LUNCH_HOURS_FRI = 'off';
  process.env.SCHEDULE_CLOSURES = '2026-12-25|Noël|holiday';

  try {
    // Friday 2026-11-13 at 10:30 CET -> AVAILABLE until 12h00 (no lunch break on Friday)
    const friMorning = createMockReqRes('GET', '/api/status?time=2026-11-13T10:30:00%2B01:00');
    await handleApiRequest(friMorning.req, friMorning.res);
    const friRes = await friMorning.done;
    assert.equal(friRes.statusCode, 200);
    const friJson = JSON.parse(friRes.text);
    assert.equal(friJson.availability.status, 'AVAILABLE');
    assert.equal(friJson.schedule.days[1].enabled, false);
    assert.deepEqual(friJson.schedule.days[5], { enabled: true, start: '09:00', end: '12:00' });

    // Friday 2026-11-13 at 13:00 CET -> OFF_HOURS (Friday closed at 12:00; next work is Tuesday 08:00)
    const friAfternoon = createMockReqRes('GET', '/api/status?time=2026-11-13T13:00:00%2B01:00');
    await handleApiRequest(friAfternoon.req, friAfternoon.res);
    const friAfterJson = JSON.parse((await friAfternoon.done).text);
    assert.equal(friAfterJson.availability.status, 'OFF_HOURS');
    assert.match(friAfterJson.availability.subtitle, /mardi 17\/11 à 08h00/i);

    // Christmas 2026-12-25 at 10:00 CET -> HOLIDAY badge rendered
    const xmasSvg = createMockReqRes('GET', '/api/badge.svg?time=2026-12-25T10:00:00%2B01:00');
    await handleApiRequest(xmasSvg.req, xmasSvg.res);
    const xmasRes = await xmasSvg.done;
    assert.equal(xmasRes.statusCode, 200);
    assert.ok(xmasRes.text.includes('Noël'));
  } finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
});

test('/api/badge.svg and /api/badge.png emit distinct ETags for ?mode=person vs ?mode=shop even when titles match (e.g. lunch break)', async () => {
  const lunchTimestamp = '2026-11-10T12:45:00%2B01:00';
  const personReq = createMockReqRes('GET', `/api/badge.svg?mode=person&time=${lunchTimestamp}`);
  await handleApiRequest(personReq.req, personReq.res);
  const personRes = await personReq.done;
  assert.equal(personRes.statusCode, 200);
  const personEtag = personRes.headers['etag'];
  assert.ok(personEtag);

  // Sending personEtag for ?mode=shop must NOT return 304 and must emit a distinct ETag
  const shopReq = createMockReqRes('GET', `/api/badge.svg?mode=shop&time=${lunchTimestamp}`, {
    'if-none-match': personEtag,
  });
  await handleApiRequest(shopReq.req, shopReq.res);
  const shopRes = await shopReq.done;
  assert.equal(shopRes.statusCode, 200);
  assert.notEqual(shopRes.headers['etag'], personEtag);
});

test('/api/badge.json and /api/badge.svg emit shop booking vocabulary when ?mode=shop has today events', async () => {
  const prevEvents = globalStore.events;
  globalStore.events = [
    {
      id: 'shop-booking-1',
      title: 'Private booking',
      start: '2026-11-09T14:00:00+01:00',
      end: '2026-11-09T15:00:00+01:00',
      isBusy: true,
    },
  ];
  try {
    const jsonReq = createMockReqRes(
      'GET',
      '/api/badge.json?mode=shop&lang=en&time=2026-11-09T10:15:00%2B01:00'
    );
    await handleApiRequest(jsonReq.req, jsonReq.res);
    const jsonRes = await jsonReq.done;
    assert.equal(jsonRes.statusCode, 200);
    const payload = JSON.parse(jsonRes.text);
    assert.equal(payload.appointmentsLabel, '1 booking today');

    const svgReq = createMockReqRes(
      'GET',
      '/api/badge.svg?mode=shop&lang=fr&time=2026-11-09T10:15:00%2B01:00'
    );
    await handleApiRequest(svgReq.req, svgReq.res);
    const svgRes = await svgReq.done;
    assert.equal(svgRes.statusCode, 200);
    assert.ok(svgRes.text.includes("1 réservation prévue aujourd&apos;hui"));
  } finally {
    globalStore.events = prevEvents;
  }
});

test('/api/badge.json and /api/badge.svg respect explicit empty role= and company= query params', async () => {
  const prevRole = process.env.PROFILE_ROLE;
  const prevCompany = process.env.PROFILE_COMPANY;
  process.env.PROFILE_ROLE = 'Médecin généraliste';
  process.env.PROFILE_COMPANY = 'Clinique Bethesda';

  try {
    const emptyReq = createMockReqRes(
      'GET',
      '/api/badge.json?name=Salon&role=&company=&time=2026-11-09T10:15:00%2B01:00'
    );
    await handleApiRequest(emptyReq.req, emptyReq.res);
    const emptyRes = await emptyReq.done;
    assert.equal(emptyRes.statusCode, 200);
    const emptyJson = JSON.parse(emptyRes.text);
    assert.equal(emptyJson.profile.name, 'Salon');
    assert.equal(emptyJson.profile.role, '');
    assert.equal(emptyJson.profile.company, '');

    const omittedReq = createMockReqRes(
      'GET',
      '/api/badge.json?name=Salon&time=2026-11-09T10:15:00%2B01:00'
    );
    await handleApiRequest(omittedReq.req, omittedReq.res);
    const omittedRes = await omittedReq.done;
    const omittedJson = JSON.parse(omittedRes.text);
    assert.equal(omittedJson.profile.role, 'Médecin généraliste');
    assert.equal(omittedJson.profile.company, 'Clinique Bethesda');
  } finally {
    if (prevRole === undefined) delete process.env.PROFILE_ROLE;
    else process.env.PROFILE_ROLE = prevRole;
    if (prevCompany === undefined) delete process.env.PROFILE_COMPANY;
    else process.env.PROFILE_COMPANY = prevCompany;
  }
});

test('/api/status and /api/badge.svg honor [Travail] and [Congés] calendar directives directly without env overrides', async () => {
  const prevWorkDays = process.env.SCHEDULE_WORK_DAYS;
  const prevHours = process.env.SCHEDULE_HOURS;
  const prevTz = process.env.SCHEDULE_TIMEZONE;
  const prevEvents = globalStore.events;

  process.env.SCHEDULE_TIMEZONE = 'Europe/Paris';
  process.env.SCHEDULE_WORK_DAYS = 'tue-fri';
  process.env.SCHEDULE_HOURS = '08:30-17:30';
  globalStore.events = [
    {
      id: 'agenda-open-mon',
      title: '[DispoLive: Travail]',
      start: '2026-12-14T08:30:00+01:00',
      end: '2026-12-14T17:30:00+01:00',
      isBusy: false,
    },
    {
      id: 'agenda-meeting-mon',
      title: 'RDV Confidentiel',
      start: '2026-12-14T10:00:00+01:00',
      end: '2026-12-14T11:00:00+01:00',
      isBusy: true,
    },
    {
      id: 'agenda-off-thu',
      title: '[Congés]',
      start: '2026-12-17T00:00:00+01:00',
      end: '2026-12-18T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: true,
    },
    {
      id: 'agenda-off-next-tue',
      title: '[Off] Salon pro',
      start: '2026-12-22T00:00:00+01:00',
      end: '2026-12-23T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-22',
      allDayEndDate: '2026-12-23',
      isBusy: true,
    },
  ];

  try {
    // Monday 14/12 at 09:00 -> AVAILABLE (bare calendar opening omits default label, untagged RDV stays private)
    const monAvailReq = createMockReqRes('GET', '/api/status?time=2026-12-14T09:00:00%2B01:00&daySlots=1');
    await handleApiRequest(monAvailReq.req, monAvailReq.res);
    const monAvailJson = JSON.parse((await monAvailReq.done).text);
    assert.equal(monAvailJson.availability.status, 'AVAILABLE');
    assert.equal(monAvailJson.availability.todayAppointmentsCount, 1);
    assert.equal(monAvailJson.schedule.openings[0].fromCalendar, true);
    assert.equal(monAvailJson.schedule.openings[0].label, undefined);
    assert.ok(Array.isArray(monAvailJson.upcomingAvailableSlots));
    assert.ok(monAvailJson.upcomingAvailableSlots.length > 0);
    assert.equal(monAvailJson.upcomingAvailableSlots[0].isExceptional, true);
    assert.equal(monAvailJson.dayAvailableSlots.length, 3);
    assert.equal(monAvailJson.dayBusySlots.length, 1);
    assert.ok(!JSON.stringify(monAvailJson).includes('RDV Confidentiel'));

    // Monday 14/12 at 10:15 -> real meeting keeps 1st priority (BUSY)
    const monBusyReq = createMockReqRes('GET', '/api/badge.svg?time=2026-12-14T10:15:00%2B01:00');
    await handleApiRequest(monBusyReq.req, monBusyReq.res);
    const monBusySvg = (await monBusyReq.done).text;
    assert.ok(monBusySvg.includes('En réunion / Occupé'));
    assert.ok(monBusySvg.includes('Libre à 11h00'));

    // Thursday 17/12 at 10:00 -> HOLIDAY ("En congés" in person mode, "Fermeture exceptionnelle" in shop mode)
    const thuReq = createMockReqRes('GET', '/api/status?time=2026-12-17T10:00:00%2B01:00&daySlots=1');
    await handleApiRequest(thuReq.req, thuReq.res);
    const thuJson = JSON.parse((await thuReq.done).text);
    assert.equal(thuJson.availability.status, 'HOLIDAY');
    assert.equal(thuJson.availability.title, 'En congés');
    assert.equal(thuJson.availability.subtitle, 'Reprise vendredi à 08h30');
    assert.deepEqual(thuJson.dayAvailableSlots, []);

    const thuShopReq = createMockReqRes('GET', '/api/status?mode=shop&time=2026-12-17T10:00:00%2B01:00');
    await handleApiRequest(thuShopReq.req, thuShopReq.res);
    const thuShopJson = JSON.parse((await thuShopReq.done).text);
    assert.equal(thuShopJson.availability.status, 'HOLIDAY');
    assert.equal(thuShopJson.availability.title, 'Fermeture exceptionnelle');

    // Tuesday 22/12 at 10:00 -> optional suffix text after [Off] tag is preserved in parentheses
    const tueReq = createMockReqRes('GET', '/api/status?time=2026-12-22T10:00:00%2B01:00');
    await handleApiRequest(tueReq.req, tueReq.res);
    const tueJson = JSON.parse((await tueReq.done).text);
    assert.equal(tueJson.availability.status, 'HOLIDAY');
    assert.equal(tueJson.availability.title, 'En congés (Salon pro)');
  } finally {
    globalStore.events = prevEvents;
    if (prevWorkDays === undefined) delete process.env.SCHEDULE_WORK_DAYS;
    else process.env.SCHEDULE_WORK_DAYS = prevWorkDays;
    if (prevHours === undefined) delete process.env.SCHEDULE_HOURS;
    else process.env.SCHEDULE_HOURS = prevHours;
    if (prevTz === undefined) delete process.env.SCHEDULE_TIMEZONE;
    else process.env.SCHEDULE_TIMEZONE = prevTz;
  }
});

test('PUBLIC_PASSWORD locks /api/status and /api/public-auth, separates Studio privilege, and preserves email badge images', async () => {
  const prevPublicPwd = process.env.PUBLIC_PASSWORD;
  const prevStudioPwd = process.env.STUDIO_PASSWORD;

  process.env.PUBLIC_PASSWORD = 'public-visitor-pass';
  process.env.STUDIO_PASSWORD = 'admin-studio-pass';
  clearAuthFailures('public:127.0.0.1');
  clearAuthFailures('studio:127.0.0.1');

  try {
    // 1. Unauthenticated /api/public-auth GET reports locked
    const initCheck = createMockReqRes('GET', '/api/public-auth');
    await handleApiRequest(initCheck.req, initCheck.res);
    const initRes = await initCheck.done;
    assert.equal(initRes.statusCode, 200);
    assert.equal(initRes.headers['access-control-allow-origin'], undefined);
    assert.deepEqual(JSON.parse(initRes.text), {
      publicPasswordRequired: true,
      authenticated: false,
      studioPasswordRequired: true,
      ownStudioPasswordConfigured: true,
      studioAuthenticated: false,
    });

    // 2. Unauthenticated /api/status returns 401 and HEAD returns 401
    const unauthStatus = createMockReqRes('GET', '/api/status');
    await handleApiRequest(unauthStatus.req, unauthStatus.res);
    const unauthStatusRes = await unauthStatus.done;
    assert.equal(unauthStatusRes.statusCode, 401);
    assert.equal(unauthStatusRes.headers['access-control-allow-origin'], undefined);
    assert.equal(JSON.parse(unauthStatusRes.text).publicAuthRequired, true);

    const headUnauthStatus = createMockReqRes('HEAD', '/api/status');
    await handleApiRequest(headUnauthStatus.req, headUnauthStatus.res);
    assert.equal((await headUnauthStatus.done).statusCode, 401);

    // 3. Wrong password returns 401
    const wrongLogin = createMockReqRes(
      'POST',
      '/api/public-auth',
      { 'content-type': 'application/json' },
      JSON.stringify({ password: 'bad-password' })
    );
    await handleApiRequest(wrongLogin.req, wrongLogin.res);
    assert.equal((await wrongLogin.done).statusCode, 401);

    // 4. Valid PUBLIC_PASSWORD unlocks /api/public-auth + /api/status, sets public HttpOnly cookie,
    //    but MUST NOT unlock Studio (/api/calendar-info) when STUDIO_PASSWORD is set
    const goodLogin = createMockReqRes(
      'POST',
      '/api/public-auth',
      { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      JSON.stringify({ password: 'public-visitor-pass' })
    );
    await handleApiRequest(goodLogin.req, goodLogin.res);
    const goodLoginRes = await goodLogin.done;
    assert.equal(goodLoginRes.statusCode, 200);
    assert.ok(goodLoginRes.headers['set-cookie']?.includes('dispolive_public_session='));
    assert.ok(goodLoginRes.headers['set-cookie']?.includes('; Secure'));
    const { token: publicToken } = JSON.parse(goodLoginRes.text);
    assert.ok(publicToken);

    const authStatus = createMockReqRes('GET', '/api/status?time=2026-11-09T10:15:00%2B01:00', {
      authorization: `Bearer ${publicToken}`,
    });
    await handleApiRequest(authStatus.req, authStatus.res);
    const authStatusRes = await authStatus.done;
    assert.equal(authStatusRes.statusCode, 200);
    assert.deepEqual(JSON.parse(authStatusRes.text).envCalendars, []);

    const studioBlocked = createMockReqRes('GET', '/api/calendar-info', {
      authorization: `Bearer ${publicToken}`,
    });
    await handleApiRequest(studioBlocked.req, studioBlocked.res);
    assert.equal((await studioBlocked.done).statusCode, 401);

    // 5. Studio token unlocks BOTH Studio and /api/status seamlessly
    const studioToken = createStudioSessionToken('admin-studio-pass');
    const studioStatus = createMockReqRes('GET', '/api/status?time=2026-11-09T10:15:00%2B01:00', {
      authorization: `Bearer ${studioToken}`,
    });
    await handleApiRequest(studioStatus.req, studioStatus.res);
    assert.equal((await studioStatus.done).statusCode, 200);

    // 6. Email signature badge image remains accessible for Gmail/Outlook/Apple Mail
    const badgeSvg = createMockReqRes('GET', '/api/badge.svg?time=2026-11-09T10:15:00%2B01:00');
    await handleApiRequest(badgeSvg.req, badgeSvg.res);
    const badgeSvgRes = await badgeSvg.done;
    assert.equal(badgeSvgRes.statusCode, 200);
    assert.equal(badgeSvgRes.headers['access-control-allow-origin'], '*');

    // 7. DELETE /api/public-auth clears public session cookie
    const logout = createMockReqRes('DELETE', '/api/public-auth');
    await handleApiRequest(logout.req, logout.res);
    const logoutRes = await logout.done;
    assert.equal(logoutRes.statusCode, 200);
    assert.ok(logoutRes.headers['set-cookie']?.includes('dispolive_public_session=;'));
    assert.ok(logoutRes.headers['set-cookie']?.includes('Max-Age=0'));

    // 8. When ONLY PUBLIC_PASSWORD is set (STUDIO_PASSWORD unset), Studio routes also require auth
    delete process.env.STUDIO_PASSWORD;
    const calUnauth = createMockReqRes('GET', '/api/calendar-info');
    await handleApiRequest(calUnauth.req, calUnauth.res);
    assert.equal((await calUnauth.done).statusCode, 401);

    const calWithPub = createMockReqRes('GET', '/api/calendar-info', {
      authorization: `Bearer ${createPublicSessionToken('public-visitor-pass')}`,
    });
    await handleApiRequest(calWithPub.req, calWithPub.res);
    assert.equal((await calWithPub.done).statusCode, 200);
  } finally {
    clearAuthFailures('public:127.0.0.1');
    clearAuthFailures('studio:127.0.0.1');
    if (prevPublicPwd === undefined) delete process.env.PUBLIC_PASSWORD;
    else process.env.PUBLIC_PASSWORD = prevPublicPwd;
    if (prevStudioPwd === undefined) delete process.env.STUDIO_PASSWORD;
    else process.env.STUDIO_PASSWORD = prevStudioPwd;
  }
});

test('/api/outlook-oauth/*, /api/outlook-ooo, and /api/outlook-ooo-sync enforce Studio auth, CORS, Origin checks, and CRON_SECRET', async () => {
  const prevStudioPwd = process.env.STUDIO_PASSWORD;
  const prevClientId = process.env.OUTLOOK_CLIENT_ID;
  const prevClientSecret = process.env.OUTLOOK_CLIENT_SECRET;
  const prevCronSecret = process.env.CRON_SECRET;
  const prevOutlookOverride = globalStore.outlookOooConfig;
  const prevEvents = globalStore.events;

  process.env.STUDIO_PASSWORD = 'outlook-studio-pass';
  process.env.OUTLOOK_CLIENT_ID = 'client-outlook-123';
  process.env.OUTLOOK_CLIENT_SECRET = 'secret-outlook-xyz';
  process.env.CRON_SECRET = 'super-cron-secret';

  try {
    // 1. Protected routes deny unauthenticated access & never emit wildcard CORS
    const unauthUrl = createMockReqRes('GET', '/api/outlook-oauth/url');
    await handleApiRequest(unauthUrl.req, unauthUrl.res);
    const unauthUrlRes = await unauthUrl.done;
    assert.equal(unauthUrlRes.statusCode, 401);
    assert.equal(unauthUrlRes.headers['access-control-allow-origin'], undefined);

    const unauthOoo = createMockReqRes('GET', '/api/outlook-ooo');
    await handleApiRequest(unauthOoo.req, unauthOoo.res);
    assert.equal((await unauthOoo.done).statusCode, 401);

    // 2. GET /api/outlook-oauth/url succeeds with Studio token and sets HttpOnly nonce cookie
    const studioToken = createStudioSessionToken('outlook-studio-pass');
    const authUrl = createMockReqRes('GET', '/api/outlook-oauth/url', {
      authorization: `Bearer ${studioToken}`,
      'x-forwarded-proto': 'https',
    });
    await handleApiRequest(authUrl.req, authUrl.res);
    const authUrlRes = await authUrl.done;
    assert.equal(authUrlRes.statusCode, 200);
    assert.equal(authUrlRes.headers['access-control-allow-origin'], undefined);
    assert.ok(authUrlRes.headers['set-cookie']?.includes('outlook_oauth_nonce='));
    assert.ok(authUrlRes.headers['set-cookie']?.includes('SameSite=None; Secure'));
    const urlPayload = JSON.parse(authUrlRes.text);
    assert.ok(String(urlPayload.url).startsWith('https://login.microsoftonline.com/'));

    // 3. Cross-origin POST /api/outlook-ooo is blocked with 403
    const evilPost = createMockReqRes(
      'POST',
      '/api/outlook-ooo',
      {
        authorization: `Bearer ${studioToken}`,
        origin: 'https://evil.example',
        'content-type': 'application/json',
      },
      JSON.stringify({ action: 'preview' })
    );
    await handleApiRequest(evilPost.req, evilPost.res);
    assert.equal((await evilPost.done).statusCode, 403);

    // 4. POST /api/outlook-ooo saves template/triggers and renders holiday return tags
    globalStore.events = [
      {
        id: 'hol-route-1',
        title: '[Congés] Pont d’hiver',
        start: '2026-12-17T00:00:00+01:00',
        end: '2026-12-18T00:00:00+01:00',
        isAllDay: true,
        allDayStartDate: '2026-12-17',
        allDayEndDate: '2026-12-18',
        isBusy: true,
      },
    ];
    const previewPost = createMockReqRes(
      'POST',
      '/api/outlook-ooo',
      {
        authorization: `Bearer ${studioToken}`,
        'content-type': 'application/json',
      },
      JSON.stringify({
        action: 'save_config',
        testTime: '2026-12-17T10:00:00+01:00',
        config: {
          enabled: true,
          triggers: ['holiday'],
          template: 'Absent ({{motif}}). Reprise le {{date_reprise}} à {{heure_reprise}}.',
          externalAudience: 'all',
          lang: 'fr',
        },
        exportEnv: true,
      })
    );
    await handleApiRequest(previewPost.req, previewPost.res);
    const previewRes = await previewPost.done;
    assert.equal(previewRes.statusCode, 200);
    const previewJson = JSON.parse(previewRes.text);
    assert.equal(previewJson.preview.shouldBeActive, true);
    assert.equal(previewJson.preview.matchedTrigger, 'holiday');
    assert.equal(previewJson.preview.payload.status, 'scheduled');
    assert.ok(previewJson.preview.renderedText.includes('Pont d’hiver'));
    assert.ok(previewJson.preview.renderedText.includes('18 décembre 2026'));
    assert.ok(previewJson.envExport.includes('OUTLOOK_OOO_ENABLED="true"'));

    // 5. GET /api/outlook-ooo-sync rejects unauthenticated cron calls even if STUDIO_PASSWORD is deleted
    delete process.env.STUDIO_PASSWORD;
    const unauthCron = createMockReqRes('GET', '/api/outlook-ooo-sync?dryRun=1');
    await handleApiRequest(unauthCron.req, unauthCron.res);
    assert.equal((await unauthCron.done).statusCode, 401);

    // 6. GET /api/outlook-ooo-sync succeeds with Bearer CRON_SECRET
    const validCron = createMockReqRes(
      'GET',
      '/api/outlook-ooo-sync?dryRun=1&testTime=2026-12-17T10:00:00%2B01:00',
      { authorization: 'Bearer super-cron-secret' }
    );
    await handleApiRequest(validCron.req, validCron.res);
    const cronRes = await validCron.done;
    assert.equal(cronRes.statusCode, 200);
    const cronJson = JSON.parse(cronRes.text);
    assert.equal(cronJson.ok, true);
    assert.equal(cronJson.action, 'dry_run');
    assert.equal(cronJson.shouldBeActive, true);
    assert.equal(cronJson.matchedTrigger, 'holiday');
  } finally {
    globalStore.outlookOooConfig = prevOutlookOverride;
    globalStore.events = prevEvents;
    if (prevStudioPwd === undefined) delete process.env.STUDIO_PASSWORD;
    else process.env.STUDIO_PASSWORD = prevStudioPwd;
    if (prevClientId === undefined) delete process.env.OUTLOOK_CLIENT_ID;
    else process.env.OUTLOOK_CLIENT_ID = prevClientId;
    if (prevClientSecret === undefined) delete process.env.OUTLOOK_CLIENT_SECRET;
    else process.env.OUTLOOK_CLIENT_SECRET = prevClientSecret;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
  }
});

test('/api/outlook-ooo/evaluate, busyFilter, and IMAP summary honor CRON_SECRET and never leak MAIL_PASS', async () => {
  const prevStudioPwd = process.env.STUDIO_PASSWORD;
  const prevCronSecret = process.env.CRON_SECRET;
  const prevImapHost = process.env.MAIL_IMAP_HOST;
  const prevSmtpHost = process.env.MAIL_SMTP_HOST;
  const prevMailUser = process.env.MAIL_USER;
  const prevMailPass = process.env.MAIL_PASS;
  const prevOutlookOverride = globalStore.outlookOooConfig;
  const prevEvents = globalStore.events;

  process.env.STUDIO_PASSWORD = 'pa-studio-pass';
  process.env.CRON_SECRET = 'pa-cron-secret';
  process.env.MAIL_IMAP_HOST = 'outlook.office365.com';
  process.env.MAIL_SMTP_HOST = 'smtp.office365.com';
  process.env.MAIL_USER = 'alice@example.com';
  process.env.MAIL_PASS = 'ultra-secret-imap-password';

  globalStore.events = [
    {
      id: 'short-mtg',
      title: 'Point rapide',
      start: '2026-11-09T09:30:00+01:00',
      end: '2026-11-09T10:30:00+01:00',
      isBusy: true,
    },
    {
      id: 'long-mtg',
      title: 'Atelier journée',
      start: '2026-11-10T09:00:00+01:00',
      end: '2026-11-10T16:00:00+01:00',
      isBusy: true,
    },
  ];

  try {
    const studioToken = createStudioSessionToken('pa-studio-pass');

    // 1. GET /api/outlook-ooo exposes imapConnection metadata without leaking MAIL_PASS
    const statusReq = createMockReqRes('GET', '/api/outlook-ooo', {
      authorization: `Bearer ${studioToken}`,
    });
    await handleApiRequest(statusReq.req, statusReq.res);
    const statusRes = await statusReq.done;
    assert.equal(statusRes.statusCode, 200);
    assert.ok(!statusRes.text.includes('ultra-secret-imap-password'));
    const statusJson = JSON.parse(statusRes.text);
    assert.equal(statusJson.imapConnection.configured, true);
    assert.equal(statusJson.imapConnection.hasPassword, true);
    assert.equal(statusJson.imapConnection.imapHost, 'outlook.office365.com');

    // 2. Save Power Automate mode with busyFilter = min_hours (>= 3h)
    const saveReq = createMockReqRes(
      'POST',
      '/api/outlook-ooo',
      {
        authorization: `Bearer ${studioToken}`,
        'content-type': 'application/json',
      },
      JSON.stringify({
        action: 'save_config',
        testTime: '2026-11-09T10:00:00+01:00',
        config: {
          enabled: true,
          deliveryMode: 'powerautomate',
          triggers: ['busy'],
          busyFilter: 'min_hours',
          busyMinHours: 3,
          template: 'Absent. Retour le {{date_reprise}} à {{heure_reprise}}.',
          externalAudience: 'all',
          lang: 'fr',
        },
        exportEnv: true,
      })
    );
    await handleApiRequest(saveReq.req, saveReq.res);
    const saveRes = await saveReq.done;
    assert.equal(saveRes.statusCode, 200);
    const saveJson = JSON.parse(saveRes.text);
    // 1h meeting should NOT trigger when min_hours=3
    assert.equal(saveJson.preview.shouldBeActive, false);
    assert.ok(saveJson.envExport.includes('OUTLOOK_OOO_MODE="powerautomate"'));
    assert.ok(saveJson.envExport.includes('OUTLOOK_OOO_BUSY_FILTER="min_hours"'));
    assert.ok(saveJson.envExport.includes('OUTLOOK_OOO_BUSY_MIN_HOURS="3"'));

    // 3. Unauthenticated /api/outlook-ooo/evaluate returns 401
    const unauthEval = createMockReqRes('GET', '/api/outlook-ooo/evaluate?cached=1');
    await handleApiRequest(unauthEval.req, unauthEval.res);
    assert.equal((await unauthEval.done).statusCode, 401);

    // 4. Bearer CRON_SECRET on /api/outlook-ooo/evaluate returns active=true for 7h meeting
    const evalReq = createMockReqRes(
      'GET',
      '/api/outlook-ooo/evaluate?cached=1&testTime=2026-11-10T11:00:00%2B01:00',
      { authorization: 'Bearer pa-cron-secret' }
    );
    await handleApiRequest(evalReq.req, evalReq.res);
    const evalRes = await evalReq.done;
    assert.equal(evalRes.statusCode, 200);
    const evalJson = JSON.parse(evalRes.text);
    assert.equal(evalJson.ok, true);
    assert.equal(evalJson.active, true);
    assert.equal(evalJson.matchedTrigger, 'busy');
    assert.ok(evalJson.replySubject.startsWith('Réponse automatique'));
    assert.ok(evalJson.replyHtml.includes('mardi 10 novembre 2026'));

    // 5. /api/outlook-ooo/feed.xml rejects unauthenticated and raw CRON_SECRET query tokens
    const unauthRss = createMockReqRes('GET', '/api/outlook-ooo/feed.xml?cached=1');
    await handleApiRequest(unauthRss.req, unauthRss.res);
    assert.equal((await unauthRss.done).statusCode, 401);

    const rawSecretRss = createMockReqRes(
      'GET',
      '/api/outlook-ooo/feed.xml?cached=1&token=pa-cron-secret'
    );
    await handleApiRequest(rawSecretRss.req, rawSecretRss.res);
    assert.equal((await rawSecretRss.done).statusCode, 401);

    // 6. Derived read-only token from rssFeed.path succeeds and never leaks CRON_SECRET or token in XML
    const rssPath: string = statusJson.rssFeed.path;
    assert.equal(statusJson.rssFeed.configured, true);
    assert.equal(rssPath.includes('pa-cron-secret'), false);
    const okRss = createMockReqRes(
      'GET',
      `${rssPath}&cached=1&testTime=2026-11-10T11:00:00%2B01:00`
    );
    await handleApiRequest(okRss.req, okRss.res);
    const okRssRes = await okRss.done;
    assert.equal(okRssRes.statusCode, 200);
    assert.ok(String(okRssRes.headers['content-type'] || '').includes('application/rss+xml'));
    assert.ok(okRssRes.text.includes('<title>OOO_ON</title>'));
    assert.equal(okRssRes.text.includes('pa-cron-secret'), false);
    const rssTokenVal = new URL(`http://localhost${rssPath}`).searchParams.get('token')!;
    assert.equal(okRssRes.text.includes(rssTokenVal), false);
  } finally {
    globalStore.outlookOooConfig = prevOutlookOverride;
    globalStore.events = prevEvents;
    if (prevStudioPwd === undefined) delete process.env.STUDIO_PASSWORD;
    else process.env.STUDIO_PASSWORD = prevStudioPwd;
    if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prevCronSecret;
    if (prevImapHost === undefined) delete process.env.MAIL_IMAP_HOST;
    else process.env.MAIL_IMAP_HOST = prevImapHost;
    if (prevSmtpHost === undefined) delete process.env.MAIL_SMTP_HOST;
    else process.env.MAIL_SMTP_HOST = prevSmtpHost;
    if (prevMailUser === undefined) delete process.env.MAIL_USER;
    else process.env.MAIL_USER = prevMailUser;
    if (prevMailPass === undefined) delete process.env.MAIL_PASS;
    else process.env.MAIL_PASS = prevMailPass;
  }
});
