// Calendar invites for scheduled meetings: an iCalendar file (RFC 5545) and
// links that add the meeting to Google Calendar or Outlook on the web. Also
// the arithmetic that keeps a repeating meeting at the same time of day in its
// time zone when the clocks change.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A wall-clock time: what a clock in some time zone shows. */
export type WallTime = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Whether this is a time zone the server knows, such as Europe/London. */
export function isTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** What a clock in `timeZone` shows at `at`. */
export function wallTime(at: Date, timeZone: string): WallTime {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(timeZone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, Number(part.value)]));
  return {
    year: parts.year!,
    month: parts.month!,
    day: parts.day!,
    hour: parts.hour!,
    minute: parts.minute!,
    second: parts.second!,
  };
}

const asUtc = (time: WallTime) =>
  Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);

/** How far ahead of UTC `timeZone` is at `at`, in milliseconds. */
function offsetAt(at: number, timeZone: string) {
  const whole = Math.floor(at / 1000) * 1000;
  return asUtc(wallTime(new Date(whole), timeZone)) - whole;
}

/** The instant a clock in `timeZone` shows `time`. A time the clocks skip is moved on by the gap. */
function fromWallTime(time: WallTime, timeZone: string) {
  const guess = asUtc(time);
  const first = guess - offsetAt(guess, timeZone);
  if (asUtc(wallTime(new Date(first), timeZone)) === guess) return new Date(first);
  // Near a change of the clocks the offset at the guess was the wrong one.
  return new Date(guess - offsetAt(first, timeZone));
}

/** `weeks` weeks after `at`, at the same time of day in `timeZone`, whatever the clocks did in between. */
export function addWeeks(at: Date, weeks: number, timeZone: string) {
  const time = wallTime(at, timeZone);
  return fromWallTime({ ...time, day: time.day + weeks * 7 }, timeZone);
}

// ── iCalendar ───────────────────────────────────────────────────────────────

const pad = (value: number, length = 2) => String(value).padStart(length, '0');

/** A wall time as iCalendar writes it: 20261203T100000. */
const icsWall = (time: WallTime) =>
  `${pad(time.year, 4)}${pad(time.month)}${pad(time.day)}T${pad(time.hour)}${pad(time.minute)}${pad(time.second)}`;

/** An instant in UTC as iCalendar writes it: 20261203T100000Z. */
const icsUtc = (at: Date) => `${icsWall(wallTime(at, 'UTC'))}Z`;

/** An offset from UTC as iCalendar writes it: +0100. */
const icsOffset = (offsetMs: number) => {
  const minutes = Math.round(offsetMs / MINUTE_MS);
  const sign = minutes < 0 ? '-' : '+';
  return `${sign}${pad(Math.floor(Math.abs(minutes) / 60))}${pad(Math.abs(minutes) % 60)}`;
};

/** Text with the characters iCalendar gives a meaning to escaped (RFC 5545, 3.3.11). */
export const icsText = (text: string) =>
  text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Folds a content line so no line is longer than 75 octets (RFC 5545, 3.1). */
export function foldLine(line: string) {
  const encoder = new TextEncoder();
  const lines: string[] = [];
  let current = '';
  let size = 0;
  for (const character of line) {
    const length = encoder.encode(character).length;
    // Continuation lines start with a space, which counts towards their 75.
    const limit = lines.length === 0 ? 75 : 74;
    if (size + length > limit) {
      lines.push(current);
      current = '';
      size = 0;
    }
    current += character;
    size += length;
  }
  lines.push(current);
  return lines.join('\r\n ');
}

/** The rule iCalendar repeats a meeting by, or undefined when it happens once. */
export const repeatRule = (repeatWeeks: number | null) =>
  repeatWeeks ? `FREQ=WEEKLY;INTERVAL=${repeatWeeks}` : undefined;

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/**
 * The times in the year of `around` when `timeZone`'s offset changes, found by
 * halving the gap between days with different offsets.
 */
function transitionsIn(around: Date, timeZone: string) {
  const year = wallTime(around, 'UTC').year;
  const start = Date.UTC(year, 0, 1);
  const end = Date.UTC(year + 1, 0, 1);
  const found: { at: number; from: number; to: number }[] = [];
  for (let day = start; day < end; day += DAY_MS) {
    const from = offsetAt(day, timeZone);
    const to = offsetAt(day + DAY_MS, timeZone);
    if (from === to) continue;
    let low = day;
    let high = day + DAY_MS;
    while (high - low > MINUTE_MS) {
      const middle = Math.floor((low + high) / 2 / MINUTE_MS) * MINUTE_MS;
      if (offsetAt(middle, timeZone) === from) low = middle;
      else high = middle;
    }
    found.push({ at: high, from, to });
  }
  return found;
}

/**
 * The VTIMEZONE that an event in `timeZone` refers to, as RFC 5545 asks for
 * each TZID used. The rules are those of the year of `around`: each change of
 * the clocks recurs on the same weekday of the same week of its month, as it
 * does in the zones that change them. A zone that does not has one STANDARD part.
 */
export function vtimezone(timeZone: string, around: Date): string[] {
  const changes = transitionsIn(around, timeZone);
  if (changes.length === 0) {
    const offset = icsOffset(offsetAt(around.getTime(), timeZone));
    return [
      'BEGIN:VTIMEZONE',
      `TZID:${timeZone}`,
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      `TZOFFSETFROM:${offset}`,
      `TZOFFSETTO:${offset}`,
      'END:STANDARD',
      'END:VTIMEZONE',
    ];
  }
  const parts = changes.flatMap((change) => {
    // When it happens, by the clock as it was just before.
    const local = wallTime(new Date(change.at + change.from), 'UTC');
    const daysInMonth = new Date(Date.UTC(local.year, local.month, 0)).getUTCDate();
    const week = local.day + 7 > daysInMonth ? -1 : Math.ceil(local.day / 7);
    const weekday = WEEKDAYS[new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay()];
    const type = change.to > change.from ? 'DAYLIGHT' : 'STANDARD';
    return [
      `BEGIN:${type}`,
      `DTSTART:${icsWall(local)}`,
      `RRULE:FREQ=YEARLY;BYMONTH=${local.month};BYDAY=${week}${weekday}`,
      `TZOFFSETFROM:${icsOffset(change.from)}`,
      `TZOFFSETTO:${icsOffset(change.to)}`,
      `END:${type}`,
    ];
  });
  return ['BEGIN:VTIMEZONE', `TZID:${timeZone}`, ...parts, 'END:VTIMEZONE'];
}

/** What a calendar invite is made from. */
export type Invite = {
  /** Stays the same for the series, so a calendar updates the event rather than adding another. */
  uid: string;
  title: string;
  /** The first meeting. */
  startsAt: Date;
  minutes: number;
  timeZone: string;
  repeatWeeks: number | null;
  /** The link that opens the meeting. */
  link: string;
  /** When the file is made, for DTSTAMP. */
  now?: Date;
};

/**
 * The invite as an iCalendar file. A repeating meeting is given in its time
 * zone with the rule it repeats by, so that it stays at the same time of day
 * there; one that happens once is given in UTC.
 */
export function inviteIcs(invite: Invite) {
  const end = new Date(invite.startsAt.getTime() + invite.minutes * MINUTE_MS);
  const rule = repeatRule(invite.repeatWeeks);
  const zone = rule ? invite.timeZone : undefined;
  const at = (date: Date, name: string) =>
    zone ? `${name};TZID=${zone}:${icsWall(wallTime(date, zone))}` : `${name}:${icsUtc(date)}`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OpenSCRUM//Scheduled meetings//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...(zone ? vtimezone(zone, invite.startsAt) : []),
    'BEGIN:VEVENT',
    `UID:${invite.uid}`,
    `DTSTAMP:${icsUtc(invite.now ?? new Date())}`,
    at(invite.startsAt, 'DTSTART'),
    at(end, 'DTEND'),
    ...(rule ? [`RRULE:${rule}`] : []),
    `SUMMARY:${icsText(invite.title)}`,
    `DESCRIPTION:${icsText(invite.link)}`,
    `URL:${invite.link}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

/**
 * A link that opens Google Calendar with the meeting filled in. A repeating
 * one is given in its time zone, with the rule it repeats by.
 */
export function googleCalendarLink(invite: Invite) {
  const end = new Date(invite.startsAt.getTime() + invite.minutes * MINUTE_MS);
  const rule = repeatRule(invite.repeatWeeks);
  const params = new URLSearchParams({ action: 'TEMPLATE', text: invite.title, details: invite.link });
  if (rule) {
    const local = (date: Date) => icsWall(wallTime(date, invite.timeZone));
    params.set('dates', `${local(invite.startsAt)}/${local(end)}`);
    params.set('ctz', invite.timeZone);
    params.set('recur', `RRULE:${rule}`);
  } else {
    params.set('dates', `${icsUtc(invite.startsAt)}/${icsUtc(end)}`);
  }
  return `https://calendar.google.com/calendar/render?${params}`;
}

/**
 * A link that opens Outlook on the web with the meeting filled in. Outlook
 * takes no repeat rule this way, so it adds the first meeting; the .ics file
 * adds them all.
 */
export function outlookLink(invite: Invite) {
  const end = new Date(invite.startsAt.getTime() + invite.minutes * MINUTE_MS);
  const params = new URLSearchParams({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: invite.title,
    body: invite.link,
    startdt: invite.startsAt.toISOString(),
    enddt: end.toISOString(),
  });
  // Outlook reads a + as itself, not as a space, so spaces are %20. A + in the
  // text is already %2B, so nothing else is changed.
  return `https://outlook.office.com/calendar/deeplink/compose?${params.toString().replace(/\+/g, '%20')}`;
}
