import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  addWeeks,
  foldLine,
  googleCalendarLink,
  icsText,
  inviteIcs,
  isTimeZone,
  outlookLink,
  vtimezone,
  type Invite,
} from './calendar.ts';

/** A meeting every two weeks at 10:00 in London, from Thursday 3 December 2026 (10:00 GMT). */
const repeating: Invite = {
  uid: 'c0ffee00-0000-4000-8000-000000000001@openscrum.example',
  title: 'Team retro',
  startsAt: new Date('2026-12-03T10:00:00Z'),
  minutes: 60,
  timeZone: 'Europe/London',
  repeatWeeks: 2,
  link: 'https://openscrum.example/scheduled/c0ffee00-0000-4000-8000-000000000001',
  now: new Date('2026-11-26T12:00:00Z'),
};

const once: Invite = { ...repeating, repeatWeeks: null, title: 'Health check; Q1, the first' };

/** The lines of an iCalendar file, with folded lines put back together. */
const unfold = (ics: string) => ics.replace(/\r\n /g, '').split('\r\n');

describe('the time of a repeating meeting', () => {
  test('stays at the same time of day when the clocks go forward', () => {
    // 10:00 GMT on 21 March 2027; two weeks later the clocks are on BST.
    const later = addWeeks(new Date('2027-03-21T10:00:00Z'), 2, 'Europe/London');
    assert.equal(later.toISOString(), '2027-04-04T09:00:00.000Z');
  });

  test('stays at the same time of day when the clocks go back', () => {
    const later = addWeeks(new Date('2026-10-18T09:00:00Z'), 1, 'Europe/London');
    assert.equal(later.toISOString(), '2026-10-25T10:00:00.000Z');
  });

  test('moves by whole weeks where the clocks do not change', () => {
    const later = addWeeks(new Date('2026-12-03T01:00:00Z'), 4, 'Asia/Tokyo');
    assert.equal(later.toISOString(), '2026-12-31T01:00:00.000Z');
  });

  test('knows real time zones from made-up ones', () => {
    assert.equal(isTimeZone('Europe/Berlin'), true);
    assert.equal(isTimeZone('Mars/Olympus_Mons'), false);
  });
});

describe('the .ics invite', () => {
  test('is a calendar with one event, its lines ending in CRLF', () => {
    const ics = inviteIcs(repeating);
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:'));
    assert.ok(ics.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n'));
    assert.equal(ics.replace(/\r\n/g, '').includes('\n'), false, 'no bare line feeds');
    assert.equal(ics.match(/BEGIN:VEVENT/g)?.length, 1);
  });

  test('keeps the same UID however often it is made, so calendars update the event', () => {
    const first = unfold(inviteIcs(repeating));
    const second = unfold(inviteIcs({ ...repeating, now: new Date() }));
    const uid = (lines: string[]) => lines.find((line) => line.startsWith('UID:'));
    assert.equal(uid(first), `UID:${repeating.uid}`);
    assert.equal(uid(first), uid(second));
  });

  test('gives a repeating meeting in its time zone, with the rule it repeats by', () => {
    const lines = unfold(inviteIcs(repeating));
    assert.ok(lines.includes('DTSTART;TZID=Europe/London:20261203T100000'));
    assert.ok(lines.includes('DTEND;TZID=Europe/London:20261203T110000'));
    assert.ok(lines.includes('RRULE:FREQ=WEEKLY;INTERVAL=2'));
    assert.ok(lines.includes('DTSTAMP:20261126T120000Z'));
    assert.ok(lines.includes('SUMMARY:Team retro'));
  });

  test('describes the time zone it refers to, with the days the clocks change', () => {
    const lines = unfold(inviteIcs(repeating));
    const zone = lines.slice(lines.indexOf('BEGIN:VTIMEZONE'), lines.indexOf('END:VTIMEZONE') + 1);
    assert.ok(zone.includes('TZID:Europe/London'));
    // The last Sunday of March at 01:00 GMT, and of October at 02:00 BST.
    assert.deepEqual(
      zone.slice(zone.indexOf('BEGIN:DAYLIGHT'), zone.indexOf('END:DAYLIGHT') + 1),
      [
        'BEGIN:DAYLIGHT',
        'DTSTART:20260329T010000',
        'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
        'TZOFFSETFROM:+0000',
        'TZOFFSETTO:+0100',
        'END:DAYLIGHT',
      ],
    );
    assert.deepEqual(
      zone.slice(zone.indexOf('BEGIN:STANDARD'), zone.indexOf('END:STANDARD') + 1),
      [
        'BEGIN:STANDARD',
        'DTSTART:20261025T020000',
        'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
        'TZOFFSETFROM:+0100',
        'TZOFFSETTO:+0000',
        'END:STANDARD',
      ],
    );
  });

  test('gives a time zone without changes one standard part', () => {
    assert.deepEqual(vtimezone('Asia/Tokyo', repeating.startsAt), [
      'BEGIN:VTIMEZONE',
      'TZID:Asia/Tokyo',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:+0900',
      'TZOFFSETTO:+0900',
      'END:STANDARD',
      'END:VTIMEZONE',
    ]);
  });

  test('gives a meeting that happens once in UTC, with no rule and no time zone', () => {
    const lines = unfold(inviteIcs(once));
    assert.ok(lines.includes('DTSTART:20261203T100000Z'));
    assert.ok(lines.includes('DTEND:20261203T110000Z'));
    assert.equal(lines.some((line) => line.startsWith('RRULE')), false);
    assert.equal(lines.includes('BEGIN:VTIMEZONE'), false);
  });

  test('has the meeting link in the description and as its URL', () => {
    const lines = unfold(inviteIcs(repeating));
    assert.ok(lines.includes(`DESCRIPTION:${repeating.link}`));
    assert.ok(lines.includes(`URL:${repeating.link}`));
  });

  test('escapes the characters iCalendar gives a meaning to', () => {
    assert.equal(icsText('a;b,c\\d\ne'), 'a\\;b\\,c\\\\d\\ne');
    assert.ok(unfold(inviteIcs(once)).includes('SUMMARY:Health check\\; Q1\\, the first'));
  });

  test('folds long lines at 75 octets, without splitting a character', () => {
    const line = `SUMMARY:${'Rückblick '.repeat(20)}`;
    const folded = foldLine(line);
    for (const part of folded.split('\r\n')) {
      assert.ok(new TextEncoder().encode(part).length <= 75, part);
    }
    assert.equal(folded.replace(/\r\n /g, ''), line);
    assert.ok(inviteIcs({ ...repeating, title: 'x'.repeat(200) }).split('\r\n').every((part) => part.length <= 75));
  });
});

describe('the calendar links', () => {
  test('open Google Calendar with a repeating meeting in its time zone', () => {
    const url = new URL(googleCalendarLink(repeating));
    assert.equal(url.origin + url.pathname, 'https://calendar.google.com/calendar/render');
    assert.equal(url.searchParams.get('action'), 'TEMPLATE');
    assert.equal(url.searchParams.get('text'), 'Team retro');
    assert.equal(url.searchParams.get('dates'), '20261203T100000/20261203T110000');
    assert.equal(url.searchParams.get('ctz'), 'Europe/London');
    assert.equal(url.searchParams.get('recur'), 'RRULE:FREQ=WEEKLY;INTERVAL=2');
    assert.equal(url.searchParams.get('details'), repeating.link);
  });

  test('open Google Calendar with a meeting that happens once in UTC', () => {
    const url = new URL(googleCalendarLink(once));
    assert.equal(url.searchParams.get('dates'), '20261203T100000Z/20261203T110000Z');
    assert.equal(url.searchParams.get('recur'), null);
  });

  test('open Outlook with the first meeting', () => {
    const url = new URL(outlookLink(repeating));
    assert.equal(url.origin, 'https://outlook.office.com');
    assert.equal(url.searchParams.get('rru'), 'addevent');
    assert.equal(url.searchParams.get('subject'), 'Team retro');
    assert.equal(url.searchParams.get('startdt'), '2026-12-03T10:00:00.000Z');
    assert.equal(url.searchParams.get('enddt'), '2026-12-03T11:00:00.000Z');
    assert.equal(url.searchParams.get('body'), repeating.link);
  });

  test('give Outlook spaces as %20, which it reads, not as +, which it shows', () => {
    const link = outlookLink({ ...repeating, title: 'Team retro + review' });
    assert.ok(link.includes('subject=Team%20retro%20%2B%20review'), link);
    assert.equal(link.includes('+'), false);
    assert.ok(outlookLink(repeating).includes('subject=Team%20retro'));
  });
});
