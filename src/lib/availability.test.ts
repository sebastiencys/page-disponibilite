import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateAvailability,
  DEFAULT_SCHEDULE,
  DEFAULT_PROFILE,
  getNextWorkStart,
  createDateInTimezone,
  computePresetDateTime,
  getZonedDateParts,
  getAnonymizedUpcomingSlots,
  getAnonymizedBusySlotsForDate,
  getAvailableSlotsForDate,
  getUpcomingAvailableSlots,
  getEffectiveLunchBreak,
  getTodayAppointmentsCount,
  getCalendarSummaries,
  getClosureForDate,
  getUpcomingClosures,
  getOpeningForDate,
  getEffectiveDaySchedule,
  getUpcomingOpenings,
  parseCalendarScheduleDirective,
  parseBusyEventPublicLabel,
  applyCalendarScheduleDirectives,
  getCalendarDirectiveItems,
  formatTimeShort,
  normalizeProfileMode,
  sanitizeOptionalContactField,
  getAvailableLabel,
  getOffDayLabel,
  getScheduleHeadingLabel,
  resolveProfileFromEnv,
  resolveScheduleFromEnv,
  resolveEffectiveTimezone,
  type CalendarEvent,
  type ScheduleConfig,
  type AnonymizedSlot,
} from './availability.ts';

// Helper to specify exact wall-clock time in Europe/Paris (CET = UTC+1 in November)
const parisDate = (dateTimeStr: string) => new Date(`${dateTimeStr}+01:00`);

// Deterministic Mon-Fri schedule fixture independent of user's personal gitignored config/schedule.json
const TEST_SCHEDULE: ScheduleConfig = {
  timezone: 'Europe/Paris',
  days: {
    1: { enabled: true, start: '09:00', end: '18:00' },
    2: { enabled: true, start: '09:00', end: '18:00' },
    3: { enabled: true, start: '09:00', end: '18:00' },
    4: { enabled: true, start: '09:00', end: '18:00' },
    5: { enabled: true, start: '09:00', end: '17:30' },
    6: { enabled: false, start: '09:00', end: '18:00' },
    0: { enabled: false, start: '09:00', end: '18:00' },
  },
  lunchBreak: {
    enabled: true,
    start: '12:30',
    end: '13:30',
    label: 'Pause déjeuner',
  },
  bufferMinutes: 0,
};

test('detects off-hours on weekend (Sunday)', () => {
  // Sunday 14:00 Paris
  const sunday = parisDate('2026-11-08T14:00:00');
  const result = calculateAvailability(sunday, TEST_SCHEDULE, []);
  assert.equal(result.status, 'OFF_HOURS');
  assert.equal(result.state, 'off');
  assert.equal(result.isWorkTime, false);
  assert.match(result.subtitle, /lundi 09\/11 à 09h00/i);
});

test('displays explicit day name instead of "Demain" on weekday evenings (e.g. Monday evening -> mardi)', () => {
  // Monday 20:30 Paris
  const mondayEvening = parisDate('2026-11-09T20:30:00');
  const result = calculateAvailability(mondayEvening, TEST_SCHEDULE, []);
  assert.equal(result.status, 'OFF_HOURS');
  assert.equal(result.state, 'off');
  assert.equal(result.isWorkTime, false);
  assert.equal(result.subtitle, 'Reprise mardi à 09h00');
  assert.ok(!result.subtitle.includes('Demain'), 'Should not use "Demain"');
});

test('detects off-hours before workday begins on Monday', () => {
  // Monday 07:30 Paris
  const mondayEarly = parisDate('2026-11-09T07:30:00');
  const result = calculateAvailability(mondayEarly, TEST_SCHEDULE, []);
  assert.equal(result.status, 'OFF_HOURS');
  assert.equal(result.state, 'off');
  assert.match(result.subtitle, /09h00/);
});

test('detects available during normal workday without events', () => {
  // Monday 10:15 Paris
  const mondayMid = parisDate('2026-11-09T10:15:00');
  const result = calculateAvailability(mondayMid, TEST_SCHEDULE, []);
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.state, 'available');
  assert.equal(result.badgeColor, '#10B981');
  assert.match(result.subtitle, /Jusqu'à/);
});

test('detects lunch break during scheduled hours in Paris timezone', () => {
  // Monday 13:00 in Paris (Lunch is 12:30 - 13:30)
  const mondayLunch = parisDate('2026-11-09T13:00:00');
  const result = calculateAvailability(mondayLunch, TEST_SCHEDULE, []);
  assert.equal(result.status, 'LUNCH');
  assert.equal(result.state, 'away');
  assert.match(result.subtitle, /13h30/);
});

test('correctly converts UTC server timestamp to Europe/Paris local work hours', () => {
  // 08:30 UTC is 09:30 in Paris (workday started at 09:00 Paris)
  const utcNow = new Date('2026-11-09T08:30:00.000Z');
  const result = calculateAvailability(utcNow, TEST_SCHEDULE, [], undefined, 'Europe/Paris');
  assert.equal(result.status, 'AVAILABLE');
  assert.equal(result.state, 'available');
});

test('detects busy when currently in a calendar appointment', () => {
  // Monday 14:30 in Paris, meeting from 14:00 to 15:00 in Paris
  const mondayMeetingTime = parisDate('2026-11-09T14:30:00');
  const events: CalendarEvent[] = [
    {
      id: '1',
      title: 'Point d équipe',
      start: parisDate('2026-11-09T14:00:00').toISOString(),
      end: parisDate('2026-11-09T15:00:00').toISOString(),
      isBusy: true,
    },
  ];
  const result = calculateAvailability(mondayMeetingTime, TEST_SCHEDULE, events);
  assert.equal(result.status, 'BUSY');
  assert.equal(result.state, 'busy');
  assert.equal(result.badgeColor, '#EF4444');
  assert.match(result.subtitle, /15h00/);
});

test('handles consecutive chained meetings to display true next free time', () => {
  // Monday 14:30 in Paris, meeting 1 ends at 15:00, meeting 2 runs from 15:00 to 16:30
  const now = parisDate('2026-11-09T14:30:00');
  const events: CalendarEvent[] = [
    {
      id: '1',
      title: 'RDV Client 1',
      start: parisDate('2026-11-09T14:00:00').toISOString(),
      end: parisDate('2026-11-09T15:00:00').toISOString(),
      isBusy: true,
    },
    {
      id: '2',
      title: 'RDV Client 2',
      start: parisDate('2026-11-09T15:00:00').toISOString(),
      end: parisDate('2026-11-09T16:30:00').toISOString(),
      isBusy: true,
    },
  ];
  const result = calculateAvailability(now, TEST_SCHEDULE, events);
  assert.equal(result.status, 'BUSY');
  assert.match(result.subtitle, /16h30/);
});

test('manual override takes precedence over schedule and events', () => {
  const mondayMid = parisDate('2026-11-09T10:15:00');
  const result = calculateAvailability(mondayMid, TEST_SCHEDULE, [], {
    type: 'dnd',
    note: 'Session Focus',
    expiresAt: parisDate('2026-11-09T12:00:00').toISOString(),
  });
  assert.equal(result.status, 'OVERRIDE_DND');
  assert.equal(result.title, 'Session Focus');
  assert.match(result.subtitle, /12h00/);
});

test('timed event scheduled on a weekend or off-hours marks user as busy (meetings evaluated first)', () => {
  // Saturday 10:00 Paris (Saturday is normally closed, but user has an active meeting 09:30 - 11:00)
  const saturday = parisDate('2026-11-07T10:00:00');
  const events: CalendarEvent[] = [
    {
      id: 'weekend-evt',
      title: 'Réunion exceptionnelle weekend',
      start: parisDate('2026-11-07T09:30:00').toISOString(),
      end: parisDate('2026-11-07T11:00:00').toISOString(),
      isBusy: true,
    },
  ];
  const result = calculateAvailability(saturday, TEST_SCHEDULE, events);
  assert.equal(result.status, 'BUSY');
  assert.equal(result.state, 'busy');
  assert.match(result.subtitle, /11h00/);
});

test('all-day event on disabled day (e.g. Monday enabled:false) still displays in upcomingSlots, marks BUSY, and skips consecutive busy Tuesday for Reprise mercredi', () => {
  const tz = 'Indian/Reunion';
  const scheduleWithMonDisabled: ScheduleConfig = {
    timezone: tz,
    days: {
      1: { enabled: false, start: '08:30', end: '17:30' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '08:30', end: '17:30' },
      0: { enabled: false, start: '08:30', end: '17:30' },
    },
    lunchBreak: {
      enabled: true,
      start: '12:30',
      end: '13:30',
      label: 'Pause déjeuner',
    },
    bufferMinutes: 0,
  };

  // All-day event covering Mon 23/11 and Tue 24/11 (DTEND exclusive 2026-11-25)
  const events: CalendarEvent[] = [
    {
      id: 'formation-23-24',
      title: 'Formation / Réunion',
      start: createDateInTimezone('2026-11-23', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-11-25', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-11-23',
      allDayEndDate: '2026-11-25',
      isBusy: true,
    },
  ];

  // Upcoming anonymized slots from Sun 22/11 10:00 -> Mon 23/11 (08h30-17h30) AND Tue 24/11 (08h30-17h30)
  const fromDate = createDateInTimezone('2026-11-22', '10:00', tz);
  const slots = getAnonymizedUpcomingSlots(events, fromDate, 8, scheduleWithMonDisabled, tz);
  assert.equal(slots.length, 2);

  const monStart = getZonedDateParts(new Date(slots[0].start), tz);
  const monEnd = getZonedDateParts(new Date(slots[0].end), tz);
  assert.equal(monStart.day, 23);
  assert.equal(monStart.hour, 8);
  assert.equal(monStart.minute, 30);
  assert.equal(monEnd.day, 23);
  assert.equal(monEnd.hour, 17);
  assert.equal(monEnd.minute, 30);

  const tueStart = getZonedDateParts(new Date(slots[1].start), tz);
  const tueEnd = getZonedDateParts(new Date(slots[1].end), tz);
  assert.equal(tueStart.day, 24);
  assert.equal(tueStart.hour, 8);
  assert.equal(tueStart.minute, 30);
  assert.equal(tueEnd.day, 24);
  assert.equal(tueEnd.hour, 17);
  assert.equal(tueEnd.minute, 30);

  // During Mon 23/11 at 10:00 -> BUSY (NOT OFF_HOURS!), and Reprise mercredi à 08h30 (not mardi!)
  const monWork = createDateInTimezone('2026-11-23', '10:00', tz);
  const monWorkAvail = calculateAvailability(monWork, scheduleWithMonDisabled, events, undefined, tz);
  assert.equal(monWorkAvail.status, 'BUSY');
  assert.equal(monWorkAvail.title, 'En réunion / Occupé');
  assert.equal(monWorkAvail.subtitle, 'Reprise mercredi à 08h30');

  // Before work on disabled Mon 23/11 at 07:30 -> HOLIDAY (Jour off in person mode), Reprise mercredi à 08h30
  const monEarly = createDateInTimezone('2026-11-23', '07:30', tz);
  const monEarlyAvail = calculateAvailability(monEarly, scheduleWithMonDisabled, events, undefined, tz);
  assert.equal(monEarlyAvail.status, 'HOLIDAY');
  assert.equal(monEarlyAvail.title, 'Jour off');
  assert.equal(monEarlyAvail.subtitle, 'Reprise mercredi à 08h30');

  // After work on disabled Mon 23/11 at 18:00 -> HOLIDAY (Jour off in person mode), Reprise mercredi à 08h30
  const monEvening = createDateInTimezone('2026-11-23', '18:00', tz);
  const monEveningAvail = calculateAvailability(monEvening, scheduleWithMonDisabled, events, undefined, tz);
  assert.equal(monEveningAvail.status, 'HOLIDAY');
  assert.equal(monEveningAvail.title, 'Jour off');
  assert.equal(monEveningAvail.subtitle, 'Reprise mercredi à 08h30');

  // During Tue 24/11 at 14:00 -> BUSY, Reprise mercredi à 08h30
  const tueWork = createDateInTimezone('2026-11-24', '14:00', tz);
  const tueWorkAvail = calculateAvailability(tueWork, scheduleWithMonDisabled, events, undefined, tz);
  assert.equal(tueWorkAvail.status, 'BUSY');
  assert.equal(tueWorkAvail.subtitle, 'Reprise mercredi à 08h30');

  // Wed 25/11 at 08:30 -> AVAILABLE
  const wedWork = createDateInTimezone('2026-11-25', '08:30', tz);
  assert.equal(calculateAvailability(wedWork, scheduleWithMonDisabled, events, undefined, tz).status, 'AVAILABLE');
});

test('getNextWorkStart skips morning meeting and lunch break to find exact resumption time', () => {
  const tz = 'Indian/Reunion';
  const schedule: ScheduleConfig = {
    ...TEST_SCHEDULE,
    timezone: tz,
    days: {
      ...TEST_SCHEDULE.days,
      2: { enabled: true, start: '08:30', end: '17:30' },
    },
  };
  const monEvening = createDateInTimezone('2026-11-23', '19:00', tz);
  const events: CalendarEvent[] = [
    {
      id: 'tue-morning',
      title: 'Atelier matin',
      start: createDateInTimezone('2026-11-24', '08:30', tz).toISOString(),
      end: createDateInTimezone('2026-11-24', '12:30', tz).toISOString(),
      isBusy: true,
    },
  ];
  // Tuesday 08:30-12:30 is busy and 12:30-13:30 is lunch -> resumes Tuesday 13:30!
  const next = getNextWorkStart(monEvening, schedule, tz, events);
  assert.equal(next.text, 'mardi à 13h30');
});

test('loads DEFAULT_PROFILE and DEFAULT_SCHEDULE securely from config/*.json', () => {
  assert.ok(DEFAULT_PROFILE, 'DEFAULT_PROFILE should exist');
  assert.equal(typeof DEFAULT_PROFILE.name, 'string');
  assert.ok(DEFAULT_PROFILE.name.length > 0, 'Name must not be empty');
  assert.equal(typeof DEFAULT_PROFILE.role, 'string');
  assert.equal(typeof DEFAULT_PROFILE.company, 'string');
  assert.equal(typeof DEFAULT_PROFILE.email, 'string');
  assert.equal(typeof DEFAULT_PROFILE.bookingUrl, 'string');

  assert.ok(DEFAULT_SCHEDULE, 'DEFAULT_SCHEDULE should exist');
  assert.equal(typeof DEFAULT_SCHEDULE.timezone, 'string');
  assert.ok(DEFAULT_SCHEDULE.days[1], 'Monday schedule should exist');
});

test('createDateInTimezone constructs precise wall-clock time in any timezone', () => {
  const parisDateVal = createDateInTimezone('2026-11-16', '14:30', 'Europe/Paris');
  const parisParts = getZonedDateParts(parisDateVal, 'Europe/Paris');
  assert.equal(parisParts.year, 2026);
  assert.equal(parisParts.month, 11);
  assert.equal(parisParts.day, 16);
  assert.equal(parisParts.hour, 14);
  assert.equal(parisParts.minute, 30);

  const reunionDate = createDateInTimezone('2026-11-16', '08:15', 'Indian/Reunion');
  const reunionParts = getZonedDateParts(reunionDate, 'Indian/Reunion');
  assert.equal(reunionParts.year, 2026);
  assert.equal(reunionParts.month, 11);
  assert.equal(reunionParts.day, 16);
  assert.equal(reunionParts.hour, 8);
  assert.equal(reunionParts.minute, 15);
});

test('getAnonymizedUpcomingSlots strips all secret details and merges overlapping slots', () => {
  const events: CalendarEvent[] = [
    {
      id: 'secret-1',
      title: 'CONFIDENTIEL: Réunion stratégique avec M. Untel',
      start: '2026-11-16T10:00:00.000Z',
      end: '2026-11-16T11:00:00.000Z',
      isBusy: true,
    },
    {
      id: 'secret-2',
      title: 'CONFIDENTIEL: Entretien d embauche',
      start: '2026-11-16T11:00:00.000Z',
      end: '2026-11-16T12:00:00.000Z',
      isBusy: true,
    },
    {
      id: 'transparent-3',
      title: 'Rappel perso non bloquant',
      start: '2026-11-16T13:00:00.000Z',
      end: '2026-11-16T14:00:00.000Z',
      isBusy: false,
    },
    {
      id: 'past-4',
      title: 'Réunion passée',
      start: '2026-11-16T07:00:00.000Z',
      end: '2026-11-16T08:00:00.000Z',
      isBusy: true,
    },
  ];

  const fromDate = new Date('2026-11-16T09:00:00.000Z');
  const slots = getAnonymizedUpcomingSlots(events, fromDate);

  // Past event (07:00-08:00) must be excluded
  // Transparent non-busy event must be excluded
  // Two consecutive meetings (10:00-11:00 and 11:00-12:00) must be merged into 10:00-12:00
  assert.equal(slots.length, 1);
  assert.equal(slots[0].start, '2026-11-16T10:00:00.000Z');
  assert.equal(slots[0].end, '2026-11-16T12:00:00.000Z');
  assert.equal(slots[0].label, 'Créneau réservé');

  // Verify that NO private fields exist on the result object
  const slotObj = slots[0] as any;
  assert.equal(slotObj.id, undefined);
  assert.equal(slotObj.title, undefined);
  assert.equal(slotObj.description, undefined);
  assert.equal(slotObj.participants, undefined);
  assert.equal(slotObj.location, undefined);
});

test('Thursday 13:00-13:30 meeting takes precedence over lunch break (12:30-13:30) and shows in upcomingSlots', () => {
  const tz = 'Indian/Reunion';
  const thursday1310 = createDateInTimezone('2026-11-19', '13:10', tz);
  const events: CalendarEvent[] = [
    {
      id: 'thu-13h',
      title: 'Réunion Jeudi 13h',
      start: createDateInTimezone('2026-11-19', '13:00', tz).toISOString(),
      end: createDateInTimezone('2026-11-19', '13:30', tz).toISOString(),
      isBusy: true,
    },
  ];

  const avail = calculateAvailability(thursday1310, DEFAULT_SCHEDULE, events, undefined, tz);
  assert.equal(avail.status, 'BUSY');
  assert.equal(avail.subtitle, 'Libre à 13h30');

  const morning = createDateInTimezone('2026-11-19', '10:00', tz);
  const slots = getAnonymizedUpcomingSlots(events, morning, 8, DEFAULT_SCHEDULE, tz);
  assert.equal(slots.length, 1);
  assert.equal(formatTimeShort(new Date(slots[0].start), tz), '13h00');
  assert.equal(formatTimeShort(new Date(slots[0].end), tz), '13h30');
});

test('per-day lunchBreak.days override takes priority over global lunchBreak and falls back when empty', () => {
  const tz = 'Indian/Reunion';
  const customSchedule: ScheduleConfig = {
    ...DEFAULT_SCHEDULE,
    lunchBreak: {
      enabled: true,
      start: '12:30',
      end: '13:30',
      label: 'Pause déjeuner',
      days: {
        4: { enabled: true, start: '12:00', end: '12:30' }, // Thursday 12:00-12:30
        2: { start: '', end: '' }, // Empty strings fall back to global 12:30-13:30
        3: { enabled: false }, // Wednesday lunch disabled
      },
    },
  };

  // Monday (no override) -> global 12:30-13:30
  const mondayLunch = getEffectiveLunchBreak(customSchedule, 1);
  assert.equal(mondayLunch.start, '12:30');
  assert.equal(mondayLunch.end, '13:30');
  assert.equal(mondayLunch.isCustomForDay, false);

  // Tuesday (blank override) -> falls back to global 12:30-13:30
  const tuesdayLunch = getEffectiveLunchBreak(customSchedule, 2);
  assert.equal(tuesdayLunch.start, '12:30');
  assert.equal(tuesdayLunch.end, '13:30');
  assert.equal(tuesdayLunch.isCustomForDay, false);

  // Wednesday (enabled: false) -> no lunch break
  const wednesday1245 = createDateInTimezone('2026-11-18', '12:45', tz);
  assert.equal(calculateAvailability(wednesday1245, customSchedule, [], undefined, tz).status, 'AVAILABLE');

  // Thursday at 11:00 -> available until 12h00 (pause)
  const thu1100 = createDateInTimezone('2026-11-19', '11:00', tz);
  const thu1100Avail = calculateAvailability(thu1100, customSchedule, [], undefined, tz);
  assert.equal(thu1100Avail.status, 'AVAILABLE');
  assert.equal(thu1100Avail.subtitle, "Jusqu'à 12h00 (pause)");

  // Thursday at 12:15 -> LUNCH (Reprise à 12h30)
  const thu1215 = createDateInTimezone('2026-11-19', '12:15', tz);
  const thu1215Avail = calculateAvailability(thu1215, customSchedule, [], undefined, tz);
  assert.equal(thu1215Avail.status, 'LUNCH');
  assert.equal(thu1215Avail.subtitle, 'Reprise à 12h30');

  // Thursday at 12:45 -> AVAILABLE (not lunch, because Thursday lunch ended at 12:30!)
  const thu1245 = createDateInTimezone('2026-11-19', '12:45', tz);
  const thu1245Avail = calculateAvailability(thu1245, customSchedule, [], undefined, tz);
  assert.equal(thu1245Avail.status, 'AVAILABLE');
});

test('getTodayAppointmentsCount counts only same-day busy events starting at local midnight', () => {
  const events: CalendarEvent[] = [
    {
      id: 'yesterday-ends-midnight',
      title: 'Réunion veille',
      start: parisDate('2026-11-18T22:00:00').toISOString(),
      end: parisDate('2026-11-19T00:00:00').toISOString(),
      isBusy: true,
    },
    {
      id: 'today-morning',
      title: 'RDV Matin',
      start: parisDate('2026-11-19T08:30:00').toISOString(),
      end: parisDate('2026-11-19T09:00:00').toISOString(),
      isBusy: true,
    },
    {
      id: 'today-transparent',
      title: 'Note libre non bloquante',
      start: parisDate('2026-11-19T11:00:00').toISOString(),
      end: parisDate('2026-11-19T12:00:00').toISOString(),
      isBusy: false,
    },
    {
      id: 'today-afternoon',
      title: 'RDV Après-midi',
      start: parisDate('2026-11-19T14:00:00').toISOString(),
      end: parisDate('2026-11-19T15:30:00').toISOString(),
      isBusy: true,
    },
    {
      id: 'today-evening',
      title: 'RDV Soirée',
      start: parisDate('2026-11-19T18:30:00').toISOString(),
      end: parisDate('2026-11-19T19:00:00').toISOString(),
      isBusy: true,
    },
    {
      id: 'tomorrow-morning',
      title: 'RDV Demain',
      start: parisDate('2026-11-20T09:00:00').toISOString(),
      end: parisDate('2026-11-20T10:00:00').toISOString(),
      isBusy: true,
    },
  ];

  // Just before midnight on Nov 18 (23:59) -> only Nov 18 evening event (1), NOT Nov 19 events
  const beforeMidnight = parisDate('2026-11-18T23:59:00');
  assert.equal(getTodayAppointmentsCount(beforeMidnight, events, TEST_SCHEDULE, 'Europe/Paris'), 1);
  assert.equal(calculateAvailability(beforeMidnight, TEST_SCHEDULE, events).todayAppointmentsCount, 1);

  // Just after midnight on Nov 19 (00:01) -> 3 busy events on Nov 19 (excludes yesterday & tomorrow & transparent)
  const afterMidnight = parisDate('2026-11-19T00:01:00');
  assert.equal(getTodayAppointmentsCount(afterMidnight, events, TEST_SCHEDULE, 'Europe/Paris'), 3);
  assert.equal(calculateAvailability(afterMidnight, TEST_SCHEDULE, events).todayAppointmentsCount, 3);

  // Mid-afternoon on Nov 19 (15:00) -> still 3 busy events for the day
  const afternoon = parisDate('2026-11-19T15:00:00');
  assert.equal(calculateAvailability(afternoon, TEST_SCHEDULE, events).todayAppointmentsCount, 3);

  // After midnight on Nov 20 (00:01) -> only tomorrow's (now today's) 1 event
  const nextDayMidnight = parisDate('2026-11-20T00:01:00');
  assert.equal(calculateAvailability(nextDayMidnight, TEST_SCHEDULE, events).todayAppointmentsCount, 1);
});

test('getTodayAppointmentsCount respects target timezone midnight and multi-day all-day events', () => {
  const tz = 'Indian/Reunion';
  const scheduleReunion: ScheduleConfig = { ...TEST_SCHEDULE, timezone: tz };
  const events: CalendarEvent[] = [
    {
      id: 'formation-multi',
      title: 'Formation',
      start: createDateInTimezone('2026-11-23', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-11-25', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-11-23',
      allDayEndDate: '2026-11-25',
      isBusy: true,
    },
  ];

  // 19:59 UTC is 23:59 Nov 22 in Indian/Reunion -> 0 appointments on Nov 22
  assert.equal(
    calculateAvailability(new Date('2026-11-22T19:59:00.000Z'), scheduleReunion, events, undefined, tz)
      .todayAppointmentsCount,
    0
  );
  // 20:01 UTC is 00:01 Nov 23 in Indian/Reunion -> 1 appointment on Nov 23
  assert.equal(
    calculateAvailability(new Date('2026-11-22T20:01:00.000Z'), scheduleReunion, events, undefined, tz)
      .todayAppointmentsCount,
    1
  );
  // Nov 24 -> 1 appointment (all-day)
  const nov24Avail = calculateAvailability(
    createDateInTimezone('2026-11-24', '10:00', tz),
    scheduleReunion,
    events,
    undefined,
    tz
  );
  assert.equal(nov24Avail.todayAppointmentsCount, 1);
  assert.equal(nov24Avail.todayAllDayAppointmentsCount, 1);

  // Nov 25 -> 0 appointments
  assert.equal(
    calculateAvailability(createDateInTimezone('2026-11-25', '09:00', tz), scheduleReunion, events, undefined, tz)
      .todayAppointmentsCount,
    0
  );
});

test('todayAllDayAppointmentsCount detects timed events covering the full working day and mixed days', () => {
  const tz = 'Europe/Paris';
  const monday = parisDate('2026-11-09T10:30:00');
  const events: CalendarEvent[] = [
    {
      id: 'timed-full-workday',
      title: 'Séminaire journée',
      start: parisDate('2026-11-09T09:00:00').toISOString(),
      end: parisDate('2026-11-09T18:00:00').toISOString(),
      isBusy: true,
    },
    {
      id: 'extra-meeting',
      title: 'Point rapide',
      start: parisDate('2026-11-09T19:00:00').toISOString(),
      end: parisDate('2026-11-09T19:30:00').toISOString(),
      isBusy: true,
    },
  ];

  const availMixed = calculateAvailability(monday, TEST_SCHEDULE, events, undefined, tz);
  assert.equal(availMixed.todayAppointmentsCount, 2);
  assert.equal(availMixed.todayAllDayAppointmentsCount, 1);

  // Single timed event covering more than workday (08:00-19:00) -> allDayCount = 1, total = 1
  const availSingleFull = calculateAvailability(monday, TEST_SCHEDULE, [events[0]], undefined, tz);
  assert.equal(availSingleFull.todayAppointmentsCount, 1);
  assert.equal(availSingleFull.todayAllDayAppointmentsCount, 1);
});

test('multi-calendar labels propagate to BUSY title, anonymized slots, and per-calendar summaries', () => {
  const tz = 'Europe/Paris';
  const nowMorning = parisDate('2026-11-09T10:15:00');
  const events: CalendarEvent[] = [
    {
      id: 'pro:1',
      title: 'Confidentiel Patient',
      start: parisDate('2026-11-09T10:00:00').toISOString(),
      end: parisDate('2026-11-09T11:00:00').toISOString(),
      isBusy: true,
      calendarId: 'pro',
      calendarLabel: 'Pro',
    },
    {
      id: 'perso:1',
      title: 'Médecin famille',
      start: parisDate('2026-11-09T10:30:00').toISOString(),
      end: parisDate('2026-11-09T11:30:00').toISOString(),
      isBusy: true,
      calendarId: 'perso',
      calendarLabel: 'Perso',
    },
    {
      id: 'perso:2',
      title: 'Sport',
      start: parisDate('2026-11-09T18:30:00').toISOString(),
      end: parisDate('2026-11-09T19:30:00').toISOString(),
      isBusy: true,
      calendarId: 'perso',
      calendarLabel: 'Perso',
    },
  ];

  // At 10:15 only "Pro" is active
  const availPro = calculateAvailability(nowMorning, TEST_SCHEDULE, events, undefined, tz);
  assert.equal(availPro.status, 'BUSY');
  assert.equal(availPro.activeCalendarLabel, 'Pro');
  assert.equal(availPro.title, 'En réunion / Occupé (Pro)');
  assert.equal(availPro.todayAppointmentsCount, 3);

  // At 10:45 both "Pro" and "Perso" overlap
  const nowOverlap = parisDate('2026-11-09T10:45:00');
  const availBoth = calculateAvailability(nowOverlap, TEST_SCHEDULE, events, undefined, tz);
  assert.equal(availBoth.activeCalendarLabel, 'Pro • Perso');
  assert.equal(availBoth.title, 'En réunion / Occupé (Pro • Perso)');

  // upcomingSlots merges overlapping slots and preserves both labels without leaking titles
  const slots = getAnonymizedUpcomingSlots(events, nowMorning, 8, TEST_SCHEDULE, tz);
  assert.equal(slots.length, 2);
  assert.equal(slots[0].calendarLabel, 'Pro • Perso');
  assert.deepEqual(slots[0].calendarLabels, ['Pro', 'Perso']);
  assert.equal(slots[1].calendarLabel, 'Perso');
  assert.ok(!JSON.stringify(slots).includes('Confidentiel Patient'));

  // Per-calendar summaries at 10:15
  const summaries = getCalendarSummaries(nowMorning, events, TEST_SCHEDULE, tz, [
    { id: 'pro', label: 'Pro' },
    { id: 'perso', label: 'Perso' },
    { id: 'vide', label: 'Vide' },
  ]);
  assert.deepEqual(summaries, [
    { id: 'pro', label: 'Pro', todayAppointmentsCount: 1, todayAllDayAppointmentsCount: 0, isBusyNow: true },
    { id: 'perso', label: 'Perso', todayAppointmentsCount: 2, todayAllDayAppointmentsCount: 0, isBusyNow: false },
    { id: 'vide', label: 'Vide', todayAppointmentsCount: 0, todayAllDayAppointmentsCount: 0, isBusyNow: false },
  ]);
});

test('multi-calendar with more than 2 simultaneous busy calendars builds compact summary with +N', () => {
  const tz = 'Europe/Paris';
  const monday = parisDate('2026-11-09T10:15:00');
  const events: CalendarEvent[] = [
    {
      id: 'c1',
      title: 'A',
      start: parisDate('2026-11-09T10:00:00').toISOString(),
      end: parisDate('2026-11-09T11:00:00').toISOString(),
      isBusy: true,
      calendarLabel: 'Pro',
    },
    {
      id: 'c2',
      title: 'B',
      start: parisDate('2026-11-09T10:00:00').toISOString(),
      end: parisDate('2026-11-09T11:00:00').toISOString(),
      isBusy: true,
      calendarLabel: 'Perso',
    },
    {
      id: 'c3',
      title: 'C',
      start: parisDate('2026-11-09T10:00:00').toISOString(),
      end: parisDate('2026-11-09T11:00:00').toISOString(),
      isBusy: true,
      calendarLabel: 'Cabinet Nord',
    },
  ];
  const avail = calculateAvailability(monday, TEST_SCHEDULE, events, undefined, tz);
  assert.equal(avail.status, 'BUSY');
  assert.equal(avail.activeCalendarLabel, 'Pro • Perso • Cabinet Nord');
  assert.equal(avail.title, 'En réunion / Occupé (Pro • Perso +1)');
});

test('closures / holidays trigger HOLIDAY status, skip entire closure in getNextWorkStart, yet keep timed ICS meetings priority', () => {
  const tz = 'Europe/Paris';
  const scheduleWithClosures: ScheduleConfig = {
    ...TEST_SCHEDULE,
    closures: [
      {
        startDate: '2026-11-11',
        endDate: '2026-11-12',
        label: 'Armistice & Pont',
        type: 'holiday',
      },
      {
        startDate: '12-25',
        label: 'Noël',
        type: 'holiday',
        annual: true,
      },
    ],
  };

  assert.equal(getClosureForDate('2026-11-11', scheduleWithClosures)?.label, 'Armistice & Pont');
  assert.equal(getClosureForDate('2026-11-12', scheduleWithClosures)?.label, 'Armistice & Pont');
  assert.equal(getClosureForDate('2026-11-13', scheduleWithClosures), null);
  assert.equal(getClosureForDate('2027-12-25', scheduleWithClosures)?.label, 'Noël');

  // Wednesday Nov 11 at 10:00 -> HOLIDAY, Reprise vendredi à 09h00 (skips Nov 11 & Nov 12)
  const wedHoliday = parisDate('2026-11-11T10:00:00');
  const holidayResult = calculateAvailability(wedHoliday, scheduleWithClosures, [], undefined, tz);
  assert.equal(holidayResult.status, 'HOLIDAY');
  assert.equal(holidayResult.state, 'off');
  assert.equal(holidayResult.isWorkTime, false);
  assert.equal(holidayResult.title, 'Jour férié (Armistice & Pont)');
  assert.equal(holidayResult.subtitle, 'Reprise vendredi à 09h00');

  // Tuesday evening Nov 10 -> next work start skips Nov 11 & 12 to Friday Nov 13 09h00
  const tueEvening = parisDate('2026-11-10T19:00:00');
  const next = getNextWorkStart(tueEvening, scheduleWithClosures, tz, []);
  assert.equal(next.text, 'vendredi à 09h00');

  // Explicit timed ICS meeting during holiday still shows BUSY
  const timedDuringHoliday: CalendarEvent[] = [
    {
      id: 'urgent',
      title: 'Astreinte',
      start: parisDate('2026-11-11T09:30:00').toISOString(),
      end: parisDate('2026-11-11T10:30:00').toISOString(),
      isBusy: true,
    },
  ];
  const busyHoliday = calculateAvailability(wedHoliday, scheduleWithClosures, timedDuringHoliday, undefined, tz);
  assert.equal(busyHoliday.status, 'BUSY');
  assert.equal(busyHoliday.subtitle, 'Libre à 10h30');
});

test('getAnonymizedUpcomingSlots and getUpcomingClosures respect lang="en" default labels', () => {
  const tz = 'Europe/Paris';
  const monday = parisDate('2026-11-09T09:00:00');
  const slotsEn = getAnonymizedUpcomingSlots(
    [
      {
        id: 'evt-en',
        title: 'Secret',
        start: parisDate('2026-11-09T10:00:00').toISOString(),
        end: parisDate('2026-11-09T11:00:00').toISOString(),
        isBusy: true,
      },
    ],
    monday,
    8,
    TEST_SCHEDULE,
    tz,
    'en'
  );
  assert.equal(slotsEn.length, 1);
  assert.equal(slotsEn[0].label, 'Reserved slot');

  const unlabeledClosures: ScheduleConfig = {
    ...TEST_SCHEDULE,
    closures: [
      { startDate: '2026-11-11', type: 'holiday' },
      { startDate: '2026-11-12', type: 'vacation' },
      { startDate: '2026-11-13', type: 'vacation', label: 'Team retreat' },
    ],
  };
  const closuresEn = getUpcomingClosures(monday, unlabeledClosures, tz, 10, 'en');
  assert.deepEqual(
    closuresEn.map(c => c.label),
    ['', '', 'Team retreat']
  );

  // Status titles on the closure day still fall back to localized mode-aware status text
  const holidayStatus = calculateAvailability(parisDate('2026-11-11T10:00:00'), unlabeledClosures, [], undefined, tz, 'en');
  assert.equal(holidayStatus.title, 'Public holiday');
  const vacationStatus = calculateAvailability(parisDate('2026-11-12T10:00:00'), unlabeledClosures, [], undefined, tz, 'en', 'person');
  assert.equal(vacationStatus.title, 'On leave');
  const shopClosureStatus = calculateAvailability(parisDate('2026-11-12T10:00:00'), unlabeledClosures, [], undefined, tz, 'en', 'shop');
  assert.equal(shopClosureStatus.title, 'Exceptional closure');
});

test('getUpcomingClosures merges contiguous days, resolves annual closures across year boundary, and respects withinDays', () => {
  const tz = 'Europe/Paris';
  const scheduleWithClosures: ScheduleConfig = {
    ...TEST_SCHEDULE,
    closures: [
      { startDate: '2026-12-24', endDate: '2026-12-24', label: 'Congés fin année', type: 'vacation' },
      { startDate: '12-25', label: 'Noël', type: 'holiday', annual: true },
      { startDate: '01-01', label: 'Jour de l’an', type: 'holiday', annual: true },
      { startDate: '2027-02-15', label: 'Trop loin', type: 'vacation' },
    ],
  };

  // On Dec 24, 2026 with withinDays = 14: Dec 24 is current (vacation), Dec 25 is Noël, Jan 1 is Jour de l'an; Feb 15 is excluded
  const dec24 = createDateInTimezone('2026-12-24', '10:00', tz);
  const items = getUpcomingClosures(dec24, scheduleWithClosures, tz, 14);
  assert.deepEqual(items, [
    { startDate: '2026-12-24', endDate: '2026-12-24', label: 'Congés fin année', type: 'vacation', isCurrent: true },
    { startDate: '2026-12-25', endDate: '2026-12-25', label: 'Noël', type: 'holiday', isCurrent: false },
    { startDate: '2027-01-01', endDate: '2027-01-01', label: 'Jour de l’an', type: 'holiday', isCurrent: false },
  ]);

  // Multi-day contiguous closure collapses into a single item
  const multiDaySchedule: ScheduleConfig = {
    ...TEST_SCHEDULE,
    closures: [
      { startDate: '2026-11-10', endDate: '2026-11-12', label: 'Pont novembre', type: 'vacation' },
    ],
  };
  const nov10 = createDateInTimezone('2026-11-10', '09:00', tz);
  assert.deepEqual(getUpcomingClosures(nov10, multiDaySchedule, tz, 30), [
    { startDate: '2026-11-10', endDate: '2026-11-12', label: 'Pont novembre', type: 'vacation', isCurrent: true },
  ]);
});

test('supports lang="en" for all availability states and HH:MM time formatting', () => {
  const tz = 'Europe/Paris';
  const availNow = parisDate('2026-11-09T10:15:00');
  assert.equal(formatTimeShort(availNow, tz, 'fr'), '10h15');
  assert.equal(formatTimeShort(availNow, tz, 'en'), '10:15');

  const resAvail = calculateAvailability(availNow, TEST_SCHEDULE, [], undefined, tz, 'en');
  assert.equal(resAvail.title, 'Available');
  assert.equal(resAvail.subtitle, 'Until 12:30 (break)');

  const lunchNow = parisDate('2026-11-09T13:00:00');
  const resLunch = calculateAvailability(lunchNow, TEST_SCHEDULE, [], undefined, tz, 'en');
  assert.equal(resLunch.title, 'Lunch break');
  assert.equal(resLunch.subtitle, 'Back at 13:30');

  const offNow = parisDate('2026-11-09T20:30:00');
  const resOff = calculateAvailability(offNow, TEST_SCHEDULE, [], undefined, tz, 'en');
  assert.equal(resOff.title, 'Outside working hours');
  assert.equal(resOff.subtitle, 'Back Tuesday at 09:00');

  const busyNow = parisDate('2026-11-09T14:30:00');
  const resBusy = calculateAvailability(
    busyNow,
    TEST_SCHEDULE,
    [
      {
        id: 'en-busy',
        title: 'Private Sync',
        start: parisDate('2026-11-09T14:00:00').toISOString(),
        end: parisDate('2026-11-09T15:00:00').toISOString(),
        isBusy: true,
        calendarLabel: 'Pro',
      },
    ],
    undefined,
    tz,
    'en'
  );
  assert.equal(resBusy.title, 'In a meeting / Busy (Pro)');
  assert.equal(resBusy.subtitle, 'Free at 15:00');

  const closureSchedule: ScheduleConfig = {
    ...TEST_SCHEDULE,
    closures: [{ startDate: '2026-11-11', endDate: '2026-11-11', label: 'Veterans Day', type: 'holiday' }],
  };
  const holidayNow = parisDate('2026-11-11T10:00:00');
  const resHoliday = calculateAvailability(holidayNow, closureSchedule, [], undefined, tz, 'en');
  assert.equal(resHoliday.status, 'HOLIDAY');
  assert.equal(resHoliday.title, 'Public holiday (Veterans Day)');
  assert.equal(resHoliday.subtitle, 'Back Thursday at 09:00');
});

test('supports profile mode (person vs shop), optional contact sanitization, and localized lunch label', () => {
  assert.equal(normalizeProfileMode(undefined), 'person');
  assert.equal(normalizeProfileMode('shop'), 'shop');
  assert.equal(normalizeProfileMode('Boutique'), 'shop');
  assert.equal(normalizeProfileMode('personne'), 'person');
  assert.equal(normalizeProfileMode('unknown', 'shop'), 'shop');

  assert.equal(getAvailableLabel('person', 'fr'), 'Disponible');
  assert.equal(getAvailableLabel('person', 'en'), 'Available');
  assert.equal(getAvailableLabel('shop', 'fr'), 'Ouvert');
  assert.equal(getAvailableLabel('shop', 'en'), 'Open');

  assert.equal(getOffDayLabel('person', 'fr'), 'Off');
  assert.equal(getOffDayLabel('person', 'fr', 1), 'Off');
  assert.equal(getOffDayLabel('person', 'fr', 6), 'Week-end');
  assert.equal(getOffDayLabel('person', 'fr', 0), 'Week-end');
  assert.equal(getOffDayLabel('person', 'en'), 'Off');
  assert.equal(getOffDayLabel('person', 'en', 1), 'Off');
  assert.equal(getOffDayLabel('person', 'en', 6), 'Weekend');
  assert.equal(getOffDayLabel('person', 'en', 0), 'Weekend');
  assert.equal(getOffDayLabel('shop', 'fr'), 'Fermé');
  assert.equal(getOffDayLabel('shop', 'fr', 6), 'Fermé');
  assert.equal(getOffDayLabel('shop', 'en'), 'Closed');
  assert.equal(getOffDayLabel('shop', 'en', 0), 'Closed');

  assert.equal(sanitizeOptionalContactField(null), '');
  assert.equal(sanitizeOptionalContactField(undefined), '');
  assert.equal(sanitizeOptionalContactField('null'), '');
  assert.equal(sanitizeOptionalContactField(' NULL '), '');
  assert.equal(sanitizeOptionalContactField('none'), '');
  assert.equal(sanitizeOptionalContactField('undefined'), '');
  assert.equal(sanitizeOptionalContactField('   '), '');
  assert.equal(sanitizeOptionalContactField('  contact@example.com  '), 'contact@example.com');

  const mondayLunchFr = getEffectiveLunchBreak(TEST_SCHEDULE, 1, 'fr');
  assert.equal(mondayLunchFr.label, 'Pause déjeuner');

  const mondayLunchEn = getEffectiveLunchBreak(TEST_SCHEDULE, 1, 'en');
  assert.equal(mondayLunchEn.label, 'Lunch break');

  const mondayOpen = parisDate('2026-11-09T10:15:00');
  assert.equal(calculateAvailability(mondayOpen, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'person').title, 'Disponible');
  assert.equal(calculateAvailability(mondayOpen, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'en', 'person').title, 'Available');
  assert.equal(calculateAvailability(mondayOpen, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'shop').title, 'Ouvert');
  assert.equal(calculateAvailability(mondayOpen, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'en', 'shop').title, 'Open');

  const sunday = parisDate('2026-11-08T14:00:00');
  assert.equal(calculateAvailability(sunday, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'person').title, 'Hors horaires de travail');
  assert.equal(calculateAvailability(sunday, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'en', 'person').title, 'Outside working hours');
  assert.equal(calculateAvailability(sunday, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'fr', 'shop').title, 'Fermé');
  assert.equal(calculateAvailability(sunday, TEST_SCHEDULE, [], undefined, 'Europe/Paris', 'en', 'shop').title, 'Closed');

  assert.equal(getScheduleHeadingLabel('shop', 'fr'), "Horaires d'ouverture");
  assert.equal(getScheduleHeadingLabel('shop', 'en'), 'Opening hours');
  assert.equal(getScheduleHeadingLabel('person', 'fr'), 'Horaires habituels de travail');
  assert.equal(getScheduleHeadingLabel('person', 'en'), 'Regular working hours');
});

test('resolveProfileFromEnv overrides personal.json cleanly including explicit empty strings', () => {
  const baseProfile = {
    name: 'Prénom Nom',
    role: 'Développeur',
    company: 'Studio',
    email: 'prenom@example.com',
    bookingUrl: 'https://cal.example.com',
    mode: 'person' as const,
  };

  // No env overrides -> preserves baseProfile cleanly
  assert.deepEqual(resolveProfileFromEnv({}, baseProfile), baseProfile);

  // Env overrides identity & explicitly hides email + bookingUrl + switches to shop
  const overridden = resolveProfileFromEnv(
    {
      PROFILE_NAME: 'Cabinet Médical',
      PROFILE_ROLE: 'Santé',
      PROFILE_COMPANY: 'none',
      PROFILE_EMAIL: '',
      PROFILE_BOOKING_URL: 'null',
      PROFILE_MODE: 'shop',
    },
    baseProfile
  );
  assert.deepEqual(overridden, {
    name: 'Cabinet Médical',
    role: 'Santé',
    company: '',
    email: '',
    bookingUrl: '',
    mode: 'shop',
  });

  // Single PERSONAL_JSON env var overrides personal.json, while individual PROFILE_* wins over PERSONAL_JSON
  const fromJsonOnly = resolveProfileFromEnv(
    {
      PERSONAL_JSON: JSON.stringify({
        name: 'Clinique Horizon',
        role: 'Médecine',
        company: 'Horizon',
        email: null,
        bookingUrl: '',
        mode: 'shop',
      }),
    },
    baseProfile
  );
  assert.deepEqual(fromJsonOnly, {
    name: 'Clinique Horizon',
    role: 'Médecine',
    company: 'Horizon',
    email: '',
    bookingUrl: '',
    mode: 'shop',
  });

  const b64Personal = Buffer.from(JSON.stringify({ name: 'B64 Profil', email: '' }), 'utf8').toString('base64');
  const fromB64PlusOverride = resolveProfileFromEnv(
    {
      PERSONAL_JSON_BASE64: b64Personal,
      PROFILE_ROLE: 'Prioritaire',
    },
    baseProfile
  );
  assert.equal(fromB64PlusOverride.name, 'B64 Profil');
  assert.equal(fromB64PlusOverride.email, '');
  assert.equal(fromB64PlusOverride.role, 'Prioritaire');
});

test('resolveScheduleFromEnv merges partial SCHEDULE_JSON / SCHEDULE_JSON_BASE64 and ignores invalid JSON', () => {
  const custom = resolveScheduleFromEnv(
    {
      SCHEDULE_JSON: JSON.stringify({
        timezone: 'America/Toronto',
        days: { 6: { enabled: true, start: '10:00', end: '14:00' } },
        lunchBreak: { enabled: false },
        bufferMinutes: 15,
      }),
    },
    TEST_SCHEDULE
  );
  assert.equal(custom.timezone, 'America/Toronto');
  assert.deepEqual(custom.days[6], { enabled: true, start: '10:00', end: '14:00' });
  assert.deepEqual(custom.days[1], TEST_SCHEDULE.days[1]);
  assert.equal(custom.lunchBreak.enabled, false);
  assert.equal(custom.lunchBreak.start, TEST_SCHEDULE.lunchBreak.start);
  assert.equal(custom.bufferMinutes, 15);
  assert.equal(resolveEffectiveTimezone({ TIMEZONE: 'Europe/London' }, custom), 'Europe/London');
  assert.equal(resolveEffectiveTimezone({}, custom), 'America/Toronto');

  const b64 = Buffer.from(JSON.stringify({ timezone: 'Asia/Tokyo' }), 'utf8').toString('base64');
  assert.equal(resolveScheduleFromEnv({ SCHEDULE_JSON_BASE64: b64 }, TEST_SCHEDULE).timezone, 'Asia/Tokyo');

  // Malformed JSON safely returns baseSchedule
  assert.deepEqual(resolveScheduleFromEnv({ SCHEDULE_JSON: '{bad json' }, TEST_SCHEDULE), TEST_SCHEDULE);
});

test('resolveScheduleFromEnv supports granular SCHEDULE_* env vars, French/English day suffixes, lunches, and closures', () => {
  // 1. Work days range + French hour syntax + per-day overrides (EN & FR suffixes + off)
  const resolved = resolveScheduleFromEnv(
    {
      SCHEDULE_TIMEZONE: 'Indian/Reunion',
      TIMEZONE: 'Europe/Paris',
      SCHEDULE_WORK_DAYS: 'tue-fri',
      SCHEDULE_HOURS: '08h30-17h30',
      SCHEDULE_HOURS_FRI: '09:00-13:00',
      SCHEDULE_START_MAR: '08:00',
      SCHEDULE_DAY_SAT: 'true',
      SCHEDULE_HOURS_SAM: '10:00-12:00',
      SCHEDULE_LUNCH_HOURS: '12:30-13:30',
      SCHEDULE_LUNCH_LABEL: 'Pause midi',
      SCHEDULE_LUNCH_HOURS_JEU: '12:00-12:30',
      SCHEDULE_LUNCH_ENABLED_MER: 'false',
      SCHEDULE_LUNCH_HOURS_FRI: 'off',
      SCHEDULE_BUFFER_MINUTES: '10',
      SCHEDULE_CLOSURES: '12-25|Noël|annual; 2026-08-01..2026-08-15|Congés été|vacation',
    },
    TEST_SCHEDULE
  );

  // Specific SCHEDULE_TIMEZONE overrides generic TIMEZONE
  assert.equal(resolved.timezone, 'Indian/Reunion');
  assert.equal(
    resolveEffectiveTimezone({ TIMEZONE: 'Europe/Paris', SCHEDULE_TIMEZONE: 'Indian/Reunion' }, resolved),
    'Indian/Reunion'
  );

  // Monday disabled (not in tue-fri), Tuesday-Thursday active, Friday shortened, Saturday enabled via suffix
  assert.deepEqual(resolved.days[1], { enabled: false, start: '08:30', end: '17:30' });
  assert.deepEqual(resolved.days[2], { enabled: true, start: '08:00', end: '17:30' });
  assert.deepEqual(resolved.days[3], { enabled: true, start: '08:30', end: '17:30' });
  assert.deepEqual(resolved.days[4], { enabled: true, start: '08:30', end: '17:30' });
  assert.deepEqual(resolved.days[5], { enabled: true, start: '09:00', end: '13:00' });
  assert.deepEqual(resolved.days[6], { enabled: true, start: '10:00', end: '12:00' });
  assert.deepEqual(resolved.days[0], { enabled: false, start: '08:30', end: '17:30' });

  // Lunch global + per-day FR/EN overrides
  assert.equal(resolved.lunchBreak.enabled, true);
  assert.equal(resolved.lunchBreak.start, '12:30');
  assert.equal(resolved.lunchBreak.end, '13:30');
  assert.equal(resolved.lunchBreak.label, 'Pause midi');
  assert.deepEqual(resolved.lunchBreak.days?.[4], { enabled: true, start: '12:00', end: '12:30' });
  assert.deepEqual(resolved.lunchBreak.days?.[3], { enabled: false });
  assert.deepEqual(resolved.lunchBreak.days?.[5], { enabled: false });

  // Buffer and compact closures
  assert.equal(resolved.bufferMinutes, 10);
  assert.deepEqual(resolved.closures, [
    { startDate: '12-25', label: 'Noël', annual: true },
    { startDate: '2026-08-01', endDate: '2026-08-15', label: 'Congés été', type: 'vacation' },
  ]);

  // 2. Wrap-around work days list & "off" closing an enabled day & "none" clearing closures
  const wrapSchedule = resolveScheduleFromEnv(
    {
      SCHEDULE_JSON: JSON.stringify({
        bufferMinutes: 20,
        closures: [{ startDate: '2026-05-01', label: '1er mai', type: 'holiday' }],
      }),
      SCHEDULE_WORK_DAYS: 'ven-lun',
      SCHEDULE_HOURS_MON: 'repos',
      SCHEDULE_BUFFER_MINUTES: '5',
      SCHEDULE_CLOSURES: 'none',
    },
    TEST_SCHEDULE
  );
  assert.equal(wrapSchedule.days[5].enabled, true);
  assert.equal(wrapSchedule.days[6].enabled, true);
  assert.equal(wrapSchedule.days[0].enabled, true);
  assert.equal(wrapSchedule.days[1].enabled, false); // Closed explicitly via SCHEDULE_HOURS_MON="repos"
  assert.equal(wrapSchedule.days[2].enabled, false);
  assert.equal(wrapSchedule.bufferMinutes, 5); // SCHEDULE_* overrides SCHEDULE_JSON
  assert.deepEqual(wrapSchedule.closures, []);

  // 3. Explicit "none" work days disables all days, while JSON array syntax works in SCHEDULE_CLOSURES
  const closedAll = resolveScheduleFromEnv(
    {
      SCHEDULE_WORK_DAYS: 'none',
      SCHEDULE_CLOSURES: JSON.stringify([{ startDate: '2026-11-11', label: 'Armistice', type: 'holiday' }]),
    },
    TEST_SCHEDULE
  );
  for (const d of [0, 1, 2, 3, 4, 5, 6] as const) {
    assert.equal(closedAll.days[d].enabled, false);
  }
  assert.deepEqual(closedAll.closures, [{ startDate: '2026-11-11', label: 'Armistice', type: 'holiday' }]);
});

test('computePresetDateTime resolves weekend, weekday shifts, closures, and now strictly in target timezone', () => {
  // Instant: 2026-11-14T08:30:00Z -> Saturday 09:30 in Europe/Paris, Friday 22:30 in Pacific/Honolulu!
  const instant = new Date('2026-11-14T08:30:00Z');

  // In Honolulu (Friday Nov 13), "weekend" should pick Saturday Nov 14 (tomorrow in Honolulu), NOT Nov 21!
  assert.deepEqual(
    computePresetDateTime('weekend', instant, '2026-11-13', 'Pacific/Honolulu'),
    { dateStr: '2026-11-14', timeStr: '14:30' }
  );

  // In Paris (already Saturday Nov 14), "weekend" picks next Saturday Nov 21
  assert.deepEqual(
    computePresetDateTime('weekend', instant, '2026-11-14', 'Europe/Paris'),
    { dateStr: '2026-11-21', timeStr: '14:30' }
  );

  // Weekday preset on Saturday 2026-11-14 shifts +2 days -> Monday 2026-11-16
  assert.deepEqual(
    computePresetDateTime('morning', instant, '2026-11-14', 'Europe/Paris'),
    { dateStr: '2026-11-16', timeStr: '10:00' }
  );

  // Weekday preset on Sunday 2026-11-15 shifts +1 day -> Monday 2026-11-16
  assert.deepEqual(
    computePresetDateTime('lunch', instant, '2026-11-15', 'Pacific/Honolulu'),
    { dateStr: '2026-11-16', timeStr: '12:45' }
  );

  // Weekday preset on Wednesday stays on Wednesday
  assert.deepEqual(
    computePresetDateTime('evening', instant, '2026-11-18', 'Indian/Reunion'),
    { dateStr: '2026-11-18', timeStr: '20:30' }
  );

  // Closure preset picks upcoming closure date at 10:00
  assert.deepEqual(
    computePresetDateTime('closure', instant, '2026-11-14', 'Europe/Paris', '2026-12-25'),
    { dateStr: '2026-12-25', timeStr: '10:00' }
  );

  // "now" returns exact zoned date & time in target timezone
  assert.deepEqual(
    computePresetDateTime('now', instant, '2026-11-14', 'Pacific/Honolulu'),
    { dateStr: '2026-11-13', timeStr: '22:30' }
  );

  // Schedule-aware: when Monday is disabled (Tue-Fri schedule), Saturday + "morning" skips Monday 2026-11-16 -> Tuesday 2026-11-17
  const tueToFriSchedule = {
    ...TEST_SCHEDULE,
    days: {
      ...TEST_SCHEDULE.days,
      1: { enabled: false, start: '09:00', end: '18:00' },
    },
  };
  assert.deepEqual(
    computePresetDateTime('morning', instant, '2026-11-14', 'Europe/Paris', null, tueToFriSchedule),
    { dateStr: '2026-11-17', timeStr: '10:00' }
  );

  // Schedule-aware: if Saturday is a working day and Sunday is closed, "weekend" picks Sunday 2026-11-22
  const satOpenSchedule = {
    ...TEST_SCHEDULE,
    days: {
      ...TEST_SCHEDULE.days,
      6: { enabled: true, start: '09:00', end: '13:00' },
      0: { enabled: false, start: '09:00', end: '18:00' },
    },
  };
  assert.deepEqual(
    computePresetDateTime('weekend', instant, '2026-11-14', 'Europe/Paris', null, satOpenSchedule),
    { dateStr: '2026-11-22', timeStr: '14:30' }
  );
});

test('createDateInTimezone falls back safely on empty or malformed date/time strings', () => {
  const before = Date.now();
  const emptyInputs = createDateInTimezone('', '', 'Europe/Paris');
  const malformedInputs = createDateInTimezone('invalid-date', '99:99', 'Indian/Reunion');
  const after = Date.now();

  for (const d of [emptyInputs, malformedInputs]) {
    assert.ok(Number.isFinite(d.getTime()), 'Date must be finite (no Invalid Date / RangeError)');
    assert.ok(d.getFullYear() >= 2024, `Year must not jump back to 1900 (got ${d.getFullYear()})`);
    // Should be within a reasonable window around now (accounting for TZ offset calculation within ~24h)
    assert.ok(
      d.getTime() >= before - 24 * 60 * 60 * 1000 && d.getTime() <= after + 24 * 60 * 60 * 1000,
      `Fallback date ${d.toISOString()} should stay close to current time`
    );
  }
});

test('exceptional openings allow working on a disabled weekday (e.g. Monday 14/12), honor closures (17/12), and preserve 1st-priority active meetings', () => {
  const tz = 'Europe/Paris';
  const scheduleExceptionWeek: ScheduleConfig = {
    timezone: tz,
    days: {
      1: { enabled: false, start: '08:30', end: '17:30' }, // Normally off on Mondays
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '08:30', end: '17:30' },
      0: { enabled: false, start: '08:30', end: '17:30' },
    },
    lunchBreak: {
      enabled: true,
      start: '12:30',
      end: '13:30',
      label: 'Pause déjeuner',
    },
    bufferMinutes: 0,
    openings: [
      {
        startDate: '2026-12-14',
        start: '08:30',
        end: '17:30',
        label: 'Lundi travaillé exceptionnel',
      },
    ],
    closures: [
      {
        startDate: '2026-12-17',
        label: 'Congé exceptionnel',
        type: 'vacation',
      },
    ],
  };

  assert.equal(getOpeningForDate('2026-12-14', scheduleExceptionWeek)?.label, 'Lundi travaillé exceptionnel');
  assert.equal(getOpeningForDate('2026-12-07', scheduleExceptionWeek), null);
  assert.equal(getEffectiveDaySchedule('2026-12-07', scheduleExceptionWeek).enabled, false);
  assert.equal(getEffectiveDaySchedule('2026-12-14', scheduleExceptionWeek).enabled, true);

  // Sunday 13/12 afternoon -> next work start lands on Monday 14/12 (next calendar week -> includes date)
  const sunDec13 = createDateInTimezone('2026-12-13', '15:00', tz);
  assert.equal(getNextWorkStart(sunDec13, scheduleExceptionWeek, tz, []).text, 'lundi 14/12 à 08h30');

  // Regular disabled weekday Monday 07/12 at 10:00 -> HOLIDAY ("Jour off" / "Day off") in person mode; OFF_HOURS in shop mode; weekend stays OFF_HOURS
  const monDec07 = createDateInTimezone('2026-12-07', '10:00', tz);
  const monDec07PersonFr = calculateAvailability(monDec07, scheduleExceptionWeek, [], undefined, tz, 'fr', 'person');
  assert.equal(monDec07PersonFr.status, 'HOLIDAY');
  assert.equal(monDec07PersonFr.title, 'Jour off');
  const monDec07PersonEn = calculateAvailability(monDec07, scheduleExceptionWeek, [], undefined, tz, 'en', 'person');
  assert.equal(monDec07PersonEn.status, 'HOLIDAY');
  assert.equal(monDec07PersonEn.title, 'Day off');
  const monDec07Shop = calculateAvailability(monDec07, scheduleExceptionWeek, [], undefined, tz, 'fr', 'shop');
  assert.equal(monDec07Shop.status, 'OFF_HOURS');
  assert.equal(monDec07Shop.title, 'Fermé');
  assert.equal(calculateAvailability(sunDec13, scheduleExceptionWeek, [], undefined, tz, 'fr', 'person').status, 'OFF_HOURS');

  // Exceptional Monday 14/12 at 10:00 without meetings -> AVAILABLE
  const monDec14Morning = createDateInTimezone('2026-12-14', '10:00', tz);
  const monDec14Avail = calculateAvailability(monDec14Morning, scheduleExceptionWeek, [], undefined, tz);
  assert.equal(monDec14Avail.status, 'AVAILABLE');
  assert.equal(monDec14Avail.subtitle, "Jusqu'à 12h30 (pause)");

  // Timed meeting on Monday 14/12 (10:00-11:00) keeps 1st priority over opening
  const timedMonEvent: CalendarEvent[] = [
    {
      id: 'mon-10h',
      title: 'Point client',
      start: createDateInTimezone('2026-12-14', '10:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-14', '11:00', tz).toISOString(),
      isBusy: true,
      calendarLabel: 'Pro',
    },
  ];
  const monDec14Busy = calculateAvailability(
    createDateInTimezone('2026-12-14', '10:15', tz),
    scheduleExceptionWeek,
    timedMonEvent,
    undefined,
    tz
  );
  assert.equal(monDec14Busy.status, 'BUSY');
  assert.equal(monDec14Busy.subtitle, 'Libre à 11h00');

  // Overlapping all-day event (Perso) + timed meeting (Pro) puts timed meeting label first
  const mixedMonEvents: CalendarEvent[] = [
    {
      id: 'mon-allday-perso',
      title: 'Formation journée',
      start: createDateInTimezone('2026-12-14', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-14',
      allDayEndDate: '2026-12-15',
      isBusy: true,
      calendarLabel: 'Perso',
    },
    ...timedMonEvent,
  ];
  const monMixedBusy = calculateAvailability(
    createDateInTimezone('2026-12-14', '10:15', tz),
    scheduleExceptionWeek,
    mixedMonEvents,
    undefined,
    tz
  );
  assert.equal(monMixedBusy.status, 'BUSY');
  assert.equal(monMixedBusy.activeCalendarLabel, 'Pro • Perso');

  // Wednesday 16/12 evening -> skips Thursday 17/12 closure -> Friday 18/12 at 08:30
  const wedDec16Evening = createDateInTimezone('2026-12-16', '19:00', tz);
  assert.equal(getNextWorkStart(wedDec16Evening, scheduleExceptionWeek, tz, []).text, 'vendredi à 08h30');

  // Thursday 17/12 at 10:00 without meetings -> HOLIDAY ("En congés (Congé exceptionnel)", Reprise vendredi à 08h30)
  const thuDec17Morning = createDateInTimezone('2026-12-17', '10:00', tz);
  const thuClosureResult = calculateAvailability(thuDec17Morning, scheduleExceptionWeek, [], undefined, tz);
  assert.equal(thuClosureResult.status, 'HOLIDAY');
  assert.equal(thuClosureResult.title, 'En congés (Congé exceptionnel)');
  assert.equal(thuClosureResult.subtitle, 'Reprise vendredi à 08h30');

  // Timed meeting during Thursday 17/12 closure STILL takes 1st priority!
  const thuTimedEvent: CalendarEvent[] = [
    {
      id: 'thu-urgent',
      title: 'Urgence',
      start: createDateInTimezone('2026-12-17', '09:30', tz).toISOString(),
      end: createDateInTimezone('2026-12-17', '10:30', tz).toISOString(),
      isBusy: true,
    },
  ];
  const thuBusyResult = calculateAvailability(thuDec17Morning, scheduleExceptionWeek, thuTimedEvent, undefined, tz);
  assert.equal(thuBusyResult.status, 'BUSY');
  assert.equal(thuBusyResult.subtitle, 'Libre à 10h30');

  // Upcoming openings & simulator preset "opening"
  const upcomingOpenings = getUpcomingOpenings(sunDec13, scheduleExceptionWeek, tz, 14, 'fr');
  assert.deepEqual(upcomingOpenings, [
    {
      startDate: '2026-12-14',
      endDate: '2026-12-14',
      start: '08:30',
      end: '17:30',
      label: 'Lundi travaillé exceptionnel',
      isCurrent: false,
    },
  ]);

  assert.deepEqual(
    computePresetDateTime('opening', sunDec13, '2026-12-13', tz, null, scheduleExceptionWeek, '2026-12-14'),
    { dateStr: '2026-12-14', timeStr: '10:00' }
  );

  // Weekday preset starting from Sunday Dec 13 selects exceptional opening Monday Dec 14!
  assert.deepEqual(
    computePresetDateTime('morning', sunDec13, '2026-12-13', tz, null, scheduleExceptionWeek),
    { dateStr: '2026-12-14', timeStr: '10:00' }
  );
});

test('resolveScheduleFromEnv parses SCHEDULE_OPENINGS in compact and JSON formats', () => {
  const fromCompact = resolveScheduleFromEnv(
    {
      SCHEDULE_WORK_DAYS: 'tue-fri',
      SCHEDULE_OPENINGS: '2026-12-14|08:30-17:30|Travail exceptionnel',
      SCHEDULE_CLOSURES: '2026-12-17|Congé exceptionnel|vacation',
    },
    TEST_SCHEDULE
  );
  assert.equal(fromCompact.days[1].enabled, false);
  assert.deepEqual(fromCompact.openings, [
    {
      startDate: '2026-12-14',
      start: '08:30',
      end: '17:30',
      label: 'Travail exceptionnel',
    },
  ]);
  assert.deepEqual(fromCompact.closures, [
    {
      startDate: '2026-12-17',
      label: 'Congé exceptionnel',
      type: 'vacation',
    },
  ]);

  const cleared = resolveScheduleFromEnv({ SCHEDULE_OPENINGS: 'none' }, fromCompact);
  assert.deepEqual(cleared.openings, []);
});

test('getNextWorkStart includes date whenever resumption falls in a different calendar week (e.g. Wed 02/12 -> Tue 08/12)', () => {
  const tz = 'Europe/Paris';
  const tueWedSchedule: ScheduleConfig = {
    timezone: tz,
    days: {
      1: { enabled: false, start: '08:30', end: '17:30' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: false, start: '08:30', end: '17:30' },
      5: { enabled: false, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '08:30', end: '17:30' },
      0: { enabled: false, start: '08:30', end: '17:30' },
    },
    lunchBreak: { enabled: true, start: '12:30', end: '13:30', label: 'Pause déjeuner' },
    bufferMinutes: 0,
  };

  // Wednesday 02/12 at 18:30 -> next Tuesday is 08/12 (next week, offset 6) -> includes date!
  const wedDec02Evening = createDateInTimezone('2026-12-02', '18:30', tz);
  assert.equal(
    calculateAvailability(wedDec02Evening, tueWedSchedule, [], undefined, tz, 'fr').subtitle,
    'Reprise mardi 08/12 à 08h30'
  );
  assert.equal(
    calculateAvailability(wedDec02Evening, tueWedSchedule, [], undefined, tz, 'en').subtitle,
    'Back Tuesday 12/08 at 08:30'
  );

  // Tuesday 01/12 at 18:30 -> Wednesday 02/12 (same week) -> no date needed!
  const tueDec01Evening = createDateInTimezone('2026-12-01', '18:30', tz);
  assert.equal(
    calculateAvailability(tueDec01Evening, tueWedSchedule, [], undefined, tz, 'fr').subtitle,
    'Reprise mercredi à 08h30'
  );
});

test('parseCalendarScheduleDirective matches explicit tags cleanly, preserves optional suffix labels, and avoids false positives', () => {
  assert.deepEqual(parseCalendarScheduleDirective('[Travail]'), {
    kind: 'opening',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Travail] Permanence secrétariat'), {
    kind: 'opening',
    label: 'Permanence secrétariat',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Ouvert] Spécial décembre'), {
    kind: 'opening',
    label: 'Spécial décembre',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[DispoLive: Travail]'), {
    kind: 'opening',
  });
  assert.deepEqual(parseCalendarScheduleDirective('#DispoLive-Ouvert'), {
    kind: 'opening',
  });
  assert.deepEqual(parseCalendarScheduleDirective('DispoLive: Travail'), {
    kind: 'opening',
  });

  assert.deepEqual(parseCalendarScheduleDirective('[Congés] Vacances famille'), {
    kind: 'closure',
    type: 'vacation',
    label: 'Vacances famille',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Off]'), {
    kind: 'closure',
    type: 'vacation',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[DispoLive: Fermé]'), {
    kind: 'closure',
    type: 'vacation',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Férié] Saint-Éloi'), {
    kind: 'closure',
    type: 'holiday',
    label: 'Saint-Éloi',
  });

  // Exact standalone labels (^Libellé$) match without brackets
  assert.deepEqual(parseCalendarScheduleDirective('Off'), {
    kind: 'closure',
    type: 'vacation',
  });
  assert.deepEqual(parseCalendarScheduleDirective('Congés'), {
    kind: 'closure',
    type: 'vacation',
  });
  assert.deepEqual(parseCalendarScheduleDirective('Férié'), {
    kind: 'closure',
    type: 'holiday',
  });
  assert.deepEqual(parseCalendarScheduleDirective('Travail'), {
    kind: 'opening',
  });
  assert.deepEqual(parseCalendarScheduleDirective('Ouvert'), {
    kind: 'opening',
  });

  // Ordinary event titles must never false-positive
  assert.equal(parseCalendarScheduleDirective('Réunion de travail'), null);
  assert.equal(parseCalendarScheduleDirective('Congés Jean'), null);
  assert.equal(parseCalendarScheduleDirective('Offboarding client'), null);
  assert.equal(parseCalendarScheduleDirective('Point [Projet] travail'), null);
  assert.equal(parseCalendarScheduleDirective('Formation'), null);
});

test('applyCalendarScheduleDirectives supports [Travail] (free/busy, modal hours) and [Congés]/[Off] directly from agenda with 1st-priority meetings', () => {
  const tz = 'Europe/Paris';
  const baseScheduleTueFri: ScheduleConfig = {
    timezone: tz,
    days: {
      // Monday uses inactive default 09:00-18:00 placeholder while Tue-Fri are 08:30-17:30
      1: { enabled: false, start: '09:00', end: '18:00' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '09:00', end: '18:00' },
      0: { enabled: false, start: '09:00', end: '18:00' },
    },
    lunchBreak: {
      enabled: true,
      start: '12:30',
      end: '13:30',
      label: 'Pause déjeuner',
    },
    bufferMinutes: 0,
  };

  const agendaEvents: CalendarEvent[] = [
    // Monday 2026-12-14 timed [Travail] marked Free (isBusy: false) without extra label
    {
      id: 'cal-open-dec14',
      title: '[Travail]',
      start: createDateInTimezone('2026-12-14', '08:30', tz).toISOString(),
      end: createDateInTimezone('2026-12-14', '17:30', tz).toISOString(),
      isBusy: false,
      calendarId: 'pro',
      calendarLabel: 'Pro',
    },
    // Real meeting on Monday 2026-12-14 (10:00-11:00)
    {
      id: 'real-mon-meeting',
      title: 'Comité confidentiel',
      start: createDateInTimezone('2026-12-14', '10:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-14', '11:00', tz).toISOString(),
      isBusy: true,
      calendarId: 'pro',
      calendarLabel: 'Pro',
    },
    // Thursday 2026-12-17 all-day [Congés] without extra label
    {
      id: 'cal-close-dec17',
      title: '[Congés]',
      start: createDateInTimezone('2026-12-17', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-18', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: true,
      calendarId: 'pro',
      calendarLabel: 'Pro',
    },
    // Short partial-day [Off] on Tuesday 2026-12-15 (< 6h -> only blocks 14:00-16:00)
    {
      id: 'cal-short-off-dec15',
      title: '[Off] Rendez-vous médical privé',
      start: createDateInTimezone('2026-12-15', '14:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-15', '16:00', tz).toISOString(),
      isBusy: false, // Even if marked free in calendar, short [Off] blocks those hours
      calendarId: 'perso',
      calendarLabel: 'Perso',
    },
  ];

  const applied = applyCalendarScheduleDirectives(baseScheduleTueFri, agendaEvents, tz);
  assert.equal(applied.derivedOpeningsCount, 1);
  assert.equal(applied.derivedClosuresCount, 1);
  assert.deepEqual(applied.schedule.openings, [
    {
      startDate: '2026-12-14',
      start: '08:30',
      end: '17:30',
      fromCalendar: true,
    },
  ]);
  assert.deepEqual(applied.schedule.closures, [
    {
      startDate: '2026-12-17',
      type: 'vacation',
      fromCalendar: true,
    },
  ]);
  // Remaining events keep only real meeting + short <6h [Off] block
  assert.equal(applied.events.length, 2);

  // Idempotent when re-applied
  const appliedTwice = applyCalendarScheduleDirectives(applied.schedule, applied.events, tz);
  assert.equal(appliedTwice.derivedOpeningsCount, 0);
  assert.equal(appliedTwice.derivedClosuresCount, 0);

  // Sunday 13/12 evening -> next work start lands on Monday 14/12 (next week -> includes date)
  assert.equal(
    getNextWorkStart(createDateInTimezone('2026-12-13', '16:00', tz), baseScheduleTueFri, tz, agendaEvents).text,
    'lundi 14/12 à 08h30'
  );

  // Monday 14/12 at 09:15 (outside 10:00 meeting) -> AVAILABLE until 10h00, only 1 RDV today (NOT 2!)
  const monAvailable = calculateAvailability(
    createDateInTimezone('2026-12-14', '09:15', tz),
    baseScheduleTueFri,
    agendaEvents,
    undefined,
    tz
  );
  assert.equal(monAvailable.status, 'AVAILABLE');
  assert.equal(monAvailable.subtitle, "Jusqu'à 10h00");
  assert.equal(monAvailable.todayAppointmentsCount, 1);

  // Monday 14/12 at 10:15 (during meeting) -> BUSY at 1st priority!
  const monBusy = calculateAvailability(
    createDateInTimezone('2026-12-14', '10:15', tz),
    baseScheduleTueFri,
    agendaEvents,
    undefined,
    tz
  );
  assert.equal(monBusy.status, 'BUSY');
  assert.equal(monBusy.subtitle, 'Libre à 11h00');

  // Tuesday 15/12: 10:00 is AVAILABLE (morning untouched by 2h [Off]), 14:30 is BUSY until 16h00
  assert.equal(
    calculateAvailability(createDateInTimezone('2026-12-15', '10:00', tz), baseScheduleTueFri, agendaEvents, undefined, tz).status,
    'AVAILABLE'
  );
  const tueAfternoonOff = calculateAvailability(
    createDateInTimezone('2026-12-15', '14:30', tz),
    baseScheduleTueFri,
    agendaEvents,
    undefined,
    tz
  );
  assert.equal(tueAfternoonOff.status, 'BUSY');
  assert.equal(tueAfternoonOff.subtitle, 'Libre à 16h00');

  // Thursday 17/12 at 10:00 -> HOLIDAY ("En congés" for person, "Fermeture exceptionnelle" for shop), 0 RDV count
  const thuClosure = calculateAvailability(
    createDateInTimezone('2026-12-17', '10:00', tz),
    baseScheduleTueFri,
    agendaEvents,
    undefined,
    tz
  );
  assert.equal(thuClosure.status, 'HOLIDAY');
  assert.equal(thuClosure.title, 'En congés');
  assert.equal(thuClosure.subtitle, 'Reprise vendredi à 08h30');
  assert.equal(thuClosure.todayAppointmentsCount, 0);

  const thuClosureShop = calculateAvailability(
    createDateInTimezone('2026-12-17', '10:00', tz),
    baseScheduleTueFri,
    agendaEvents,
    undefined,
    tz,
    'fr',
    'shop'
  );
  assert.equal(thuClosureShop.title, 'Fermeture exceptionnelle');

  // English localization on calendar-derived closure & upcoming openings/closures without redundant labels/hours
  const thuClosureEn = calculateAvailability(
    createDateInTimezone('2026-12-17', '10:00', tz),
    baseScheduleTueFri,
    agendaEvents,
    undefined,
    tz,
    'en'
  );
  assert.equal(thuClosureEn.title, 'On leave');

  // Optional reason on calendar opening/closure stays appended in parentheses after the base status
  const labeledDirectivesEvents: CalendarEvent[] = [
    {
      id: 'open-labeled',
      title: '[Travail] Changement jour off',
      start: createDateInTimezone('2026-12-14', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-14',
      allDayEndDate: '2026-12-15',
      isBusy: false,
    },
    {
      id: 'close-labeled',
      title: '[Congés] AM',
      start: createDateInTimezone('2026-12-03', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-05', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-03',
      allDayEndDate: '2026-12-05',
      isBusy: false,
    },
  ];
  const openLabeledAvail = calculateAvailability(
    createDateInTimezone('2026-12-14', '10:00', tz),
    baseScheduleTueFri,
    labeledDirectivesEvents,
    undefined,
    tz
  );
  assert.equal(openLabeledAvail.status, 'AVAILABLE');
  assert.equal(openLabeledAvail.title, 'Disponible (Changement jour off)');

  const openLabeledShop = calculateAvailability(
    createDateInTimezone('2026-12-14', '10:00', tz),
    baseScheduleTueFri,
    labeledDirectivesEvents,
    undefined,
    tz,
    'fr',
    'shop'
  );
  assert.equal(openLabeledShop.title, 'Ouvert (Changement jour off)');

  const closeLabeledAvail = calculateAvailability(
    createDateInTimezone('2026-12-03', '10:00', tz),
    baseScheduleTueFri,
    labeledDirectivesEvents,
    undefined,
    tz
  );
  assert.equal(closeLabeledAvail.status, 'HOLIDAY');
  assert.equal(closeLabeledAvail.title, 'En congés (AM)');

  const openingsUpcoming = getUpcomingOpenings(
    createDateInTimezone('2026-12-13', '16:00', tz),
    applied.schedule,
    tz,
    7,
    'en'
  );
  assert.equal(openingsUpcoming[0]?.label, '');
  assert.equal(openingsUpcoming[0]?.isAllDay, true);

  const closuresUpcoming = getUpcomingClosures(
    createDateInTimezone('2026-12-13', '16:00', tz),
    applied.schedule,
    tz,
    7,
    'fr'
  );
  assert.equal(closuresUpcoming[0]?.label, '');

  // All-day [Travail] on Monday with placeholder 09:00-18:00 infers modal Tue-Fri hours (08:30-17:30) and omits default label
  const allDayOpeningEvents: CalendarEvent[] = [
    {
      id: 'allday-work',
      title: '[Travail]',
      start: createDateInTimezone('2026-12-14', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-14',
      allDayEndDate: '2026-12-15',
      isBusy: false,
    },
  ];
  const allDayApplied = applyCalendarScheduleDirectives(baseScheduleTueFri, allDayOpeningEvents, tz);
  assert.deepEqual(getEffectiveDaySchedule('2026-12-14', allDayApplied.schedule), {
    enabled: true,
    start: '08:30',
    end: '17:30',
    opening: {
      startDate: '2026-12-14',
      fromCalendar: true,
    },
  });
  const allDayUpcoming = getUpcomingOpenings(
    createDateInTimezone('2026-12-13', '16:00', tz),
    allDayApplied.schedule,
    tz,
    7,
    'fr'
  );
  assert.equal(allDayUpcoming[0]?.isAllDay, true);
  assert.equal(allDayUpcoming[0]?.label, '');

  // Upcoming slots and calendar summaries never leak or count directive events
  const slots = getAnonymizedUpcomingSlots(agendaEvents, createDateInTimezone('2026-12-14', '08:00', tz), 8, baseScheduleTueFri, tz);
  assert.equal(slots.length, 2); // Only real-mon-meeting and short <6h [Off]
  const summaries = getCalendarSummaries(
    createDateInTimezone('2026-12-14', '10:15', tz),
    agendaEvents,
    baseScheduleTueFri,
    tz,
    [{ id: 'pro', label: 'Pro' }]
  );
  assert.equal(summaries.find(s => s.id === 'pro')?.todayAppointmentsCount, 1);
});

test('parseCalendarScheduleDirective supports inline hours and descriptive suffixes while ignoring cancelled directives', () => {
  assert.deepEqual(parseCalendarScheduleDirective('[Travail 09:00-13:00]'), {
    kind: 'opening',
    start: '09:00',
    end: '13:00',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Travail 09:00-13:00] Matinée'), {
    kind: 'opening',
    start: '09:00',
    end: '13:00',
    label: 'Matinée',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Ouvert - Matin 8h30 à 12h30]'), {
    kind: 'opening',
    label: 'Matin 8h30 à 12h30',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Travail - Rattrapage]'), {
    kind: 'opening',
    label: 'Rattrapage',
  });
  assert.deepEqual(parseCalendarScheduleDirective('[Off - RTT]'), {
    kind: 'closure',
    type: 'vacation',
    label: 'RTT',
  });
  assert.deepEqual(parseCalendarScheduleDirective('#DispoLive-Travail Permanence'), {
    kind: 'opening',
    label: 'Permanence',
  });

  const tz = 'Indian/Reunion';
  const baseTueFri: ScheduleConfig = {
    ...DEFAULT_SCHEDULE,
    timezone: tz,
    days: {
      0: { enabled: false, start: '08:30', end: '17:30' },
      1: { enabled: false, start: '08:30', end: '17:30' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '08:30', end: '17:30' },
    },
  };

  const applied = applyCalendarScheduleDirectives(
    baseTueFri,
    [
      {
        id: 'mon-half',
        title: '[Travail 09:00-13:00] Matinée',
        start: createDateInTimezone('2026-12-14', '00:00', tz).toISOString(),
        end: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
        isAllDay: true,
        allDayStartDate: '2026-12-14',
        allDayEndDate: '2026-12-15',
        isBusy: false,
      },
      {
        id: 'thu-cancelled',
        title: '[Off]',
        start: createDateInTimezone('2026-12-17', '00:00', tz).toISOString(),
        end: createDateInTimezone('2026-12-18', '00:00', tz).toISOString(),
        isAllDay: true,
        allDayStartDate: '2026-12-17',
        allDayEndDate: '2026-12-18',
        isBusy: false,
        isCancelled: true,
      },
    ],
    tz
  );

  assert.equal(applied.derivedOpeningsCount, 1);
  assert.equal(applied.derivedClosuresCount, 0);
  assert.equal(applied.schedule.openings?.[0].start, '09:00');
  assert.equal(applied.schedule.openings?.[0].end, '13:00');
  assert.equal(applied.schedule.openings?.[0].label, 'Matinée');

  const partialUpcoming = getUpcomingOpenings(
    createDateInTimezone('2026-12-13', '16:00', tz),
    applied.schedule,
    tz,
    7,
    'fr'
  );
  assert.equal(partialUpcoming[0]?.isAllDay, undefined);
  assert.equal(partialUpcoming[0]?.label, 'Matinée');

  assert.equal(
    calculateAvailability(createDateInTimezone('2026-12-14', '10:00', tz), applied.schedule, applied.events, undefined, tz).status,
    'AVAILABLE'
  );
  assert.equal(
    calculateAvailability(createDateInTimezone('2026-12-14', '14:00', tz), applied.schedule, applied.events, undefined, tz).status,
    'OFF_HOURS'
  );
});

test('applyCalendarScheduleDirectives supports Outlook OOF and WORKINGELSEWHERE when titles are masked', () => {
  const tz = 'Indian/Reunion';
  const baseTueFri: ScheduleConfig = {
    ...DEFAULT_SCHEDULE,
    timezone: tz,
    days: {
      0: { enabled: false, start: '08:30', end: '17:30' },
      1: { enabled: false, start: '08:30', end: '17:30' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '08:30', end: '17:30' },
    },
  };

  const maskedOutlookEvents: CalendarEvent[] = [
    // Monday 14/12: WORKINGELSEWHERE on normally disabled Monday -> opens day
    {
      id: 'outlook-we-mon',
      title: 'Travaille ailleurs',
      start: createDateInTimezone('2026-12-14', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-14',
      allDayEndDate: '2026-12-15',
      isBusy: false,
      msBusyStatus: 'WORKINGELSEWHERE',
    },
    // Tuesday 15/12: WORKINGELSEWHERE on normally working Tuesday -> does NOT create noisy opening
    {
      id: 'outlook-we-tue',
      title: 'Travaille ailleurs',
      start: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-16', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-15',
      allDayEndDate: '2026-12-16',
      isBusy: false,
      msBusyStatus: 'WORKINGELSEWHERE',
    },
    // Monday 14/12 10:00-11:00 real meeting (masked as Occupé) -> stays 1st priority BUSY!
    {
      id: 'outlook-busy-mon-10h',
      title: 'Occupé',
      start: createDateInTimezone('2026-12-14', '10:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-14', '11:00', tz).toISOString(),
      isBusy: true,
      msBusyStatus: 'BUSY',
    },
    // Thursday 17/12: OOF all day -> HOLIDAY ("En congés")
    {
      id: 'outlook-oof-thu',
      title: 'Absent du bureau',
      start: createDateInTimezone('2026-12-17', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-18', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: true,
      msBusyStatus: 'OOF',
    },
  ];

  const applied = applyCalendarScheduleDirectives(baseTueFri, maskedOutlookEvents, tz);
  assert.equal(applied.derivedOpeningsCount, 1); // Only Monday 14/12, NOT Tuesday 15/12
  assert.equal(applied.schedule.openings?.[0].startDate, '2026-12-14');
  assert.equal(applied.derivedClosuresCount, 1);
  assert.equal(applied.schedule.closures?.[0].startDate, '2026-12-17');

  assert.equal(
    calculateAvailability(createDateInTimezone('2026-12-14', '09:00', tz), baseTueFri, maskedOutlookEvents, undefined, tz).status,
    'AVAILABLE'
  );
  assert.equal(
    calculateAvailability(createDateInTimezone('2026-12-14', '10:15', tz), baseTueFri, maskedOutlookEvents, undefined, tz).status,
    'BUSY'
  );
  assert.equal(
    calculateAvailability(createDateInTimezone('2026-12-17', '10:00', tz), baseTueFri, maskedOutlookEvents, undefined, tz).status,
    'HOLIDAY'
  );
});

test('getAvailableSlotsForDate, getUpcomingAvailableSlots, and getAnonymizedBusySlotsForDate compute free and busy intervals accurately', () => {
  const tz = 'Europe/Paris';
  const schedule: ScheduleConfig = {
    timezone: tz,
    days: {
      1: { enabled: false, start: '08:30', end: '17:30' },
      2: { enabled: true, start: '08:30', end: '17:30' },
      3: { enabled: true, start: '08:30', end: '17:30' },
      4: { enabled: true, start: '08:30', end: '17:30' },
      5: { enabled: true, start: '08:30', end: '17:30' },
      6: { enabled: false, start: '08:30', end: '17:30' },
      0: { enabled: false, start: '08:30', end: '17:30' },
    },
    lunchBreak: { enabled: true, start: '12:30', end: '13:30', label: 'Pause déjeuner' },
    bufferMinutes: 0,
  };

  const events: CalendarEvent[] = [
    {
      id: 'open-mon',
      title: '[Travail] Permanence secrète',
      start: createDateInTimezone('2026-12-14', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-15', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-14',
      allDayEndDate: '2026-12-15',
      isBusy: false,
    },
    {
      id: 'mon-rdv',
      title: 'Réunion privée',
      start: createDateInTimezone('2026-12-14', '10:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-14', '11:00', tz).toISOString(),
      isBusy: true,
      calendarLabel: 'Pro',
    },
    {
      id: 'thu-off',
      title: '[Off]',
      start: createDateInTimezone('2026-12-17', '00:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-18', '00:00', tz).toISOString(),
      isAllDay: true,
      allDayStartDate: '2026-12-17',
      allDayEndDate: '2026-12-18',
      isBusy: false,
    },
  ];

  const monAvail = getAvailableSlotsForDate('2026-12-14', events, schedule, tz);
  assert.equal(monAvail.length, 3);
  assert.equal(monAvail[0].isExceptional, true);
  assert.equal(monAvail[0].start, createDateInTimezone('2026-12-14', '08:30', tz).toISOString());
  assert.equal(monAvail[0].end, createDateInTimezone('2026-12-14', '10:00', tz).toISOString());
  assert.equal(monAvail[1].start, createDateInTimezone('2026-12-14', '11:00', tz).toISOString());
  assert.equal(monAvail[1].end, createDateInTimezone('2026-12-14', '12:30', tz).toISOString());
  assert.equal(monAvail[2].start, createDateInTimezone('2026-12-14', '13:30', tz).toISOString());
  assert.equal(monAvail[2].end, createDateInTimezone('2026-12-14', '17:30', tz).toISOString());

  // Closure day returns 0 available slots
  assert.deepEqual(getAvailableSlotsForDate('2026-12-17', events, schedule, tz), []);

  // Day busy slots are anonymized and preserve calendarLabel
  const monBusy = getAnonymizedBusySlotsForDate('2026-12-14', events, schedule, tz, 'fr');
  assert.equal(monBusy.length, 1);
  assert.equal(monBusy[0].label, 'Créneau réservé');
  assert.equal(monBusy[0].calendarLabel, 'Pro');

  // Upcoming available slots starting Monday 09:00 clip the first slot cleanly and flag isExceptional
  const upcoming = getUpcomingAvailableSlots(
    events,
    createDateInTimezone('2026-12-14', '09:00', tz),
    5,
    10,
    schedule,
    tz
  );
  assert.ok(upcoming.length >= 3);
  assert.equal(upcoming[0].start, createDateInTimezone('2026-12-14', '09:00', tz).toISOString());
  assert.equal(upcoming[0].end, createDateInTimezone('2026-12-14', '10:00', tz).toISOString());
  assert.equal(upcoming[0].isExceptional, true);
});

test('getCalendarDirectiveItems extracts fromCalendar directives chronologically with hours, optional labels, and suggested test times', () => {
  const scheduleWithMixedRules: ScheduleConfig = {
    ...TEST_SCHEDULE,
    openings: [
      // Static .env opening must NOT appear
      { startDate: '2026-12-01', start: '09:00', end: '12:00', label: 'Config statique' },
      // Timed calendar opening with label (contains 10:00 -> suggestedTestTime 10:00)
      { startDate: '2026-12-14', start: '08:30', end: '17:30', label: 'Changement jour off', fromCalendar: true },
      // Evening timed calendar opening without label (midpoint 19:00)
      { startDate: '2026-12-19', start: '18:00', end: '20:00', fromCalendar: true },
      // Full-day 00:00-23:59 opening without label
      { startDate: '2026-12-20', start: '00:00', end: '23:59', fromCalendar: true },
    ],
    closures: [
      // Static closure must NOT appear
      { startDate: '12-25', label: 'Noël', type: 'holiday', annual: true },
      // Multi-day calendar closure with label
      { startDate: '2026-12-03', endDate: '2026-12-04', label: 'AM', type: 'vacation', fromCalendar: true },
      // Bare calendar holiday without label
      { startDate: '2026-12-17', type: 'holiday', fromCalendar: true },
    ],
  };

  const items = getCalendarDirectiveItems(scheduleWithMixedRules);
  assert.deepEqual(items, [
    {
      kind: 'closure',
      startDate: '2026-12-03',
      endDate: '2026-12-04',
      isAllDay: true,
      closureType: 'vacation',
      label: 'AM',
      suggestedTestTime: '10:00',
    },
    {
      kind: 'opening',
      startDate: '2026-12-14',
      start: '08:30',
      end: '17:30',
      isAllDay: false,
      label: 'Changement jour off',
      suggestedTestTime: '10:00',
    },
    {
      kind: 'closure',
      startDate: '2026-12-17',
      isAllDay: true,
      closureType: 'holiday',
      suggestedTestTime: '10:00',
    },
    {
      kind: 'opening',
      startDate: '2026-12-19',
      start: '18:00',
      end: '20:00',
      isAllDay: false,
      suggestedTestTime: '19:00',
    },
    {
      kind: 'opening',
      startDate: '2026-12-20',
      isAllDay: true,
      suggestedTestTime: '10:00',
    },
  ]);
});

test('timed meeting ending outside working hours or spilling onto a closed day shows next work start (Reprise)', () => {
  const tz = 'Indian/Reunion';
  const scheduleTueFri: ScheduleConfig = {
    timezone: tz,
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

  // Exact user scenario: Sunday 20/12 at 18:03, timed RDV until 23:00, Monday closed -> Tuesday 22/12 08:30
  const sunNow = createDateInTimezone('2026-12-20', '18:03', tz);
  const sunLateEvent: CalendarEvent[] = [
    {
      id: 'sun-late',
      title: 'RDV simulé',
      start: createDateInTimezone('2026-12-20', '08:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-20', '23:00', tz).toISOString(),
      isAllDay: false,
      isBusy: true,
    },
  ];
  const sunResult = calculateAvailability(sunNow, scheduleTueFri, sunLateEvent, undefined, tz, 'fr');
  assert.equal(sunResult.status, 'BUSY');
  assert.equal(sunResult.subtitle, 'Reprise mardi 22/12 à 08h30');
  assert.equal(sunResult.nextFreeTime, 'mardi 22/12 à 08h30');
  assert.equal(
    sunResult.nextChangeDate?.toISOString(),
    createDateInTimezone('2026-12-22', '08:30', tz).toISOString()
  );

  // English localization matches
  const sunResultEn = calculateAvailability(sunNow, scheduleTueFri, sunLateEvent, undefined, tz, 'en');
  assert.equal(sunResultEn.subtitle, 'Back Tuesday 12/22 at 08:30');

  // Working day meeting ending at or after daySchedule.end (17:30) also jumps to next working start
  const friNow = createDateInTimezone('2026-12-18', '16:30', tz);
  const friLateEvent: CalendarEvent[] = [
    {
      id: 'fri-end',
      title: 'Réunion tardive',
      start: createDateInTimezone('2026-12-18', '16:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-18', '18:00', tz).toISOString(),
      isAllDay: false,
      isBusy: true,
    },
  ];
  const friResult = calculateAvailability(friNow, scheduleTueFri, friLateEvent, undefined, tz, 'fr');
  assert.equal(friResult.status, 'BUSY');
  assert.equal(friResult.subtitle, 'Reprise mardi 22/12 à 08h30');

  // Overnight meeting spilling onto closed Monday morning skips Monday
  const overnightEvent: CalendarEvent[] = [
    {
      id: 'sun-overnight',
      title: 'Garde',
      start: createDateInTimezone('2026-12-20', '17:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-21', '09:00', tz).toISOString(),
      isAllDay: false,
      isBusy: true,
    },
  ];
  const overnightResult = calculateAvailability(sunNow, scheduleTueFri, overnightEvent, undefined, tz, 'fr');
  assert.equal(overnightResult.status, 'BUSY');
  assert.equal(overnightResult.subtitle, 'Reprise mardi 22/12 à 08h30');

  // Normal daytime meeting ending before work end still shows "Libre à 11h00"
  const tueMorning = createDateInTimezone('2026-12-22', '10:15', tz);
  const tueNormalEvent: CalendarEvent[] = [
    {
      id: 'tue-normal',
      title: 'Point',
      start: createDateInTimezone('2026-12-22', '10:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-22', '11:00', tz).toISOString(),
      isAllDay: false,
      isBusy: true,
    },
  ];
  const tueResult = calculateAvailability(tueMorning, scheduleTueFri, tueNormalEvent, undefined, tz, 'fr');
  assert.equal(tueResult.status, 'BUSY');
  assert.equal(tueResult.subtitle, 'Libre à 11h00');
});

test('parseBusyEventPublicLabel extracts opt-in bracketed RDV labels while keeping untagged titles strictly anonymous', () => {
  // Opt-in bracketed tags
  assert.equal(parseBusyEventPublicLabel('[Formation] Expert médical'), 'Formation : Expert médical');
  assert.equal(parseBusyEventPublicLabel('[Formation] Formation continue'), 'Formation continue');
  assert.equal(parseBusyEventPublicLabel('[Formation: Expert médical]'), 'Formation : Expert médical');
  assert.equal(parseBusyEventPublicLabel('[Formation]'), 'Formation');
  assert.equal(parseBusyEventPublicLabel('[RDV] RDV famille'), 'RDV famille');
  assert.equal(parseBusyEventPublicLabel('[RDV] Dentiste'), 'RDV : Dentiste');
  assert.equal(parseBusyEventPublicLabel('[Public] Réunion direction'), 'Réunion direction');
  assert.equal(parseBusyEventPublicLabel('[Public]'), undefined);

  // Strict privacy: untagged plain titles, unknown tags, and schedule directives return undefined
  assert.equal(parseBusyEventPublicLabel('RDV famille'), undefined);
  assert.equal(parseBusyEventPublicLabel('Formation Expert'), undefined);
  assert.equal(parseBusyEventPublicLabel('Formation'), undefined);
  assert.equal(parseBusyEventPublicLabel('[Confidentiel] Patient Dupont'), undefined);
  assert.equal(parseBusyEventPublicLabel('Point [Projet] secret'), undefined);
  assert.equal(parseBusyEventPublicLabel('[Off] RTT'), undefined);
  assert.equal(parseBusyEventPublicLabel('[Travail] Permanence'), undefined);
  assert.equal(parseBusyEventPublicLabel('[DispoLive: Off]'), undefined);

  // Integration in calculateAvailability + getAnonymizedUpcomingSlots
  const tz = 'Europe/Paris';
  const now = createDateInTimezone('2026-12-16', '10:30', tz);
  const events: CalendarEvent[] = [
    {
      id: 'opt-in-1',
      title: '[Formation] Expert médical',
      start: createDateInTimezone('2026-12-16', '10:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-16', '11:30', tz).toISOString(),
      isBusy: true,
    },
    {
      id: 'private-overlap',
      title: 'Patient confidentiel',
      start: createDateInTimezone('2026-12-16', '11:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-16', '12:00', tz).toISOString(),
      isBusy: true,
    },
    {
      id: 'untagged-rdv',
      title: 'RDV famille',
      start: createDateInTimezone('2026-12-16', '14:00', tz).toISOString(),
      end: createDateInTimezone('2026-12-16', '15:00', tz).toISOString(),
      isBusy: true,
    },
    {
      id: 'opt-in-rdv',
      title: '[RDV] RDV famille',
      start: createDateInTimezone('2026-12-16', '15:30', tz).toISOString(),
      end: createDateInTimezone('2026-12-16', '16:30', tz).toISOString(),
      isBusy: true,
    },
  ];

  const avail = calculateAvailability(now, DEFAULT_SCHEDULE, events, undefined, tz, 'fr');
  assert.equal(avail.status, 'BUSY');
  assert.equal(avail.title, 'En réunion / Occupé (Formation : Expert médical)');

  const slots = getAnonymizedUpcomingSlots(events, now, 8, DEFAULT_SCHEDULE, tz, 'fr');
  assert.equal(slots.length, 3);
  assert.equal(slots[0].label, 'Formation : Expert médical');
  assert.equal(slots[0].isCustomLabel, true);
  assert.equal(slots[0].label.includes('Patient'), false);
  assert.equal(slots[1].label, 'Créneau réservé');
  assert.equal(slots[1].isCustomLabel, undefined);
  assert.equal(slots[2].label, 'RDV famille');
  assert.equal(slots[2].isCustomLabel, true);
});

