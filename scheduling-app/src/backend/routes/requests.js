"use strict";
const router = require("express").Router();
const Request = require("../models/Request");
const { sendWriteError } = require("../utils/respond");
const { unknownStaffIds } = require("../utils/roster");
const { notifyRequestSubmitted, notifyRequestWithdrawn, notifyDropDecision } = require("../utils/notify");
const { GRID } = require("../slack/shiftTimes");
const { closeOtherVolunteers, announceApproval, announceDenial } = require("../slack/shiftBoardActions");

// GET /api/requests
// The manager needs every request (to approve/deny); an employee gets the ones
// they're involved in (as requester or target), based on the verified identity
// on the session token.

router.get("/", async (req, res) => {
  try {
    const { role, staffId } = req.user;
    const filter =
      role === "manager"
        ? {}
        : { $or: [{ staffId }, { targetStaffId: staffId }] };
    res.json(await Request.find(filter).sort({ createdAt: -1 }));
  } catch (err) {
    sendWriteError(res, err);
  }
});

// POST /api/requests

router.post("/", async (req, res) => {
  try {
    const { type, staffId, staffName, date, dayLabel, note, requesterShifts } = req.body;
    // An employee may only file requests as themselves.
    if (req.user.role !== "manager" && staffId !== req.user.staffId) {
      return res.status(403).json({ error: "Cannot submit a request for another staff member" });
    }

    // A drop-shift request, straight to the manager. (Pickups only come from
    // the shift board in Slack; see slack/shiftBoard.js.)
    if (type !== "time_off") {
      return res.status(400).json({ error: "type must be time_off" });
    }

    // `staffId` is checked against the roster: an employee's own id comes from
    // their verified session, but a manager may file on somebody's behalf, and
    // that id is taken from the body.
    const missing = await unknownStaffIds([staffId]);
    if (missing.length) {
      return res.status(400).json({ error: `No staff member with id ${missing.join(", ")}` });
    }

    // Kept as sent: a record of what the requester saw. Faking it would only
    // break their own request, since approval compares it against the live
    // schedule and refuses on any mismatch.
    const isShift = s =>
      s && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end));
    const request = await Request.create({
      type, status: "pending", staffId, staffName, date, dayLabel, note,
      requesterShifts: Array.isArray(requesterShifts)
        ? requesterShifts.filter(isShift).map(sh => ({ start: Number(sh.start), end: Number(sh.end) }))
        : undefined,
    });

    // Announced from here rather than by the client: the manager's copy carries
    // the requestId that drives the Approve button, so its wording can't be left
    // to the submitter.
    await notifyRequestSubmitted(request);

    res.status(201).json(request);
  } catch (err) {
    sendWriteError(res, err);
  }
});

// ── Slack shift board volunteers ─────────────────────────────────────────────

const onQuarterHour = n => Number.isFinite(n) && Number.isInteger(n * 4);

// Hours for a Slack volunteer, as the manager settled them on the card: on
// 15-minute marks, start before end, inside the hours the schedule shows.
// Null if they don't pass.
function readHours(hours) {
  const start = Number(hours?.start);
  const end = Number(hours?.end);
  if (!onQuarterHour(start) || !onQuarterHour(end) || start >= end) return null;
  if (start < GRID.start || end > GRID.end) return null;
  return { start, end };
}

// Approve or deny someone who volunteered on the Slack shift board. Unlike an
// in-app pickup, a denial doesn't put anything back on a board: the posting is
// in Slack, and stays up there. What Slack hears about it is in
// slack/shiftBoardActions.js, sent once the decision is saved.
async function decideSlackVolunteer(req, res, existing, status) {
  if (existing.status !== "pending") {
    return res.status(409).json({ error: `This request was already ${existing.status}`, status: existing.status });
  }

  const update = { status };
  if (status === "approved") {
    update.announcePending = true;
    update.approvedAt = new Date();
    const unlinked = [
      existing.staffId == null && existing.staffName,
      existing.targetStaffId == null && existing.targetName,
    ].filter(Boolean);
    if (unlinked.length) {
      return res.status(409).json({
        error: `${unlinked.join(" and ")} ${unlinked.length > 1 ? "aren't" : "isn't"} linked to Slack on Manage Staff yet. Link them there, then approve`,
      });
    }
    const hours = readHours(req.body.hours ?? existing.requesterShift);
    if (!hours) {
      return res.status(400).json({ error: "Set the hours first, on 15-minute marks between 7 AM and 8 PM" });
    }
    update.requesterShift = hours;
  }

  const request = await Request.findOneAndUpdate(
    { _id: existing._id, status: "pending" },
    update,
    { returnDocument: "after", runValidators: true },
  );
  if (!request) {
    return res.status(409).json({ error: "Someone else just decided this one. Refresh to see what happened" });
  }

  // A denial is told straight away: nothing about the schedule changes. An
  // approval waits for POST /:id/announce, which the manager's browser sends
  // once the schedule change is saved.
  if (status === "denied") announceDenial(request.toObject());
  return res.json(request);
}

/** Tells everyone about an approval that has just been announced. Never throws. */
async function tellEveryone(request, closed) {
  if (request.slack) {
    await announceApproval(request, closed);
  } else if (request.type === "time_off") {
    await notifyDropDecision(request).catch(err => {
      console.error(`[requests] couldn't tell ${request.staffName} about their drop request: ${err.message}`);
    });
  }
}

// PATCH /api/requests/:id
// Two transitions live here, each with its own authority:
//
//   pending → approved | denied     the manager decides (a Slack shift board
//                                   volunteer goes through decideSlackVolunteer)
//   pending → withdrawn             the requester takes back a drop request
//
// Both are written as a precondition inside the update query rather than a
// read-then-write, so they're atomic — two clients acting at the same moment
// can't both succeed.

const MANAGER_DECISIONS = ["approved", "denied"];
const WITHDRAWN = "withdrawn";

router.patch("/:id", async (req, res) => {
  try {
    const { status } = req.body;
    const isWithdrawal = status === WITHDRAWN;
    const isManagerDecision = MANAGER_DECISIONS.includes(status);

    if (!isManagerDecision && !isWithdrawal) {
      return res.status(400).json({ error: `status must be one of: ${[...MANAGER_DECISIONS, WITHDRAWN].join(", ")}` });
    }

    let filter;
    if (isWithdrawal) {
      // Matching on staffId authorizes and guards in one query: only the person
      // who raised it can take it back, and only before a decision. A manager
      // has no staffId, so this never matches for them — they deny instead.
      //
      // Pickups aren't withdrawn here: they come from the shift board in Slack,
      // and taking a name off there closes them (see slack/shiftBoard.js).
      filter = {
        _id: req.params.id,
        staffId: req.user?.staffId ?? null,
        type: { $ne: "pickup" },
        status: "pending",
      };
    } else if (isManagerDecision) {
      if (req.user?.role !== "manager") {
        return res.status(403).json({ error: "Manager access required" });
      }
      filter = { _id: req.params.id, status: "pending" };

      const fromSlack = await Request.findOne({ _id: req.params.id, slack: { $exists: true } }).lean();
      if (fromSlack) return decideSlackVolunteer(req, res, fromSlack, status);
    }

    // A drop approval is announced later, once the schedule change is saved
    // (see POST /:id/announce); a denial is announced below.
    const approvingDrop = status === "approved";
    const request = await Request.findOneAndUpdate(
      filter,
      approvingDrop && isManagerDecision
        ? { status, announcePending: true, approvedAt: new Date() }
        : { status },
      { new: true, runValidators: true },
    );

    if (!request) {
      // Nothing matched — work out why, so the caller knows whether to retry,
      // refresh, or give up.
      const existing = await Request.findById(req.params.id);
      if (!existing) return res.status(404).json({ error: "Not found" });

      if (isWithdrawal && existing.type === "pickup") {
        return res.status(409).json({
          error: "Shift board posts are handled in Slack. Take your name off or delete the posting there",
          status: existing.status,
        });
      }
      if (isWithdrawal && existing.status === "pending") {
        return res.status(403).json({ error: "You can only withdraw your own request" });
      }
      return res.status(409).json({
        error: `This request was already ${existing.status}`,
        status: existing.status,
      });
    }

    // The manager was holding it for approval, so they need to know it's off.
    if (isWithdrawal) await notifyRequestWithdrawn(request);

    // A denied drop request: the requester hears by Slack DM, in the
    // background. An approved one waits for POST /:id/announce.
    if (status === "denied" && request.type === "time_off") {
      notifyDropDecision(request.toObject()).catch(err => {
        console.error(`[requests] couldn't tell ${request.staffName} about their drop request: ${err.message}`);
      });
    }

    res.json(request);
  } catch (err) {
    sendWriteError(res, err);
  }
});

// POST /api/requests/:id/announce
//
// Sent by the manager's browser once an approval's schedule change is saved:
// only then do the DMs go out, and a Slack volunteer's posting become Coverage
// Found. Claimed atomically, so it announces once however often it's sent.
router.post("/:id/announce", async (req, res) => {
  try {
    if (req.user?.role !== "manager") {
      return res.status(403).json({ error: "Manager access required" });
    }
    const request = await Request.findOneAndUpdate(
      { _id: req.params.id, status: "approved", announcePending: true },
      { $unset: { announcePending: 1 } },
      { returnDocument: "after" },
    ).lean();
    if (!request) return res.json({ announced: false });
    // Others waiting on the same posting are closed before answering, so the
    // manager's list is current; the DMs and Slack follow in the background.
    const closed = request.slack
      ? await closeOtherVolunteers(request).catch(err => {
        console.error(`[shift board] couldn't close the other volunteers on ${request.staffName}'s posting: ${err.message}`);
        return [];
      })
      : [];
    res.json({ announced: true });
    tellEveryone(request, closed);
  } catch (err) {
    sendWriteError(res, err);
  }
});

module.exports = router;
