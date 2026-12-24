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

module.exports = { shiftWords, dropDecision };
