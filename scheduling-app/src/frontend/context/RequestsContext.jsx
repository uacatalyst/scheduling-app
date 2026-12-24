import { createContext, useContext, useState, useCallback, useRef } from 'react';
import { useScheduleContext } from './ScheduleContext';
import { useNotifications } from './NotificationsContext';
import { useAuth } from './AuthContext';
import {
  getStaffForDate, getEventsForDate, mergeStaffOverrides, mergeStaffShifts,
  notCoveredBy, sortByShift, formatTime, subtractRange, sweepDutiesAfterResize,
} from '../utils/scheduleUtils';
import { requestsApi, schedulesApi } from '../utils/api';
import { useLiveRefetch } from '../hooks/useLiveRefetch';

// type: 'time_off' (Drop Shift) | 'pickup' (a shift board post)
// { id, type, status: 'open'|'pending'|'approved'|'denied'|'withdrawn',
//   staffId, staffName,
//   targetStaffId, targetName, date /* YYYY-MM-DD */, dayLabel, note, createdAt }

const RequestsContext = createContext(null);

const TYPE_LABEL = { time_off: 'drop shift', pickup: 'shift pickup' };

/** Same hours, ignoring order and the shift ids (which are regenerated freely). */
function sameHours(a, b) {
  const norm = list => (list ?? [])
    .map(s => ({ start: Number(s.start), end: Number(s.end) }))
    .sort((x, y) => x.start - y.start || x.end - y.end);
  const [A, B] = [norm(a), norm(b)];
  return A.length === B.length && A.every((s, i) => s.start === B[i].start && s.end === B[i].end);
}

const describeHours = list =>
  (list ?? []).length
    ? list.map(s => `${formatTime(s.start)}–${formatTime(s.end)}`).join(', ')
    : 'no shift';

const describeShift = shift =>
  shift ? `${formatTime(shift.start)}–${formatTime(shift.end)}` : 'their shift';

/**
 * Throws if the requester's day has changed since they asked to drop it. A drop
 * request carries a snapshot of their shifts that day; if the manager has since
 * rescheduled them, approving would clear hours nobody asked about. Requests
 * written before the snapshot existed are let through.
 */
function assertDropStillMatches(req, currentStaff) {
  const now = currentStaff.find(p => p.id === req.staffId)?.shifts ?? [];
  if (req.requesterShifts && !sameHours(req.requesterShifts, now)) {
    throw new Error(
      `${req.staffName}'s ${req.dayLabel} shift has changed since this was requested `
      + `(now ${describeHours(now)}, was ${describeHours(req.requesterShifts)}). `
      + `Deny it and ask them to send a new one.`,
    );
  }
}

/**
 * Throws if a shift board pickup can no longer happen as posted: the poster no
 * longer has those hours, or the person picking up is now working during them.
 * Either can change in the days between the claim and the manager's decision.
 */
function assertPickupStillPossible(req, currentStaff) {
  const shiftsOf = id => currentStaff.find(p => p.id === id)?.shifts ?? [];
  const range = req.requesterShift;
  const posterHas = shiftsOf(req.staffId).some(sh => sh.start <= range.start && sh.end >= range.end);
  if (!posterHas) {
    throw new Error(
      `${req.staffName} is no longer scheduled ${describeShift(range)} on ${req.dayLabel} `
      + `(they now have ${describeHours(shiftsOf(req.staffId))}). Deny it and ask them to take the post down.`,
    );
  }
  const busy = shiftsOf(req.targetStaffId).some(sh => sh.start < range.end && sh.end > range.start);
  if (busy) {
    throw new Error(
      `${req.targetName} is now scheduled during ${describeShift(range)} on ${req.dayLabel} `
      + `(they have ${describeHours(shiftsOf(req.targetStaffId))}), so they can't pick it up. `
      + `Deny it and it goes back on the board.`,
    );
  }
}

export function RequestsProvider({ children }) {
  const { staff, events, getDaySchedule, saveDaySchedule, unassignStaffFromEvent } = useScheduleContext();
  const { addNotification } = useNotifications();
  const { user } = useAuth();
  const [requests, setRequests] = useState([]);

  // Load requests for the current user (the server filters: a manager gets all,
  // an employee only the ones they're involved in). Refreshed in the background
  // on focus and a slow poll, so a manager sees new drop/cover requests without
  // reloading the page.
  const load = useCallback(async () => {
    try {
      setRequests(await requestsApi.getAll());
    } catch { /* offline or backend down — keep whatever we already have */ }
  }, []);

  useLiveRefetch(load, Boolean(user));

  // A request that names a coworker goes to that coworker first — they have to
  // accept before the manager ever sees it. A drop-shift request has nobody to
  // ask, so it goes straight to the manager as before.
  //
  // The notification is raised by the server (see backend utils/notify.js): it's
  // addressed to somebody else and carries the requestId that puts Accept and
  // Approve buttons on their card, so the submitter doesn't get to write it.
  const submitRequest = useCallback(async (req) => {
    const created = await requestsApi.create(req);
    setRequests(prev => [created, ...prev]);
    return created.id;
  }, []);

  // The day as it actually stands, resolved from the saved schedule.
  //
  // This deliberately fetches rather than reading the in-memory cache. That cache
  // is only filled by the editors, so a manager approving from the notifications
  // page for a day they never opened would find it empty — and the template
  // fallback would then be treated as the current schedule. The approval would be
  // applied on top of template data and saved, silently overwriting the real day.
  const resolveDay = useCallback(async (dateStr) => {
    const date = new Date(dateStr + 'T00:00:00');
    const existing = await schedulesApi.getDay(dateStr).catch(() => null);
    const current = existing?.staff
      ? sortByShift(mergeStaffOverrides(staff, existing.staff))
      // Genuinely never saved — the template is the right answer here.
      : getStaffForDate(date, getDaySchedule, staff);
    return { existing, current };
  }, [staff, getDaySchedule]);

  // Returns a promise that resolves once the change is persisted to the
  // backend, so callers can await it and detect a persistence failure. The
  // in-memory cache is still updated synchronously for an immediate UI.
  //
  // `mutate` may throw to abort: nothing is written before it runs, so a rejected
  // mutation leaves the day exactly as it was.
  const applyScheduleChange = useCallback(async (dateStr, mutate) => {
    const date = new Date(dateStr + 'T00:00:00');
    const { existing, current } = await resolveDay(dateStr);

    // Re-sorted after the mutation, matching what the editors write: earliest
    // shift first, anyone left unscheduled at the bottom. Approving a drop or a
    // cover empties somebody's shifts, and without this they'd keep their old
    // position in the saved snapshot instead of joining the unscheduled group.
    // Merged as well as sorted: approving a cover appends the requester's shifts
    // to whoever picked it up, which routinely butts them against a shift that
    // person already had — 9–1 plus a handed-over 1–5 is one 9–5 stretch, not two.
    const next = sortByShift(mergeStaffShifts(mutate(current)));

    // Update the in-memory cache under both key formats readers check.
    saveDaySchedule(dateStr, next);
    saveDaySchedule(date.toDateString(), next);

    // Preserve the day's existing events snapshot and finalized flag; a day with
    // no saved doc yet defaults to finalized.
    //
    // suppressNotify: approving a request already notifies the people involved,
    // so the server's schedule-change diff must not fire a second notification
    // for the same change.
    return schedulesApi.saveDay(dateStr, {
      staff: next,
      events: existing?.events ?? [],
      finalized: existing?.finalized ?? true,
      suppressNotify: true,
      // Stamped on the day as an approved request rather than a hand edit.
      source: 'request',
      // Guards against the day being edited between resolveDay and here. A 409
      // surfaces to the manager as "could not apply", which is right — approving
      // must not silently discard whatever the other writer just did.
      expectedVersion: existing?.version ?? 0,
    });
  }, [resolveDay, saveDaySchedule]);

  // Approving a request rewrites somebody's shifts for the day, but their event
  // assignments live on the Event documents and don't move with them. Without
  // this, dropping or handing off a shift left the person still assigned to that
  // day's events — showing on their schedule with no shift to work it. This is
  // the same cleanup the editor does when a manager deletes a shift by hand.
  const releaseOrphanedEvents = useCallback((dateStr, staffId, remainingShifts) => {
    if (staffId == null) return;
    const date = new Date(dateStr + 'T00:00:00');
    const assigned = getEventsForDate(date, events)
      .filter(evt => (evt.assignedStaff ?? []).includes(staffId));
    notCoveredBy(remainingShifts, assigned)
      .forEach(evt => unassignStaffFromEvent(evt.id, staffId));
  }, [events, unassignStaffFromEvent]);

  // Ids currently being approved/denied — guards against a double-click or two
  // managers acting at once from both running the (non-idempotent) approval.
  const processingRef = useRef(new Set());

  // Pick up a shift from the board. The server does the claim atomically and
  // tells the manager; the post leaves the board for everyone on their next fetch.
  const claimShift = useCallback(async (id) => {
    if (processingRef.current.has(id)) return;
    processingRef.current.add(id);
    try {
      const updated = await requestsApi.claim(id);
      setRequests(prev => prev.map(r => r.id === id ? updated : r));
    } finally {
      processingRef.current.delete(id);
    }
  }, []);

  // Taking back your own request, from either waiting state. Nothing has touched
  // the schedule yet — that only happens on manager approval — so this is always
  // safe up until a decision is made. The server authorizes it by matching on
  // staffId, and raises the notification to whoever was waiting on it.
  const withdrawRequest = useCallback(async (id) => {
    const req = requests.find(r => r.id === id);
    // A board post can only come down while it's still open; the server enforces
    // the same rule.
    const canWithdraw = req?.type === 'pickup'
      ? req.status === 'open'
      : req?.status === 'pending';
    if (!req || !canWithdraw) return;
    if (processingRef.current.has(id)) return;
    processingRef.current.add(id);

    try {
      await requestsApi.update(id, { status: 'withdrawn' });
      setRequests(prev => prev.map(r => r.id === id ? { ...r, status: 'withdrawn' } : r));
    } finally {
      processingRef.current.delete(id);
    }
  }, [requests]);

  // `hours` is only for a volunteer from the Slack shift board: the hours the
  // manager settled on their card, which the Time someone typed in Slack may
  // not have spelled out. Everything else about the approval is a pickup's.
  const approveRequest = useCallback(async (id, { hours } = {}) => {
    const found = requests.find(r => r.id === id);
    if (!found || found.status !== 'pending') return;
    const req = found.slack && hours ? { ...found, requesterShift: hours } : found;
    if (req.slack) {
      const unlinked = [req.staffId == null && req.staffName, req.targetStaffId == null && req.targetName].filter(Boolean);
      if (unlinked.length) {
        throw new Error(`${unlinked.join(' and ')} ${unlinked.length > 1 ? "aren't" : "isn't"} linked to Slack on Manage Staff yet. Link them there, then approve.`);
      }
      if (!req.requesterShift) throw new Error('Set the hours before approving.');
    }
    if (processingRef.current.has(id)) return;
    processingRef.current.add(id);

    try {
      // 1. Check the shifts still look like what was agreed to, before anything
      //    is recorded. A request can sit for days; if the schedule moved
      //    underneath it, approving would exchange hours nobody consented to —
      //    or, when the requester's shift was already removed, silently do
      //    nothing while telling everyone it went through. Deliberately ahead of
      //    the status write so a refusal leaves the request untouched and still
      //    decidable.
      const { current } = await resolveDay(req.date);
      if (req.type === 'pickup') assertPickupStillPossible(req, current);
      else assertDropStillMatches(req, current);

      // 2. Record the decision. This is authoritative and idempotent, so if a
      //    later step fails the request can't be approved a second time —
      //    important because the pickup mutation below is not idempotent (it
      //    adds the hours to whoever picked them up).
      await requestsApi.update(id, req.slack
        ? { status: 'approved', hours: req.requesterShift }
        : { status: 'approved' });
      setRequests(prev => prev.map(r => r.id === id
        ? { ...r, status: 'approved', requesterShift: req.requesterShift }
        : r));

      // 3. Apply + persist the schedule change (awaited so a failure surfaces).
      if (req.type === 'time_off') {
        await applyScheduleChange(req.date, list =>
          list.map(s => s.id === req.staffId ? { ...s, shifts: [], deskShifts: [], vrShifts: [], oneOnOnes: [] } : s)
        );
        // No shifts left, so nothing that day can still be covered.
        releaseOrphanedEvents(req.date, req.staffId, []);
      } else if (req.type === 'pickup') {
        // The posted hours move from the poster to whoever picked them up. The
        // poster keeps the rest of the shift — a split if the hours were in the
        // middle — and loses any desk/VR/1-1 time that sat on what they gave.
        // The person picking up gets the hours as a plain shift: taking a shift
        // isn't agreeing to the poster's desk or VR post.
        const range = req.requesterShift;
        let posterKeeps = [];
        await applyScheduleChange(req.date, list => list.map(s => {
          if (s.id === req.staffId) {
            posterKeeps = subtractRange(s.shifts ?? [], range);
            return sweepDutiesAfterResize(
              { ...s, shifts: posterKeeps, scheduled: posterKeeps.length > 0 },
              range,
            );
          }
          if (s.id === req.targetStaffId) {
            return {
              ...s, scheduled: true,
              shifts: [...(s.shifts ?? []), { id: `s${Date.now()}-p`, start: range.start, end: range.end }],
            };
          }
          return s;
        }));
        // Their events in the hours they gave away have nobody on them now.
        releaseOrphanedEvents(req.date, req.staffId, posterKeeps);
      }

      // 3. Notify affected staff — best-effort; a failed notification must not
      //    fail the approval that already went through.
      //
      //    Someone from the Slack shift board hears by Slack DM instead, sent by
      //    the server, which may also have closed others on the same posting —
      //    so fetch those rather than wait for the next poll.
      if (req.slack) {
        load();
        return;
      }
      if (req.type === 'pickup') {
        addNotification({
          type: 'approval',
          title: 'Pickup Approved',
          message: `${req.targetName} is now working your ${describeShift(req.requesterShift)} on ${req.dayLabel}`,
          from: 'Manager',
          recipients: [req.staffId],
        }).catch(() => {});
        addNotification({
          type: 'shift_change',
          title: 'Pickup Approved',
          message: `You're now working ${req.staffName}'s ${describeShift(req.requesterShift)} on ${req.dayLabel}`,
          from: 'Manager',
          recipients: [req.targetStaffId],
        }).catch(() => {});
        return;
      }
      addNotification({
        type: 'approval',
        title: 'Request Approved',
        message: `Your ${TYPE_LABEL[req.type]} request for ${req.dayLabel} has been approved`,
        from: 'Manager',
        recipients: [req.staffId],
      }).catch(() => {});
    } finally {
      // Always clear the in-flight guard; a thrown error propagates to the
      // caller (NotificationsPage) so it can surface the failure to the manager
      // instead of the approval silently looking like it succeeded.
      processingRef.current.delete(id);
    }
  }, [requests, resolveDay, applyScheduleChange, releaseOrphanedEvents, addNotification, load]);

  const denyRequest = useCallback(async (id) => {
    const req = requests.find(r => r.id === id);
    if (!req || req.status !== 'pending') return;
    if (processingRef.current.has(id)) return;
    processingRef.current.add(id);

    try {
      const updated = await requestsApi.update(id, { status: 'denied' });

      // Someone from the Slack shift board: the server takes them off the
      // posting and DMs them. The posting itself stays up in Slack.
      if (req.slack) {
        setRequests(prev => prev.map(r => r.id === id ? updated : r));
        return;
      }

      // A denied pickup goes back on the board (the server reopens it), so the
      // post isn't over — tell both people it's up for grabs again.
      if (req.type === 'pickup') {
        setRequests(prev => prev.map(r => r.id === id ? updated : r));
        addNotification({
          type: 'approval',
          title: 'Pickup Not Approved',
          message: `The manager didn't approve your pickup of ${req.staffName}'s ${describeShift(req.requesterShift)} on ${req.dayLabel}. It's back on the board.`,
          from: 'Manager',
          recipients: [req.targetStaffId],
        }).catch(() => {});
        addNotification({
          type: 'shift_change',
          title: 'Back on the Board',
          message: `${req.targetName}'s pickup of your ${describeShift(req.requesterShift)} on ${req.dayLabel} wasn't approved, so it's back on the board`,
          from: 'Manager',
          recipients: [req.staffId],
        }).catch(() => {});
        return;
      }

      setRequests(prev => prev.map(r => r.id === id ? { ...r, status: 'denied' } : r));
      addNotification({
        type: 'approval',
        title: 'Request Denied',
        message: `Your ${TYPE_LABEL[req.type]} request for ${req.dayLabel} was denied`,
        from: 'Manager',
        recipients: [req.staffId],
      }).catch(() => {});
    } finally {
      processingRef.current.delete(id);
    }
  }, [requests, addNotification]);

  return (
    <RequestsContext.Provider
      value={{ requests, submitRequest, claimShift, withdrawRequest, approveRequest, denyRequest }}
    >
      {children}
    </RequestsContext.Provider>
  );
}

export function useRequests() {
  return useContext(RequestsContext);
}
