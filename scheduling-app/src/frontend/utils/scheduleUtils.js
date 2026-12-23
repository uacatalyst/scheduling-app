import { staffingTargetsByDay, deskHoursByDay, vrHoursByDay, HOURS_START, HOURS_END } from '../../data/mockData';

// ── Time grid ────────────────────────────────────────────────────────────────
// Schedules are built in 15-minute steps. Shifts, desk, VR and 1-1 turns are at
// least an hour long (then any 15-minute step past that); events keep their
// 30-minute minimum. The server checks the 15-minute grid (backend
// utils/validate.js) but not the minimums, so days saved before this — with
// half-hour desk turns and the like — still save. Employees' availability stays
// on the half hour; see AvailabilityPage.
export const STEP = 0.25;
export const MIN_BAR_LEN = 1;
export const EVENT_MIN_LEN = 0.5;

/** Round an hour value to the nearest 15 minutes. */
export function snapStep(h) { return Math.round(h / STEP) * STEP; }

/** Every 15-minute time from `from` to `to`, inclusive — the pickers' options. */
export function timeSteps(from, to) {
  return Array.from({ length: Math.round((to - from) / STEP) + 1 }, (_, i) => from + i * STEP);
}

/** Format a Date as a local YYYY-MM-DD string (matches the key daySchedules is stored under) */
export function toDateStr(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function normalizeStaffShifts(s) {
  const shifts = s.shifts ?? (s.shiftStart != null ? [{ id: `s${s.id}-0`, start: s.shiftStart, end: s.shiftEnd }] : []);
  const deskShifts = s.deskShifts ?? (s.deskStart != null ? [{ id: `d${s.id}-0`, start: s.deskStart, end: s.deskEnd }] : []);
  const vrShifts = s.vrShifts ?? (s.vrStart != null ? [{ id: `v${s.id}-0`, start: s.vrStart, end: s.vrEnd }] : []);
  // 1-1s postdate the legacy scalar fields entirely, so there is no pair to fall
  // back to — a row without the array simply has none.
  const oneOnOnes = s.oneOnOnes ?? [];
  return { ...s, shifts, deskShifts, vrShifts, oneOnOnes };
}

/**
 * Merge the live staff roster with a saved/cached/template shift override
 * list. Identity and metadata (name, maxHoursPerWeek, etc.) always come from
 * the live roster — only shifts and duty turns come from the override — so
 * staff added or removed since the override was captured, or edited via
 * Manage Staff afterward, are always reflected correctly. Staff no longer
 * on the live roster are dropped entirely.
 */
export function mergeStaffOverrides(liveStaff, overrides) {
  const overrideMap = new Map((overrides ?? []).map(s => [s.id, s]));
  return liveStaff.map(person => {
    const override = overrideMap.get(person.id);
    if (!override) return normalizeStaffShifts({ ...person, shifts: [], deskShifts: [], vrShifts: [], oneOnOnes: [] });
    const { shifts, deskShifts, vrShifts, oneOnOnes } = normalizeStaffShifts(override);
    return { ...person, shifts, deskShifts, vrShifts, oneOnOnes };
  });
}

/**
 * Build the full staff list for a date: the saved schedule if there is one,
 * otherwise nobody scheduled — with the whole roster present either way.
 *
 * This used to fall back to the hardcoded `weeklyTemplates` seed whenever a date
 * had no saved schedule, so an unsaved day rendered invented shifts. The seed's
 * ids match the live roster (the roster was created from that file), so those
 * shifts were attributed to real people. A date with no saved row has no
 * schedule — that is what gets shown now.
 */
export function getStaffForDate(date, getDaySchedule, allStaff) {
  const saved = getDaySchedule(toDateStr(date)) ?? getDaySchedule(date.toDateString());
  return mergeStaffOverrides(allStaff, saved ?? []);
}

/**
 * Build a { 'YYYY-MM-DD': staffArray } lookup from what schedulesApi.getRange
 * returns, so a view covering many dates can resolve each one without
 * refetching.
 */
export function buildSavedScheduleMap(schedules) {
  const map = {};
  (schedules ?? []).forEach(s => { if (s?.date) map[s.date] = s.staff ?? []; });
  return map;
}

/**
 * Staff list for a date, resolved the way the manager's views resolve it: the
 * saved schedule for that date if one exists, otherwise nobody scheduled —
 * always merged onto the live roster. `savedByDate` comes from
 * buildSavedScheduleMap.
 *
 * Same correction as getStaffForDate above, and it mattered more here: this
 * backs personForDate, which is what My Schedule renders. An employee looking
 * at a week with no saved rows was being shown seed shifts as their own hours.
 */
export function staffForDateFromSaved(date, savedByDate, allStaff) {
  const saved = savedByDate?.[toDateStr(date)];
  return mergeStaffOverrides(allStaff, saved ?? []);
}

/** One person's entry for a date (with shifts[]), or null if not on the roster. */
export function personForDate(date, savedByDate, allStaff, staffId) {
  if (staffId == null) return null;
  return staffForDateFromSaved(date, savedByDate, allStaff).find(p => p.id === staffId) ?? null;
}

/** Whether the person is scheduled at all on the date. */
export function hasShiftOn(date, savedByDate, allStaff, staffId) {
  return (personForDate(date, savedByDate, allStaff, staffId)?.shifts?.length ?? 0) > 0;
}

/** "7:30 AM – 12:30 PM" (or a comma list for multiple), null when unscheduled. */
export function shiftsLabel(person) {
  const shifts = person?.shifts ?? [];
  if (shifts.length === 0) return null;
  return shifts.map(s => `${formatTime(s.start)} – ${formatTime(s.end)}`).join(', ');
}

/**
 * Does an event land on this date?
 *
 * An event lists explicit dates in `days`. When `repeating` is set, each of
 * those dates also acts as an anchor: the event recurs on that same weekday,
 * starting no earlier than the anchor itself, and confined to `repeatFrom` /
 * `repeatUntil` when they're set (an unset bound means open-ended on that side).
 *
 * This lives here because the rule was previously duplicated across five pages
 * and had already drifted — some treated an event with no dates as "every day",
 * others as "never".
 */
export function eventOccursOn(evt, date) {
  // No dates means the event happens on no day — not on every day.
  //
  // This used to return true, so a single event with an empty `days` array
  // appeared on every date in every calendar and schedule, for every user,
  // indefinitely, and raised a permanent "Unfilled event" warning on each one.
  // Nothing about an unscheduled event should read as "always". The API now
  // refuses to store that shape (validateEventDays), and this is the second
  // line of defence for anything already in the database.
  if (!evt?.days?.length) return false;

  const dateStr = toDateStr(date);
  const dow = date.getDay();
  // Normalized to midnight so comparisons are date-only, never time-of-day.
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());

  return evt.days.some(d => {
    if (d === dateStr) return true;          // explicitly listed
    if (!evt.repeating) return false;

    const [y, m, day] = String(d).split('-').map(Number);
    if (!y || !m || !day) return false;
    const anchor = new Date(y, m - 1, day);
    if (anchor.getDay() !== dow) return false;
    if (target < anchor) return false;       // never before the anchor date

    if (evt.repeatFrom) {
      const [fy, fm, fd] = String(evt.repeatFrom).split('-').map(Number);
      if (target < new Date(fy, fm - 1, fd)) return false;
    }
    if (evt.repeatUntil) {
      const [uy, um, ud] = String(evt.repeatUntil).split('-').map(Number);
      if (target > new Date(uy, um - 1, ud)) return false;
    }
    return true;
  });
}

/** All events landing on a date. */
export function getEventsForDate(date, events) {
  return (events ?? []).filter(evt => eventOccursOn(evt, date));
}

/**
 * Desk time and event assignments sit on top of a work shift. Deleting that
 * shift leaves them orphaned — still drawn on the row even though the person is
 * no longer scheduled then.
 *
 * Given the shift being removed and the ones that remain, returns what should
 * be cleaned up with it: anything that sat on the deleted shift and isn't
 * covered by a shift the person still has. A second shift elsewhere in the day
 * therefore keeps its own desk time and events.
 */
export function orphanedByShiftRemoval(
  removedShift,
  remainingShifts = [],
  deskShifts = [],
  assignedEvents = [],
  vrShifts = [],
  oneOnOnes = [],
) {
  const overlaps = (a, b) => a.start < b.end && a.end > b.start;
  const stillCovered = item => remainingShifts.some(sh => overlaps(item, sh));
  const orphaned = item => overlaps(item, removedShift) && !stillCovered(item);
  return {
    deskShifts: deskShifts.filter(orphaned),
    // Appended after `assignedEvents` rather than beside deskShifts so the
    // existing positional callers keep working unchanged while they are updated.
    vrShifts: vrShifts.filter(orphaned),
    oneOnOnes: oneOnOnes.filter(orphaned),
    events: assignedEvents.filter(orphaned),
  };
}

/**
 * Remove one of a person's shifts and sweep up whatever it was carrying.
 *
 * Returns the rewritten person, plus the events that need unassigning — event
 * assignment lives on the Event document rather than on the person, so only the
 * caller can finish that half.
 *
 * `removedExtent` overrides where the deleted shift is treated as having been.
 * It exists for the drag-to-trash path: the same-row drag handler repositions a
 * shift live as the cursor moves, so a bar dragged up to the trash zone arrives
 * with its start/end set to wherever the cursor last crossed the timeline. Judged
 * against *that*, the desk turn or 1-1 that was sitting on the shift no longer
 * overlaps it and nothing gets swept — the shift vanishes and its bars stay
 * behind on a row now marked Unscheduled. Passing the extent captured at drag
 * start (draggingBarInfo.originalStart/originalEnd) is what finds them.
 */
export function removeShiftAndSweep(person, shiftIndex, assignedEvents = [], removedExtent = null) {
  const shifts = person?.shifts ?? [];
  const removed = removedExtent ?? shifts[shiftIndex];
  if (!removed) return { person, events: [] };

  const remaining = shifts.filter((_, j) => j !== shiftIndex);
  const orphaned = orphanedByShiftRemoval(
    removed,
    remaining,
    person.deskShifts ?? [],
    assignedEvents,
    person.vrShifts ?? [],
    person.oneOnOnes ?? [],
  );
  const deskIds = new Set(orphaned.deskShifts.map(d => d.id));
  const vrIds   = new Set(orphaned.vrShifts.map(v => v.id));
  const oooIds  = new Set(orphaned.oneOnOnes.map(o => o.id));

  return {
    person: {
      ...person,
      shifts: remaining,
      scheduled: remaining.length > 0,
      deskShifts: (person.deskShifts ?? []).filter(d => !deskIds.has(d.id)),
      vrShifts:   (person.vrShifts   ?? []).filter(v => !vrIds.has(v.id)),
      oneOnOnes:  (person.oneOnOnes  ?? []).filter(o => !oooIds.has(o.id)),
    },
    events: orphaned.events,
  };
}

/**
 * Drop the duty turns a shift resize left stranded.
 *
 * Called when a resize ends, with the shift's extent from before the drag. Any
 * desk, VR or 1-1 turn that sat on that shift and is no longer fully inside one
 * of the person's shifts is removed — shrinking 9–5 to 9–12 takes a 3–4 desk
 * turn with it. Turns that never touched the resized shift are left alone, so a
 * resize can't silently clear something elsewhere in the day.
 *
 * Returns the same object when nothing was removed, so memoized rows don't
 * re-render for a resize that didn't strand anything.
 */
export function sweepDutiesAfterResize(person, originalShift) {
  const shifts = shiftsOf(person);
  const touched = t => t.start < originalShift.end && t.end > originalShift.start;
  const covered = t => shifts.some(sh => sh.start <= t.start && sh.end >= t.end);
  const keep = t => !touched(t) || covered(t);

  // Only fields the record already has — template rows carry no 1-1s, and
  // shouldn't gain an empty list they never had.
  let next = person;
  for (const field of ['deskShifts', 'vrShifts', 'oneOnOnes']) {
    const list = person[field];
    if (!Array.isArray(list)) continue;
    const kept = list.filter(keep);
    if (kept.length !== list.length) next = { ...next, [field]: kept };
  }
  return next;
}

/**
 * Empty a day: every shift, desk, VR and 1-1 turn goes, and staff come off the
 * day's one-off events so those show up again as unfilled, ready to drag back in.
 *
 * Repeating and multi-day events are the exception. Their `assignedStaff` is one
 * list shared by every date they occur on, so taking someone off here would take
 * them off every other date too — far more than clearing one day should touch.
 * Those assignments stay, and the people on them keep a shift covering just the
 * event, which is what the save path would put back anyway.
 *
 * Returns the cleared rows plus the ids of the one-off events whose staff list
 * the caller must empty — assignment lives on the Event document, so only the
 * caller can finish that. Emptied in one write per event rather than one
 * unassign per person: successive unassigns in the same tick each read the
 * event before the previous one landed, and the last write puts the others back.
 */
export function clearDaySchedule(staffList, eventsOnDate = []) {
  const isOneOff = evt => !evt.repeating && (evt.days?.length ?? 0) <= 1;

  const clearEventIds = eventsOnDate
    .filter(evt => isOneOff(evt) && (evt.assignedStaff ?? []).length > 0)
    .map(evt => evt.id);

  const cleared = staffList.map(person => {
    const out = { ...person, shifts: [], scheduled: false };
    // Only fields the row already has — template rows carry no 1-1s.
    for (const field of ['deskShifts', 'vrShifts', 'oneOnOnes']) {
      if (Array.isArray(person[field])) out[field] = [];
    }
    return out;
  });

  return {
    staff: stretchShiftsToCoverEvents(cleared, eventsOnDate.filter(evt => !isOneOff(evt))),
    clearEventIds,
  };
}

/**
 * Row order for a day: earliest shift first, anyone unscheduled at the bottom.
 *
 * Four pages each declare an identical private copy of this (DailySchedulePage,
 * WeeklyViewPage, WeeklyTemplatesPage, TeamSchedulePage). This is the shared
 * version for code outside those pages — worth collapsing the copies into it,
 * but they're load-bearing in the editors so that's a separate change.
 */
export function sortByShift(arr) {
  return [...arr].sort((a, b) => {
    const aMin = a.shifts?.length ? Math.min(...a.shifts.map(s => s.start)) : Infinity;
    const bMin = b.shifts?.length ? Math.min(...b.shifts.map(s => s.start)) : Infinity;
    return aMin - bMin;
  });
}

const overlapsAnyShift = (item, shifts) =>
  (shifts ?? []).some(sh => sh.start < item.end && sh.end > item.start);

/**
 * The same "is it still covered?" question as `orphanedByShiftRemoval`, but asked
 * about a final set of shifts rather than about one shift being deleted. Used
 * when a whole day is rewritten at once — approving a drop, cover, or swap —
 * where someone's shifts are replaced outright and everything sitting on top of
 * them has to be re-checked. Pass `[]` for someone left unscheduled.
 *
 * Works on anything with `start`/`end`: event assignments and desk shifts alike.
 * Desk shifts live on the day's staff record and events live on the Event
 * document, but neither moves when shifts are rewritten — the caller reconciles.
 */
export function coveredBy(shifts, items) {
  return (items ?? []).filter(item => overlapsAnyShift(item, shifts));
}

/** The complement of `coveredBy` — items no remaining shift overlaps. */
export function notCoveredBy(shifts, items) {
  return (items ?? []).filter(item => !overlapsAnyShift(item, shifts));
}

/**
 * Collapse shifts that touch or overlap into single continuous blocks.
 *
 * Dragging and resizing bars readily leaves a shift split into abutting pieces —
 * 7:30–12:30 followed by 12:30–1:30 followed by 1:30–2:30 is one stretch of work
 * described three times. It renders as separate bars, reads as separate shifts to
 * anyone looking at their schedule, and would offer somebody three things to pick
 * from when they only ever worked one.
 *
 * Touching counts as adjacent, not just overlapping: 9–12 and 12–3 have no gap
 * between them, so they're one 9–3 shift. Genuinely split days — a morning and an
 * evening with time off in between — are left alone, which is the whole point.
 *
 * The surviving block keeps the earliest piece's id, so anything keyed to it
 * (desk shifts, event coverage) still resolves. Returns the same array when
 * nothing merged, so callers can cheaply detect a no-op.
 */
export function mergeAdjacentShifts(shifts) {
  const list = shifts ?? [];
  if (list.length < 2) return shifts;

  const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged = [];
  for (const shift of sorted) {
    const last = merged[merged.length - 1];
    // `<=` rather than `<`: back-to-back shifts have no gap, so they're one.
    if (last && shift.start <= last.end) {
      if (shift.end > last.end) last.end = shift.end;
    } else {
      merged.push({ ...shift });
    }
  }
  return merged.length === list.length ? shifts : merged;
}

/**
 * Whether `bar` starts exactly where another bar in `bars` ends — two bars of
 * the same kind back to back, which draw as one long bar unless something marks
 * the join. Compared with a tolerance because times are fractional hours.
 */
export function startsWhereAnotherEnds(bars, bar) {
  return (bars ?? []).some(other => other !== bar && Math.abs(other.end - bar.start) < 1e-6);
}

/** Whether `bar` ends exactly where another bar in `bars` starts. */
export function endsWhereAnotherStarts(bars, bar) {
  return (bars ?? []).some(other => other !== bar && Math.abs(other.start - bar.end) < 1e-6);
}

/** Apply mergeAdjacentShifts to everyone's shifts and desk shifts on a day. */
export function mergeStaffShifts(staffList) {
  let changed = false;
  const next = (staffList ?? []).map(person => {
    const shifts = mergeAdjacentShifts(person.shifts);
    const deskShifts = mergeAdjacentShifts(person.deskShifts);
    if (shifts === person.shifts && deskShifts === person.deskShifts) return person;
    changed = true;
    return { ...person, shifts, deskShifts };
  });
  return changed ? next : staffList;
}

/**
 * Being assigned to an event means being scheduled to work it, so a shift is
 * stretched out to cover any event the person is assigned to that day. Both
 * editors already do this when you drag an event onto a row; this is the same
 * rule expressed as a function so it can be enforced wherever a day is saved.
 *
 * That matters most for repeating events: `assignedStaff` is one array shared by
 * every occurrence, so there's no per-date moment when someone gets "assigned"
 * to next Thursday's class. Without a save-time pass, the event shows on their
 * schedule on every repeat date with no shift behind it.
 *
 * A shift that already overlaps the event is widened; if none does, a new shift
 * spanning the event is added. Returns the same array when nothing changed, so
 * callers can cheaply detect a no-op.
 */
export function stretchShiftsToCoverEvents(staffList, eventsOnDate) {
  const events = eventsOnDate ?? [];
  if (events.length === 0) return staffList;

  let changed = false;
  const next = staffList.map(person => {
    const mine = events.filter(evt => (evt.assignedStaff ?? []).includes(person.id));
    if (mine.length === 0) return person;

    let shifts = person.shifts ?? [];
    let personChanged = false;

    mine.forEach(evt => {
      // Already covered end-to-end — nothing to do.
      if (shifts.some(sh => sh.start <= evt.start && sh.end >= evt.end)) return;

      const hostIdx = shifts.findIndex(sh => sh.start <= evt.end && sh.end >= evt.start);
      if (hostIdx !== -1) {
        const host = shifts[hostIdx];
        const start = Math.min(host.start, evt.start);
        const end = Math.max(host.end, evt.end);
        if (start !== host.start || end !== host.end) {
          shifts = shifts.map((sh, i) => (i === hostIdx ? { ...sh, start, end } : sh));
          personChanged = true;
        }
      } else {
        shifts = [...shifts, { id: `s${person.id}-evt${evt.id}`, start: evt.start, end: evt.end }];
        personChanged = true;
      }
    });

    if (!personChanged) return person;
    changed = true;
    return { ...person, shifts, scheduled: true };
  });

  return changed ? next : staffList;
}

/** Convert decimal hour (e.g. 13.5) → "1:30 PM" */
export function formatTime(t) {
  const h = Math.floor(t);
  const m = Math.round((t % 1) * 60);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return `${h12}:${m === 0 ? '00' : String(m).padStart(2, '0')} ${suffix}`;
}

/** Return the minimum staff target for a given hour and day-of-week (0=Sun…6=Sat) */
export function getTarget(hour, dow = 1) {
  const rules = dow === 0 ? staffingTargetsByDay.sunday
              : dow === 6 ? staffingTargetsByDay.saturday
              : staffingTargetsByDay.weekday;
  for (const rule of rules) {
    if (hour >= rule.start && hour < rule.end) return rule.min;
  }
  return 0;
}

/**
 * The duty types: front desk, the VR studio, and one-to-one meetings.
 *
 * A duty is time inside a shift spent somewhere specific instead of the main
 * studio floor. Desk and VR behave identically — one person at a time, inside a
 * host shift, capped run length, auto-assigned by the generator — so the logic
 * below is written once against this table rather than twice. `DUTIES` is the
 * single place to add another.
 *
 * `field` is the array on a person's day record; `legacyStart`/`legacyEnd` are
 * the pre-array scalars still present on old rows (see dutyShiftsOf).
 *
 * `coverage` is what separates a staffed post from a personal commitment. Desk
 * and VR are posts: the studio needs exactly one person on each during a window,
 * so an empty window is a gap and two people on it at once is a mistake, and the
 * template generator fills them automatically. A 1-1 is neither — any number of
 * people can be in one simultaneously, nothing requires one to exist, and only
 * the manager places them. Everything keyed off coverage therefore skips it (see
 * COVERAGE_DUTY_KINDS); the per-person structural checks still apply, because a
 * 1-1 stranded outside its shift is wrong for the same reason a desk turn is.
 */
const DUTIES = {
  desk: {
    field: 'deskShifts',
    legacyStart: 'deskStart',
    legacyEnd: 'deskEnd',
    hoursByDay: deskHoursByDay,
    label: 'desk',
    // Alert dot color. Desk keeps the generic warning yellow; VR gets its own
    // so a VR problem is identifiable in a mixed list at a glance.
    alertType: 'yellow',
    coverage: true,
  },
  vr: {
    field: 'vrShifts',
    legacyStart: 'vrStart',
    legacyEnd: 'vrEnd',
    hoursByDay: vrHoursByDay,
    label: 'VR',
    alertType: 'vr',
    coverage: true,
  },
  oneOnOne: {
    field: 'oneOnOnes',
    // No legacy scalars: 1-1s were added after the arrays were the only format.
    legacyStart: null,
    legacyEnd: null,
    // Empty rather than a weekday map — a 1-1 is never required, so there is no
    // window to be short of. getDutyWindow returns null for every weekday, which
    // is already how dutyGapAlerts recognises "nothing to check".
    hoursByDay: {},
    label: '1-1',
    alertType: 'oneOnOne',
    coverage: false,
  },
};

export const DUTY_KINDS = Object.keys(DUTIES);

/**
 * The duties that represent a staffed post, and so have coverage windows worth
 * reporting gaps and double-ups against. Callers doing anything coverage-shaped
 * — gap alerts, concurrency alerts, template generation — must iterate this
 * rather than DUTY_KINDS, or they will invent requirements for 1-1s.
 */
export const COVERAGE_DUTY_KINDS = DUTY_KINDS.filter(k => DUTIES[k].coverage);

/**
 * `kinds` with anything the studio has switched off removed.
 *
 * A disabled duty has to be passed in rather than read from a module-level flag:
 * these are pure functions over plain data, and the setting is studio state that
 * arrives from the backend at runtime (see context/SettingsContext). Callers that
 * don't care pass nothing and get every kind, which is why every existing call
 * site and test keeps working unchanged.
 */
export function activeDutyKinds(kinds, disabled) {
  if (!disabled || disabled.length === 0) return kinds;
  return kinds.filter(k => !disabled.includes(k));
}

/**
 * The bar label for a 1-1: the type and who it's with, both free text and both
 * optional while the manager is still filling them in.
 *
 * `short` is what fits on the bar itself (an hour of timeline is narrow); the
 * long form is the tooltip, and reads as the sentence the feature was asked for
 * — "Performance One-One with Sarah".
 */
export function oneOnOneLabel(turn, { short = false } = {}) {
  const kind = (turn?.kind ?? '').trim();
  const withWhom = (turn?.withWhom ?? '').trim();
  if (short) return withWhom ? `1:1 · ${withWhom}` : '1:1';
  const lead = kind ? `${kind} One-One` : 'One-One';
  return withWhom ? `${lead} with ${withWhom}` : lead;
}

/** The hours a duty needs manning on this weekday, or null if none. */
export function getDutyWindow(kind, dow = 1) {
  return DUTIES[kind]?.hoursByDay[dow] ?? null;
}

/**
 * Does the half-hour slot starting at `hour` need someone on this duty?
 *
 * Overlap, not containment: Friday's desk closes at 5:45 PM, which isn't on the
 * 30-minute grid, so the 5:30–6:00 slot still counts as needing cover. Rounding
 * down instead would leave the desk unmanned for the last 15 minutes.
 */
export function isDutyRequired(kind, hour, dow = 1, slot = 0.5) {
  const w = getDutyWindow(kind, dow);
  return w != null && hour < w.end && hour + slot > w.start;
}

/**
 * The days a weekly template records, Monday first.
 *
 * Every template stores all seven, including Saturday, even though the studio is
 * closed then and no editor offers a Saturday tab. The distinction matters on
 * apply: a day a template defines is written (clearing it), while a day it omits
 * is left alone. Recording all seven keeps that behaviour the same no matter
 * which of the three creation paths produced the template.
 *
 * Canonical here because a private copy of this list in the template editor —
 * six days, missing Saturday — is what silently stripped Saturday from any
 * template that was opened and saved.
 */
export const WEEK_DAY_NAMES = [
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
];

/**
 * A person's shifts, and their desk turns, for whichever day the record
 * describes. Every reader should go through these rather than touching
 * `shiftStart`/`shiftEnd`/`deskStart`/`deskEnd` itself.
 *
 * Those scalars are a fossil of the pre-array model and they are not maintained:
 * removing somebody's shift empties `shifts` but leaves the old numbers behind,
 * and editing one updates the array without touching them. Across the stored
 * data roughly half of them now contradict the array they sit beside.
 *
 * The distinction that matters, and that the old copies of this logic got
 * wrong: an *empty* array means the person explicitly is not working, while a
 * *missing* array means a record old enough to predate the array. Only the
 * second may fall back — and then only when `scheduled` agrees, so a stale
 * scalar can't resurrect a shift that was deleted.
 */
export function shiftsOf(person) {
  if (Array.isArray(person?.shifts)) return person.shifts;
  return person?.scheduled && person?.shiftStart != null
    ? [{ start: person.shiftStart, end: person.shiftEnd }]
    : [];
}

/**
 * A person's turns on one duty, from the array if present and the legacy
 * scalars otherwise.
 *
 * The `Array.isArray` check has to come first and has to win even for an empty
 * array: a person whose turns were all deleted has `[]`, and falling through to
 * the scalars there would resurrect a turn the manager just removed. That was a
 * real bug on the shift side, and it is the same trap here.
 */
export function dutyShiftsOf(person, kind) {
  const duty = DUTIES[kind];
  if (!duty) return [];
  if (Array.isArray(person?.[duty.field])) return person[duty.field];
  // A duty with no legacy scalars (1-1) has nothing to fall back to.
  if (!duty.legacyStart) return [];
  return person?.scheduled && person?.[duty.legacyStart] != null
    ? [{ start: person[duty.legacyStart], end: person[duty.legacyEnd] }]
    : [];
}

export function deskShiftsOf(person) {
  return dutyShiftsOf(person, 'desk');
}

export function vrShiftsOf(person) {
  return dutyShiftsOf(person, 'vr');
}

/** Count how many staff are on shift at a given hour. */
export function getStaffCount(staff, hour) {
  return staff.filter(s => shiftsOf(s).some(sh => sh.start <= hour && sh.end > hour)).length;
}

/**
 * Desk turns that no shift of this person's covers.
 *
 * Desk duty is time at the front desk *during a shift*, so a turn outside every
 * shift means somebody is rostered to cover the desk while not in the building
 * — the exact failure the desk-coverage feature exists to prevent, and one the
 * grid renders as though the desk were staffed.
 *
 * Creating and resizing a desk turn are both already constrained to a host
 * shift, deleting a shift sweeps up the turns sitting on it
 * (orphanedByShiftRemoval), and resizing a shift — by drag or in the edit
 * modal — drops any turn it no longer covers (sweepDutiesAfterResize). What's
 * left for this to catch is a turn stranded some other way, such as older
 * saved data.
 */
export function orphanedDutyTurns(person, kind) {
  const shifts = shiftsOf(person);
  return dutyShiftsOf(person, kind).filter(
    d => !shifts.some(sh => sh.start <= d.start && sh.end >= d.end),
  );
}

export function orphanedDeskTurns(person) {
  return orphanedDutyTurns(person, 'desk');
}

/**
 * The range a desk turn may be dragged or resized within.
 *
 * Prefers the shift containing it, then one it merely overlaps, then the span of
 * everything the person works that day. The editors previously fell straight
 * back to the whole studio day when no shift contained the turn — which is
 * precisely the already-orphaned case, so the one control that keeps desk time
 * inside a shift stopped doing so exactly when it was needed, letting a stranded
 * turn wander further.
 */
export function dutyBoundsFor(person, turn) {
  const shifts = shiftsOf(person);
  const host = shifts.find(sh => sh.start <= turn.start && sh.end >= turn.end)
    ?? shifts.find(sh => turn.start < sh.end && turn.end > sh.start);
  if (host) return { lo: host.start, hi: host.end };
  if (shifts.length) {
    return {
      lo: Math.min(...shifts.map(s => s.start)),
      hi: Math.max(...shifts.map(s => s.end)),
    };
  }
  return { lo: HOURS_START, hi: HOURS_END };
}

export function deskBoundsFor(person, desk) {
  return dutyBoundsFor(person, desk);
}

export function vrBoundsFor(person, vr) {
  return dutyBoundsFor(person, vr);
}

/** Alert lines for any duty turn stranded outside its shift. */
function orphanedDutyAlerts(person, kind) {
  const { label, alertType } = DUTIES[kind];
  const working = shiftsOf(person).length > 0;
  return orphanedDutyTurns(person, kind).map(d => ({
    type: alertType,
    text: working
      ? `${person.name}: ${label} ${formatTime(d.start)}–${formatTime(d.end)} is outside their shift`
      : `${person.name} is on ${label} ${formatTime(d.start)}–${formatTime(d.end)} but isn't scheduled to work`,
  }));
}

/** Return list of conflicts for a person's duty assignments vs events */
function checkDutyConflicts(person, events, kind) {
  const { label } = DUTIES[kind];
  const turns = dutyShiftsOf(person, kind);
  const conflicts = [];
  for (const turn of turns) {
    for (const evt of events) {
      if (evt.assignedStaff.includes(person.id) && turn.start < evt.end && turn.end > evt.start) {
        conflicts.push(`${label[0].toUpperCase()}${label.slice(1)} overlaps with "${evt.name}"`);
      }
    }
  }
  return conflicts;
}

/**
 * Desk and VR turns that overlap each other.
 *
 * The front desk and the VR studio are different rooms, so one person cannot
 * hold both at the same time. Every other duty rule is about a turn versus its
 * own shift; this is the only rule that compares the two duties against each
 * other, which is why it has no desk-only equivalent above.
 *
 * Reported rather than auto-repaired, matching how orphaned turns are handled:
 * the manager put both there, and choosing which one to drop is their call.
 */
function checkDutyOverlap(person) {
  const desks = dutyShiftsOf(person, 'desk');
  const vrs = dutyShiftsOf(person, 'vr');
  const conflicts = [];
  for (const d of desks) {
    for (const v of vrs) {
      if (d.start < v.end && d.end > v.start) {
        conflicts.push(
          `Desk ${formatTime(d.start)}–${formatTime(d.end)} overlaps VR ` +
            `${formatTime(v.start)}–${formatTime(v.end)}`,
        );
      }
    }
  }
  return conflicts;
}

/**
 * Gap alerts for one duty — half-hours inside its coverage window with nobody
 * on it. Shifts outside the window need no cover, so an early opener or a late
 * closer is not flagged.
 *
 * Reads the array field directly rather than through dutyShiftsOf, matching the
 * behaviour this replaced: legacy scalar-only rows have never counted toward
 * coverage here, and quietly starting to count them would change which days
 * report gaps.
 */
function dutyGapAlerts(staff, kind, dow) {
  const { field, label, alertType } = DUTIES[kind];
  const window = getDutyWindow(kind, dow);
  const anyoneScheduled = staff.some(s => (s.shifts ?? []).length > 0);
  if (!window || !anyoneScheduled) return [];

  const alerts = [];
  let gapStart = null;
  const closeGap = (end) => {
    if (gapStart === null) return;
    alerts.push({
      type: alertType,
      text: `No one on ${label} ${formatTime(gapStart)}–${formatTime(end)}`,
    });
    gapStart = null;
  };
  for (let h = window.start; h < window.end; h += STEP) {
    const covered = staff.some(s => (s[field] ?? []).some(d => d.start <= h && d.end > h));
    if (!covered) {
      if (gapStart === null) gapStart = h;
    } else {
      closeGap(h);
    }
  }
  closeGap(window.end);
  return alerts;
}

/**
 * One alert per window where more than one person holds the same duty. A duty is
 * a single post — two people on it means one of them should be somewhere else.
 */
function dutyConcurrencyAlerts(staff, kind) {
  const { field, label, alertType } = DUTIES[kind];
  const withTurns = staff.filter(s => s[field]?.length > 0);
  if (withTurns.length <= 1) return [];

  const alerts = [];
  const times = [...new Set(
    withTurns.flatMap(s => s[field].flatMap(d => [d.start, d.end]))
  )].sort((a, b) => a - b);

  const seenKey = new Set();
  for (let i = 0; i < times.length - 1; i++) {
    const t = times[i];
    const on = withTurns.filter(s => s[field].some(d => d.start <= t && d.end > t));
    if (on.length > 1) {
      const key = on.map(s => s.id).sort().join(',');
      if (!seenKey.has(key)) {
        seenKey.add(key);
        const names = on.map(s => s.name);
        const last = names.pop();
        const nameStr = names.length ? `${names.join(', ')} and ${last}` : last;
        alerts.push({
          type: alertType,
          text: `${nameStr} are all on ${label} at ${formatTime(t)}`,
        });
      }
    }
  }
  return alerts;
}

/** Per-person duty alerts: event clashes, stranded turns, and desk/VR overlap. */
function perPersonDutyAlerts(person, events, disabledDuties) {
  const alerts = [];
  for (const kind of activeDutyKinds(DUTY_KINDS, disabledDuties)) {
    for (const msg of checkDutyConflicts(person, events, kind)) {
      alerts.push({ type: DUTIES[kind].alertType, text: `${person.name}: ${msg}` });
    }
    alerts.push(...orphanedDutyAlerts(person, kind));
  }
  // Cross-duty: the only rule comparing the two duties to each other. Colored
  // as a VR alert because VR is the half a reader needs to look at — desk on its
  // own was fine until VR landed on top of it. Skipped entirely when VR is off:
  // with no VR in play there is no pair to compare.
  if (!disabledDuties?.includes('vr')) {
    for (const msg of checkDutyOverlap(person)) {
      alerts.push({ type: DUTIES.vr.alertType, text: `${person.name}: ${msg}` });
    }
  }
  return alerts;
}

/**
 * Build the alerts list from current staff + events.
 *
 * `disabledDuties` names duty kinds the studio has switched off (see
 * activeDutyKinds). Nothing about them is reported — no coverage gaps, no
 * double-ups, no stranded turns — because a post that doesn't exist can't be
 * short-staffed. Omit it and every duty is checked, as before.
 */
export function buildAlerts(staff, events, dow = 1, { disabledDuties } = {}) {
  const alerts = [];

  // Checked every 15 minutes, so a gap left by a shift ending at :15 is caught.
  // A run of slots short by the same amount is one alert covering the whole run,
  // rather than one line per quarter hour.
  let run = null;   // { start, end, count, target }
  const flush = () => {
    if (!run) return;
    alerts.push({
      type: 'understaffed',
      text: `Understaffed ${formatTime(run.start)}–${formatTime(run.end)}: ${run.count}/${run.target} staff`,
    });
    run = null;
  };
  for (let h = HOURS_START; h < HOURS_END; h += STEP) {
    const count = getStaffCount(staff, h);
    const target = getTarget(h, dow);
    if (count >= target) { flush(); continue; }
    if (run && run.count === count && run.target === target && run.end === h) run.end = h + STEP;
    else { flush(); run = { start: h, end: h + STEP, count, target }; }
  }
  flush();

  // Coverage gaps and double-staffing, for the staffed posts only (desk and VR).
  // 1-1s are excluded by COVERAGE_DUTY_KINDS: nothing requires one to happen, and
  // any number of people can be in one at the same time.
  for (const kind of activeDutyKinds(COVERAGE_DUTY_KINDS, disabledDuties)) {
    alerts.push(...dutyGapAlerts(staff, kind, dow));
    alerts.push(...dutyConcurrencyAlerts(staff, kind));
  }

  staff.forEach(person => {
    alerts.push(...perPersonDutyAlerts(person, events, disabledDuties));
  });

  events.forEach(evt => {
    // Count only people actually on shift. Assignment lives on the event, not
    // on each occurrence, so a repeating event keeps whoever was assigned when
    // it was created — even on later weeks where they aren't working. Counting
    // raw `assignedStaff.length` would report such an event as fully covered
    // when nobody assigned is present.
    const assigned = evt.assignedStaff ?? [];
    // "Covered" means on shift *during* the event, not merely working that day —
    // a 9–11 shift can't staff a 3pm event.
    const working = assigned.filter(id => {
      const person = staff.find(p => p.id === id);
      return (person?.shifts ?? []).some(sh => sh.start < evt.end && sh.end > evt.start);
    });

    const gap = evt.staffNeeded - working.length;
    if (gap > 0) {
      alerts.push({
        type: 'event',
        text: `Unfilled: "${evt.name}" needs ${gap} more person(s) (${formatTime(evt.start)}–${formatTime(evt.end)})`,
      });
    }

    // Name whoever is assigned but not scheduled, so the manager knows who to
    // replace rather than just that a number is short.
    assigned
      .filter(id => !working.includes(id))
      .forEach(id => {
        const person = staff.find(p => p.id === id);
        if (!person) return;   // off the roster entirely — nothing useful to say
        const scheduledAtAll = (person.shifts?.length ?? 0) > 0;
        alerts.push({
          type: 'event',
          text: scheduledAtAll
            ? `${person.name} is assigned to "${evt.name}" but their shift doesn't cover ${formatTime(evt.start)}–${formatTime(evt.end)}`
            : `${person.name} is assigned to "${evt.name}" but isn't scheduled to work`,
        });
      });
  });

  if (alerts.length === 0) {
    alerts.push({ type: 'blue', text: 'No issues here, looks good bro!' });
  }

  return alerts;
}


/**
 * Build alerts for templates — desk gaps + concurrent desk only (no staffing
 * minimums, since a template isn't a real day).
 *
 * `dow` is needed for the gap check because desk hours differ by weekday; pass
 * it and gaps are reported, omit it and only concurrency is. The gap half was
 * promised by this function's old comment but never implemented — it matters now
 * that auto-generated templates carry desk shifts of their own.
 */
export function buildTemplateAlerts(staff, dow = null, { disabledDuties } = {}) {
  const alerts = [];

  // Coverage gaps within this weekday's window, and double-staffing, per duty.
  // `dow == null` means the caller has no weekday in hand (a day template not
  // yet placed), so there is no window to check against.
  for (const kind of activeDutyKinds(COVERAGE_DUTY_KINDS, disabledDuties)) {
    if (dow != null) alerts.push(...dutyGapAlerts(staff, kind, dow));
    alerts.push(...dutyConcurrencyAlerts(staff, kind));
  }

  // Turns stranded outside their shift, and desk/VR overlap — the same checks
  // the daily and weekly editors run. A template can strand one the same way,
  // by resizing a shift. No events exist in a template, hence the empty list.
  staff.forEach(person => alerts.push(...perPersonDutyAlerts(person, [], disabledDuties)));

  if (alerts.length === 0) {
    alerts.push({
      type: 'blue',
      text: disabledDuties?.includes('vr')
        ? 'No desk conflicts. Looks good!'
        : 'No desk or VR conflicts. Looks good!',
    });
  }
  return alerts;
}

/**
 * The who-and-when fields of a saved day, as returned by the schedules API.
 * Null for a day that has never been saved.
 */
export function editStampOf(saved) {
  if (!saved) return null;
  return {
    lastEditedBy:   saved.lastEditedBy?.name ?? null,
    lastEditedAt:   saved.lastEditedAt ?? null,
    lastEditSource: saved.lastEditSource ?? null,
    finalizedBy:    saved.finalizedBy?.name ?? null,
    finalizedAt:    saved.finalizedAt ?? null,
  };
}

/** "3:42 PM" today, "Oct 28, 3:42 PM" this year, "Oct 28, 2025" before that. */
export function formatEditTime(value, now = new Date()) {
  const when = new Date(value);
  if (Number.isNaN(when.getTime())) return '';
  const time = when.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (when.toDateString() === now.toDateString()) return time;
  if (when.getFullYear() === now.getFullYear()) {
    return `${when.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`;
  }
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * The one-line stamp shown on a day: who finalized it when it's finalized,
 * otherwise who last edited it. Null when there's nothing recorded — days saved
 * before stamping existed show nothing until their next save.
 */
export function describeEditStamp(stamp, finalized, now = new Date()) {
  if (!stamp) return null;
  if (finalized && stamp.finalizedBy) {
    return `Finalized by ${stamp.finalizedBy} · ${formatEditTime(stamp.finalizedAt, now)}`;
  }
  if (stamp.lastEditedBy) {
    const via = stamp.lastEditSource === 'request' ? ' (approved request)' : '';
    return `Edited by ${stamp.lastEditedBy} · ${formatEditTime(stamp.lastEditedAt, now)}${via}`;
  }
  return null;
}

/**
 * Set a time range's start from a picker, keeping the range valid. A start at or
 * past the current end moves the whole range there, keeping its length (cut
 * short at closing), rather than refusing — so a 9–12 shift can be moved to 2–5
 * by picking 2 as the start.
 */
export function withRangeStart(range, start) {
  if (start < range.end) return { start, end: range.end };
  const end = Math.min(start + (range.end - range.start), HOURS_END);
  return { start: Math.min(start, end - MIN_BAR_LEN), end };
}

/**
 * Starting times for a shift created from the right-click menu: from the
 * clicked hour, rounded down to the 15 minutes, running four hours (cut short at
 * closing). Without a click position — the name column — it defaults to 9–5.
 */
export function newShiftAt(hour = null) {
  if (hour == null) return { start: Math.max(9, HOURS_START), end: Math.min(17, HOURS_END) };
  const start = Math.min(Math.max(Math.floor(hour / STEP) * STEP, HOURS_START), HOURS_END - MIN_BAR_LEN);
  return { start, end: Math.min(start + 4, HOURS_END) };
}

/** The hour under the pointer on a timeline row. */
export function hourAtPointer(e, timelineEl) {
  const r = timelineEl.getBoundingClientRect();
  return HOURS_START + ((e.clientX - r.left) / r.width) * (HOURS_END - HOURS_START);
}

/**
 * Someone's shifts with a range of hours taken out — what they keep after
 * handing part of their day to someone else on the shift board. A shift the
 * range only clips gets shorter; one the range sits inside splits in two
 * (9–5 minus 12–2 leaves 9–12 and 2–5); one it covers entirely goes.
 *
 * The first piece of a split keeps the shift's id, the second gets a new one, so
 * keys stay unique.
 */
export function subtractRange(shifts, range) {
  const out = [];
  for (const sh of shifts ?? []) {
    if (!(range.start < sh.end && range.end > sh.start)) { out.push(sh); continue; }
    if (sh.start < range.start) out.push({ ...sh, start: sh.start, end: range.start });
    if (range.end < sh.end) {
      out.push({ ...sh, id: sh.start < range.start ? `${sh.id ?? 's'}-b` : sh.id, start: range.end, end: sh.end });
    }
  }
  return out;
}
