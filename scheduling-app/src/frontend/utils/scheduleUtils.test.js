import { describe, it, expect } from 'vitest';
import { HOURS_END } from '../../data/mockData';
import {
  startsWhereAnotherEnds,
  endsWhereAnotherStarts,
  shiftsOf,
  deskShiftsOf,
  eventOccursOn,
  orphanedDeskTurns,
  deskBoundsFor,
  mergeAdjacentShifts,
  getStaffCount,
  DUTY_KINDS,
  COVERAGE_DUTY_KINDS,
  getDutyWindow,
  dutyShiftsOf,
  orphanedDutyTurns,
  buildAlerts,
  oneOnOneLabel,
  orphanedByShiftRemoval,
  activeDutyKinds,
  buildTemplateAlerts,
  removeShiftAndSweep,
  sweepDutiesAfterResize,
  clearDaySchedule,
  editStampOf,
  describeEditStamp,
  formatEditTime,
  withRangeStart,
  newShiftAt,
  snapStep,
  timeSteps,
  subtractRange,
} from './scheduleUtils';

// Every case below corresponds to a bug that actually shipped and survived in
// this codebase, or to the boundary immediately beside it. That is the selection
// rule for this file: a test earns its place by describing something that has
// broken, not by chasing coverage.
//
// These are pure functions over plain data — no database, no DOM, no mocking.

const person = (over = {}) => ({ id: 1, name: 'Alex C.', shifts: [], deskShifts: [], ...over });
const at = (start, end) => ({ start, end });

describe('shiftsOf / deskShiftsOf', () => {
  // Removing a shift empties `shifts` but leaves the legacy shiftStart/shiftEnd
  // scalars behind. Readers that fell back on those whenever `shifts` was empty
  // resurrected deleted shifts — 130 stored rows produced a phantom, and the
  // phantom also inflated the headcount that drives understaffing alerts.
  it('gives no shifts to somebody unscheduled with stale scalars', () => {
    const stale = person({ shifts: [], scheduled: false, shiftStart: 12.5, shiftEnd: 17.5 });
    expect(shiftsOf(stale)).toEqual([]);
  });

  it('keeps the shifts of somebody who is working', () => {
    expect(shiftsOf(person({ shifts: [at(7.5, 12.5)] }))).toHaveLength(1);
  });

  it('still reads a record predating the shifts array', () => {
    // A *missing* array means an old record; an *empty* one means not working.
    expect(shiftsOf({ id: 9, scheduled: true, shiftStart: 9, shiftEnd: 14 })).toEqual([at(9, 14)]);
  });

  it('will not resurrect a legacy record marked unscheduled', () => {
    expect(shiftsOf({ id: 9, scheduled: false, shiftStart: 9, shiftEnd: 14 })).toEqual([]);
  });

  it('applies the same rule to desk turns', () => {
    expect(deskShiftsOf(person({ deskShifts: [], deskStart: 14, deskEnd: 15 }))).toEqual([]);
    expect(deskShiftsOf(person({ deskShifts: [at(11, 12)] }))).toHaveLength(1);
  });

  it('survives null and undefined input', () => {
    expect(shiftsOf(null)).toEqual([]);
    expect(deskShiftsOf(undefined)).toEqual([]);
  });
});

describe('getStaffCount', () => {
  // Counted a person with stale scalars as present, so days looked better
  // staffed than they were and understaffing warnings were suppressed.
  const roster = [
    person({ id: 1, shifts: [at(9, 17)] }),
    person({ id: 2, shifts: [at(13, 18)] }),
    person({ id: 3, shifts: [], scheduled: false, shiftStart: 12.5, shiftEnd: 17.5 }),
  ];

  it('does not count somebody unscheduled with stale scalars', () => {
    expect(getStaffCount(roster, 14)).toBe(2);
  });

  it('counts the start of a shift but not its end', () => {
    // Half-open [start, end): the 5pm slot belongs to the next shift, not this one.
    expect(getStaffCount([person({ shifts: [at(9, 17)] })], 9)).toBe(1);
    expect(getStaffCount([person({ shifts: [at(9, 17)] })], 17)).toBe(0);
  });

  it('counts each person once however many shifts they work', () => {
    expect(getStaffCount([person({ shifts: [at(8, 11), at(14, 18)] })], 15)).toBe(1);
  });
});

describe('eventOccursOn', () => {
  // An event with no dates used to match *every* date, so one such event
  // appeared on every day of every calendar forever and raised a permanent
  // unfilled-event warning on each.
  it('places an event with no dates on no day', () => {
    const ghost = { id: 1, days: [] };
    expect(eventOccursOn(ghost, new Date(2026, 7, 3))).toBe(false);
    expect(eventOccursOn(ghost, new Date(2030, 5, 14))).toBe(false);
  });

  it('treats a missing days field the same way', () => {
    expect(eventOccursOn({ id: 1 }, new Date(2026, 7, 3))).toBe(false);
  });

  it('places a one-off event on its own date only', () => {
    const evt = { id: 1, days: ['2026-08-10'] };
    expect(eventOccursOn(evt, new Date(2026, 7, 10))).toBe(true);
    expect(eventOccursOn(evt, new Date(2026, 7, 9))).toBe(false);
  });

  it('repeats a weekly event on the same weekday', () => {
    const weekly = { id: 1, days: ['2026-08-10'], repeating: true }; // a Monday
    expect(eventOccursOn(weekly, new Date(2026, 7, 17))).toBe(true);
    expect(eventOccursOn(weekly, new Date(2026, 7, 18))).toBe(false);
  });

  it('never repeats backwards before its anchor date', () => {
    const weekly = { id: 1, days: ['2026-08-10'], repeating: true };
    expect(eventOccursOn(weekly, new Date(2026, 7, 3))).toBe(false);
  });

  it('honours repeatUntil as an inclusive bound', () => {
    const weekly = { id: 1, days: ['2026-08-10'], repeating: true, repeatUntil: '2026-08-17' };
    expect(eventOccursOn(weekly, new Date(2026, 7, 17))).toBe(true);
    expect(eventOccursOn(weekly, new Date(2026, 7, 24))).toBe(false);
  });

  it('compares by calendar date, not by time of day', () => {
    // Local-midnight dates and mid-afternoon dates must agree.
    const evt = { id: 1, days: ['2026-08-10'] };
    expect(eventOccursOn(evt, new Date(2026, 7, 10, 15, 30))).toBe(true);
  });
});

describe('orphanedDeskTurns / deskBoundsFor', () => {
  // Editing a shift leaves its desk turns behind, and nothing noticed: the desk
  // read as staffed while nobody was in the building.
  it('flags a desk turn outside every shift', () => {
    const stranded = person({ shifts: [at(9, 12)], deskShifts: [at(15, 16)] });
    expect(orphanedDeskTurns(stranded)).toHaveLength(1);
  });

  it('accepts a desk turn flush with either edge of its shift', () => {
    expect(orphanedDeskTurns(person({ shifts: [at(9, 17)], deskShifts: [at(9, 10)] }))).toHaveLength(0);
    expect(orphanedDeskTurns(person({ shifts: [at(9, 17)], deskShifts: [at(16, 17)] }))).toHaveLength(0);
  });

  it('accepts a desk turn inside the second block of a split day', () => {
    const split = person({ shifts: [at(8, 11), at(14, 18)], deskShifts: [at(15, 16)] });
    expect(orphanedDeskTurns(split)).toHaveLength(0);
  });

  it('flags a desk turn that only partly overlaps a shift', () => {
    const hanging = person({ shifts: [at(9, 12)], deskShifts: [at(11, 13)] });
    expect(orphanedDeskTurns(hanging)).toHaveLength(1);
  });

  it('confines a resize to the shift that hosts the turn', () => {
    const p = person({ shifts: [at(9, 17)], deskShifts: [at(11, 12)] });
    expect(deskBoundsFor(p, at(11, 12))).toEqual({ lo: 9, hi: 17 });
  });

  it('confines a stranded turn to the shift rather than the whole day', () => {
    // This used to widen to studio hours (7-20) exactly when the turn was
    // already outside every shift, letting it wander further.
    const p = person({ shifts: [at(9, 12)], deskShifts: [at(15, 16)] });
    expect(deskBoundsFor(p, at(15, 16))).toEqual({ lo: 9, hi: 12 });
  });
});

describe('mergeAdjacentShifts', () => {
  it('joins shifts that touch exactly', () => {
    expect(mergeAdjacentShifts([at(9, 12), at(12, 15)])).toEqual([at(9, 15)]);
  });

  it('joins overlapping shifts', () => {
    expect(mergeAdjacentShifts([at(9, 13), at(12, 15)])).toEqual([at(9, 15)]);
  });

  it('leaves a genuine gap alone', () => {
    const split = [at(8, 11), at(14, 18)];
    expect(mergeAdjacentShifts(split)).toHaveLength(2);
  });

  it('merges regardless of the order given', () => {
    expect(mergeAdjacentShifts([at(12, 15), at(9, 12)])).toEqual([at(9, 15)]);
  });

  it('returns the original array when nothing merges', () => {
    // Identity is load-bearing: callers use it to decide whether state changed.
    const untouched = [at(9, 12)];
    expect(mergeAdjacentShifts(untouched)).toBe(untouched);
  });
});

describe('1-1 duty kind', () => {
  // A 1-1 was added to DUTIES so it would inherit the bar mechanics (host-shift
  // bounds, orphan detection, deletion sweeps). But every existing consumer of
  // DUTIES assumed a duty is a *staffed post*, which a 1-1 is not: nothing
  // requires one to happen, and any number can run at once. These tests pin the
  // two halves of that distinction, because getting it wrong doesn't error — it
  // silently invents coverage requirements, or crashes template generation on a
  // DUTY_GEN lookup that has no entry for it.

  it('is a duty, but not a coverage duty', () => {
    expect(DUTY_KINDS).toContain('oneOnOne');
    expect(COVERAGE_DUTY_KINDS).not.toContain('oneOnOne');
    // The posts that do need covering are still both there.
    expect(COVERAGE_DUTY_KINDS).toEqual(['desk', 'vr']);
  });

  it('has no coverage window on any weekday, so no gap can be reported', () => {
    for (let dow = 0; dow <= 6; dow++) {
      expect(getDutyWindow('oneOnOne', dow)).toBeNull();
    }
  });

  it('reads its turns from the array with no legacy scalar fallback', () => {
    // Desk and VR fall back to pre-array scalars on old rows. A 1-1 postdates
    // those, and `legacyStart: null` must not become a `person[null]` lookup.
    const p = person({ scheduled: true, oneOnOnes: [at(13, 14)] });
    expect(dutyShiftsOf(p, 'oneOnOne')).toEqual([at(13, 14)]);
    expect(dutyShiftsOf(person({ scheduled: true }), 'oneOnOne')).toEqual([]);
  });

  it('flags a 1-1 left outside its shift, the same as a desk turn', () => {
    // Shrinking a shift strands whatever sat on it. This is the one alert a 1-1
    // still earns, because the grid would otherwise draw it on an unscheduled row.
    const p = person({ shifts: [at(9, 12)], oneOnOnes: [at(15, 16)] });
    expect(orphanedDutyTurns(p, 'oneOnOne')).toEqual([at(15, 16)]);
    expect(orphanedDutyTurns(person({ shifts: [at(9, 17)], oneOnOnes: [at(15, 16)] }), 'oneOnOne')).toEqual([]);
  });

  it('never reports a coverage gap or a double-booking for 1-1s', () => {
    // Two people in 1-1s at the same time is normal, and a day with none is not
    // short of anything. buildAlerts must say nothing about either.
    const staff = [
      person({ id: 1, name: 'Alex C.', shifts: [at(9, 17)], vrShifts: [], oneOnOnes: [at(10, 11)] }),
      person({ id: 2, name: 'Bo D.',   shifts: [at(9, 17)], vrShifts: [], oneOnOnes: [at(10, 11)] }),
    ];
    const texts = buildAlerts(staff, [], 1).map(a => a.text).join(' | ');
    expect(texts).not.toMatch(/1-1/);
  });
});

describe('oneOnOneLabel', () => {
  // The bar is about an hour of timeline wide, so the full sentence only fits in
  // the tooltip. Both fields are optional while the manager is still filling the
  // freshly-dropped bar in, and neither absence may render as "undefined".
  it('reads as a sentence when both fields are filled', () => {
    const turn = { kind: 'Embroidery', withWhom: 'Sarah' };
    expect(oneOnOneLabel(turn)).toBe('Embroidery One-One with Sarah');
    expect(oneOnOneLabel(turn, { short: true })).toBe('1:1 · Sarah');
  });

  it('degrades cleanly when either field is missing', () => {
    expect(oneOnOneLabel({ kind: 'Laser' })).toBe('Laser One-One');
    expect(oneOnOneLabel({ withWhom: 'Sarah' })).toBe('One-One with Sarah');
    expect(oneOnOneLabel({})).toBe('One-One');
    expect(oneOnOneLabel({}, { short: true })).toBe('1:1');
    // A bar dropped a moment ago, not yet edited.
    expect(oneOnOneLabel({ kind: '', withWhom: '' }, { short: true })).toBe('1:1');
    expect(oneOnOneLabel(undefined)).toBe('One-One');
  });

  it('ignores whitespace-only input rather than printing a dangling "with"', () => {
    expect(oneOnOneLabel({ kind: '  ', withWhom: '  ' })).toBe('One-One');
  });
});

describe('orphanedByShiftRemoval with 1-1s', () => {
  // Deleting a shift has to sweep up the 1-1s sitting on it, or they stay drawn
  // on a row that is no longer scheduled. The 1-1 list is the sixth positional
  // argument, appended so existing callers keep working — a caller that forgets
  // to pass it gets an empty list, which is how the Weekly view silently stopped
  // sweeping VR turns.
  it('returns only the 1-1s the remaining shifts no longer cover', () => {
    const removed = at(9, 12);
    const remaining = [at(14, 18)];
    const oneOnOnes = [at(10, 11), at(15, 16)];
    const result = orphanedByShiftRemoval(removed, remaining, [], [], [], oneOnOnes);
    expect(result.oneOnOnes).toEqual([at(10, 11)]);
  });

  it('defaults to an empty list when no 1-1s are passed', () => {
    expect(orphanedByShiftRemoval(at(9, 12), [], [], []).oneOnOnes).toEqual([]);
  });
});

describe('disabling a duty studio-wide', () => {
  // A studio can switch the VR post off (see context/SettingsContext). The flag is
  // runtime state from the backend, so it can't live in the module-level DUTIES
  // table — it has to be passed in. These pin that a disabled post produces no
  // alerts of any kind, while leaving the posts still in use untouched.

  const scheduled = over => person({ shifts: [at(9, 17)], deskShifts: [], vrShifts: [], ...over });

  it('drops the disabled kind and keeps the rest', () => {
    expect(activeDutyKinds(['desk', 'vr'], ['vr'])).toEqual(['desk']);
    expect(activeDutyKinds(['desk', 'vr'], [])).toEqual(['desk', 'vr']);
    // No argument means nothing is disabled — that default is what keeps every
    // existing call site working unchanged.
    expect(activeDutyKinds(['desk', 'vr'])).toEqual(['desk', 'vr']);
  });

  it('reports no VR coverage gap once VR is off', () => {
    // Monday has a VR window, and nobody is on it — normally a gap alert.
    const staff = [scheduled()];
    expect(buildAlerts(staff, [], 1).some(a => /VR/.test(a.text))).toBe(true);
    expect(buildAlerts(staff, [], 1, { disabledDuties: ['vr'] }).some(a => /VR/.test(a.text))).toBe(false);
  });

  it('still reports the desk gap that is genuinely there', () => {
    // Switching VR off must not silence desk: the point is to remove one post,
    // not to quieten the alerts bar.
    const staff = [scheduled()];
    const texts = buildAlerts(staff, [], 1, { disabledDuties: ['vr'] }).map(a => a.text).join(' | ');
    expect(texts).toMatch(/desk/i);
  });

  it('stops flagging a stranded VR turn, and the desk/VR room clash', () => {
    // Both of these are about VR existing. With VR off there is no VR turn to be
    // stranded and no second room to double-book.
    const stranded = person({ shifts: [at(9, 12)], deskShifts: [at(10, 11)], vrShifts: [at(15, 16)] });
    const on  = buildAlerts([stranded], [], 1).map(a => a.text).join(' | ');
    const off = buildAlerts([stranded], [], 1, { disabledDuties: ['vr'] }).map(a => a.text).join(' | ');
    expect(on).toMatch(/VR/);
    expect(off).not.toMatch(/VR/);
  });

  it('says so in the template all-clear line', () => {
    const clear = person({ shifts: [at(9, 17)], deskShifts: [at(9, 17)], vrShifts: [] });
    const off = buildTemplateAlerts([clear], null, { disabledDuties: ['vr'] });
    expect(off.map(a => a.text).join(' ')).not.toMatch(/VR/);
  });
});

describe('removeShiftAndSweep', () => {
  // The bug: dragging a shift bar to the trash deleted the shift and marked the
  // row Unscheduled, but its desk turn, VR turn, 1-1 and event assignment stayed
  // drawn on the row. Cause: the same-row drag handler repositions a shift live as
  // the cursor moves, so a bar dragged up to the trash arrives with its start/end
  // set to wherever the cursor last crossed the timeline. The sweep compared the
  // stranded items against *that* position, found no overlap, and kept them all.

  const loaded = () => person({
    shifts: [{ id: 's1', start: 9, end: 17 }],
    deskShifts: [{ id: 'd1', start: 10, end: 11 }],
    vrShifts: [{ id: 'v1', start: 13, end: 14 }],
    oneOnOnes: [{ id: 'o1', start: 15, end: 16, kind: 'Laser', withWhom: 'Sarah' }],
  });
  const evt = { id: 7, start: 11, end: 12, assignedStaff: [1] };

  it('clears everything that sat on the only shift', () => {
    const { person: swept, events } = removeShiftAndSweep(loaded(), 0, [evt]);
    expect(swept.shifts).toEqual([]);
    expect(swept.scheduled).toBe(false);
    expect(swept.deskShifts).toEqual([]);
    expect(swept.vrShifts).toEqual([]);
    expect(swept.oneOnOnes).toEqual([]);
    expect(events).toEqual([evt]);
  });

  it('sweeps against the extent given, not where the bar ended up', () => {
    // Reproduces the drag: the shift has been moved to 17–21 by the time it is
    // dropped on the trash, far from the 10–11 desk turn and 15–16 1-1.
    const dragged = { ...loaded(), shifts: [{ id: 's1', start: 17, end: 21 }] };

    // Without the override — the old behaviour — nothing is found.
    const naive = removeShiftAndSweep(dragged, 0, [evt]);
    expect(naive.person.deskShifts).toHaveLength(1);
    expect(naive.person.oneOnOnes).toHaveLength(1);
    expect(naive.events).toEqual([]);

    // With the extent captured at drag start, everything is swept.
    const fixed = removeShiftAndSweep(dragged, 0, [evt], { start: 9, end: 17 });
    expect(fixed.person.deskShifts).toEqual([]);
    expect(fixed.person.vrShifts).toEqual([]);
    expect(fixed.person.oneOnOnes).toEqual([]);
    expect(fixed.events).toEqual([evt]);
  });

  it('leaves alone whatever a second shift still covers', () => {
    // Deleting the morning shift must not strip the afternoon's desk turn.
    const two = person({
      shifts: [{ id: 's1', start: 9, end: 12 }, { id: 's2', start: 14, end: 18 }],
      deskShifts: [{ id: 'd1', start: 10, end: 11 }, { id: 'd2', start: 15, end: 16 }],
      vrShifts: [],
      oneOnOnes: [],
    });
    const { person: swept } = removeShiftAndSweep(two, 0, []);
    expect(swept.shifts.map(s => s.id)).toEqual(['s2']);
    expect(swept.scheduled).toBe(true);
    expect(swept.deskShifts.map(d => d.id)).toEqual(['d2']);
  });

  it('is a no-op on an index that isn\'t there', () => {
    const p = loaded();
    expect(removeShiftAndSweep(p, 4, []).person).toBe(p);
  });
});

describe('sweepDutiesAfterResize', () => {
  const person = (shift, extra = {}) => ({
    id: 1, name: 'A', scheduled: true,
    shifts: [shift],
    deskShifts: [], vrShifts: [], oneOnOnes: [],
    ...extra,
  });

  it('drops a desk turn the shortened shift no longer covers', () => {
    const p = person({ id: 's', start: 9, end: 12 }, { deskShifts: [{ id: 'd', start: 15, end: 16 }] });
    expect(sweepDutiesAfterResize(p, { start: 9, end: 17 }).deskShifts).toEqual([]);
  });

  it('drops a turn the new end cuts through, not just ones fully outside', () => {
    const p = person({ id: 's', start: 9, end: 15.5 }, { deskShifts: [{ id: 'd', start: 15, end: 16 }] });
    expect(sweepDutiesAfterResize(p, { start: 9, end: 17 }).deskShifts).toEqual([]);
  });

  it('sweeps VR and 1-1 turns the same way', () => {
    const p = person({ id: 's', start: 9, end: 12 }, {
      vrShifts: [{ id: 'v', start: 13, end: 14 }],
      oneOnOnes: [{ id: 'o', start: 14, end: 15 }],
    });
    const out = sweepDutiesAfterResize(p, { start: 9, end: 17 });
    expect(out.vrShifts).toEqual([]);
    expect(out.oneOnOnes).toEqual([]);
  });

  it('keeps turns the resized shift still covers', () => {
    const desk = { id: 'd', start: 10, end: 11 };
    const p = person({ id: 's', start: 9, end: 12 }, { deskShifts: [desk] });
    expect(sweepDutiesAfterResize(p, { start: 9, end: 17 })).toBe(p);
  });

  it('leaves turns that never sat on the resized shift alone', () => {
    // An already-stranded turn elsewhere in the day isn't this resize's to clear.
    const stray = { id: 'd', start: 18, end: 19 };
    const p = person({ id: 's', start: 9, end: 12 }, { deskShifts: [stray] });
    expect(sweepDutiesAfterResize(p, { start: 9, end: 17 }).deskShifts).toEqual([stray]);
  });

  it('keeps a turn another shift of theirs covers', () => {
    const p = { ...person({ id: 's', start: 9, end: 12 }), shifts: [{ id: 's', start: 9, end: 12 }, { id: 't', start: 13, end: 17 }], deskShifts: [{ id: 'd', start: 14, end: 15 }] };
    expect(sweepDutiesAfterResize(p, { start: 9, end: 15 }).deskShifts).toHaveLength(1);
  });

  it('does not add duty lists a record never had', () => {
    const p = { id: 1, shifts: [{ start: 9, end: 12 }], deskShifts: [{ id: 'd', start: 15, end: 16 }] };
    expect('oneOnOnes' in sweepDutiesAfterResize(p, { start: 9, end: 17 })).toBe(false);
  });
});

describe('clearDaySchedule', () => {
  const row = (id, extra = {}) => ({
    id, name: `P${id}`, scheduled: true,
    shifts: [{ id: `s${id}`, start: 9, end: 17 }],
    deskShifts: [{ id: `d${id}`, start: 10, end: 11 }],
    vrShifts: [{ id: `v${id}`, start: 12, end: 13 }],
    oneOnOnes: [{ id: `o${id}`, start: 14, end: 15 }],
    ...extra,
  });
  const oneOff = { id: 1, start: 10, end: 11, days: ['2026-10-27'], repeating: false, assignedStaff: [1, 2] };
  const weekly = { id: 2, start: 15, end: 16, days: ['2026-10-06'], repeating: true, assignedStaff: [2] };
  const multiDay = { id: 3, start: 13, end: 14, days: ['2026-10-27', '2026-10-28'], repeating: false, assignedStaff: [1] };

  it('empties every shift and duty when there are no events', () => {
    const { staff, clearEventIds } = clearDaySchedule([row(1), row(2)], []);
    staff.forEach(p => {
      expect(p.shifts).toEqual([]);
      expect(p.deskShifts).toEqual([]);
      expect(p.vrShifts).toEqual([]);
      expect(p.oneOnOnes).toEqual([]);
      expect(p.scheduled).toBe(false);
    });
    expect(clearEventIds).toEqual([]);
  });

  it('empties the staff list of one-off events', () => {
    const { clearEventIds } = clearDaySchedule([row(1), row(2)], [oneOff]);
    expect(clearEventIds).toEqual([1]);
  });

  it('skips one-off events nobody is on', () => {
    const { clearEventIds } = clearDaySchedule([row(1)], [{ ...oneOff, assignedStaff: [] }]);
    expect(clearEventIds).toEqual([]);
  });

  it('keeps repeating and multi-day assignments, with a shift covering just the event', () => {
    const { staff, clearEventIds } = clearDaySchedule([row(1), row(2)], [weekly, multiDay]);
    expect(clearEventIds).toEqual([]);
    const [p1, p2] = staff;
    expect(p1.shifts).toEqual([expect.objectContaining({ start: 13, end: 14 })]);
    expect(p2.shifts).toEqual([expect.objectContaining({ start: 15, end: 16 })]);
    // Duties still go, even for people who keep an event shift.
    expect(p1.deskShifts).toEqual([]);
  });

  it('does not add duty lists a row never had', () => {
    const { staff } = clearDaySchedule([{ id: 1, shifts: [{ start: 9, end: 12 }], deskShifts: [] }], []);
    expect('oneOnOnes' in staff[0]).toBe(false);
  });
});

describe('edit stamps', () => {
  const now = new Date(2026, 9, 28, 16, 0);           // Oct 28 2026, 4:00 PM
  const today = new Date(2026, 9, 28, 15, 42).toISOString();
  const earlier = new Date(2026, 9, 20, 9, 10).toISOString();
  const lastYear = new Date(2025, 9, 20, 9, 10).toISOString();

  it('formats today as a time, this year with the date, older with the year', () => {
    expect(formatEditTime(today, now)).toBe('3:42 PM');
    expect(formatEditTime(earlier, now)).toBe('Oct 20, 9:10 AM');
    expect(formatEditTime(lastYear, now)).toBe('Oct 20, 2025');
  });

  it('reads the names out of a saved day', () => {
    expect(editStampOf({ lastEditedBy: { id: 'a', name: 'Jamie' }, lastEditedAt: today })).toEqual({
      lastEditedBy: 'Jamie', lastEditedAt: today, lastEditSource: null, finalizedBy: null, finalizedAt: null,
    });
    expect(editStampOf(null)).toBe(null);
  });

  it('shows who finalized a finalized day, and who edited a draft', () => {
    const stamp = { lastEditedBy: 'Jamie', lastEditedAt: today, finalizedBy: 'Michael', finalizedAt: earlier };
    expect(describeEditStamp(stamp, true, now)).toBe('Finalized by Michael · Oct 20, 9:10 AM');
    expect(describeEditStamp(stamp, false, now)).toBe('Edited by Jamie · 3:42 PM');
  });

  it('falls back to the last edit when a finalized day has no finalizer recorded', () => {
    expect(describeEditStamp({ lastEditedBy: 'Jamie', lastEditedAt: today }, true, now)).toBe('Edited by Jamie · 3:42 PM');
  });

  it('marks saves that came from approving a request', () => {
    expect(describeEditStamp({ lastEditedBy: 'Jamie', lastEditedAt: today, lastEditSource: 'request' }, false, now))
      .toBe('Edited by Jamie · 3:42 PM (approved request)');
  });

  it('shows nothing for days saved before stamping existed', () => {
    expect(describeEditStamp(editStampOf({ version: 3 }), true, now)).toBe(null);
  });
});

describe('withRangeStart', () => {
  const nine2noon = { start: 9, end: 12 };

  it('just sets the start when it lands before the end', () => {
    expect(withRangeStart(nine2noon, 10)).toEqual({ start: 10, end: 12 });
    expect(withRangeStart(nine2noon, 7)).toEqual({ start: 7, end: 12 });
  });

  it('moves the shift, keeping its length, when the start passes the end', () => {
    expect(withRangeStart(nine2noon, 14)).toEqual({ start: 14, end: 17 });
    expect(withRangeStart(nine2noon, 12)).toEqual({ start: 12, end: 15 });
  });

  it('cuts the moved shift short at closing rather than running past it', () => {
    expect(withRangeStart(nine2noon, HOURS_END - 1)).toEqual({ start: HOURS_END - 1, end: HOURS_END });
  });

});

describe('newShiftAt', () => {
  it('starts at the clicked half hour and runs four hours', () => {
    expect(newShiftAt(10.7)).toEqual({ start: 10.5, end: 14.5 });
    expect(newShiftAt(13)).toEqual({ start: 13, end: 17 });
  });

  it('rounds down to the 15 minutes', () => {
    expect(newShiftAt(10.4)).toEqual({ start: 10.25, end: 14.25 });
  });

  it('cuts the shift short at closing', () => {
    expect(newShiftAt(HOURS_END - 1.2)).toEqual({ start: HOURS_END - 1.25, end: HOURS_END });
  });

  it('keeps at least an hour before closing', () => {
    expect(newShiftAt(HOURS_END)).toEqual({ start: HOURS_END - 1, end: HOURS_END });
  });

  it('defaults to 9–5 without a click position', () => {
    expect(newShiftAt(null)).toEqual({ start: 9, end: 17 });
  });
});

describe('subtractRange', () => {
  const day = [{ id: 'a', start: 9, end: 17 }];

  it('trims the end of a shift', () => {
    expect(subtractRange(day, { start: 14, end: 17 })).toEqual([{ id: 'a', start: 9, end: 14 }]);
  });

  it('trims the start of a shift', () => {
    expect(subtractRange(day, { start: 9, end: 12 })).toEqual([{ id: 'a', start: 12, end: 17 }]);
  });

  it('splits a shift around a range in the middle', () => {
    expect(subtractRange(day, { start: 12, end: 14 })).toEqual([
      { id: 'a', start: 9, end: 12 },
      { id: 'a-b', start: 14, end: 17 },
    ]);
  });

  it('removes a shift the range covers entirely', () => {
    expect(subtractRange(day, { start: 9, end: 17 })).toEqual([]);
  });

  it('leaves shifts the range does not touch', () => {
    const two = [{ id: 'a', start: 8, end: 11 }, { id: 'b', start: 13, end: 17 }];
    expect(subtractRange(two, { start: 14, end: 17 })).toEqual([
      { id: 'a', start: 8, end: 11 },
      { id: 'b', start: 13, end: 14 },
    ]);
  });
});

describe('15-minute grid', () => {
  it('snaps to the nearest 15 minutes', () => {
    expect(snapStep(9.1)).toBe(9);
    expect(snapStep(9.13)).toBe(9.25);
    expect(snapStep(9.4)).toBe(9.5);
    expect(snapStep(9.87)).toBe(9.75);
  });

  it('lists every 15 minutes for the pickers', () => {
    expect(timeSteps(9, 10)).toEqual([9, 9.25, 9.5, 9.75, 10]);
  });

  it('catches a 15-minute staffing gap and reports it as one line', () => {
    // Weekday targets need people at 9am; a shift ending at 9:15 and the next
    // starting at 9:30 leaves 9:15–9:30 short, which half-hour checks missed.
    const staff = [
      { id: 1, name: 'A', shifts: [{ start: 8, end: 9.25 }] },
      { id: 2, name: 'B', shifts: [{ start: 9.5, end: 17 }] },
    ];
    const lines = buildAlerts(staff, [], 1).filter(a => a.type === 'understaffed').map(a => a.text);
    expect(lines.some(t => t.includes('9:15 AM–9:30 AM'))).toBe(true);
  });

  it('merges consecutive understaffed slots into a single alert', () => {
    const staff = [{ id: 1, name: 'A', shifts: [{ start: 12, end: 13 }] }];
    const lines = buildAlerts(staff, [], 1).filter(a => a.type === 'understaffed').map(a => a.text);
    // One line per stretch, never one per quarter hour.
    const quarterLines = lines.filter(t => /(\d+):(\d\d) (AM|PM)–\1:(\d\d) \3/.test(t) && t.includes(':15'));
    expect(quarterLines.length).toBe(0);
    expect(new Set(lines).size).toBe(lines.length);
  });

  it('catches a 15-minute desk gap', () => {
    const staff = [
      { id: 1, name: 'A', shifts: [{ start: 8, end: 18 }], deskShifts: [{ start: 9, end: 12.25 }, { start: 12.5, end: 18 }] },
    ];
    const lines = buildAlerts(staff, [], 1).map(a => a.text);
    expect(lines.some(t => /desk/i.test(t) && t.includes('12:15 PM–12:30 PM'))).toBe(true);
  });
});

describe('startsWhereAnotherEnds', () => {
  const a = { start: 9, end: 12 };
  const b = { start: 12, end: 14.5 };
  const c = { start: 15, end: 17 };

  it('is true only for the later of two back-to-back bars', () => {
    expect(startsWhereAnotherEnds([a, b, c], b)).toBe(true);
    expect(startsWhereAnotherEnds([a, b, c], a)).toBe(false);
  });

  it('is false with a gap, and for a bar on its own', () => {
    expect(startsWhereAnotherEnds([a, b, c], c)).toBe(false);
    expect(startsWhereAnotherEnds([a], a)).toBe(false);
    expect(startsWhereAnotherEnds(undefined, a)).toBe(false);
  });

  it('tolerates fractional-hour rounding', () => {
    const x = { start: 9, end: 0.1 * 3 + 10 }, y = { start: 10.3, end: 11 };
    expect(startsWhereAnotherEnds([x, y], y)).toBe(true);
  });
});

describe('endsWhereAnotherStarts', () => {
  const a = { start: 9, end: 12 };
  const b = { start: 12, end: 14.5 };
  const c = { start: 15, end: 17 };

  it('is true only for the earlier of two back-to-back bars', () => {
    expect(endsWhereAnotherStarts([a, b, c], a)).toBe(true);
    expect(endsWhereAnotherStarts([a, b, c], b)).toBe(false);
    expect(endsWhereAnotherStarts([a, b, c], c)).toBe(false);
  });

  it('marks a bar touching on both sides at both ends', () => {
    const d = { start: 14.5, end: 16 };
    expect(startsWhereAnotherEnds([a, b, d], b)).toBe(true);
    expect(endsWhereAnotherStarts([a, b, d], b)).toBe(true);
  });
});
