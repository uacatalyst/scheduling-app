"use strict";
const Notification = require("../models/Notification");
const { formatTime, formatDayLabel } = require("./scheduleDiff");

// Server-authored notifications for the request pipeline.
//
// Why these don't come from the client: the notification a request produces is
// addressed to somebody *else* — a coworker, or the manager — and carries a
// `requestId`, which is what puts Approve/Deny buttons on the manager's card.
// Letting the submitter write that text means an employee can put any words they
// like above the manager's Approve button, and name anyone as the sender.
//
// So the text is generated here, from the Request document the server just wrote,
// at the moment of the state transition. `POST /api/notifications` refuses
// `requestId` outright for the same reason — only this module sets it.
//
// Emitting is deliberately best-effort: a request transition that succeeded must
// not be reported as failed because a notification insert didn't land.

const TYPE_LABEL = { time_off: "drop shift", pickup: "shift pickup" };

// A day can hold more than one shift, so naming the hours is the difference
// between "cover my Tuesday" and something the reader can actually act on.
// Falls back to a bare "shift" for requests written before shifts were named.
const shiftPhrase = shift =>
  shift ? `${formatTime(shift.start)}–${formatTime(shift.end)} shift` : "shift";

async function emit(fields) {
  try {
    return await Notification.create(fields);
  } catch (err) {
    console.error("Notification insert failed:", err.message);
    return null;
  }
}

/**
 * A drop-shift request was just made: the manager gets the card with
 * Approve/Deny on it, and the requester a receipt that also carries their
 * Withdraw button. (Shift board posts notify nobody until they're picked up.)
 */
async function notifyRequestSubmitted(request) {
  const { staffId, staffName, dayLabel, note } = request;
  const quoted = note ? ` "${note}"` : "";

  await emit({
    requestId: String(request._id),
    type: "coverage",
    title: "Drop Shift Request",
    message: `${staffName} requested to drop their ${dayLabel} shift${quoted && "."}${quoted}`,
    from: staffName,
    recipients: "manager",
  });

  return emit({
    requestId: String(request._id),
    type: "shift_change",
    title: "Request Sent",
    message: `Your drop-shift request for ${dayLabel} was sent to the manager`,
    from: staffName,
    recipients: [staffId],
  });
}

/**
 * The requester took it back. A drop request was on the manager's desk, so they
 * hear about it; a board post taken down while still open had nobody waiting.
 */
async function notifyRequestWithdrawn(request, previousStatus) {
  const { type, staffName, dayLabel } = request;
  if (previousStatus === "open") return null;
  return emit({
    requestId: String(request._id),
    type: "shift_change",
    title: "Request Withdrawn",
    message: `${staffName} withdrew their ${TYPE_LABEL[type] ?? type} request for ${dayLabel} before it was approved`,
    from: staffName,
    recipients: "manager",
  });
}

// ── Event assignments ─────────────────────────────────────────────────────────

/** "Thu, Jul 23", "Thu, Jul 23 and 2 more dates", plus a note if it recurs. */
function describeWhen(event) {
  const days = event.days ?? [];
  const first = days.length ? formatDayLabel(days[0]) : null;
  const more = days.length > 1 ? ` and ${days.length - 1} more date${days.length > 2 ? "s" : ""}` : "";
  const recurs = event.repeating ? ", repeating weekly" : "";
  return first ? `${first}${more}${recurs}` : "an unscheduled date";
}

/**
 * Somebody was put on an event.
 *
 * Raised from the route rather than the editor so it fires however the assignment
 * happened — dragging an event onto a row, picking staff while creating it, or
 * anything added later. Being handed an event is a commitment with a time
 * attached, so the message carries the name, the date and the hours; "you've been
 * assigned to something" would just prompt a trip to the schedule to find out
 * what.
 *
 * One notification per person: they're addressed individually so each reads as
 * their own, and so dismissing one doesn't clear it for everybody else.
 */
async function notifyEventAssigned(event, staffIds) {
  const ids = (staffIds ?? []).filter(id => Number.isInteger(id));
  if (ids.length === 0) return null;

  const message =
    `You've been assigned to "${event.name}" on ${describeWhen(event)}`
    + `, ${formatTime(event.start)}–${formatTime(event.end)}`;

  return Promise.all(ids.map(id => emit({
    type: "event_assigned",
    title: "Assigned to an Event",
    message,
    from: "Manager",
    recipients: [id],
  })));
}

/**
 * Somebody came off an event.
 *
 * Worth saying for the same reason the assignment was: they may have planned
 * around it. It also covers a case nothing else announces — approving a cover or
 * swap releases the requester from events their remaining shifts no longer reach,
 * and the approval message only talks about shifts, so without this the event
 * quietly disappears from their schedule.
 *
 * `reason` distinguishes being taken off from the whole event being called off,
 * which read identically from the schedule but are not the same news.
 */
async function notifyEventUnassigned(event, staffIds, reason = "removed") {
  const ids = (staffIds ?? []).filter(id => Number.isInteger(id));
  if (ids.length === 0) return null;

  const when = describeWhen(event);
  const cancelled = reason === "cancelled";
  const message = cancelled
    ? `"${event.name}" on ${when} was cancelled — you're no longer assigned to it`
    : `You're no longer assigned to "${event.name}" on ${when}`;

  return Promise.all(ids.map(id => emit({
    type: "event_unassigned",
    title: cancelled ? "Event Cancelled" : "Removed from an Event",
    message,
    from: "Manager",
    recipients: [id],
  })));
}

/**
 * Someone picked up a shift from the board. The manager gets the card with
 * Approve/Deny on it (it carries the requestId); the poster and the person who
 * picked it up each get a receipt saying it's now waiting on the manager.
 *
 * `overLimit`, when set, is { hours, cap }: the week this would put the picker
 * at, and their weekly limit. Picking up is allowed regardless — the manager is
 * the one who decides — so it's said on their card rather than refused.
 */
async function notifyPickupClaimed(request, overLimit = null) {
  const { staffId, staffName, targetStaffId, targetName, dayLabel, requesterShift, note } = request;
  const hours = shiftPhrase(requesterShift);
  const quoted = note ? ` ${staffName}'s note: "${note}"` : "";
  const warning = overLimit
    ? ` This would put ${targetName} at ${overLimit.hours}h this week, over their ${overLimit.cap}h limit.`
    : "";

  await emit({
    requestId: String(request._id),
    type: "coverage",
    title: "Shift Pickup",
    message: `${targetName} wants to pick up ${staffName}'s ${hours} on ${dayLabel}${quoted || warning ? "." : ""}${quoted}${warning}`,
    from: targetName,
    recipients: "manager",
  });
  await emit({
    requestId: String(request._id),
    type: "shift_change",
    title: "Your Shift Was Picked Up",
    message: `${targetName} picked up your ${hours} on ${dayLabel}. Waiting on manager approval.`,
    from: targetName,
    recipients: [staffId],
  });
  return emit({
    requestId: String(request._id),
    type: "shift_change",
    title: "Pickup Sent",
    message: `You picked up ${staffName}'s ${hours} on ${dayLabel}. You'll hear back once the manager approves it.`,
    from: targetName,
    recipients: [targetStaffId],
  });
}

module.exports = {
  notifyRequestSubmitted,
  notifyPickupClaimed,
  notifyRequestWithdrawn,
  notifyEventAssigned,
  notifyEventUnassigned,
};
