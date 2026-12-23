"use strict";

// The Slack DM a student worker gets when a manager creates an external event
// with "Alert student workers" ticked. Pure — no Slack or database calls — so it
// can be tested alone.
//
// The Add Event form fills in the message from the event (name, dates, time) and
// the manager can edit it, so it arrives here as finished text. Every assigned
// worker gets the same message. These DMs count as official notice of a shift.

const MAX_MESSAGE_LENGTH = 1000;

/**
 * Why the `alert` sent with a new event can't be used, or null if it can.
 *
 *   alert: { message: "Alex Rivera scheduled you for ..." }
 *
 * Checked before the event is saved, so a bad alert fails the whole request
 * rather than saving an event whose alert then silently didn't go out.
 */
function validateAlert(alert, { category }) {
  if (alert === undefined || alert === null) return null;
  if (typeof alert !== "object" || Array.isArray(alert)) return "alert must be an object";
  if (category !== "external") return "Only external events can alert student workers";
  if (typeof alert.message !== "string" || !alert.message.trim()) {
    return "The alert message can't be empty";
  }
  if (alert.message.length > MAX_MESSAGE_LENGTH) {
    return `The alert message can be at most ${MAX_MESSAGE_LENGTH} characters`;
  }
  return null;
}

/**
 * The message as Slack should receive it. Slack reads <, > and & as markup —
 * `<!channel>` pings everyone, `<url|text>` disguises a link — so they're
 * escaped and show exactly as typed.
 */
function toSlackText(message) {
  return message.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

module.exports = { MAX_MESSAGE_LENGTH, validateAlert, toSlackText };
