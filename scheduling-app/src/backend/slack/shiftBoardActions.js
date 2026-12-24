"use strict";

// What happens once a manager decides on someone who volunteered on the Slack
// shift board (slack/shiftBoard.js is how they reach the manager):
//
//   Approve  The posting's Type becomes Coverage Found, and the poster and the
//            volunteer each get a DM. If the approved hours take in the whole
//            posting, anyone else still waiting on it is closed as "covered"
//            and told by DM that someone else got it. Their names stay on the
//            board, as a record.
//   Deny     The volunteer comes off the posting's Volunteer(s) and gets a DM.
//            The posting stays up for someone else.
//
// The schedule change itself is made by the manager's browser, the same way as
// for any pickup (see RequestsContext.approveRequest). Nothing here throws: a
// Slack failure is logged and the decision stands.

const { webApi } = require("@slack/bolt");
const Request = require("../models/Request");
const { resolveColumns, optionId } = require("./eventsListFields");
const { BOARD_COLUMNS } = require("./shiftBoardFields");
const { coversPosting, dm } = require("./shiftBoardRequests");

function isEnabled() {
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false") return false;
  return Boolean(process.env.SLACK_BOT_TOKEN);
}

let client = null;
function slack() {
  client ??= new webApi.WebClient(process.env.SLACK_BOT_TOKEN, { logLevel: webApi.LogLevel.ERROR });
  return client;
}

const describe = err => err?.data?.error ?? err?.message ?? String(err);

// Each board's columns, read once and reused. Dropped after a failed write so
// the next one re-reads them, in case the board's columns were changed.
const columnsCache = new Map();
function columnsFor(listId) {
  if (!columnsCache.has(listId)) {
    const loading = slack()
      .apiCall("slackLists.items.list", { list_id: listId, include_list: true, limit: 1 })
      .then(res => resolveColumns(res.list?.list_metadata?.schema ?? [], BOARD_COLUMNS));
    loading.catch(() => columnsCache.delete(listId));
    columnsCache.set(listId, loading);
  }
  return columnsCache.get(listId);
}

async function sendDm(slackUserId, text, about) {
  if (!slackUserId) return;
  try {
    // A user ID as the channel opens (or reuses) the bot's DM with them.
    await slack().chat.postMessage({ channel: slackUserId, text });
  } catch (err) {
    console.error(`[shift board] couldn't DM ${about}: ${describe(err)}`);
  }
}

/** Sets the posting's Type to Coverage Found. */
async function markCoverageFound({ listId, itemId }) {
  const columns = await columnsFor(listId);
  const found = optionId(columns.type, "Coverage Found");
  if (!found) throw new Error("the board's Type column has no Coverage Found option");
  await slack().apiCall("slackLists.items.update", {
    list_id: listId,
    cells: [{ row_id: itemId, column_id: columns.type.id, select: [found] }],
  });
}

/**
 * Takes one person off the posting's Volunteer(s), leaving anyone else on it.
 * Reads the cell fresh first, so it only ever removes that one name. (Someone
 * adding themselves in the second between the read and the write would be
 * dropped too; they'd just sign up again.)
 */
async function removeVolunteer({ listId, itemId, volunteerSlackId }) {
  const columns = await columnsFor(listId);
  if (!columns.volunteers) throw new Error("the board has no Volunteer(s) column");
  const res = await slack().apiCall("slackLists.items.info", { list_id: listId, id: itemId });
  const cell = res.record?.fields?.find(f => f.column_id === columns.volunteers.id);
  const now = cell?.user ?? [];
  if (!now.includes(volunteerSlackId)) return;
  await slack().apiCall("slackLists.items.update", {
    list_id: listId,
    cells: [{ row_id: itemId, column_id: columns.volunteers.id, user: now.filter(u => u !== volunteerSlackId) }],
  });
}

/**
 * After someone is approved: closes everyone else still waiting on the same
 * posting, when the approved hours cover all of it. Database only. Returns the
 * requests it closed, for announceApproval to tell.
 */
async function closeOtherVolunteers(request) {
  const { slack: from, requesterShift } = request;
  if (!from || !requesterShift || !coversPosting(requesterShift, from.postedShift)) return [];
  const others = await Request.find(
    { "slack.listId": from.listId, "slack.itemId": from.itemId, status: "pending", _id: { $ne: request._id } },
    { _id: 1 },
  ).lean();
  const closed = [];
  for (const { _id } of others) {
    const done = await Request.findOneAndUpdate({ _id, status: "pending" }, { status: "covered" }, { returnDocument: "after" }).lean();
    if (done) closed.push(done);
  }
  return closed;
}

/** After someone is approved. Not awaited by the route; never throws. */
async function announceApproval(request, closed = []) {
  const name = request.targetName;
  if (!isEnabled()) {
    console.error(`[shift board] ${name} was approved, but Slack is off: set Coverage Found and DM them by hand`);
    return;
  }
  try {
    await markCoverageFound(request.slack);
  } catch (err) {
    columnsCache.delete(request.slack.listId);
    console.error(`[shift board] couldn't set Coverage Found after approving ${name}: ${describe(err)}`);
  }
  await sendDm(request.slack.posterSlackId, dm.approvedPoster(request), `${request.staffName} that ${name} is covering`);
  await sendDm(request.slack.volunteerSlackId, dm.approvedVolunteer(request), `${name} that they're approved`);
  for (const other of closed) {
    await sendDm(other.slack.volunteerSlackId, dm.coveredVolunteer(other), `${other.targetName} that someone else got it`);
  }
  console.log(`[shift board] approved ${name} for ${request.staffName}'s shift on ${request.dayLabel}`
    + (closed.length ? `; ${closed.length} other volunteer(s) told someone else got it` : ""));
}

/** After someone is denied. Not awaited by the route; never throws. */
async function announceDenial(request) {
  const name = request.targetName;
  if (!isEnabled()) {
    console.error(`[shift board] ${name} was denied, but Slack is off: take them off the posting by hand`);
    return;
  }
  try {
    await removeVolunteer(request.slack);
  } catch (err) {
    columnsCache.delete(request.slack.listId);
    console.error(`[shift board] couldn't take ${name} off the posting after denying them: ${describe(err)}. Take them off by hand`);
  }
  await sendDm(request.slack.volunteerSlackId, dm.deniedVolunteer(request), `${name} that they weren't approved`);
  console.log(`[shift board] denied ${name} for ${request.staffName}'s shift on ${request.dayLabel}`);
}

module.exports = { closeOtherVolunteers, announceApproval, announceDenial, markCoverageFound, removeVolunteer };
