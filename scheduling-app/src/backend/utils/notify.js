"use strict";
const Notification = require("../models/Notification");
const { formatTime, formatDayLabel } = require("./scheduleDiff");
const { dmStaff } = require("../slack/staffDm");
const { dropDecision, eventCancelled } = require("../slack/staffDmMessages");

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

const TYPE_LABEL = { time_off: "drop shift" };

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
 * Approve/Deny on it. The requester gets no receipt; the Drop Shift page shows
 * what's still waiting, with a Withdraw button. (Shift board volunteers come
 * from Slack; see slack/shiftBoard.js.)
 */
async function notifyRequestSubmitted(request) {
  const { staffName, dayLabel, note } = request;
  const quoted = note ? ` "${note}"` : "";

  return emit({
    requestId: String(request._id),
    type: "coverage",
    title: "Drop Shift Request",
    message: `${staffName} requested to drop their ${dayLabel} shift${quoted && "."}${quoted}`,
    from: staffName,
    recipients: "manager",
  });
}

/**
 * A manager approved or denied a drop-shift request. The requester hears by
 * Slack DM; only if Slack can't reach them (not linked, or Slack is down) do
 * they get it as an in-app notification instead.
 */
async function notifyDropDecision(request) {
  const text = dropDecision(request, request.status);
  const { sent, reason } = await dmStaff(request.staffId, text);
  if (sent) return null;
  console.log(`[slack] couldn't DM ${request.staffName} about their drop request (${reason}); left it in the app instead`);
  return emit({
    type: "approval",
    title: request.status === "approved" ? "Request Approved" : "Request Denied",
    message: text,
    from: "Manager",
    recipients: [request.staffId],
  });
}

/**
 * The requester took back a drop request that was on the manager's desk.
 */
async function notifyRequestWithdrawn(request) {
  const { type, staffName, dayLabel } = request;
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
async function notifyEventUnassigned(event, staffIds, reason = "removed", managerName = null) {
  const ids = (staffIds ?? []).filter(id => Number.isInteger(id));
  if (ids.length === 0) return null;

  // A cancelled event goes to Slack first, like a drop decision: a DM to each
  // person linked there, and the in-app notice below only for anyone Slack
  // can't reach.
  if (reason === "cancelled") {
    const text = eventCancelled(event, managerName);
    const unreached = [];
    await Promise.all(ids.map(async id => {
      const { sent, reason: why } = await dmStaff(id, text);
      if (!sent) {
        console.log(`[slack] couldn't DM staff ${id} that "${event.name}" was cancelled (${why}); left it in the app instead`);
        unreached.push(id);
      }
    }));
    if (!unreached.length) return null;
    return Promise.all(unreached.map(id => emit({
      type: "event_unassigned",
      title: "Event Cancelled",
      message: `"${event.name}" on ${describeWhen(event)} was cancelled — you're no longer assigned to it`,
      from: managerName || "Manager",
      recipients: [id],
    })));
  }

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

module.exports = {
  notifyRequestSubmitted,
  notifyDropDecision,
  notifyRequestWithdrawn,
  notifyEventAssigned,
  notifyEventUnassigned,
};
