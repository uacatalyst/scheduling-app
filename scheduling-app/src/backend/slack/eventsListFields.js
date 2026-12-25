"use strict";

// Turns an app event into the cells of one item in the Slack Events List (the
// Events tab in #catalyst-general). Pure — no Slack or database calls — so it's
// testable on its own; slack/eventsList.js does the talking to Slack.

// The List's columns this fills in. Each is found by its internal `key` first:
// Slack keeps keys when a List is duplicated, so the real List and a test copy
// share them even though their column IDs differ. The name (what people see in
// Slack) is the fallback, for a List whose columns were made separately.
//
// People is filled with the Slack accounts of the staff assigned to the event
// (staff are linked to theirs on Manage Staff), and Admins/Leads with the
// manager who created it (managers link theirs on Manage Staff too). Not filled
// in yet: Files.
const COLUMNS = {
  people:    { key: "people",        name: "People" },
  leads:     { key: "Col09B9EH8S1E", name: "Admins/Leads" },
  name:      { key: "name",          name: "Name" },
  date:      { key: "date",          name: "Date" },
  time:      { key: "Col085RGGHD34", name: "Time" },
  details:   { key: "Col085U3750VA", name: "Details" },
  status:    { key: "Col085RHRPUQ2", name: "Status" },
  alert:     { key: "Col0880MKU2SJ", name: "Alert Scheduling Channel?" },
  attendees: { key: "Col0880MX67U6", name: "Number/Type of Attendee" },
  weekday:   { key: "Col0889RXDF9A", name: "Day of the Week" },
  workers:   { key: "Col089BJLUQ0Y", name: "Number of Workers Needed" },
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * The List's schema (list_metadata.schema) → { name: column, date: column, … }
 * for each of COLUMNS it has. A column the List lacks is simply left out, and
 * that cell is skipped. Another List's columns can be passed as `wanted`.
 */
function resolveColumns(schema, wanted = COLUMNS) {
  const found = {};
  for (const [field, { key, name }] of Object.entries(wanted)) {
    const column =
      schema.find(c => c.key === key) ??
      schema.find(c => String(c.name).trim().toLowerCase() === name.toLowerCase());
    if (column) found[field] = column;
  }
  return found;
}

/** A select column's option ID for the choice labelled `label`, or null. */
function optionId(column, label) {
  const choice = column?.options?.choices?.find(c => String(c.label).toLowerCase() === label.toLowerCase());
  return choice?.value ?? null;
}

/** 14.5 → "2:30pm", 9 → "9am". Times are decimal hours, as stored on events. */
function clock(t) {
  const h = Math.floor(t);
  const m = Math.round((t - h) * 60);
  const suffix = h >= 12 && h < 24 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${String(m).padStart(2, "0")}${suffix}` : `${h12}${suffix}`;
}

/** The List's own style: "2pm-4pm", "12:30pm-1:30pm". */
function formatTimeRange(start, end) {
  return `${clock(start)}-${clock(end)}`;
}

/** "2026-12-15" → "Tuesday". Read by parts, so no timezone can shift it. */
function weekdayOf(dateStr) {
  const [y, m, d] = String(dateStr).split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** Today's date (YYYY-MM-DD) where the studio is, not where the server is. */
function todayIn(timeZone, now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(now)
      .map(p => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Slack takes text cells only as rich text blocks, never plain strings. */
function richText(text) {
  return [{ type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text }] }] }];
}

/**
 * The `initial_fields` for one date of an event.
 *
 * Status is Upcoming, or Completed straight away for a date already past.
 * "Alert Scheduling Channel?" is always No for now. Empty Details and
 * Attendees are left blank rather than written as empty text.
 *
 * `people` are the Slack accounts of the assigned staff, for People. Staff who
 * aren't linked to Slack have none, so they're simply not listed; with nobody
 * linked, People is left blank. `leads` is the creating manager's Slack account,
 * for Admins/Leads; left out when there isn't one, so whatever someone put
 * there in Slack stays.
 */
function itemFields(event, date, columns, today, { people = [], leads = [] } = {}) {
  const fields = [];
  const add = (field, value) => {
    if (columns[field]) fields.push({ column_id: columns[field].id, ...value });
  };

  add("name", { rich_text: richText(event.name) });
  add("date", { date: [date] });
  if (people.length) add("people", { user: [...new Set(people)] });
  if (leads.length) add("leads", { user: [...new Set(leads)] });
  add("time", { rich_text: richText(formatTimeRange(event.start, event.end)) });
  if (event.notes?.trim()) add("details", { rich_text: richText(event.notes.trim()) });

  const status = optionId(columns.status, date < today ? "Completed" : "Upcoming");
  if (status) add("status", { select: [status] });
  const no = optionId(columns.alert, "No");
  if (no) add("alert", { select: [no] });

  if (event.attendees?.trim()) add("attendees", { rich_text: richText(event.attendees.trim()) });
  add("weekday", { rich_text: richText(weekdayOf(date)) });
  if (Number.isInteger(event.staffNeeded)) add("workers", { number: [event.staffNeeded] });

  return fields;
}

module.exports = {
  COLUMNS,
  resolveColumns,
  optionId,
  formatTimeRange,
  weekdayOf,
  todayIn,
  itemFields,
};
