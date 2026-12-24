"use strict";

// Watches the Slack shift board, the List where student workers post shifts
// they need covered and others sign up under Volunteer(s). The board lives in
// Slack; the app only steps in when someone volunteers.
//
// Once a minute it reads the board and:
//   - logs new postings, new volunteers, and names taken off, with the hours
//     the time reader made of each posting (see shiftTimes.js)
//   - turns each new volunteer into a pending pickup request, and puts it on
//     the managers' notification for that posting (one per posting, with an
//     Approve and Deny for each person who volunteered)
//   - keeps requests still waiting on a manager in step with the board: closed
//     if the volunteer takes their name off or the posting is deleted, updated
//     if the posting's date or hours are edited, and filled in with the staff
//     member once someone is linked on Manage Staff
// What happens on Approve and Deny is in shiftBoardActions.js.
//
// What it has seen is kept in the database (models/ShiftBoardState.js), so a
// restart doesn't miss anyone. The very first look at a board only records
// what's there: people already volunteering then are never sent to a manager.
// Volunteers on postings whose date has passed are logged but not sent.
//
// Off unless SLACK_SHIFT_BOARD_ID is set (the ID in the board's link, starting
// with F) along with SLACK_BOT_TOKEN, and always off with SLACK_ENABLED=false.
// Needs lists:read, users:read, and for the actions lists:write and chat:write.

const { webApi } = require("@slack/bolt");
const Staff = require("../models/Staff");
const Request = require("../models/Request");
const Notification = require("../models/Notification");
const ShiftBoardState = require("../models/ShiftBoardState");
const { resolveColumns, todayIn } = require("./eventsListFields");
const { BOARD_COLUMNS, readPosting, compareBoard, describeChange } = require("./shiftBoardFields");
const { volunteerRequest, shouldRequest, pendingUpdate, managerNotice } = require("./shiftBoardRequests");

const TIME_ZONE = process.env.APP_TIME_ZONE || "America/Phoenix";
const MINUTE = 60 * 1000;
const PAGE_SIZE = 100;
// A guard against a cursor that never ends. The board had about 50 postings at
// the end of 2026.
const MAX_PAGES = 50;

const boardId = () => process.env.SLACK_SHIFT_BOARD_ID || "";

function isEnabled() {
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false") return false;
  return Boolean(process.env.SLACK_BOT_TOKEN && boardId());
}

let client = null;
function slack() {
  client ??= new webApi.WebClient(process.env.SLACK_BOT_TOKEN, { logLevel: webApi.LogLevel.ERROR });
  return client;
}

const describe = err => err?.data?.error ?? err?.message ?? String(err);

/**
 * Every posting on the board right now (see readPosting). The columns are read
 * fresh each time, so a column renamed in Slack is picked up on the next look.
 * Throws rather than return part of the board: a missing page would look like
 * postings being deleted and posted again.
 */
async function readBoard(id = boardId()) {
  let columns = null;
  let cursor;
  const postings = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await slack().apiCall("slackLists.items.list", {
      list_id: id,
      limit: PAGE_SIZE,
      ...(cursor ? { cursor } : { include_list: true }),
    });
    if (!columns) {
      columns = resolveColumns(res.list?.list_metadata?.schema ?? [], BOARD_COLUMNS);
      if (!columns.volunteers) throw new Error("the board has no Volunteer(s) column");
    }
    for (const item of res.items ?? []) postings.push(readPosting(item, columns));
    cursor = res.response_metadata?.next_cursor;
    if (!cursor) return postings;
  }
  throw new Error(`the board has more than ${PAGE_SIZE * MAX_PAGES} postings`);
}

// ── People ────────────────────────────────────────────────────────────────────

/**
 * Slack user ID → staff name, for the people linked on Manage Staff. Null when
 * the database can't be reached, so the log shows Slack IDs instead.
 */
async function namesFor(userIds) {
  if (!userIds.length) return new Map();
  try {
    const staff = await Staff.find({ slackUserId: { $in: userIds } }, { name: 1, slackUserId: 1 }).lean();
    return new Map(staff.map(s => [s.slackUserId, s.name]));
  } catch (err) {
    console.error(`[shift board] couldn't look up names: ${describe(err)}`);
    return null;
  }
}

/** The name someone goes by in Slack, for people not linked on Manage Staff. */
async function slackNameOf(slackUserId) {
  try {
    const { user } = await slack().users.info({ user: slackUserId });
    const p = user?.profile ?? {};
    return p.display_name || p.real_name || user?.real_name || user?.name || `Slack user ${slackUserId}`;
  } catch {
    return `Slack user ${slackUserId}`;
  }
}

/** { staffId, name } for a Slack user: their staff record if linked. */
async function personFor(slackUserId) {
  const staff = slackUserId ? await Staff.findOne({ slackUserId }, { name: 1 }).lean() : null;
  if (staff) return { staffId: staff._id, name: staff.name };
  return { staffId: null, name: slackUserId ? await slackNameOf(slackUserId) : "Someone" };
}

// ── Requests ──────────────────────────────────────────────────────────────────

/**
 * Puts a request on the managers' notification for its posting: creates it, or
 * brings an existing one back to the top as unread.
 */
async function noticeFor(request) {
  const { title, message } = managerNotice(request);
  await Notification.findOneAndUpdate(
    { slackItemId: request.slack.itemId, recipients: "manager" },
    {
      $set: { title, message, from: request.targetName, read: false, createdAt: new Date() },
      $setOnInsert: { type: "coverage" },
    },
    { upsert: true },
  );
}

/** Someone new under Volunteer(s): a pending request and a manager notification. */
async function recordVolunteer(listId, posting, volunteerSlackId, today) {
  if (!shouldRequest(posting, volunteerSlackId, today)) return;
  const waiting = await Request.exists({
    "slack.listId": listId, "slack.itemId": posting.id, "slack.volunteerSlackId": volunteerSlackId, status: "pending",
  });
  if (waiting) return;

  const [poster, volunteer] = await Promise.all([personFor(posting.poster), personFor(volunteerSlackId)]);
  const request = await Request.create(volunteerRequest(listId, posting, volunteerSlackId, poster, volunteer));
  await noticeFor(request);
}

/**
 * Brings requests still waiting on a manager in line with the board, and fills
 * in the staff member for anyone linked on Manage Staff since.
 */
async function syncPending(listId, postings) {
  const pending = await Request.find({ "slack.listId": listId, status: "pending" }).lean();
  if (!pending.length) return;
  const byId = new Map(postings.map(p => [p.id, p]));

  const unlinked = new Set();
  for (const r of pending) {
    if (r.staffId == null && r.slack.posterSlackId) unlinked.add(r.slack.posterSlackId);
    if (r.targetStaffId == null) unlinked.add(r.slack.volunteerSlackId);
  }
  const linked = unlinked.size
    ? new Map((await Staff.find({ slackUserId: { $in: [...unlinked] } }, { name: 1, slackUserId: 1 }).lean())
      .map(s => [s.slackUserId, s]))
    : new Map();

  for (const r of pending) {
    const change = pendingUpdate(r, byId.get(r.slack.itemId));
    if (change?.close) {
      const done = await Request.updateOne({ _id: r._id, status: "pending" }, { status: "withdrawn" });
      if (done.modifiedCount) {
        console.log(`[shift board] closed ${r.targetName}'s request for ${r.staffName}'s shift on ${r.dayLabel}: `
          + `${byId.has(r.slack.itemId) ? "they took their name off" : "the posting was deleted"}`);
      }
      continue;
    }
    const set = { ...change?.set };
    const poster = r.staffId == null && linked.get(r.slack.posterSlackId);
    if (poster) Object.assign(set, { staffId: poster._id, staffName: poster.name });
    const volunteer = r.targetStaffId == null && linked.get(r.slack.volunteerSlackId);
    if (volunteer) Object.assign(set, { targetStaffId: volunteer._id, targetName: volunteer.name });
    if (Object.keys(set).length) await Request.updateOne({ _id: r._id, status: "pending" }, { $set: set });
  }
}

// ── Watching ──────────────────────────────────────────────────────────────────

async function loadSeen(listId) {
  const doc = await ShiftBoardState.findOne({ listId }).lean();
  return doc ? new Map(Object.entries(doc.seen ?? {})) : null;
}

async function saveSeen(listId, seen) {
  await ShiftBoardState.updateOne(
    { listId },
    { $set: { seen: Object.fromEntries(seen), updatedAt: new Date() }, $setOnInsert: { startedAt: new Date() } },
    { upsert: true },
  );
}

let checking = false;
let failing = false;

/** One look at the board. Never throws. */
async function checkBoard() {
  if (checking) return;
  checking = true;
  try {
    const id = boardId();
    const postings = await readBoard(id);
    const before = await loadSeen(id);
    if (failing) console.log("[shift board] checking the board works again");
    failing = false;

    if (!before) {
      await saveSeen(id, compareBoard(new Map(), postings).seen);
      console.log(`[shift board] started watching ${postings.length} postings; anyone already volunteering counts as seen`);
      return;
    }

    const { changes, seen } = compareBoard(before, postings);
    const today = todayIn(TIME_ZONE);
    if (changes.length) {
      const ids = [...new Set(changes.flatMap(c => [c.posting.poster, c.userId]).filter(Boolean))];
      const names = await namesFor(ids);
      for (const change of changes) console.log(`[shift board] ${describeChange(change, { names, today })}`);
    }

    // Each new volunteer is recorded before what's been seen is saved, so a
    // failure part-way is retried on the next look rather than lost. Recording
    // is skipped for anyone already waiting, so a retry can't double up.
    for (const change of changes) {
      if (change.kind === "volunteered") await recordVolunteer(id, change.posting, change.userId, today);
    }
    if (changes.length || seen.size !== before.size) await saveSeen(id, seen);

    await syncPending(id, postings);
  } catch (err) {
    // Logged once per outage, not every minute it lasts.
    if (!failing) console.error(`[shift board] couldn't check the board: ${describe(err)}. Trying again every minute`);
    failing = true;
  } finally {
    checking = false;
  }
}

/** Starts watching: a first look shortly after startup, then every minute. */
function startShiftBoardWatch() {
  if (!isEnabled()) return false;
  setTimeout(() => {
    checkBoard();
    setInterval(checkBoard, MINUTE).unref();
  }, 15 * 1000).unref();
  return true;
}

module.exports = { isEnabled, boardId, readBoard, checkBoard, startShiftBoardWatch };
