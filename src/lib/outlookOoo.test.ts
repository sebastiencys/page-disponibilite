import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAvailability,
  applyCalendarScheduleDirectives,
  type ScheduleConfig,
  type CalendarEvent,
} from './availability.ts';
import {
  DEFAULT_OUTLOOK_OOO_CONFIG,
  DEFAULT_OUTLOOK_OOO_TEMPLATE_FR,
  resolveOutlookOooConfigFromEnv,
  buildGraphAutomaticRepliesPayload,
  isGraphAutomaticRepliesEquivalent,
  renderOutlookOooTemplate,
  formatReplyMessageHtml,
  formatOutlookConfigToEnvLines,
  buildOutlookTemplateVariables,
  splitPersonFullName,
  isHtmlOutlookTemplate,
  sanitizeOutlookEmailHtml,
  stripHtmlToPlainText,
  makeHtmlJsonSafe,
  appendHtmlSignatureToTemplate,
  buildPowerAutomateEvaluatePayload,
  escapeXml,
  formatReplyMessageHtmlForJson,
  sanitizeRssLinkUrl,
  buildOutlookOooRssXml,
  normalizeEnvOutlookTemplate,
  encodeTemplateBase64Utf8,
  decodeTemplateBase64Utf8,
} from './outlookOoo.ts';

const BASE_SCHEDULE: ScheduleConfig = {
  timezone: 'Europe/Paris',
  days: {
    0: { enabled: false, start: '08:30', end: '17:30' },
    1: { enabled: false, start: '08:30', end: '17:30' },
    2: { enabled: true, start: '08:30', end: '17:30' },
    3: { enabled: true, start: '08:30', end: '17:30' },
    4: { enabled: true, start: '08:30', end: '17:30' },
    5: { enabled: true, start: '08:30', end: '17:30' },
    6: { enabled: false, start: '08:30', end: '17:30' },
  },
  lunchBreak: { enabled: true, start: '12:30', end: '13:30', label: 'Pause déjeuner' },
  bufferMinutes: 0,
};

test('resolveOutlookOooConfigFromEnv merges OUTLOOK_OOO_JSON, granular env vars, and overrides', () => {
  const cfg = resolveOutlookOooConfigFromEnv({
    OUTLOOK_OOO_JSON: JSON.stringify({
      enabled: true,
      triggers: ['holiday', 'off_hours'],
      externalAudience: 'contactsOnly',
    }),
    OUTLOOK_OOO_TEMPLATE: 'Absent jusqu au {{date_reprise}} à {{heure_reprise}}\\nMerci',
    OUTLOOK_OOO_TRIGGERS: 'holiday, lunch',
  });

  assert.equal(cfg.enabled, true);
  assert.deepEqual(cfg.triggers, ['holiday', 'lunch']);
  assert.equal(cfg.externalAudience, 'contactsOnly');
  assert.equal(cfg.template, 'Absent jusqu au {{date_reprise}} à {{heure_reprise}}\nMerci');
});

test('buildGraphAutomaticRepliesPayload activates scheduled reply with exact return date on [Congés]', () => {
  const events: CalendarEvent[] = [
    {
      id: 'off-1',
      title: '[Congés] Vacances d’hiver',
      start: '2026-12-17T00:00:00+01:00',
      end: '2026-12-18T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: true,
    },
  ];
  const now = new Date('2026-12-17T10:00:00+01:00');
  const { schedule, events: remaining } = applyCalendarScheduleDirectives(
    BASE_SCHEDULE,
    events,
    'Europe/Paris'
  );
  const avail = calculateAvailability(now, schedule, remaining, undefined, 'Europe/Paris', 'fr');

  const result = buildGraphAutomaticRepliesPayload({
    now,
    availability: avail,
    schedule,
    events: remaining,
    profile: { name: 'Dr. Martin', role: 'Médecin', company: 'Clinique' },
    config: {
      ...DEFAULT_OUTLOOK_OOO_CONFIG,
      enabled: true,
      triggers: ['holiday'],
      template:
        'Bonjour, je suis {{statut}} ({{motif}}). Retour le {{date_reprise}} à {{heure_reprise}} ({{date_reprise_courte}}). — {{nom}}',
    },
    timeZone: 'Europe/Paris',
  });

  assert.equal(result.shouldBeActive, true);
  assert.equal(result.matchedTrigger, 'holiday');
  assert.equal(result.payload.status, 'scheduled');
  assert.equal(result.payload.scheduledEndDateTime?.timeZone, 'UTC');
  // Friday 2026-12-18 at 08:30 CET = 07:30 UTC
  assert.equal(result.payload.scheduledEndDateTime?.dateTime, '2026-12-18T07:30:00');
  assert.ok(result.renderedText.includes('En congés (Vacances d’hiver)'));
  assert.ok(result.renderedText.includes('vendredi 18 décembre 2026 à 08h30'));
  assert.ok(result.renderedText.includes('18/12/2026'));
  assert.ok(result.renderedText.includes('Dr. Martin'));
  assert.ok(result.payload.externalReplyMessage?.includes('<html>'));
});

test('buildGraphAutomaticRepliesPayload disables Outlook reply when user is AVAILABLE or trigger not selected', () => {
  const nowAvailable = new Date('2026-12-16T10:00:00+01:00'); // Wednesday open
  const avail = calculateAvailability(nowAvailable, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr');

  const resAvail = buildGraphAutomaticRepliesPayload({
    now: nowAvailable,
    availability: avail,
    schedule: BASE_SCHEDULE,
    events: [],
    profile: { name: 'Dr. Martin' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday', 'off_hours'] },
  });
  assert.equal(resAvail.shouldBeActive, false);
  assert.equal(resAvail.payload.status, 'disabled');

  // Lunch break does not trigger when triggers=['holiday']
  const nowLunch = new Date('2026-12-16T12:45:00+01:00');
  const availLunch = calculateAvailability(nowLunch, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr');
  const resLunch = buildGraphAutomaticRepliesPayload({
    now: nowLunch,
    availability: availLunch,
    schedule: BASE_SCHEDULE,
    events: [],
    profile: { name: 'Dr. Martin' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday'] },
  });
  assert.equal(resLunch.shouldBeActive, false);
  assert.equal(resLunch.payload.status, 'disabled');
});

test('formatReplyMessageHtml escapes untrusted HTML characters safely', () => {
  const rendered = renderOutlookOooTemplate(DEFAULT_OUTLOOK_OOO_TEMPLATE_FR, {
    reprise: 'mardi 22 décembre 2026 à 08h30',
    date_reprise: 'mardi 22 décembre 2026',
    date_reprise_courte: '22/12/2026',
    jour_reprise: 'mardi',
    heure_reprise: '08h30',
    date_du_jour: 'jeudi 17 décembre 2026',
    heure_actuelle: '10h00',
    statut: 'En congés <script>alert(1)</script>',
    sous_titre: '',
    motif: '',
    nom: 'Alice & Bob',
    prenom: 'Alice',
    nom_famille: '& Bob',
    email: 'alice@example.com',
    poste: '',
    entreprise: '',
    lien_agenda: '',
  });
  const html = formatReplyMessageHtml(rendered);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('Alice &amp; Bob'));
});

test('isGraphAutomaticRepliesEquivalent prevents redundant PATCH calls when schedule and message already match', () => {
  const nowMs = new Date('2026-12-17T09:00:00Z').getTime();
  const desired = {
    status: 'scheduled' as const,
    externalAudience: 'all' as const,
    scheduledStartDateTime: { dateTime: '2026-12-17T09:00:00', timeZone: 'UTC' },
    scheduledEndDateTime: { dateTime: '2026-12-21T07:30:00', timeZone: 'UTC' },
    internalReplyMessage: formatReplyMessageHtml('Bonjour,\n\nRetour le lundi 21 décembre 2026.'),
    externalReplyMessage: formatReplyMessageHtml('Bonjour,\n\nRetour le lundi 21 décembre 2026.'),
  };

  const currentFromGraph = {
    status: 'scheduled' as const,
    externalAudience: 'all' as const,
    scheduledStartDateTime: { dateTime: '2026-12-17T08:00:00.0000000', timeZone: 'UTC' },
    scheduledEndDateTime: { dateTime: '2026-12-21T07:30:00.0000000', timeZone: 'UTC' },
    internalReplyMessage: '<html><body><p>Bonjour,<br>Retour le lundi 21 décembre 2026.</p></body></html>',
    externalReplyMessage: '<html><body><p>Bonjour,<br>Retour le lundi 21 décembre 2026.</p></body></html>',
  };

  assert.equal(isGraphAutomaticRepliesEquivalent(currentFromGraph, desired, nowMs), true);

  // Changed return date should return false (needs PATCH)
  assert.equal(
    isGraphAutomaticRepliesEquivalent(
      {
        ...currentFromGraph,
        scheduledEndDateTime: { dateTime: '2026-12-22T07:30:00.0000000', timeZone: 'UTC' },
      },
      desired,
      nowMs
    ),
    false
  );

  // Changed text should return false
  assert.equal(
    isGraphAutomaticRepliesEquivalent(
      {
        ...currentFromGraph,
        externalReplyMessage: '<html><body>Autre message</body></html>',
      },
      desired,
      nowMs
    ),
    false
  );
});

test('formatOutlookConfigToEnvLines escapes newlines and quotes cleanly', () => {
  const out = formatOutlookConfigToEnvLines(
    {
      ...DEFAULT_OUTLOOK_OOO_CONFIG,
      enabled: true,
      triggers: ['holiday', 'off_hours'],
      externalAudience: 'contactsOnly',
      template: 'Ligne 1\nLigne "2"',
    },
    'rt_secret_val'
  );
  assert.ok(out.includes('OUTLOOK_OOO_ENABLED="true"'));
  assert.ok(out.includes('OUTLOOK_OOO_TRIGGERS="holiday,off_hours"'));
  assert.ok(out.includes('OUTLOOK_OOO_TEMPLATE="Ligne 1\\nLigne \\"2\\""'));
  assert.ok(out.includes('OUTLOOK_REFRESH_TOKEN="rt_secret_val"'));
});


test('busyFilter supports all_day and min_hours thresholds without triggering on short meetings', () => {
  const shortMeeting: CalendarEvent = {
    id: 'meet-1h',
    title: 'Point rapide',
    start: '2026-12-16T09:30:00+01:00',
    end: '2026-12-16T10:30:00+01:00',
    isAllDay: false,
    isBusy: true,
  };
  const longMeeting: CalendarEvent = {
    id: 'meet-5h',
    title: 'Séminaire',
    start: '2026-12-16T09:00:00+01:00',
    end: '2026-12-16T14:00:00+01:00',
    isAllDay: false,
    isBusy: true,
  };
  const allDayMeeting: CalendarEvent = {
    id: 'meet-allday',
    title: 'Déplacement client',
    start: '2026-12-16T00:00:00+01:00',
    end: '2026-12-17T00:00:00+01:00',
    isAllDay: true,
    allDayStartDate: '2026-12-16',
    allDayEndDate: '2026-12-17',
    isBusy: true,
  };

  const now = new Date('2026-12-16T10:00:00+01:00');
  const availShort = calculateAvailability(now, BASE_SCHEDULE, [shortMeeting], undefined, 'Europe/Paris', 'fr');
  const availLong = calculateAvailability(now, BASE_SCHEDULE, [longMeeting], undefined, 'Europe/Paris', 'fr');
  const availAllDay = calculateAvailability(now, BASE_SCHEDULE, [allDayMeeting], undefined, 'Europe/Paris', 'fr');

  // Filter: all_day -> skips 1h and 5h timed meetings, matches all-day meeting
  const cfgAllDay = {
    ...DEFAULT_OUTLOOK_OOO_CONFIG,
    enabled: true,
    triggers: ['busy' as const],
    busyFilter: 'all_day' as const,
  };
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now,
      availability: availShort,
      schedule: BASE_SCHEDULE,
      events: [shortMeeting],
      profile: { name: 'Test' },
      config: cfgAllDay,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    false
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now,
      availability: availLong,
      schedule: BASE_SCHEDULE,
      events: [longMeeting],
      profile: { name: 'Test' },
      config: cfgAllDay,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    false
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now,
      availability: availAllDay,
      schedule: BASE_SCHEDULE,
      events: [allDayMeeting],
      profile: { name: 'Test' },
      config: cfgAllDay,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    true
  );

  // Filter: min_hours >= 4 -> skips 1h meeting, matches 5h meeting
  const cfgMin4h = {
    ...DEFAULT_OUTLOOK_OOO_CONFIG,
    enabled: true,
    triggers: ['busy' as const],
    busyFilter: 'min_hours' as const,
    busyMinHours: 4,
  };
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now,
      availability: availShort,
      schedule: BASE_SCHEDULE,
      events: [shortMeeting],
      profile: { name: 'Test' },
      config: cfgMin4h,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    false
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now,
      availability: availLong,
      schedule: BASE_SCHEDULE,
      events: [longMeeting],
      profile: { name: 'Test' },
      config: cfgMin4h,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    true
  );
});

test('buildPowerAutomateEvaluatePayload returns structured fields and HTML body ready for Power Automate', () => {
  const now = new Date('2026-12-17T10:00:00+01:00');
  const events: CalendarEvent[] = [
    {
      id: 'pa-hol',
      title: '[Congés] Pause annuelle',
      start: '2026-12-17T00:00:00+01:00',
      end: '2026-12-18T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: true,
    },
  ];
  const { schedule, events: rem } = applyCalendarScheduleDirectives(BASE_SCHEDULE, events, 'Europe/Paris');
  const avail = calculateAvailability(now, schedule, rem, undefined, 'Europe/Paris', 'fr');
  const pa = buildPowerAutomateEvaluatePayload({
    now,
    availability: avail,
    schedule,
    events: rem,
    profile: { name: 'Claire' },
    config: {
      ...DEFAULT_OUTLOOK_OOO_CONFIG,
      enabled: true,
      deliveryMode: 'powerautomate',
      triggers: ['holiday'],
    },
    timeZone: 'Europe/Paris',
  });

  assert.equal(pa.ok, true);
  assert.equal(pa.active, true);
  assert.equal(pa.matchedTrigger, 'holiday');
  assert.equal(pa.returnDateText, 'vendredi 18 décembre 2026');
  assert.equal(pa.returnTimeText, '08h30');
  assert.ok(pa.replySubject.includes('Réponse automatique'));
  assert.ok(pa.replyHtml.includes('<html>'));
  assert.equal(pa.graphAutomaticRepliesPayload.status, 'scheduled');
});


test('escapeXml, formatReplyMessageHtmlForJson, and sanitizeRssLinkUrl neutralize dangerous input and keep JSON valid', () => {
  assert.equal(escapeXml('a < b & "c" \'d\'\x00'), 'a &lt; b &amp; &quot;c&quot; &apos;d&apos;');

  const html = formatReplyMessageHtmlForJson('Bonjour "équipe" \\\\ retour\n\nMerci!');
  assert.equal(html.includes('"'), false);
  assert.equal(html.includes('\\'), false);
  assert.equal(html.includes('\n'), false);
  assert.doesNotThrow(() => JSON.parse(`{"msg":"${html}"}`));

  assert.equal(sanitizeRssLinkUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeRssLinkUrl('https://cal.example.com/book?token=secret#top'), 'https://cal.example.com/book');
});

test('buildOutlookOooRssXml emits OOO_ON / OOO_OFF with deterministic guid and no leaked query tokens', () => {
  const onXml = buildOutlookOooRssXml({
    active: true,
    externalAudience: 'all',
    replyText: 'Absent "temporairement"\nRetour lundi.',
    replySubject: 'Réponse automatique : Congés',
    statusTitle: 'Congés',
    evaluatedAt: '2026-12-16T10:00:00Z',
    linkUrl: 'https://cal.example.com/book?token=super-secret',
    lang: 'fr',
  });
  assert.ok(onXml.includes('<title>OOO_ON</title>'));
  assert.ok(onXml.includes('<category>all</category>'));
  assert.equal(onXml.includes('super-secret'), false);
  assert.ok(onXml.includes('dispolive-ooo:on:all:'));

  const offXml = buildOutlookOooRssXml({
    active: false,
    externalAudience: 'contactsOnly',
    replyText: '',
    replySubject: 'Réponse automatique : Disponible',
    statusTitle: 'Disponible',
    evaluatedAt: '2026-12-16T10:00:00Z',
    lang: 'fr',
  });
  assert.ok(offXml.includes('<title>OOO_OFF</title>'));
  assert.ok(offXml.includes('<description>Répondeur inactif (Disponible)</description>'));
  assert.ok(offXml.includes('dispolive-ooo:off:contactsOnly:'));
});


test('splitPersonFullName and new template tags differentiate full name, first name, last name, email, and today date', () => {
  assert.deepEqual(splitPersonFullName('Sébastien CHEN-YEN-SU'), {
    firstName: 'Sébastien',
    lastName: 'CHEN-YEN-SU',
  });
  assert.deepEqual(splitPersonFullName('Jean-Luc Picard'), {
    firstName: 'Jean-Luc',
    lastName: 'Picard',
  });
  assert.deepEqual(splitPersonFullName('Alice'), { firstName: 'Alice', lastName: '' });

  const now = new Date('2026-12-16T10:00:00+01:00');
  const avail = calculateAvailability(now, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr');
  const vars = buildOutlookTemplateVariables(
    now,
    avail,
    BASE_SCHEDULE,
    [],
    { name: 'Claire Martin', email: 'claire@acme.fr', role: 'Lead', company: 'Acme' },
    'Europe/Paris',
    'fr'
  );
  assert.equal(vars.nom, 'Claire Martin');
  assert.equal(vars.prenom, 'Claire');
  assert.equal(vars.nom_famille, 'Martin');
  assert.equal(vars.email, 'claire@acme.fr');
  assert.ok(vars.date_du_jour.includes('16 décembre 2026'));
  assert.equal(vars.heure_actuelle, '10h00');

  const rendered = renderOutlookOooTemplate('{{prenom}} / {{nom_famille}} ({{nom}}) — {{email}}', vars);
  assert.equal(rendered, 'Claire / Martin (Claire Martin) — claire@acme.fr');
});

test('sanitizeOutlookEmailHtml strips scripts/handlers/unsafe URLs and preserves signature layout', () => {
  const dirty =
    '<table cellpadding="0"><tr><td><a href="https://acme.fr" onclick="alert(1)">Site</a>' +
    '<a href="javascript:alert(2)">Bad</a>' +
    '<img src="https://acme.fr/logo.png" onerror="evil()" style="width:120px;background:url(javascript:evil())" />' +
    '<script>alert("xss")</script><iframe src="https://evil.test"></iframe></td></tr></table>';
  const clean = sanitizeOutlookEmailHtml(dirty);
  assert.equal(clean.includes('<script'), false);
  assert.equal(clean.includes('<iframe'), false);
  assert.equal(clean.includes('onclick'), false);
  assert.equal(clean.includes('onerror'), false);
  assert.equal(clean.includes('javascript:'), false);
  assert.ok(clean.includes('<table cellpadding="0">'));
  assert.ok(clean.includes('href="https://acme.fr"'));
  assert.ok(clean.includes('src="https://acme.fr/logo.png"'));
});

test('appendHtmlSignatureToTemplate, buildGraphAutomaticRepliesPayload, and RSS XML handle HTML signatures safely', () => {
  const mixed = appendHtmlSignatureToTemplate(
    'Bonjour,\n\nAbsent ({{nom}}).',
    '<html><body><table><tr><td><strong>{{prenom}}</strong> <a href="https://acme.fr">Acme</a></td></tr></table></body></html>'
  );
  assert.equal(isHtmlOutlookTemplate(mixed), true);
  assert.ok(mixed.includes('<p style="margin:0 0 12px 0;">Bonjour,</p>'));
  assert.ok(mixed.includes('<table>'));
  assert.equal(mixed.includes('<body>'), false);

  const now = new Date('2026-12-16T10:00:00+01:00');
  const holidayEvent: CalendarEvent = {
    id: 'h1',
    title: '[Congés] Vacances <script>alert(1)</script>',
    start: '2026-12-16T00:00:00+01:00',
    end: '2026-12-18T00:00:00+01:00',
    isAllDay: true,
    allDayStartDate: '2026-12-16',
    allDayEndDate: '2026-12-18',
    isBusy: true,
  };
  const { schedule: remSchedule, events: remEvents } = applyCalendarScheduleDirectives(
    BASE_SCHEDULE,
    [holidayEvent],
    'Europe/Paris'
  );
  const avail = calculateAvailability(now, remSchedule, remEvents, undefined, 'Europe/Paris', 'fr');
  const built = buildGraphAutomaticRepliesPayload({
    now,
    availability: avail,
    schedule: remSchedule,
    events: remEvents,
    profile: { name: 'Claire Martin' },
    config: {
      ...DEFAULT_OUTLOOK_OOO_CONFIG,
      enabled: true,
      triggers: ['holiday'],
      template: `${mixed}\n<p>{{statut}}</p>`,
    },
    timeZone: 'Europe/Paris',
  });
  assert.equal(built.isHtml, true);
  assert.ok(built.renderedHtml.includes('<strong>Claire</strong>'));
  assert.equal(built.renderedHtml.includes('<script>alert(1)</script>'), false);
  assert.ok(built.renderedHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(stripHtmlToPlainText(built.renderedHtml).includes('Claire Acme'));

  const jsonSafe = makeHtmlJsonSafe(built.renderedHtml);
  assert.equal(jsonSafe.includes('"'), false);
  assert.doesNotThrow(() => JSON.parse(`{"body":"${jsonSafe}"}`));

  const rssXml = buildOutlookOooRssXml({
    active: true,
    externalAudience: 'all',
    replyText: built.renderedText,
    replyHtml: built.renderedHtml,
    replySubject: 'Réponse automatique',
    statusTitle: 'Congés',
    evaluatedAt: '2026-12-16T10:00:00Z',
    lang: 'fr',
  });
  assert.ok(rssXml.includes('<title>OOO_ON</title>'));
  assert.ok(rssXml.includes('&lt;strong&gt;Claire&lt;/strong&gt;'));
  assert.ok(rssXml.includes('href=&apos;https://acme.fr&apos;'));
});

test('normalizeEnvOutlookTemplate repairs triple-escaped Vercel HTML quotes and decodes b64: payloads', () => {
  const brokenVercelValue =
    '"<p style=\\\\\\"margin:0 0 12px 0;\\\\\\">Bonjour,</p>\\n<table border=\\\\\\"0\\\\\\" cellpadding=\\\\\\"0\\\\\\"><tr><td><img src=\\\\\\"https://www.bethesda.re/logo.png\\\\\\" alt=\\\\\\"Clinique BETHESDA\\\\\\" /></td></tr></table>"';

  const repaired = normalizeEnvOutlookTemplate(brokenVercelValue);
  assert.equal(
    repaired,
    '<p style="margin:0 0 12px 0;">Bonjour,</p>\n<table border="0" cellpadding="0"><tr><td><img src="https://www.bethesda.re/logo.png" alt="Clinique BETHESDA" /></td></tr></table>'
  );
  assert.equal(repaired.includes('\\"'), false);
  assert.ok(repaired.includes('border="0"'));
  assert.ok(repaired.includes('src="https://www.bethesda.re/logo.png"'));
  assert.ok(repaired.includes('alt="Clinique BETHESDA"'));

  // Re-exporting an already broken HTML value must produce a clean single-line b64: value (no double escaping)
  const htmlWithEmojiAndAccents =
    '<p style="margin:0 0 12px 0;">Dr Sébastien — Indisponible ({{statut}})</p>\n<table cellpadding="0" border="0"><tr><td>📍 42 chemin Cachalot – Pierrefonds 📞 0262 96 61 61 🗓️</td></tr></table>';
  assert.equal(decodeTemplateBase64Utf8(encodeTemplateBase64Utf8(htmlWithEmojiAndAccents)), htmlWithEmojiAndAccents);

  const envExport = formatOutlookConfigToEnvLines({
    ...DEFAULT_OUTLOOK_OOO_CONFIG,
    enabled: true,
    deliveryMode: 'powerautomate',
    triggers: ['holiday', 'off_hours', 'busy'],
    template: htmlWithEmojiAndAccents,
  });

  const match = envExport.match(/^OUTLOOK_OOO_TEMPLATE="([^"]+)"$/m);
  assert.ok(match, 'OUTLOOK_OOO_TEMPLATE should be exported on a single line');
  assert.ok(match[1].startsWith('b64:'), 'HTML templates should export with b64: prefix');
  assert.equal(match[1].includes('\\"'), false);
  assert.equal(match[1].includes('\n'), false);

  // Round-trip both with and without outer quotes (simulating Vercel UI paste)
  const resolvedWithQuotes = resolveOutlookOooConfigFromEnv({
    OUTLOOK_OOO_TEMPLATE: `"${match[1]}"`,
  });
  const resolvedWithoutQuotes = resolveOutlookOooConfigFromEnv({
    OUTLOOK_OOO_TEMPLATE: match[1],
  });
  assert.equal(resolvedWithQuotes.template, htmlWithEmojiAndAccents);
  assert.equal(resolvedWithoutQuotes.template, htmlWithEmojiAndAccents);

  // Exporting the already-corrupted Vercel value should also repair and encode cleanly as b64:
  const reExported = formatOutlookConfigToEnvLines({
    ...DEFAULT_OUTLOOK_OOO_CONFIG,
    template: brokenVercelValue,
  });
  const reMatch = reExported.match(/^OUTLOOK_OOO_TEMPLATE="([^"]+)"$/m);
  assert.ok(reMatch && reMatch[1].startsWith('b64:'));
  assert.equal(resolveOutlookOooConfigFromEnv({ OUTLOOK_OOO_TEMPLATE: reMatch[1] }).template, repaired);
});

test('day_off trigger activates on non-working weekday in person mode independently from holiday', () => {
  const monDayOff = new Date('2026-12-21T10:00:00+01:00'); // Monday disabled in BASE_SCHEDULE
  const availMon = calculateAvailability(monDayOff, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'person');
  assert.equal(availMon.status, 'HOLIDAY');
  assert.equal(availMon.isWeekdayDayOff, true);

  // day_off enabled -> active with matchedTrigger: 'day_off'
  const resDayOffOnly = buildGraphAutomaticRepliesPayload({
    now: monDayOff,
    availability: availMon,
    schedule: BASE_SCHEDULE,
    events: [],
    profile: { name: 'Claire' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['day_off'] },
    timeZone: 'Europe/Paris',
  });
  assert.equal(resDayOffOnly.shouldBeActive, true);
  assert.equal(resDayOffOnly.matchedTrigger, 'day_off');

  // holiday only (without day_off) -> inactive on regular weekday off
  const resHolidayOnly = buildGraphAutomaticRepliesPayload({
    now: monDayOff,
    availability: availMon,
    schedule: BASE_SCHEDULE,
    events: [],
    profile: { name: 'Claire' },
    config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday'] },
    timeZone: 'Europe/Paris',
  });
  assert.equal(resHolidayOnly.shouldBeActive, false);
  assert.equal(resHolidayOnly.matchedTrigger, null);

  // Explicit [Congés] closure triggers 'holiday' (NOT 'day_off')
  const wedClosure = new Date('2026-12-16T10:00:00+01:00');
  const holidayEvents: CalendarEvent[] = [
    {
      id: 'h-wed',
      title: '[Congés]',
      start: '2026-12-16T00:00:00+01:00',
      end: '2026-12-17T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-16',
      allDayEndDate: '2026-12-17',
      isBusy: true,
    },
  ];
  const { schedule: remSch, events: remEvt } = applyCalendarScheduleDirectives(BASE_SCHEDULE, holidayEvents, 'Europe/Paris');
  const availWed = calculateAvailability(wedClosure, remSch, remEvt, undefined, 'Europe/Paris', 'fr', 'person');
  assert.equal(availWed.status, 'HOLIDAY');
  assert.equal(availWed.isWeekdayDayOff, undefined);
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: wedClosure,
      availability: availWed,
      schedule: remSch,
      events: remEvt,
      profile: { name: 'Claire' },
      config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['day_off'] },
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    false
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: wedClosure,
      availability: availWed,
      schedule: remSch,
      events: remEvt,
      profile: { name: 'Claire' },
      config: { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday'] },
      timeZone: 'Europe/Paris',
    }).matchedTrigger,
    'holiday'
  );
});

test('holiday and day_off auto-replies shut off at the end of the day preceding return', () => {
  // Monday 21/12 is day_off (08:30-17:30 reference), Tuesday 22/12 is working (08:30-17:30)
  const mon1729 = new Date('2026-12-21T17:29:00+01:00');
  const mon1730 = new Date('2026-12-21T17:30:00+01:00');
  const mon2000 = new Date('2026-12-21T20:00:00+01:00');
  const avail1729 = calculateAvailability(mon1729, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'person');
  const avail1730 = calculateAvailability(mon1730, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'person');
  const avail2000 = calculateAvailability(mon2000, BASE_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'person');

  const cfgDayOff = { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['day_off' as const] };
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: mon1729,
      availability: avail1729,
      schedule: BASE_SCHEDULE,
      events: [],
      profile: { name: 'Claire' },
      config: cfgDayOff,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    true
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: mon1730,
      availability: avail1730,
      schedule: BASE_SCHEDULE,
      events: [],
      profile: { name: 'Claire' },
      config: cfgDayOff,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    false
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: mon2000,
      availability: avail2000,
      schedule: BASE_SCHEDULE,
      events: [],
      profile: { name: 'Claire' },
      config: cfgDayOff,
      timeZone: 'Europe/Paris',
    }).payload.status,
    'disabled'
  );

  // Multi-day leave Tue 22/12 - Wed 23/12 (return Thu 24/12 08:30):
  // Tue 20:00 stays ACTIVE; Wed 17:29 stays ACTIVE; Wed 17:30 SHUTS OFF.
  const leaveEvents: CalendarEvent[] = [
    {
      id: 'leave-2d',
      title: '[Congés]',
      start: '2026-12-22T00:00:00+01:00',
      end: '2026-12-24T00:00:00+01:00',
      isAllDay: true,
      allDayStartDate: '2026-12-22',
      allDayEndDate: '2026-12-24',
      isBusy: true,
    },
  ];
  const { schedule: sch, events: evts } = applyCalendarScheduleDirectives(BASE_SCHEDULE, leaveEvents, 'Europe/Paris');
  const cfgHoliday = { ...DEFAULT_OUTLOOK_OOO_CONFIG, enabled: true, triggers: ['holiday' as const] };

  const tue2000 = new Date('2026-12-22T20:00:00+01:00');
  const wed1729 = new Date('2026-12-23T17:29:00+01:00');
  const wed1730 = new Date('2026-12-23T17:30:00+01:00');

  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: tue2000,
      availability: calculateAvailability(tue2000, sch, evts, undefined, 'Europe/Paris', 'fr', 'person'),
      schedule: sch,
      events: evts,
      profile: { name: 'Claire' },
      config: cfgHoliday,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    true
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: wed1729,
      availability: calculateAvailability(wed1729, sch, evts, undefined, 'Europe/Paris', 'fr', 'person'),
      schedule: sch,
      events: evts,
      profile: { name: 'Claire' },
      config: cfgHoliday,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    true
  );
  assert.equal(
    buildGraphAutomaticRepliesPayload({
      now: wed1730,
      availability: calculateAvailability(wed1730, sch, evts, undefined, 'Europe/Paris', 'fr', 'person'),
      schedule: sch,
      events: evts,
      profile: { name: 'Claire' },
      config: cfgHoliday,
      timeZone: 'Europe/Paris',
    }).shouldBeActive,
    false
  );
});


