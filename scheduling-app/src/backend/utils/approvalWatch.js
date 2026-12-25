"use strict";
const Request = require("../models/Request");
const Notification = require("../models/Notification");

// Catches an approval that never finished.
//
// A drop or a Slack volunteer's approval is announced only once the manager's
// browser has saved the schedule change (POST /api/requests/:id/announce). If
// the browser never gets there — the tab closed, the connection dropped, the
// save failed — the request is approved but nobody has been told, and the
// schedule may not have changed. That can't be finished automatically: only a
// person can tell whether the schedule change went through. So after a while
// the managers get one notice to check, and the request stops waiting.

const STALE_AFTER = 10 * 60 * 1000;
const CHECK_EVERY = 5 * 60 * 1000;

function describe(request) {
  const day = request.dayLabel || request.date;
  return request.slack
    ? `${request.targetName} covering ${request.staffName}'s shift on ${day}`
    : `${request.staffName} dropping their shift on ${day}`;
}

async function checkStuckApprovals() {
  const stuck = await Request.find({
    announcePending: true,
    approvedAt: { $lt: new Date(Date.now() - STALE_AFTER) },
  }).lean();

  for (const request of stuck) {
    // Claimed first, so two servers or two runs can't both send the notice.
    const claimed = await Request.updateOne(
      { _id: request._id, announcePending: true },
      { $unset: { announcePending: 1 } },
    );
    if (!claimed.modifiedCount) continue;
    console.error(`[requests] approval of ${describe(request)} never finished; told the managers`);
    await Notification.create({
      type: "approval",
      title: "Approval Didn't Finish",
      message: `${describe(request)} was approved, but the approval didn't finish, so the schedule may not have `
        + `changed and nobody was told. Check that day's schedule, then let them know.`,
      from: "CATalyst",
      recipients: "manager",
    });
  }
}

/** Starts the check (first run a minute after startup). */
function startApprovalWatch() {
  const run = () => checkStuckApprovals().catch(err => {
    console.error(`[requests] checking for unfinished approvals failed: ${err.message}`);
  });
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, CHECK_EVERY).unref();
}

module.exports = { startApprovalWatch, checkStuckApprovals };
