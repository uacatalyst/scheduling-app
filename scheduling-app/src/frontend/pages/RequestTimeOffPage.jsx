import { useState, useMemo, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useRequests } from '../context/RequestsContext';
import { useScheduleContext } from '../context/ScheduleContext';
import { ShiftCalendar } from '../components/ShiftCalendar';
import { useFillToWindowBottom } from '../hooks/useFillToWindowBottom';
import { schedulesApi } from '../utils/api';
import {
  buildSavedScheduleMap, formatTime, hasShiftOn, personForDate, shiftsLabel, toDateStr,
} from '../utils/scheduleUtils';

// How far ahead to look for droppable shifts. One request covers the whole
// window; paging the calendar past it shows no selectable days.
const LOOKAHEAD_DAYS = 180;

function formatDisplay(iso) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric',
  });
}

const hoursOf = shifts => (shifts ?? [])
  .map(s => `${formatTime(s.start)}–${formatTime(s.end)}`)
  .join(', ');

// Drop requests still waiting on a manager, each with a Withdraw button. This
// is the only place an employee sees them: there's no receipt notification,
// and the decision comes as a Slack DM.
function WaitingRequests({ requests, onWithdraw }) {
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  async function withdraw(id) {
    setBusyId(id);
    setError('');
    try {
      await onWithdraw(id);
    } catch (err) {
      setError(err?.message || 'Could not withdraw that request. It may have just been decided');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="mt-6 p-5 rounded-md border glass-surface" style={{ borderColor: 'var(--color-border)' }}>
      <h3 className="text-sm font-semibold mb-3 text-center lg:text-left" style={{ color: 'var(--color-text)' }}>
        Waiting on a manager
      </h3>
      <div className="flex flex-col gap-2">
        {requests.map(r => (
          <div
            key={r.id}
            className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg border"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}
          >
            <div className="min-w-0">
              <p className="text-sm" style={{ color: 'var(--color-text)' }}>{formatDisplay(r.date)}</p>
              {hoursOf(r.requesterShifts) && (
                <p className="text-xs" style={{ color: 'var(--color-text-dim)' }}>{hoursOf(r.requesterShifts)}</p>
              )}
            </div>
            <button
              onClick={() => withdraw(r.id)}
              disabled={busyId === r.id}
              className="text-xs px-3 py-1.5 rounded cursor-pointer hover:opacity-80 transition-opacity font-medium shrink-0 disabled:opacity-50"
              style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}
            >
              {busyId === r.id ? 'Withdrawing…' : '↩ Withdraw'}
            </button>
          </div>
        ))}
      </div>
      {error && <p className="text-xs mt-2" style={{ color: 'var(--color-red)' }}>{error}</p>}
    </div>
  );
}

export default function RequestTimeOffPage() {
  const { user } = useAuth();
  const { submitRequest, requests, withdrawRequest } = useRequests();
  const { staff } = useScheduleContext();
  const navigate = useNavigate();
  const [shiftDate, setShiftDate] = useState('');
  const [savedByDate, setSavedByDate] = useState({});
  const [loadingShifts, setLoadingShifts] = useState(true);
  const [submitted, setSubmitted] = useState(false);
  const [dateError, setDateError] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [saving, setSaving] = useState(false);

  const staffId = user?.staffId ?? null;

  const waiting = useMemo(() => (requests ?? [])
    .filter(r => r.type === 'time_off' && r.status === 'pending' && r.staffId === staffId)
    .sort((a, b) => a.date.localeCompare(b.date)),
  [requests, staffId]);

  // Drop requests must be ≥ 2 weeks out.
  const cutoff = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    d.setHours(0, 0, 0, 0);
    return d;
  }, []);
  const rangeEnd = useMemo(() => {
    const d = new Date(cutoff);
    d.setDate(d.getDate() + LOOKAHEAD_DAYS);
    return d;
  }, [cutoff]);

  // Real saved schedules for the window, so the calendar reflects what the
  // manager actually scheduled rather than only the recurring template.
  useEffect(() => {
    let cancelled = false;
    schedulesApi.getRange(toDateStr(cutoff), toDateStr(rangeEnd))
      .then(list => { if (!cancelled) setSavedByDate(buildSavedScheduleMap(list)); })
      .catch(() => { /* unreachable — fall back to template-only resolution */ })
      .finally(() => { if (!cancelled) setLoadingShifts(false); });
    return () => { cancelled = true; };
  }, [cutoff, rangeEnd]);

  // Precompute the set of dates the employee actually works, so the calendar's
  // per-cell check is a lookup instead of re-resolving the whole roster 35×.
  const myShiftDates = useMemo(() => {
    const set = new Set();
    if (staffId == null) return set;
    // Build each day fresh rather than mutating one Date in place — mutating a
    // captured value defeats the compiler's memoization analysis.
    for (let i = 0; i <= LOOKAHEAD_DAYS; i++) {
      const d = new Date(cutoff.getFullYear(), cutoff.getMonth(), cutoff.getDate() + i);
      if (hasShiftOn(d, savedByDate, staff, staffId)) set.add(toDateStr(d));
    }
    return set;
  }, [cutoff, savedByDate, staff, staffId]);

  const isSelectable = (date) => myShiftDates.has(toDateStr(date));

  // Open on the month of the first droppable shift so pickable days are visible.
  const firstShiftMonth = useMemo(() => {
    const first = [...myShiftDates].sort()[0];
    return first ? new Date(first + 'T00:00:00') : cutoff;
  }, [myShiftDates, cutoff]);

  const selectedShiftLabel = shiftDate
    ? shiftsLabel(personForDate(new Date(shiftDate + 'T00:00:00'), savedByDate, staff, staffId))
    : null;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!shiftDate) {
      setDateError('Pick one of your scheduled shifts to drop');
      return;
    }
    const selected = new Date(shiftDate + 'T00:00:00');
    if (selected < cutoff) {
      setDateError('Drop requests must be at least 2 weeks from today');
      return;
    }
    setDateError('');
    setSubmitError('');
    setSaving(true);
    try {
      await submitRequest({
        type: 'time_off',
        staffId: user.staffId,
        staffName: user.name,
        targetStaffId: null,
        targetName: null,
        date: shiftDate,
        dayLabel: formatDisplay(shiftDate),
        // The shift being dropped, as it stands now. If the manager reschedules
        // it before approving, the approval refuses rather than clearing hours
        // that are no longer the ones asked about.
        requesterShifts: personForDate(selected, savedByDate, staff, user.staffId)?.shifts ?? [],
      });
    } catch (err) {
      setSubmitError(err.message || 'Failed to submit request. Please try again.');
      setSaving(false);
      return;
    }
    setSaving(false);
    setSubmitted(true);
  }

  // Centre the header and form top-to-bottom in the space down to the bottom of
  // the window, so the two panes sit in the middle of the screen.
  const pageRef = useRef(null);
  useFillToWindowBottom(pageRef);

  if (submitted) {
    return (
      <div className="flex items-center justify-center" style={{ minHeight: '60vh' }}>
        <div className="text-center">
          <div
            className="w-14 h-14 rounded-full flex items-center justify-center text-xl font-bold mb-4 mx-auto"
            style={{ border: '2px solid var(--color-accent)', color: 'var(--color-accent-bright)' }}
          >
            ✓
          </div>
          <p className="text-xl font-semibold" style={{ color: 'var(--color-text)' }}>
            Drop Request Submitted
          </p>
          <p className="text-sm mt-1" style={{ color: 'var(--color-text-dim)' }}>
            {formatDisplay(shiftDate)}
          </p>
          <p className="text-xs mt-2" style={{ color: 'var(--color-text-dim)' }}>
            Your manager will be notified to find coverage. You'll get a Slack DM once they decide
          </p>
          <button
            onClick={() => navigate('/my-schedule')}
            className="mt-6 px-6 py-2 rounded-lg text-sm font-medium cursor-pointer"
            style={{ background: 'var(--color-button)', color: 'var(--color-button-text)' }}
          >
            Back to My Schedule
          </button>
        </div>
      </div>
    );
  }

  return (
    <div ref={pageRef} className="max-w-2xl mx-auto flex flex-col justify-center">
      {/* Title and description centred on a phone, left-aligned on desktop. */}
      <div className="mb-6 p-4 sm:p-5 rounded-md border glass-surface text-center lg:text-left"
        style={{ borderColor: 'var(--color-border)' }}>
        <h2 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>Drop Shift</h2>
        <p className="text-sm mt-1" style={{ color: 'var(--color-text-dim)' }}>
          Select a shift to drop. Requests must be at least 2 weeks out.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="p-6 rounded-md border flex flex-col gap-5 glass-surface"
        style={{ borderColor: 'var(--color-border)' }}
      >
        {/* Shift date */}
        <div>
          {/* Wait for real schedules before mounting the calendar — it picks its
              opening month once, and an all-grey grid mid-load reads as "you
              have no shifts". */}
          {loadingShifts ? (
            <div
              className="px-3 py-6 rounded-lg border text-sm text-center"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text-dim)' }}
            >
              Loading your upcoming shifts…
            </div>
          ) : myShiftDates.size === 0 ? (
            <div
              className="px-4 py-4 rounded-lg border text-sm text-center lg:text-left"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text-dim)' }}
            >
              No shifts 2 weeks out!
            </div>
          ) : (
            <ShiftCalendar
              value={shiftDate}
              onChange={ds => { setShiftDate(ds); setDateError(''); }}
              isSelectable={isSelectable}
              startMonth={firstShiftMonth}
            />
          )}
          {dateError && (
            <p className="text-xs mt-1.5" style={{ color: 'var(--color-red)' }}>{dateError}</p>
          )}
          {shiftDate && !dateError && (
            <p className="text-xs mt-1.5 text-center lg:text-left" style={{ color: 'var(--color-text-dim)' }}>
              Dropping: {formatDisplay(shiftDate)}
              {selectedShiftLabel && (
                <span style={{ color: 'var(--color-accent-bright)' }}>
                  {' · '}{selectedShiftLabel}
                </span>
              )}
            </p>
          )}
        </div>

        {submitError && (
          <p className="text-sm" style={{ color: 'var(--color-red)' }}>{submitError}</p>
        )}

        <div className="flex gap-3 pt-1">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="flex-1 py-2 rounded-lg text-sm font-medium border cursor-pointer"
            style={{ background: 'transparent', borderColor: 'var(--color-border)', color: 'var(--color-text-dim)' }}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex-1 py-2 rounded-lg text-sm font-semibold cursor-pointer hover:opacity-80 transition-opacity"
            style={{ background: 'var(--color-button)', color: 'var(--color-button-text)', opacity: saving ? 0.6 : 1 }}
          >
            {saving ? 'Submitting…' : 'Submit Request'}
          </button>
        </div>
      </form>

      {waiting.length > 0 && <WaitingRequests requests={waiting} onWithdraw={withdrawRequest} />}
    </div>
  );
}
