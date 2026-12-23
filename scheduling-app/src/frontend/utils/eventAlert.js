// The "Alert student workers" message the Add Event form fills in. The manager
// can edit it before saving; the server sends whatever is in the box, the same
// to every assigned worker (src/backend/slack/eventAlert.js).

import { formatTime } from './scheduleUtils';

// Must match MAX_MESSAGE_LENGTH in src/backend/slack/eventAlertMessage.js.
export const MAX_ALERT_LENGTH = 1000;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "2027-01-21" → "Thu, Jan 21". Read by parts, so no timezone can shift it. */
function dayLabel(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr);
  return `${WEEKDAYS[new Date(y, m - 1, d).getDay()]}, ${MONTHS[m - 1]} ${d}`;
}

/**
 * "Thu, Jan 21", "Thu, Jan 21 and Thu, Jan 28", or for three or more
 * "Thu, Jan 21; Thu, Jan 28 and Mon, Feb 1" — semicolons, because each label
 * already has a comma in it.
 */
export function formatAlertDates(dates) {
  const labels = [...new Set(dates ?? [])].sort().map(dayLabel);
  if (labels.length <= 1) return labels[0] ?? '';
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join('; ')} and ${labels[labels.length - 1]}`;
}

/** The message as first shown in the box, filled in from the form. */
export function defaultAlertMessage({ managerName, name, start, end, dates }) {
  const manager = String(managerName ?? '').trim() || 'A manager';
  const event = String(name ?? '').trim() || 'an event';
  const when = formatAlertDates(dates);
  return `${manager} scheduled you for ${event}${when ? ` on ${when}` : ''}, ${formatTime(start)}–${formatTime(end)}.`;
}
