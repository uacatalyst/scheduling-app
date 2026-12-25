"use strict";

// What staff members are told by Slack DM (see staffDm.js). Pure, so the
// wording can be tested on its own.

const { formatTimeRange } = require("./eventsListFields");
const { formatDayLabel } = require("../utils/scheduleDiff");

/** "9am-1pm shift", "shifts (9am-12pm, 2pm-5pm)", or just "shift". */
function shiftWords(shifts) {
  const list = (shifts ?? []).filter(s => Number.isFinite(Number(s?.start)) && Number.isFinite(Number(s?.end)));
  if (!list.length) return "shift";
  const ranges = list.map(s => formatTimeRange(Number(s.start), Number(s.end)));
  return list.length === 1 ? `${ranges[0]} shift` : `shifts (${ranges.join(", ")})`;
}

/** A manager decided a Drop Shift request: `status` is "approved" or "denied". */
function dropDecision(request, status) {
  const day = request.dayLabel || formatDayLabel(request.date);
  const what = shiftWords(request.requesterShifts);
  return status === "approved"
    ? `A manager approved dropping your ${what} on ${day}. It's off your schedule now.`
    : `A manager didn't approve dropping your ${what} on ${day}, so you're still scheduled for it.`;
}

/** "Thu, Jul 23", "Thu, Jul 23 and 2 more dates", plus a note if it repeats. */
function eventDates(event) {
  const days = [...(event.days ?? [])].sort();
  if (!days.length) return "an unscheduled date";
  const more = days.length > 1 ? ` and ${days.length - 1} more date${days.length > 2 ? "s" : ""}` : "";
  return `${formatDayLabel(days[0])}${more}${event.repeating ? ", repeating weekly" : ""}`;
}

/** An event someone was working was deleted. */
function eventCancelled(event, managerName) {
  const who = String(managerName ?? "").trim() || "A manager";
  const time = formatTimeRange(Number(event.start), Number(event.end));
  return `${who} cancelled ${event.name} on ${eventDates(event)}, ${time}. You're no longer scheduled for it.`;
}

module.exports = { shiftWords, dropDecision, eventDates, eventCancelled };
