import { describe, it, expect } from 'vitest';
import { MAX_ALERT_LENGTH, formatAlertDates, defaultAlertMessage } from './eventAlert.js';
import { MAX_MESSAGE_LENGTH } from '../../backend/slack/eventAlertMessage.js';

describe('defaultAlertMessage', () => {
  it('fills in the manager, event, dates and time', () => {
    expect(defaultAlertMessage({
      managerName: 'Alex Rivera', name: 'Science Night', start: 17, end: 20, dates: ['2027-01-21'],
    })).toBe('Alex Rivera scheduled you for Science Night on Thu, Jan 21, 5:00 PM–8:00 PM.');
  });

  it('lists every date, in order', () => {
    expect(defaultAlertMessage({
      managerName: 'Alex Rivera', name: 'Tour', start: 9.5, end: 12.5, dates: ['2027-01-28', '2027-01-21'],
    })).toBe('Alex Rivera scheduled you for Tour on Thu, Jan 21 and Thu, Jan 28, 9:30 AM–12:30 PM.');
  });

  it('reads sensibly before the form is filled in', () => {
    expect(defaultAlertMessage({ managerName: '', name: ' ', start: 10, end: 11, dates: [] }))
      .toBe('A manager scheduled you for an event, 10:00 AM–11:00 AM.');
  });
});

describe('formatAlertDates', () => {
  it('handles one, two and three dates, and drops repeats', () => {
    expect(formatAlertDates(['2027-01-21', '2027-01-21'])).toBe('Thu, Jan 21');
    expect(formatAlertDates(['2027-01-21', '2027-01-28'])).toBe('Thu, Jan 21 and Thu, Jan 28');
    expect(formatAlertDates(['2027-01-21', '2027-01-28', '2027-02-01']))
      .toBe('Thu, Jan 21; Thu, Jan 28 and Mon, Feb 1');
  });
});

it('uses the same length limit as the server', () => {
  expect(MAX_ALERT_LENGTH).toBe(MAX_MESSAGE_LENGTH);
});
