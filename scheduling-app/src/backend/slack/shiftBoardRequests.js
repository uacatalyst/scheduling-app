"use strict";

// Turns Slack shift board volunteers into pickup requests for a manager to
// approve, and words what people are told. Pure (no Slack or database calls),
// so it's testable on its own. slack/shiftBoard.js and
// slack/shiftBoardActions.js do the talking.

const { formatTimeRange } = require("./eventsListFields");
const { formatDayLabel } = require("../utils/scheduleDiff");

/** "12pm-3pm", or a stand-in when the hours couldn't be read. */
const hoursText = shift => (shift ? formatTimeRange(shift.start, shift.end) : "hours not set yet");

/** A Slack mention, which Slack shows as the person's name. */
const mention = slackUserId => (slackUserId ? `<@${slackUserId}>` : "someone");

/** What the time reader made of a posting, as Request fields. */
function hoursFields(posting) {
  const { hours, timeText } = posting;
  const shift = hours.start == null ? null : { start: hours.start, end: hours.end };
  return {
    requesterShift: shift ?? undefined,
    "slack.timeText": timeText,
    "slack.postedShift": shift,
    "slack.hoursSure": Boolean(hours.sure),
    "slack.hoursNote": hours.sure ? "" : hours.reason ?? "",
  };
}

/**
 * The Request for one person who volunteered on a posting. `poster` and
 * `volunteer` are { staffId, name }: staffId null when they aren't linked on
 * Manage Staff, name their Slack name then.
 */
function volunteerRequest(listId, posting, volunteerSlackId, poster, volunteer) {
  const { requesterShift, ...hours } = hoursFields(posting);
  const slack = Object.fromEntries(Object.entries(hours).map(([k, v]) => [k.slice("slack.".length), v]));
  return {
    type: "pickup",
    status: "pending",
    staffId: poster.staffId,
    staffName: poster.name,
    targetStaffId: volunteer.staffId,
    targetName: volunteer.name,
    date: posting.date,
    dayLabel: formatDayLabel(posting.date),
    requesterShift,
    slack: {
      listId,
      itemId: posting.id,
      posterSlackId: posting.poster,
      volunteerSlackId,
      title: posting.title,
      ...slack,
    },
  };
}

/**
 * Whether a volunteer can be sent to a manager at all: a real date that hasn't
 * passed, and not the poster signing up for their own shift.
 */
function shouldRequest(posting, volunteerSlackId, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(posting.date ?? "")) return false;
  if (posting.date < today) return false;
  return volunteerSlackId !== posting.poster;
}

/**
 * How a still-pending request should change now that the board looks like
 * `posting` (undefined if the posting is gone):
 *   { close: true }   the posting was deleted, or the volunteer took their name off
 *   { set: {...} }    the posting's date, title or hours were edited
 *   null              nothing to do
 */
function pendingUpdate(request, posting) {
  if (!posting || !posting.volunteers.includes(request.slack.volunteerSlackId)) return { close: true };

  const set = {};
  if (posting.date !== request.date && /^\d{4}-\d{2}-\d{2}$/.test(posting.date ?? "")) {
    set.date = posting.date;
    set.dayLabel = formatDayLabel(posting.date);
  }
  if (posting.title !== request.slack.title) set["slack.title"] = posting.title;
  if (posting.timeText !== request.slack.timeText) {
    const { requesterShift, ...hours } = hoursFields(posting);
    Object.assign(set, hours);
    set.requesterShift = requesterShift ?? null;
  }
  return Object.keys(set).length ? { set } : null;
}

/**
 * Whether approved hours take in the whole posting, so nobody else who
 * volunteered is still needed. Hours the reader couldn't make out count as the
 * whole posting.
 */
function coversPosting(approved, posted) {
  if (!posted) return true;
  return approved.start <= posted.start && approved.end >= posted.end;
}

// ── Words ─────────────────────────────────────────────────────────────────────

/** The manager's notification for a posting someone volunteered on. */
function managerNotice(request) {
  const { staffName, dayLabel, slack } = request;
  const what = slack.title ? `"${slack.title}"` : "a shift";
  const time = slack.timeText ? ` (Time: "${slack.timeText}")` : "";
  return {
    title: "Shift Board Volunteer",
    message: `${staffName} posted ${what} on ${dayLabel}${time} to the Slack shift board. Approve whoever should cover it`,
  };
}

const dm = {
  /** To the poster, once a manager approves someone for their shift. */
  approvedPoster: request =>
    `Your shift on ${request.dayLabel}, ${hoursText(request.requesterShift)}, is covered: `
    + `${mention(request.slack.volunteerSlackId)} is taking it. A manager approved it and the schedule is updated.`,

  /** To the volunteer a manager approved. */
  approvedVolunteer: request =>
    `You're approved to cover ${mention(request.slack.posterSlackId)}'s shift on ${request.dayLabel}, `
    + `${hoursText(request.requesterShift)}. It's on your schedule now.`,

  /** To someone else who volunteered, once the whole posting went to another person. */
  coveredVolunteer: request =>
    `Thanks for volunteering for ${mention(request.slack.posterSlackId)}'s shift on ${request.dayLabel}. `
    + "Someone else is covering it, so you're all set.",

  /** To a volunteer a manager said no to. */
  deniedVolunteer: request =>
    `A manager didn't approve you covering ${mention(request.slack.posterSlackId)}'s shift on ${request.dayLabel}, `
    + "so you've been taken off its Volunteer(s) on the shift board.",
};

module.exports = {
  hoursText,
  volunteerRequest,
  shouldRequest,
  pendingUpdate,
  coversPosting,
  managerNotice,
  dm,
};
