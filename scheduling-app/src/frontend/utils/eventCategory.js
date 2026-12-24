// The two kinds of event, picked when one is added (see EventKindPicker):
//
//   external — for outside groups: tours, workshops for classes. No event type
//              and no weekly repetition; has attendees, details and the alert
//              checkboxes, and is copied to the Slack Events List.
//   internal — the studio's own: meetings, trainings. Has a type and can repeat
//              weekly; no attendees, details or alerts, and stays out of Slack.
//
// Both have a name, times, dates, staff and Staff Needed. Events made before
// kinds existed have no category and keep every field.

export const EVENT_CATEGORY_LABELS = {
  external: 'CATalyst External Event',
  internal: 'CATalyst Internal Event',
};

export const isEventCategory = value => value === 'external' || value === 'internal';

/** Which of the optional fields an event of this category has. */
export function eventFields(category) {
  return {
    type:      category !== 'external',
    repeat:    category !== 'external',
    attendees: category !== 'internal',
    details:   category !== 'internal',
    alerts:    category === 'external',
  };
}

/**
 * `changes` without the fields this category doesn't have, so a hidden field's
 * leftover form value (a default type, an empty repeat) is never saved onto it.
 */
export function onlyShownFields(changes, category) {
  const shows = eventFields(category);
  const out = { ...changes };
  if (!shows.type) delete out.type;
  if (!shows.repeat) { delete out.repeating; delete out.repeatFrom; delete out.repeatUntil; }
  if (!shows.attendees) delete out.attendees;
  if (!shows.details) delete out.notes;
  return out;
}

/** The confirmation shown before an event is deleted. Names what goes with it. */
export function deleteEventMessage(evt) {
  const dates = evt.days?.length ?? 0;
  const where = evt.repeating
    ? 'every week it repeats'
    : dates > 1 ? `all ${dates} of its dates` : 'the schedule';
  const people = evt.assignedStaff?.length ?? 0;
  const who = people
    ? ` The ${people === 1 ? 'person' : `${people} people`} on it will be taken off and notified.`
    : '';
  return `Delete "${evt.name}"? It's removed from ${where}.${who} This can't be undone.`;
}

/** What to show for the event's kind in a one-line summary: its type, or "external". */
export const eventTypeLabel = evt => (evt.category === 'external' ? 'external' : evt.type);
