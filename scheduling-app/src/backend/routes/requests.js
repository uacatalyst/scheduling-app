"use strict";
const router = require("express").Router();
const Request = require("../models/Request");
const Schedule = require("../models/Schedule");
const Staff = require("../models/Staff");
const { sendWriteError } = require("../utils/respond");
const { unknownStaffIds } = require("../utils/roster");
const { validateDateString, validateNote } = require("../utils/validate");
const {
  notifyRequestSubmitted, notifyRequestWithdrawn, notifyPickupClaimed,
} = require("../utils/notify");
const { GRID } = require("../slack/shiftTimes");
const { closeOtherVolunteers, announceApproval, announceDenial } = require("../slack/shiftBoardActions");

// ── Shift board helpers ──────────────────────────────────────────────────────

// YYYY-MM-DD for a Date in the server's local time.
const ymd = d =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// Yesterday rather than today, so a server running in UTC doesn't refuse a
// same-day post made in the evening west of Greenwich. The board itself hides
// past days; this only stops posts and pickups for days long gone.
function earliestBoardDate() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return ymd(d);
}

const overlaps = (a, b) => a.start < b.end && a.end > b.start;

// A person's shifts on a date, from the saved day. A day nobody has saved yet
// has no shifts to clash with, so it reads as empty.
async function shiftsOn(date, staffId) {
  const day = await Schedule.findOne({ date }).lean();
  const row = (day?.staff ?? []).find(p => p?.id === staffId);
  return Array.isArray(row?.shifts) ? row.shifts : [];
}

// Hours a person is scheduled for in the Monday–Sunday week containing `date`,
// counting saved days only.
async function weekHours(date, staffId) {
  const [y, m, d] = date.split("-").map(Number);
  const day = new Date(y, m - 1, d);
  const monday = new Date(day);
  monday.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const days = await Schedule.find({ date: { $gte: ymd(monday), $lte: ymd(sunday) } }).lean();
  let total = 0;
  for (const row of days) {
    const person = (row.staff ?? []).find(p => p?.id === staffId);
    for (const sh of person?.shifts ?? []) total += Number(sh.end) - Number(sh.start);
  }
  return total;
}

// GET /api/requests
// The manager needs every request (to approve/deny); an employee gets the ones
// they're involved in (as requester or target), based on the verified identity
// on the session token — plus every open post on the shift board, which is
// meant for everyone to see.

router.get("/", async (req, res) => {
  try {
    const { role, staffId } = req.user;
    const filter =
      role === "manager"
        ? {}
        : { $or: [{ staffId }, { targetStaffId: staffId }, { type: "pickup", status: "open" }] };
    res.json(await Request.find(filter).sort({ createdAt: -1 }));
  } catch (err) {
    sendWriteError(res, err);
  }
});

// POST /api/requests

router.post("/", async (req, res) => {
  try {
    const {
      type, staffId, staffName, date, dayLabel, note, requesterShifts, requesterShift,
    } = req.body;
    // An employee may only file requests as themselves.
    if (req.user.role !== "manager" && staffId !== req.user.staffId) {
      return res.status(403).json({ error: "Cannot submit a request for another staff member" });
    }

    // A shift board post. Goes straight onto the board as 'open' — nobody is
    // named yet, so there's nobody to notify until someone picks it up.
    if (type === "pickup") {
      if (req.user.staffId == null || staffId !== req.user.staffId) {
        return res.status(403).json({ error: "Only an employee can post their own shift" });
      }
      const dateError = validateDateString(date);
      if (dateError) return res.status(400).json({ error: dateError });
      if (date < earliestBoardDate()) {
        return res.status(400).json({ error: "That day has already passed" });
      }
      const start = Number(requesterShift?.start);
      const end = Number(requesterShift?.end);
      // 15-minute steps, and at least an hour: what's posted becomes someone
      // else's shift, and shifts are an hour minimum.
      const onGrid = n => Number.isFinite(n) && Number.isInteger(n * 4);
      if (!onGrid(start) || !onGrid(end) || start >= end) {
        return res.status(400).json({ error: "Pick a start and end on a 15-minute mark, start before end" });
      }
      if (end - start < 1) {
        return res.status(400).json({ error: "A posted shift has to be at least an hour" });
      }
      const range = { start, end };
      const noteError = validateNote(note);
      if (noteError) return res.status(400).json({ error: noteError });

      // Posting the same hours twice would let two people claim one shift.
      const mine = await Request.find({
        type: "pickup", staffId, date, status: { $in: ["open", "pending"] },
      }).lean();
      if (mine.some(r => r.requesterShift && overlaps(r.requesterShift, range))) {
        return res.status(409).json({ error: "You've already posted those hours" });
      }

      const isShift = s => s && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end));
      const request = await Request.create({
        type, status: "open", staffId, staffName: req.user.name, date, dayLabel,
        note: String(note ?? "").trim(),
        requesterShift: range,
        requesterShifts: Array.isArray(requesterShifts)
          ? requesterShifts.filter(isShift).map(sh => ({ start: Number(sh.start), end: Number(sh.end) }))
          : undefined,
      });
      return res.status(201).json(request);
    }

    // Otherwise a drop-shift request, straight to the manager.
    if (type !== "time_off") {
      return res.status(400).json({ error: "type must be time_off or pickup" });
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

// POST /api/requests/:id/claim
// Pick up a shift from the board. The precondition lives in the update filter,
// so two people clicking at once can't both get it: whoever's update lands first
// moves it to 'pending', and the other matches nothing.

router.post("/:id/claim", async (req, res) => {
  try {
    const me = req.user.staffId;
    if (me == null) {
      return res.status(403).json({ error: "Only employees can pick up shifts" });
    }
    const post = await Request.findById(req.params.id).lean();
    if (!post || post.type !== "pickup") return res.status(404).json({ error: "Not found" });
    if (post.staffId === me) {
      return res.status(400).json({ error: "You can't pick up your own shift" });
    }
    if (post.status !== "open") {
      return res.status(409).json({ error: "Someone already picked this shift up", status: post.status });
    }
    if (post.date < earliestBoardDate()) {
      return res.status(400).json({ error: "That day has already passed" });
    }

    // Can't take hours you're already working.
    const range = post.requesterShift;
    const clash = (await shiftsOn(post.date, me)).find(sh => overlaps(sh, range));
    if (clash) {
      return res.status(409).json({ error: "You're already working during those hours" });
    }

    const request = await Request.findOneAndUpdate(
      { _id: req.params.id, type: "pickup", status: "open", staffId: { $ne: me } },
      { status: "pending", targetStaffId: me, targetName: req.user.name },
      { new: true, runValidators: true },
    );
    if (!request) {
      return res.status(409).json({ error: "Someone already picked this shift up" });
    }

    // Allowed over the weekly limit — the manager decides — but they're told.
    let overLimit = null;
    const person = await Staff.findById(me).lean();
    if (person?.maxHoursPerWeek != null) {
      const hours = (await weekHours(post.date, me)) + (range.end - range.start);
      if (hours > person.maxHoursPerWeek) {
        overLimit = { hours: Math.round(hours * 10) / 10, cap: person.maxHoursPerWeek };
      }
    }

    await notifyPickupClaimed(request, overLimit);
    res.json(request);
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

  // Slack is told in the background: the manager's browser still has the
  // schedule change to make, and shouldn't wait on Slack for it.
  const decided = request.toObject();
  if (status === "approved") {
    const closed = await closeOtherVolunteers(decided).catch(err => {
      console.error(`[shift board] couldn't close the other volunteers on ${decided.staffName}'s posting: ${err.message}`);
      return [];
    });
    announceApproval(decided, closed);
  } else {
    announceDenial(decided);
  }
  return res.json(request);
}

// PATCH /api/requests/:id
// Two transitions live here, each with its own authority:
//
//   pending → approved | denied     the manager decides (a denied pickup goes
//                                   back to 'open' rather than ending, except a
//                                   Slack volunteer's; see decideSlackVolunteer)
//   pending → withdrawn             the requester takes back a drop request
//   open    → withdrawn             the poster takes a board post down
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
      // A board post can only come down while it's still 'open'. Once someone
      // has picked it up it's the manager's call.
      filter = {
        _id: req.params.id,
        staffId: req.user?.staffId ?? null,
        $or: [
          { type: { $ne: "pickup" }, status: "pending" },
          { type: "pickup", status: "open" },
        ],
      };
    } else if (isManagerDecision) {
      if (req.user?.role !== "manager") {
        return res.status(403).json({ error: "Manager access required" });
      }
      filter = { _id: req.params.id, status: "pending" };

      const fromSlack = await Request.findOne({ _id: req.params.id, slack: { $exists: true } }).lean();
      if (fromSlack) return decideSlackVolunteer(req, res, fromSlack, status);

      // A denied pickup goes back on the board for someone else — the denial
      // was about who'd take it, not about the poster giving it up.
      if (status === "denied") {
        const reopened = await Request.findOneAndUpdate(
          { _id: req.params.id, status: "pending", type: "pickup" },
          { status: "open", targetStaffId: null, targetName: null },
          { new: true, runValidators: true },
        );
        if (reopened) return res.json(reopened);
      }
    }

    // Captured before the update, because a withdrawal needs to know who was
    // waiting on it in order to tell the right people it's off.
    const before = isWithdrawal ? await Request.findById(req.params.id).lean() : null;

    const request = await Request.findOneAndUpdate(
      filter,
      { status },
      { new: true, runValidators: true },
    );

    if (!request) {
      // Nothing matched — work out why, so the caller knows whether to retry,
      // refresh, or give up.
      const existing = await Request.findById(req.params.id);
      if (!existing) return res.status(404).json({ error: "Not found" });

      if (isWithdrawal && existing.type === "pickup" && existing.status === "pending"
        && existing.staffId === req.user?.staffId) {
        return res.status(409).json({
          error: "Someone already picked this shift up — it's with the manager now",
          status: existing.status,
        });
      }
      if (isWithdrawal && ["pending", "open"].includes(existing.status)) {
        return res.status(403).json({ error: "You can only withdraw your own request" });
      }
      return res.status(409).json({
        error: `This request was already ${existing.status}`,
        status: existing.status,
      });
    }

    // Whoever was waiting on it needs to know it's off — the coworker staring at
    // an Accept button, or the manager holding it for approval.
    if (isWithdrawal) await notifyRequestWithdrawn(request, before?.status);

    res.json(request);
  } catch (err) {
    sendWriteError(res, err);
  }
});

module.exports = router;
