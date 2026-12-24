import { useState } from 'react';
import { formatTime } from '../utils/scheduleUtils';
import { StaffFace, AvatarFace } from './StaffFace';

// Everyone who volunteered on one Slack shift board posting, on the manager's
// notification for it. Each person gets their own row: the hours to approve
// (filled in from the posting's Time column, and editable, since people type
// those however they like), then Approve and Deny. See backend
// slack/shiftBoard.js for how they get here.

// The schedule grid's hours, in 15-minute steps (HOURS_START to HOURS_END).
const STEPS = Array.from({ length: (20 - 7) * 4 + 1 }, (_, i) => 7 + i / 4);
const onGrid = t => Number.isFinite(t) && Number.isInteger(t * 4) && t >= 7 && t <= 20;

const DONE = {
  approved:  { text: '✓ Approved', color: '#6ab888' },
  denied:    { text: '✕ Denied', color: '#f07070' },
  withdrawn: { text: 'Took their name off', color: 'var(--color-text-dim)' },
  covered:   { text: 'Someone else got it', color: 'var(--color-text-dim)' },
};

const selectStyle = {
  background: 'var(--color-surface)',
  color: 'var(--color-text)',
  border: '1px solid var(--color-border)',
};

function HourSelect({ value, onChange, placeholder, disabled }) {
  return (
    <select
      value={value ?? ''}
      onChange={e => onChange(e.target.value === '' ? null : Number(e.target.value))}
      disabled={disabled}
      className="text-xs px-1.5 py-1 rounded cursor-pointer"
      style={selectStyle}
    >
      <option value="">{placeholder}</option>
      {STEPS.map(t => <option key={t} value={t}>{formatTime(t)}</option>)}
    </select>
  );
}

function VolunteerRow({ request, onApprove, onDeny }) {
  const posted = request.requesterShift;
  const [start, setStart] = useState(posted && onGrid(posted.start) ? posted.start : null);
  const [end, setEnd] = useState(posted && onGrid(posted.end) ? posted.end : null);
  const [busy, setBusy] = useState(false);

  const pending = request.status === 'pending';
  const done = DONE[request.status];
  const hoursOk = start != null && end != null && start < end;
  const unlinked = [
    request.staffId == null && request.staffName,
    request.targetStaffId == null && request.targetName,
  ].filter(Boolean);
  const unsure = pending && !request.slack?.hoursSure;

  async function act(fn) {
    setBusy(true);
    try { await fn(); } finally { setBusy(false); }
  }

  return (
    <div
      className="flex flex-col gap-1.5 px-3 py-2 rounded-lg border"
      style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <div
          className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0"
          style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)' }}
        >
          {request.targetStaffId != null
            ? <StaffFace id={request.targetStaffId} name={request.targetName} />
            : <AvatarFace url={null} name={request.targetName} />}
        </div>
        <span className="text-sm font-medium" style={{ color: 'var(--color-text)' }}>
          {request.targetName}
        </span>

        {pending ? (
          <div className="flex items-center gap-1.5 flex-wrap ml-auto">
            <HourSelect value={start} onChange={setStart} placeholder="Start" disabled={busy} />
            <span className="text-xs" style={{ color: 'var(--color-text-dim)' }}>–</span>
            <HourSelect value={end} onChange={setEnd} placeholder="End" disabled={busy} />
            <button
              onClick={() => act(() => onApprove(request.id, { start, end }))}
              disabled={busy || !hoursOk || unlinked.length > 0}
              className="text-xs px-3 py-1.5 rounded cursor-pointer hover:opacity-80 transition-opacity font-medium disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: 'rgba(74,124,94,0.2)', color: '#6ab888', border: '1px solid rgba(74,124,94,0.4)' }}
            >
              ✓ Approve
            </button>
            <button
              onClick={() => act(() => onDeny(request.id))}
              disabled={busy}
              className="text-xs px-3 py-1.5 rounded cursor-pointer hover:opacity-80 transition-opacity font-medium disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: 'rgba(200,64,64,0.15)', color: '#f07070', border: '1px solid rgba(200,64,64,0.4)' }}
            >
              ✕ Deny
            </button>
          </div>
        ) : (
          <span className="text-xs font-medium ml-auto" style={{ color: done?.color ?? 'var(--color-text-dim)' }}>
            {done?.text ?? request.status}
            {request.status === 'approved' && posted && ` · ${formatTime(posted.start)}–${formatTime(posted.end)}`}
          </span>
        )}
      </div>

      {pending && unlinked.length > 0 && (
        <p className="text-xs" style={{ color: '#d8a848' }}>
          {unlinked.join(' and ')} {unlinked.length > 1 ? "aren't" : "isn't"} linked to Slack on Manage Staff yet, so this can't be approved
        </p>
      )}
      {unsure && (
        <p className="text-xs" style={{ color: '#d8a848' }}>
          {request.slack?.hoursNote || 'Check the hours'}
        </p>
      )}
    </div>
  );
}

export function ShiftBoardVolunteers({ requests, onApprove, onDeny }) {
  if (!requests.length) {
    return (
      <p className="text-xs mb-2" style={{ color: 'var(--color-text-dim)' }}>
        Nobody from this posting is waiting on a decision
      </p>
    );
  }
  const ordered = [...requests].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return (
    <div className="flex flex-col gap-2 mb-2">
      {ordered.map(r => (
        // Keyed on the posted hours too, so the pickers reset if the poster
        // edits the Time in Slack while this is still open.
        <VolunteerRow key={`${r.id}:${r.requesterShift?.start}-${r.requesterShift?.end}`} request={r} onApprove={onApprove} onDeny={onDeny} />
      ))}
    </div>
  );
}
