// The "Alert student workers" message, as the Add Event form previews it.
//
// The server builds the real messages (src/backend/slack/eventAlertMessage.js);
// this is a copy for the preview and for catching typos before saving, because
// the frontend can't import the backend's CommonJS. eventAlert.test.js checks the
// two produce the same text, so a change to one that isn't made to the other
// fails the tests.

import { formatTime } from './scheduleUtils';

export const DEFAULT_ALERT_TEMPLATE = '{manager} scheduled you for {event} on {dates}, {time}.';

export const ALERT_PLACEHOLDERS = ['manager', 'event', 'dates', 'time'];

export const MAX_ALERT_LENGTH = 1000;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2027-01-21" → "Thu, Jan 21". Read by parts, so no timezone can shift it. */
function dayLabel(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr);
  return `${WEEKDAYS[new Date(y, m - 1, d).getDay()]}, ${MONTHS[m - 1]} ${d}`;
}

/** "Thu, Jan 21", "… and …", or "…; … and …" for three or more. */
export function formatAlertDates(dates) {
  const labels = [...new Set(dates ?? [])].sort().map(dayLabel);
  if (labels.length <= 1) return labels[0] ?? '';
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join('; ')} and ${labels[labels.length - 1]}`;
}

/** Every {word} that isn't one of ALERT_PLACEHOLDERS, each once. */
export function unknownAlertPlaceholders(template) {
  const found = String(template ?? '').match(/\{[^{}\s]*\}/g) ?? [];
  return [...new Set(found.map(p => p.slice(1, -1)).filter(w => !ALERT_PLACEHOLDERS.includes(w)))];
}

/** Why the message can't be sent, or null. Mirrors the server's check. */
export function alertTemplateError(template) {
  if (!String(template ?? '').trim()) return "The alert message can't be empty";
  if (template.length > MAX_ALERT_LENGTH) return `The alert message can be at most ${MAX_ALERT_LENGTH} characters`;
  const unknown = unknownAlertPlaceholders(template);
  if (unknown.length) {
    return `The alert message has ${unknown.length > 1 ? 'placeholders' : 'a placeholder'} the app doesn't know: `
      + `${unknown.map(w => `{${w}}`).join(', ')}. Use ${ALERT_PLACEHOLDERS.map(w => `{${w}}`).join(', ')}.`;
  }
  return null;
}

/** One worker's message, as they'll read it in Slack. */
export function previewAlert(template, { managerName, event, dates }) {
  const values = {
    manager: String(managerName ?? '').trim() || 'A manager',
    event: String(event.name ?? '').trim(),
    dates: formatAlertDates(dates),
    time: `${formatTime(event.start)}–${formatTime(event.end)}`,
  };
  return String(template).replace(/\{(\w+)\}/g, (match, word) =>
    Object.hasOwn(values, word) ? values[word] : match,
  );
}
