"use strict";
const Request = require("../models/Request");
const Notification = require("../models/Notification");

/**
 * Close out what's left of the app's own shift board, now that the board lives
 * in Slack (see slack/shiftBoard.js).
 *
 * Posts still up on it, and shifts picked up from it but not yet approved, are
 * marked withdrawn: the page and buttons for them are gone. Their notifications
 * go too: the manager's "Shift Pickup" cards, the receipts the poster and the
 * person picking up got, and the "Pickup Approved" / "Back on the Board"
 * notices sent after a decision. Approved and denied requests stay as a record.
 *
 * Volunteers from the Slack board are pickups too, but carry `slack`, so
 * nothing here touches them.
 *
 * Run on every startup. Idempotent: once it has run, nothing matches and it
 * changes nothing. Safe to delete once it has run against production.
 */
async function retireAppShiftBoard() {
  try {
    const inApp = { type: "pickup", slack: { $exists: false } };
    const { modifiedCount } = await Request.updateMany(
      { ...inApp, status: { $in: ["open", "pending"] } },
      { status: "withdrawn" },
    );

    const ids = (await Request.find(inApp, { _id: 1 }).lean()).map(r => String(r._id));
    const linked = ids.length ? await Notification.deleteMany({ requestId: { $in: ids } }) : { deletedCount: 0 };
    const notices = await Notification.deleteMany({
      requestId: null,
      slackItemId: { $exists: false },
      type: { $in: ["approval", "shift_change"] },
      title: { $in: ["Pickup Approved", "Pickup Not Approved", "Back on the Board"] },
    });

    const removed = linked.deletedCount + notices.deletedCount;
    if (modifiedCount || removed) {
      console.log(`[requests] retired the app's shift board: withdrew ${modifiedCount} post(s), removed ${removed} notification(s)`);
    }
  } catch (err) {
    // Never worth failing startup over.
    console.error("[requests] shift board cleanup failed:", err.message);
  }
}

module.exports = { retireAppShiftBoard };
