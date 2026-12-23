import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TEMPLATE, unknownPlaceholders, validateTemplate, formatDates, buildMessage, validateAlert, datesFor,
} from './eventAlertMessage.js';

const EVENT = { name: 'Science Night', start: 17, end: 20 };

describe('buildMessage', () => {
  it('fills in the default message', () => {
    expect(buildMessage(DEFAULT_TEMPLATE, {
      managerName: 'Alex Rivera', event: EVENT, dates: ['2027-01-21'],
    })).toBe('Alex Rivera scheduled you for Science Night on Thu, Jan 21, 5:00 PM–8:00 PM.');
  });

  it("names only the worker's own dates, in order", () => {
    expect(buildMessage('{dates}', {
      managerName: 'A', event: EVENT, dates: ['2027-01-28', '2027-01-21'],
    })).toBe('Thu, Jan 21 and Thu, Jan 28');
  });

  it('shows half hours', () => {
    expect(buildMessage('{time}', {
      managerName: 'A', event: { ...EVENT, start: 9.5, end: 12.5 }, dates: [],
    })).toBe('9:30 AM–12:30 PM');
  });

  it('fills the same placeholder more than once', () => {
    expect(buildMessage('{event}, {event}', {
      managerName: 'A', event: EVENT, dates: [],
    })).toBe('Science Night, Science Night');
  });

  it('refuses {name} now that it is gone', () => {
    expect(validateTemplate('Hi {name}!')).toMatch(/\{name\}/);
  });

  it("stops Slack markup in the template or the event name from doing anything", () => {
    expect(buildMessage('<!channel> {event}', {
      managerName: 'A', event: { ...EVENT, name: 'Q&A <https://x.example|click>' }, dates: [],
    })).toBe('&lt;!channel&gt; Q&amp;A &lt;https://x.example|click&gt;');
  });

  it('says "A manager" when the manager has no name', () => {
    expect(buildMessage('{manager}', {
      managerName: '  ', event: EVENT, dates: [],
    })).toBe('A manager');
  });
});

describe('formatDates', () => {
  it('handles one, two and three dates', () => {
    expect(formatDates(['2027-01-21'])).toBe('Thu, Jan 21');
    expect(formatDates(['2027-01-21', '2027-01-28'])).toBe('Thu, Jan 21 and Thu, Jan 28');
    expect(formatDates(['2027-01-21', '2027-01-28', '2027-02-01']))
      .toBe('Thu, Jan 21; Thu, Jan 28 and Mon, Feb 1');
  });

  it('drops repeats', () => {
    expect(formatDates(['2027-01-21', '2027-01-21'])).toBe('Thu, Jan 21');
  });
});

describe('validateTemplate', () => {
  it('accepts the default', () => {
    expect(validateTemplate(DEFAULT_TEMPLATE)).toBeNull();
  });

  it('refuses an empty or missing message', () => {
    expect(validateTemplate('   ')).toMatch(/empty/);
    expect(validateTemplate(undefined)).toMatch(/empty/);
  });

  it('refuses a message that is too long', () => {
    expect(validateTemplate('x'.repeat(1001))).toMatch(/at most 1000/);
  });

  it('refuses a misspelled placeholder and names it', () => {
    const err = validateTemplate('Hi {evnet}!');
    expect(err).toMatch(/\{evnet\}/);
    expect(err).toMatch(/\{event\}/); // and suggests the real ones
  });
});

describe('unknownPlaceholders', () => {
  it('lists each unknown one once and ignores braces with spaces', () => {
    expect(unknownPlaceholders('{evnet} {evnet} {Event} {event} { not one }')).toEqual(['evnet', 'Event']);
  });
});

describe('validateAlert', () => {
  const ctx = { category: 'external', assignedStaff: [3, 7], days: ['2027-01-21', '2027-01-28'] };
  const ok = { message: DEFAULT_TEMPLATE };

  it('accepts no alert at all', () => {
    expect(validateAlert(undefined, ctx)).toBeNull();
    expect(validateAlert(null, ctx)).toBeNull();
  });

  it('accepts a good alert, with or without per-person dates', () => {
    expect(validateAlert(ok, ctx)).toBeNull();
    expect(validateAlert({ ...ok, datesByStaff: { 3: ['2027-01-21'], 7: [] } }, ctx)).toBeNull();
  });

  it('refuses an alert on an internal event', () => {
    expect(validateAlert(ok, { ...ctx, category: 'internal' })).toMatch(/external/);
  });

  it('refuses a bad message before anything else is checked', () => {
    expect(validateAlert({ message: 'Hi {evnet}' }, ctx)).toMatch(/\{evnet\}/);
  });

  it("refuses dates for someone who isn't assigned", () => {
    expect(validateAlert({ ...ok, datesByStaff: { 9: ['2027-01-21'] } }, ctx)).toMatch(/staff 9/);
  });

  it("refuses a date that isn't the event's", () => {
    expect(validateAlert({ ...ok, datesByStaff: { 3: ['2027-02-04'] } }, ctx)).toMatch(/staff 3/);
  });

  it('refuses the wrong shapes', () => {
    expect(validateAlert('yes', ctx)).toMatch(/object/);
    expect(validateAlert({ ...ok, datesByStaff: [] }, ctx)).toMatch(/object/);
  });
});

describe('datesFor', () => {
  const event = { days: ['2027-01-21', '2027-01-28'] };

  it("uses the dates the worker was picked for", () => {
    expect(datesFor({ datesByStaff: { 3: ['2027-01-28'] } }, event, 3)).toEqual(['2027-01-28']);
  });

  it('falls back to every date when none were given', () => {
    expect(datesFor({}, event, 3)).toEqual(event.days);
    expect(datesFor({ datesByStaff: { 3: [] } }, event, 3)).toEqual(event.days);
  });
});
