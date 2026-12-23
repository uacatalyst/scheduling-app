"use strict";

// The Slack DM a student worker gets when a manager creates an external event
// with "Alert student workers" ticked. Pure — no Slack or database calls — so it
// can be tested alone.
//
// A manager writes one template, and each assigned worker gets their own copy,
// with their own {dates} and the rest filled in. These DMs count as official notice
// of a shift, so the text has to be right: a placeholder that isn't one of ours
// (a typo like {evnet}) is refused, not sent as written.

const { formatTime, formatDayLabel } = require("../utils/scheduleDiff");

const DEFAULT_TEMPLATE = "{manager} scheduled you for {event} on {dates}, {time}.";

const PLACEHOLDERS = ["manager", "event", "dates", "time"];

const MAX_TEMPLATE_LENGTH = 1000;

/** Every {word} in the template that isn't one of PLACEHOLDERS, each once. */
function unknownPlaceholders(template) {
  const found = String(template ?? "").match(/\{[^{}\s]*\}/g) ?? [];
  const unknown = found
    .map(p => p.slice(1, -1))
    .filter(word => !PLACEHOLDERS.includes(word));
  return [...new Set(unknown)];
}

/** Why this template can't be sent, or null if it can. */
function validateTemplate(template) {
  if (typeof template !== "string" || !template.trim()) {
    return "The alert message can't be empty";
  }
  if (template.length > MAX_TEMPLATE_LENGTH) {
    return `The alert message can be at most ${MAX_TEMPLATE_LENGTH} characters`;
  }
  const unknown = unknownPlaceholders(template);
  if (unknown.length) {
    const list = unknown.map(w => `{${w}}`).join(", ");
    return `The alert message has ${unknown.length > 1 ? "placeholders" : "a placeholder"} the app doesn't know: ${list}. `
      + `Use ${PLACEHOLDERS.map(w => `{${w}}`).join(", ")}.`;
  }
  return null;
}

/**
 * ["2027-01-22"] → "Fri, Jan 22"
 * ["2027-01-22", "2027-01-29"] → "Fri, Jan 22 and Fri, Jan 29"
 * Three or more: "Fri, Jan 22; Fri, Jan 29 and Mon, Feb 1" — semicolons, because
 * each label already has a comma in it.
 */
function formatDates(dates) {
  const labels = [...new Set(dates ?? [])].sort().map(formatDayLabel);
  if (labels.length <= 1) return labels[0] ?? "";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join("; ")} and ${labels[labels.length - 1]}`;
}

/**
 * Slack reads <, > and & as markup — `<!channel>` pings everyone, `<url|text>`
 * disguises a link. Escaped, they show as typed.
 */
function escapeSlack(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * One worker's message.
 *
 * `dates` is this worker's own dates, not every date of the event: the form
 * assigns people per date, so someone picked only for Tuesday is only told about
 * Tuesday. Expects a template validateTemplate accepted.
 */
function buildMessage(template, { managerName, event, dates }) {
  const values = {
    manager: String(managerName ?? "").trim() || "A manager",
    event: String(event.name ?? "").trim(),
    dates: formatDates(dates),
    time: `${formatTime(event.start)}–${formatTime(event.end)}`,
  };
  const filled = template.replace(/\{(\w+)\}/g, (match, word) =>
    Object.hasOwn(values, word) ? values[word] : match,
  );
  return escapeSlack(filled);
}

/**
 * Why the `alert` sent with a new event can't be used, or null if it can.
 *
 *   alert: { message: "...", datesByStaff: { "12": ["2027-01-21"], ... } }
 *
 * Checked before the event is saved, so a bad message fails the whole request
 * rather than saving an event whose alert then silently didn't go out.
 * `datesByStaff` is optional; it narrows each worker's dates to the ones they
 * were picked for, and may only name assigned workers and the event's own dates.
 */
function validateAlert(alert, { category, assignedStaff, days }) {
  if (alert === undefined || alert === null) return null;
  if (typeof alert !== "object" || Array.isArray(alert)) return "alert must be an object";
  if (category !== "external") return "Only external events can alert student workers";

  const messageError = validateTemplate(alert.message);
  if (messageError) return messageError;

  if (alert.datesByStaff === undefined) return null;
  const byStaff = alert.datesByStaff;
  if (typeof byStaff !== "object" || byStaff === null || Array.isArray(byStaff)) {
    return "alert.datesByStaff must be an object";
  }
  const assigned = new Set(assignedStaff ?? []);
  const eventDays = new Set(days ?? []);
  for (const [key, dates] of Object.entries(byStaff)) {
    if (!assigned.has(Number(key))) return `alert.datesByStaff names staff ${key}, who isn't assigned to the event`;
    if (!Array.isArray(dates) || dates.some(d => !eventDays.has(d))) {
      return `alert.datesByStaff has a date for staff ${key} that isn't one of the event's dates`;
    }
  }
  return null;
}

/**
 * The dates one worker is told about: the ones they were picked for, or every
 * date of the event when the form didn't say (or said none).
 */
function datesFor(alert, event, staffId) {
  const picked = alert?.datesByStaff?.[String(staffId)];
  return Array.isArray(picked) && picked.length ? picked : (event.days ?? []);
}

module.exports = {
  DEFAULT_TEMPLATE,
  PLACEHOLDERS,
  MAX_TEMPLATE_LENGTH,
  unknownPlaceholders,
  validateTemplate,
  formatDates,
  buildMessage,
  validateAlert,
  datesFor,
};
