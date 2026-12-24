"use strict";

// Reads postings off the Slack shift board, the List where student workers post
// shifts they need covered and others sign up under Volunteer(s), and works out
// what changed between two looks at it. Pure (no Slack or database calls), so
// it's testable on its own. slack/shiftBoard.js does the talking to Slack.

const { parseShiftTime } = require("./shiftTimes");
const { formatTimeRange } = require("./eventsListFields");

// The board's columns this reads. Found by internal key first, then by the name
// people see in Slack, the same way as the Events List (see eventsListFields.js).
const BOARD_COLUMNS = {
  title:      { key: "name",          name: "Event" },
  date:       { key: "date",          name: "Date" },
  type:       { key: "Col07NA5RJZ0V", name: "Type" },
  time:       { key: "Col07NFGQJDPW", name: "Time" },
  poster:     { key: "Col07NFJNE7RS", name: "Requested By:" },
  volunteers: { key: "Col07ND4C60R0", name: "Volunteer(s)" },
};

/** A select column's label for the option ID `value`, or null. */
function labelOf(column, value) {
  if (!value) return null;
  return column?.options?.choices?.find(c => c.value === value)?.label ?? null;
}

/**
 * One List item → the posting it describes:
 *   { id, title, date, type, timeText, hours, poster, volunteers }
 * `hours` is what the time reader made of the Time column (see shiftTimes.js).
 * `poster` and `volunteers` are Slack user IDs. A blank cell reads as empty.
 */
function readPosting(item, columns) {
  const cell = field => columns[field] && item.fields?.find(f => f.column_id === columns[field].id);
  const text = field => String(cell(field)?.text ?? "").trim();
  const users = field => [...new Set(cell(field)?.user ?? [])];
  const timeText = text("time");
  return {
    id: item.id,
    title: text("title"),
    date: cell("date")?.date?.[0] ?? null,
    type: labelOf(columns.type, cell("type")?.select?.[0]),
    timeText,
    hours: parseShiftTime(timeText),
    poster: users("poster")[0] ?? item.created_by ?? null,
    volunteers: users("volunteers"),
  };
}

/**
 * What changed on the board since the last look.
 *
 * `seen` maps each posting's ID to its volunteers at the last look; `postings`
 * is the board now. Returns `changes`, in board order, each one of
 *   { kind: "posted", posting }                 a posting that wasn't there before
 *   { kind: "volunteered", posting, userId }    a name added under Volunteer(s)
 *   { kind: "withdrew", posting, userId }       a name taken off
 * and the `seen` to pass in next time. A posting deleted from the board is
 * simply dropped.
 */
function compareBoard(seen, postings) {
  const changes = [];
  const next = new Map();
  for (const posting of postings) {
    const before = seen.get(posting.id);
    next.set(posting.id, posting.volunteers);
    if (!before) changes.push({ kind: "posted", posting });

    const had = new Set(before ?? []);
    for (const userId of posting.volunteers) {
      if (!had.has(userId)) changes.push({ kind: "volunteered", posting, userId });
    }
    const has = new Set(posting.volunteers);
    for (const userId of before ?? []) {
      if (!has.has(userId)) changes.push({ kind: "withdrew", posting, userId });
    }
  }
  return { changes, seen: next };
}

/** "2026-12-30" → "Wed, Dec 30". Read by parts, so no timezone can shift it. */
function shortDate(dateStr) {
  const [y, m, d] = String(dateStr ?? "").split("-").map(Number);
  if (!y || !m || !d) return "no date";
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    timeZone: "UTC", weekday: "short", month: "short", day: "numeric",
  });
}

/**
 * Who a Slack user is, for the log: their name on Manage Staff when they're
 * linked there. `names` is null when the database couldn't be asked.
 */
function who(userId, names) {
  if (!userId) return "someone";
  if (!names) return `Slack user ${userId}`;
  return names.get(userId) ?? `Slack user ${userId} (not linked in Manage Staff)`;
}

/** What the time reader made of a posting's hours, in a few words. */
function hoursNote({ timeText, hours }) {
  if (hours.sure) return formatTimeRange(hours.start, hours.end);
  const said = timeText ? `Time says "${timeText}"` : "Time is blank";
  if (hours.start == null) return `${said}, no hours read (${hours.reason})`;
  return `read as ${formatTimeRange(hours.start, hours.end)}, a manager should check (${hours.reason})`;
}

const MAX_TITLE = 80;
const titleOf = ({ title }) =>
  !title ? "untitled posting" : `"${title.length > MAX_TITLE ? title.slice(0, MAX_TITLE - 1) + "…" : title}"`;

/**
 * One change → a line for the server log. `today` is YYYY-MM-DD where the
 * studio is, for noting postings whose date has passed.
 */
function describeChange({ kind, posting, userId }, { names = null, today = "" } = {}) {
  const posted = `${who(posting.poster, names)}'s ${titleOf(posting)} on ${shortDate(posting.date)}`;
  const notes = [];
  if (posting.date && today && posting.date < today) notes.push("its date has passed");
  if (posting.type === "Coverage Found") notes.push("it's already marked Coverage Found");
  const tail = notes.length ? ` (${notes.join(", and ")})` : "";

  if (kind === "posted") return `new posting: ${posted}, ${hoursNote(posting)}${tail}`;
  if (kind === "volunteered") return `${who(userId, names)} volunteered for ${posted}, ${hoursNote(posting)}${tail}`;
  return `${who(userId, names)} took their name off ${posted}`;
}

module.exports = { BOARD_COLUMNS, labelOf, readPosting, compareBoard, shortDate, describeChange };
