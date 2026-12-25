"use strict";
const router = require("express").Router();
const Event = require("../models/Event");
const Schedule = require("../models/Schedule");
const { createWithNextId } = require("../utils/sequentialId");
const { requireManager } = require("../middleware/auth");
const { sendWriteError } = require("../utils/respond");
const { updateWithVersion } = require("../utils/optimisticUpdate");
const { unknownStaffIds } = require("../utils/roster");
const {
  validateEventDays, validateEventFields, validateAttendees, validateCategory, validateAssignedStaff,
} = require("../utils/validate");
const { notifyEventAssigned, notifyEventUnassigned } = require("../utils/notify");
const { mirrorNewEvent, removeDeletedEvent, syncEditedEvent } = require("../slack/eventsList");
const { validateAlert } = require("../slack/eventAlertMessage");
const { sendEventAlert } = require("../slack/eventAlert");

// A repeating event recurs on the weekday of each date in `days`, so listing
// several dates would silently create a multi-day recurrence — and since staff
// are assigned per-event rather than per-occurrence, there'd be no way to say
// who works which one. Weekly repetition is therefore restricted to a single
// date; use separate events for separate weekdays.
const REPEAT_NEEDS_ONE_DATE = "A repeating event can only have one date. Create separate events for other days.";

function repeatConflict(repeating, days) {
  return repeating === true && Array.isArray(days) && days.length > 1;
}

// GET /api/events

router.get("/", async (req, res) => {
  try {
    res.json(await Event.find().sort({ _id: 1 }));
  } catch (err) {
    sendWriteError(res, err);
  }
});

// POST /api/events

router.post("/", requireManager, async (req, res) => {
  try {
    const { name, type, start, end, staffNeeded, assignedStaff, notes, attendees, category, days, repeating, repeatFrom, repeatUntil, alert } = req.body;
    const daysError = validateEventDays(days);
    if (daysError) return res.status(400).json({ error: daysError });

    const fieldError = validateEventFields({ start, end, staffNeeded, repeatFrom, repeatUntil });
    if (fieldError) return res.status(400).json({ error: fieldError });

    const attendeesError = validateAttendees(attendees);
    if (attendeesError) return res.status(400).json({ error: attendeesError });

    // Set once at creation; editing an event never changes its kind.
    const categoryError = validateCategory(category);
    if (categoryError) return res.status(400).json({ error: categoryError });

    const shapeError = validateAssignedStaff(assignedStaff);
    if (shapeError) return res.status(400).json({ error: shapeError });

    if (repeatConflict(repeating, days)) {
      return res.status(400).json({ error: REPEAT_NEEDS_ONE_DATE });
    }

    const missing = await unknownStaffIds(assignedStaff);
    if (missing.length) {
      return res.status(400).json({ error: `No staff member with id ${missing.join(", ")}` });
    }

    // "Alert student workers": checked before saving, so a bad message is
    // refused outright instead of saving an event whose alert never went out.
    const alertError = validateAlert(alert, { category });
    if (alertError) return res.status(400).json({ error: alertError });

    const event = await createWithNextId(Event, { name, type, start, end, staffNeeded, assignedStaff, notes, attendees, category, days, repeating, repeatFrom, repeatUntil, createdBy: req.user.id });

    // Anyone picked while creating it is being assigned right now, same as if
    // they'd been dragged onto the event afterwards.
    await notifyEventAssigned(event, event.assignedStaff);

    // The Slack DMs are official notice, so the manager waits for them and is
    // told who couldn't be reached. Never throws; the event is already saved.
    if (alert) {
      let result;
      try {
        result = await sendEventAlert(event, alert);
      } catch (err) {
        // Not expected — sendEventAlert reports failures rather than throwing —
        // but the event is saved, so this must not turn into a failed request.
        console.error(`[slack] alert for "${event.name}" failed: ${err.message}`);
        result = { sent: [], failed: event.assignedStaff.map(staffId => ({ staffId, name: null, reason: "the app hit an error sending it" })) };
      }
      res.status(201).json({ ...event.toJSON(), alert: result });
    } else {
      res.status(201).json(event);
    }

    // Into the Slack Events List, after answering: Slack can be slow or down,
    // and neither should hold up or fail saving the event. Never throws.
    mirrorNewEvent(event);
  } catch (err) {
    sendWriteError(res, err);
  }
});

// PATCH /api/events/:id

router.patch("/:id", requireManager, async (req, res) => {
  try {
    const {
      name,
      type,
      start,
      end,
      staffNeeded,
      assignedStaff,
      notes,
      attendees,
      days,
      repeating,
      repeatFrom,
      repeatUntil,
      expectedVersion,
    } = req.body;

    const attendeesError = validateAttendees(attendees);
    if (attendeesError) return res.status(400).json({ error: attendeesError });

    // Loaded once when anything needs to know the event's present state.
    //
    // Times and recurrence bounds are validated as *pairs*, and a resize drag
    // sends a single edge — so `{ start: 20 }` can only be judged against the
    // `end` already stored. That read used to be skipped for exactly this case;
    // skipping it is why `start: 14, end: 9` was storable. The drag is debounced
    // to one request per gesture, so the cost is a single extra find.
    const needsCurrent =
      repeating !== undefined || days !== undefined || assignedStaff !== undefined ||
      start !== undefined || end !== undefined || staffNeeded !== undefined ||
      repeatFrom !== undefined || repeatUntil !== undefined;
    const current = needsCurrent ? await Event.findById(req.params.id).lean() : null;
    if (needsCurrent && !current) return res.status(404).json({ error: "Not found" });

    // Again the state the event ends up in, not the payload: a PATCH can drag
    // `start` past an `end` it never mentions.
    if (start !== undefined || end !== undefined || staffNeeded !== undefined ||
        repeatFrom !== undefined || repeatUntil !== undefined) {
      const pick = (sent, stored) => (sent !== undefined ? sent : stored);
      const fieldError = validateEventFields({
        start:       pick(start, current.start),
        end:         pick(end, current.end),
        staffNeeded: pick(staffNeeded, current.staffNeeded),
        repeatFrom:  pick(repeatFrom, current.repeatFrom),
        repeatUntil: pick(repeatUntil, current.repeatUntil),
      });
      if (fieldError) return res.status(400).json({ error: fieldError });
    }

    if (assignedStaff !== undefined) {
      const shapeError = validateAssignedStaff(assignedStaff);
      if (shapeError) return res.status(400).json({ error: shapeError });
      const missing = await unknownStaffIds(assignedStaff);
      if (missing.length) {
        return res.status(400).json({ error: `No staff member with id ${missing.join(", ")}` });
      }
    }

    // Check the state the event would end up in, not just what was sent — a
    // PATCH can flip `repeating` on without touching `days`, or add a date
    // without touching `repeating`, and either can create the conflict.
    if (repeating !== undefined || days !== undefined) {
      const nextRepeating = repeating !== undefined ? repeating : current.repeating;
      const nextDays = days !== undefined ? days : current.days;
      // Same reasoning applies to emptying the list: a PATCH that removes the
      // last date would leave an event that matches nothing, which the calendar
      // previously rendered on every day instead.
      if (days !== undefined) {
        const daysError = validateEventDays(nextDays);
        if (daysError) return res.status(400).json({ error: daysError });
      }
      if (repeatConflict(nextRepeating, nextDays)) {
        return res.status(400).json({ error: REPEAT_NEEDS_ONE_DATE });
      }
    }

    // Who changed. Diffed rather than taken from the payload: the client sends
    // the whole roster for the event every time, so without comparing, every
    // unrelated edit would re-notify everybody already on it.
    const was = current?.assignedStaff ?? [];
    const now = assignedStaff ?? [];
    const newlyAssigned = assignedStaff === undefined ? [] : now.filter(id => !was.includes(id));
    const newlyUnassigned = assignedStaff === undefined ? [] : was.filter(id => !now.includes(id));

    const changes = {};
    for (const [k, v] of Object.entries({
      name, type, start, end, staffNeeded, assignedStaff, notes, attendees,
      days, repeating, repeatFrom, repeatUntil,
    })) {
      if (v !== undefined) changes[k] = v;
    }

    const { doc: event, conflict, currentVersion } = await updateWithVersion(
      Event, { _id: req.params.id }, changes, expectedVersion,
    );
    if (conflict) {
      return res.status(409).json({
        error: "This event was changed by someone else while you were editing",
        currentVersion,
      });
    }

    if (!event) return res.status(404).json({ error: "Not found " });

    // Sent after the write, and describing the event as it now stands — so the
    // date and hours in the message are the ones the person is actually being
    // asked to work, even if this same PATCH moved them.
    await notifyEventAssigned(event, newlyAssigned);
    await notifyEventUnassigned(event, newlyUnassigned);

    res.json(event);

    // Its rows in the Slack Events List follow the edit, after answering — only
    // when something the List shows changed, assigned staff included (People).
    // Never throws.
    syncEditedEvent(event._id, changes);
  } catch (err) {
    sendWriteError(res, err);
  }
});

// DELETE /api/events/:id
//
// Saved days carry a snapshot copy of that day's events alongside the staff
// snapshot. Nothing renders from it — the editors always derive events live — but
// it isn't inert either: the approval flow and event creation both read it and
// write it straight back to preserve it. So a deleted event's copy would be
// round-tripped forever, and any future reader of the snapshot (a report, an
// export) would resurrect an event that no longer exists.
router.delete("/:id", requireManager, async (req, res) => {
  try {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId)) {
      return res.status(400).json({ error: "Invalid event id" });
    }

    const event = await Event.findByIdAndDelete(eventId);
    if (!event) return res.status(404).json({ error: "Not found" });

    // Deleting an event takes everybody off it at once, which is the one form of
    // unassignment nothing else would announce — the event is gone, so there's no
    // later edit to diff against.
    await notifyEventUnassigned(event, event.assignedStaff, "cancelled", req.user.name);

    // Snapshot entries are serialised events, so they carry `id`, not `_id`.
    const schedules = await Schedule.updateMany(
      { "events.id": eventId },
      { $pull: { events: { id: eventId } } },
    );

    res.json({ ok: true, schedulesCleaned: schedules.modifiedCount });

    // Its rows in the Slack Events List go too, after answering, for the same
    // reason they're added after answering. Never throws.
    removeDeletedEvent(event);
  } catch (err) {
    sendWriteError(res, err);
  }
});

module.exports = router;
