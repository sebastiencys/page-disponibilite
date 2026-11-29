import test from 'node:test';
import assert from 'node:assert/strict';
import dotenv from 'dotenv';
import {
  convertJsonToEnvOutput,
  convertProfileToGranularEnv,
  convertScheduleToGranularEnv,
} from './envJson.ts';
import {
  DEFAULT_PROFILE,
  resolveProfileFromEnv,
  resolveScheduleFromEnv,
  type ScheduleConfig,
} from './availability.ts';

test('convertJsonToEnvOutput minifies multi-line personal.json into dotenv-safe PERSONAL_JSON', () => {
  const input = `{
    "name": "Jean-Luc d'Artagnan",
    "role": "Médecin généraliste",
    "company": "Clinique d'Est",
    "email": null,
    "bookingUrl": "",
    "mode": "shop"
  }`;

  const res = convertJsonToEnvOutput(input, 'PERSONAL_JSON');
  assert.equal(res.ok, true);
  if (!res.ok) return;

  assert.ok(res.envLine.startsWith("PERSONAL_JSON='"));
  assert.ok(res.envLine.endsWith("'"));
  assert.ok(!res.minifiedValue.includes('\n'));
  // Single quotes escaped as \u0027 so dotenv preserves intact single-quoted string
  assert.ok(!res.minifiedValue.includes("'"));

  const parsedEnv = dotenv.parse(res.envLine);
  const parsedObj = JSON.parse(parsedEnv.PERSONAL_JSON);
  assert.deepEqual(parsedObj, {
    name: "Jean-Luc d'Artagnan",
    role: 'Médecin généraliste',
    company: "Clinique d'Est",
    email: '',
    bookingUrl: '',
    mode: 'shop',
  });
});

test('convertJsonToEnvOutput minifies schedule.json with apostrophes and rejects invalid payloads', () => {
  const scheduleInput = `{
    "timezone": "Indian/Reunion",
    "days": {
      "1": { "enabled": false, "start": "08:30", "end": "17:30" },
      "2": { "enabled": true, "start": "08:30", "end": "17:30" }
    },
    "lunchBreak": {
      "enabled": true,
      "start": "12:30",
      "end": "13:30",
      "label": "Pause déjeuner"
    },
    "closures": [
      { "startDate": "01-01", "label": "Jour de l'an", "annual": true }
    ]
  }`;

  const res = convertJsonToEnvOutput(scheduleInput, 'SCHEDULE_JSON');
  assert.equal(res.ok, true);
  if (!res.ok) return;

  const parsedEnv = dotenv.parse(res.envLine);
  const parsedObj = JSON.parse(parsedEnv.SCHEDULE_JSON);
  assert.equal(parsedObj.timezone, 'Indian/Reunion');
  assert.equal(parsedObj.closures[0].label, "Jour de l'an");

  assert.equal(convertJsonToEnvOutput('', 'SCHEDULE_JSON').ok, false);
  assert.equal(convertJsonToEnvOutput('{invalid', 'SCHEDULE_JSON').ok, false);
  assert.equal(convertJsonToEnvOutput('["not", "an", "object"]', 'PERSONAL_JSON').ok, false);
  assert.equal(convertJsonToEnvOutput('{"foo":"bar"}', 'PERSONAL_JSON').ok, false);
  assert.equal(convertJsonToEnvOutput('{"foo":"bar"}', 'SCHEDULE_JSON').ok, false);
});

test('convertScheduleToGranularEnv emits readable SCHEDULE_* lines that round-trip cleanly through resolveScheduleFromEnv', () => {
  const sourceSchedule: ScheduleConfig = {
    timezone: 'Indian/Reunion',
    days: {
      1: { enabled: false, start: '09:00', end: '18:00' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '12:30' },
      6: { enabled: false, start: '09:00', end: '13:00' },
      0: { enabled: false, start: '09:00', end: '18:00' },
    },
    lunchBreak: {
      enabled: true,
      start: '12:30',
      end: '13:30',
      label: 'Pause méridienne',
      days: {
        4: { enabled: true, start: '12:00', end: '12:45' },
        5: { enabled: false },
      },
    },
    bufferMinutes: 10,
    closures: [
      { startDate: '12-25', label: 'Noël', type: 'holiday', annual: true },
      { startDate: '2026-08-01', endDate: '2026-08-15', label: 'Congés été', type: 'vacation' },
    ],
  };

  const granular = convertScheduleToGranularEnv(sourceSchedule);
  assert.ok(granular.lines.includes('SCHEDULE_TIMEZONE="Indian/Reunion"'));
  assert.ok(granular.lines.includes('SCHEDULE_WORK_DAYS="tue,wed,thu,fri"'));
  assert.ok(granular.lines.includes('SCHEDULE_HOURS="08:30-17:30"'));
  assert.ok(granular.lines.includes('SCHEDULE_HOURS_FRI="08:30-12:30"'));
  assert.ok(granular.lines.includes('SCHEDULE_LUNCH_LABEL="Pause méridienne"'));
  assert.ok(granular.lines.includes('SCHEDULE_LUNCH_HOURS_THU="12:00-12:45"'));
  assert.ok(granular.lines.includes('SCHEDULE_LUNCH_HOURS_FRI="off"'));
  assert.ok(granular.lines.includes('SCHEDULE_BUFFER_MINUTES="10"'));

  const emptyBase: ScheduleConfig = {
    timezone: 'Europe/Paris',
    days: {
      0: { enabled: false, start: '09:00', end: '18:00' },
      1: { enabled: false, start: '09:00', end: '18:00' },
      2: { enabled: false, start: '09:00', end: '18:00' },
      3: { enabled: false, start: '09:00', end: '18:00' },
      4: { enabled: false, start: '09:00', end: '18:00' },
      5: { enabled: false, start: '09:00', end: '18:00' },
      6: { enabled: false, start: '09:00', end: '18:00' },
    },
    lunchBreak: { enabled: false, start: '12:30', end: '13:30', label: 'Pause déjeuner' },
    bufferMinutes: 0,
  };

  const parsedEnv = dotenv.parse(granular.envBlock);
  const roundTripped = resolveScheduleFromEnv(parsedEnv, emptyBase);

  assert.equal(roundTripped.timezone, 'Indian/Reunion');
  assert.equal(roundTripped.days[1].enabled, false);
  assert.deepEqual(roundTripped.days[2], { enabled: true, start: '08:30', end: '17:30' });
  assert.deepEqual(roundTripped.days[5], { enabled: true, start: '08:30', end: '12:30' });
  assert.equal(roundTripped.lunchBreak.label, 'Pause méridienne');
  assert.deepEqual(roundTripped.lunchBreak.days?.[4], { enabled: true, start: '12:00', end: '12:45' });
  assert.deepEqual(roundTripped.lunchBreak.days?.[5], { enabled: false });
  assert.equal(roundTripped.bufferMinutes, 10);
  assert.deepEqual(roundTripped.closures, sourceSchedule.closures);
});

test('convertProfileToGranularEnv emits PROFILE_* lines that round-trip through resolveProfileFromEnv', () => {
  const sourceProfile = {
    name: 'Cabinet Santé',
    role: 'Consultations & Soins',
    company: 'Clinique "Sud"',
    email: '',
    bookingUrl: 'https://cal.example.com/rdv',
    mode: 'shop' as const,
  };

  const granular = convertProfileToGranularEnv(sourceProfile);
  assert.equal(granular.lines.length, 6);
  assert.ok(granular.lines.includes('PROFILE_NAME="Cabinet Santé"'));
  assert.ok(granular.lines.includes('PROFILE_EMAIL=""'));
  assert.ok(granular.lines.includes('PROFILE_MODE="shop"'));

  const parsedEnv = dotenv.parse(granular.envBlock);
  const resolved = resolveProfileFromEnv(parsedEnv, DEFAULT_PROFILE);

  assert.deepEqual(resolved, sourceProfile);
});

test('convertJsonToEnvOutput validates SCHEDULE_JSON timezones, hours, lunchBreak, bufferMinutes, and closures', () => {
  // Invalid timezone
  const badTz = convertJsonToEnvOutput(JSON.stringify({ timezone: 'Mars/Olympus' }), 'SCHEDULE_JSON');
  assert.equal(badTz.ok, false);

  // Invalid HH:mm hour format
  const badFormat = convertJsonToEnvOutput(
    JSON.stringify({ days: { 1: { enabled: true, start: '9h00', end: '18:00' } } }),
    'SCHEDULE_JSON'
  );
  assert.equal(badFormat.ok, false);

  // start >= end on enabled day
  const badRange = convertJsonToEnvOutput(
    JSON.stringify({ days: { 1: { enabled: true, start: '18:00', end: '09:00' } } }),
    'SCHEDULE_JSON'
  );
  assert.equal(badRange.ok, false);

  // Disabled day with equal or missing hours should not block if valid HH:mm strings aren't reversed on enabled day
  const validDisabled = convertJsonToEnvOutput(
    JSON.stringify({ days: { 0: { enabled: false, start: '09:00', end: '09:00' } } }),
    'SCHEDULE_JSON'
  );
  assert.equal(validDisabled.ok, true);

  // Invalid lunch break
  const badLunch = convertJsonToEnvOutput(
    JSON.stringify({ lunchBreak: { enabled: true, start: '14:00', end: '13:00' } }),
    'SCHEDULE_JSON'
  );
  assert.equal(badLunch.ok, false);

  // Out-of-bounds bufferMinutes
  const badBufferNeg = convertJsonToEnvOutput(JSON.stringify({ bufferMinutes: -5 }), 'SCHEDULE_JSON');
  assert.equal(badBufferNeg.ok, false);
  const badBufferBig = convertJsonToEnvOutput(JSON.stringify({ bufferMinutes: 300 }), 'SCHEDULE_JSON');
  assert.equal(badBufferBig.ok, false);

  // Invalid closure calendar date or reversed date range
  const badClosureDate = convertJsonToEnvOutput(
    JSON.stringify({ closures: [{ startDate: '2026-02-30', label: 'Invalid' }] }),
    'SCHEDULE_JSON'
  );
  assert.equal(badClosureDate.ok, false);
  const badClosureRange = convertJsonToEnvOutput(
    JSON.stringify({ closures: [{ startDate: '2026-08-20', endDate: '2026-08-10', label: 'Reversed' }] }),
    'SCHEDULE_JSON'
  );
  assert.equal(badClosureRange.ok, false);

  // Invalid openings (bad date, bad clock format, reversed hours)
  const badOpeningDate = convertJsonToEnvOutput(
    JSON.stringify({ openings: [{ startDate: '2026-13-01', label: 'Bad month' }] }),
    'SCHEDULE_JSON'
  );
  assert.equal(badOpeningDate.ok, false);
  const badOpeningHours = convertJsonToEnvOutput(
    JSON.stringify({ openings: [{ startDate: '2026-12-14', start: '18:00', end: '09:00' }] }),
    'SCHEDULE_JSON'
  );
  assert.equal(badOpeningHours.ok, false);

  // Valid opening round-trips via convertScheduleToGranularEnv
  const scheduleWithOpening: ScheduleConfig = {
    timezone: 'Europe/Paris',
    days: {
      0: { enabled: false, start: '09:00', end: '18:00' },
      1: { enabled: false, start: '08:30', end: '17:30' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '09:00', end: '18:00' },
    },
    lunchBreak: { enabled: true, start: '12:30', end: '13:30', label: 'Pause déjeuner' },
    bufferMinutes: 0,
    openings: [{ startDate: '2026-12-14', start: '08:30', end: '17:30', label: 'Travail exceptionnel' }],
    closures: [{ startDate: '2026-12-17', label: 'Congé exceptionnel', type: 'vacation' }],
  };
  const granularOpen = convertScheduleToGranularEnv(scheduleWithOpening);
  assert.ok(granularOpen.lines.includes('SCHEDULE_OPENINGS="2026-12-14|08:30-17:30|Travail exceptionnel"'));
  const reparsed = resolveScheduleFromEnv(dotenv.parse(granularOpen.envBlock), scheduleWithOpening);
  assert.deepEqual(reparsed.openings, scheduleWithOpening.openings);
  assert.deepEqual(reparsed.closures, scheduleWithOpening.closures);

  // Calendar-derived directives (fromCalendar: true) must NOT pollute .env exports
  const withCalendarDirectives: ScheduleConfig = {
    ...scheduleWithOpening,
    openings: [
      ...(scheduleWithOpening.openings || []),
      { startDate: '2026-12-21', start: '09:00', end: '17:00', label: 'Travail exceptionnel', fromCalendar: true },
    ],
    closures: [
      ...(scheduleWithOpening.closures || []),
      { startDate: '2026-12-24', label: 'En congés', type: 'vacation', fromCalendar: true },
    ],
  };
  const exportedStaticOnly = convertScheduleToGranularEnv(withCalendarDirectives);
  assert.ok(exportedStaticOnly.lines.includes('SCHEDULE_OPENINGS="2026-12-14|08:30-17:30|Travail exceptionnel"'));
  assert.ok(!exportedStaticOnly.envBlock.includes('2026-12-21'));
  assert.ok(!exportedStaticOnly.envBlock.includes('2026-12-24'));
});





