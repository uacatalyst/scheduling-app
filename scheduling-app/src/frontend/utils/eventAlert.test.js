import { describe, it, expect } from 'vitest';
import {
  DEFAULT_ALERT_TEMPLATE, ALERT_PLACEHOLDERS, MAX_ALERT_LENGTH, alertTemplateError, previewAlert,
} from './eventAlert.js';
import * as server from '../../backend/slack/eventAlertMessage.js';

// The form's preview must say exactly what the server will send, and refuse
// exactly what the server will refuse. These compare the two copies directly.

const CASES = [
  { managerName: 'Alex Rivera', event: { name: 'Science Night', start: 17, end: 20 }, dates: ['2027-01-21'] },
  { managerName: 'Alex Rivera', event: { name: 'Tour', start: 9.5, end: 12.25 }, dates: ['2027-01-28', '2027-01-21'] },
  { managerName: '', event: { name: ' Workshop ', start: 12, end: 13 }, dates: ['2027-01-21', '2027-01-28', '2027-02-01'] },
];

const TEMPLATES = [
  DEFAULT_ALERT_TEMPLATE,
  'Heads up from {manager}: {event}, {dates} at {time}. {time} again.',
];

describe('the form matches the server', () => {
  it('uses the same default, placeholders and length limit', () => {
    expect(DEFAULT_ALERT_TEMPLATE).toBe(server.DEFAULT_TEMPLATE);
    expect(ALERT_PLACEHOLDERS).toEqual(server.PLACEHOLDERS);
    expect(MAX_ALERT_LENGTH).toBe(server.MAX_TEMPLATE_LENGTH);
  });

  it('previews the same text the server sends', () => {
    for (const template of TEMPLATES) {
      for (const values of CASES) {
        expect(previewAlert(template, values)).toBe(server.buildMessage(template, values));
      }
    }
  });

  it('refuses the same messages', () => {
    for (const template of ['', '   ', 'Hi {evnet}', '{a} {b}', 'x'.repeat(1001), DEFAULT_ALERT_TEMPLATE]) {
      expect(alertTemplateError(template)).toBe(server.validateTemplate(template));
    }
  });
});
