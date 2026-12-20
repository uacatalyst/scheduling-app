import { useState, useRef, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { useNotifications } from '../context/NotificationsContext';
import { formatTime } from '../utils/scheduleUtils';
import { availabilityApi } from '../utils/api';
import { RippleButton } from '../components/RippleButton';

// Saturday excluded
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sun'];
// Grid column index → day-of-week (0=Sun … 6=Sat)
const DI_TO_DOW = [1, 2, 3, 4, 5, 0];

// 30-min slots 7:00 → 20:00 (26 slots)
const SLOTS = [];
for (let h = 7; h < 20; h++) {
  SLOTS.push(h);
  SLOTS.push(h + 0.5);
}

// Each row's height, chosen so the grid fills the rest of the window instead of
// stopping at 26 fixed 18px rows. GRID_CHROME_PX is everything above and around
// the rows: the page padding, the controls bar (now on its own glass card, whose
// padding and border add 42px) and the grid's day-header row.
// 18px stays as the floor, so a short window scrolls rather than squashing
// rows too thin to click.
const GRID_CHROME_PX = 207;
const ROW_HEIGHT = `max(18px, calc((100vh - ${GRID_CHROME_PX}px) / ${SLOTS.length}))`;

function buildMessage(name, grid, note) {
  const dayRanges = [];
  grid.forEach((daySlots, di) => {
    const blocks = [];
    let start = null;
    daySlots.forEach((v, si) => {
      if (v === 'available' && start === null) start = SLOTS[si];
      if (v !== 'available' && start !== null) {
        blocks.push(`${formatTime(start)}–${formatTime(SLOTS[si])}`);
        start = null;
      }
    });
    if (start !== null) blocks.push(`${formatTime(start)}–${formatTime(20)}`);
    if (blocks.length) dayRanges.push(`${DAYS[di]}: ${blocks.join(', ')}`);
  });

  let msg = `${name} submitted their weekly availability template.`;
  msg += dayRanges.length ? ' ' + dayRanges.join(' | ') : ' No availability marked.';
  if (note) msg += ` Note: "${note}"`;
  return msg;
}

function emptyGrid() {
  return Array.from({ length: DAYS.length }, () => new Array(SLOTS.length).fill(null));
}

/** Convert the paint grid into { [dow]: [{start,end}] } for the backend */
function gridToDays(grid) {
  const days = {};
  grid.forEach((daySlots, di) => {
    const blocks = [];
    let start = null;
    daySlots.forEach((v, si) => {
      if (v === 'available' && start === null) start = SLOTS[si];
      if (v !== 'available' && start !== null) {
        blocks.push({ start, end: SLOTS[si] });
        start = null;
      }
    });
    if (start !== null) blocks.push({ start, end: 20 });
    days[DI_TO_DOW[di]] = blocks;
  });
  return days;
}

/** Convert { [dow]: [{start,end}] } from the backend back into a paint grid */
function daysToGrid(days) {
  return DI_TO_DOW.map(dow =>
    SLOTS.map(t => {
      const blocks = days?.[dow] ?? [];
      return blocks.some(b => t >= b.start && t < b.end) ? 'available' : 'unavailable';
    })
  );
}

function cellBg(value, isHovering, mode) {
  if (value === 'available')   return 'rgba(74,124,94,0.55)';
  if (value === 'unavailable') return 'rgba(200,64,64,0.45)';
  if (isHovering) return mode === 'available' ? 'rgba(74,124,94,0.28)' : 'rgba(200,64,64,0.25)';
  return 'var(--color-bg)';
}

function cellBorderColor(value) {
  if (value === 'available')   return 'rgba(74,124,94,0.45)';
  if (value === 'unavailable') return 'rgba(200,64,64,0.4)';
  return 'var(--color-border)';
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function AvailabilityPage() {
  const { user } = useAuth();
  const { addNotification } = useNotifications();

  const [grid, setGrid]           = useState(emptyGrid);
  const [mode, setMode]           = useState('available');
  const [hoverCell, setHoverCell] = useState(null);
  const [submitted, setSubmitted] = useState(false);
  const [fillError, setFillError] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [saving, setSaving]       = useState(false);

  const isPaintingRef = useRef(false);
  const paintValRef   = useRef(null);

  useEffect(() => {
    function stop() { isPaintingRef.current = false; }
    window.addEventListener('mouseup', stop);
    return () => window.removeEventListener('mouseup', stop);
  }, []);

  // Prefill the grid with the staff member's last submitted availability, if any.
  useEffect(() => {
    if (!user?.staffId) return;
    availabilityApi.getOne(user.staffId)
      .then(data => setGrid(daysToGrid(data.days)))
      .catch(() => { /* no prior submission — leave grid empty */ });
  }, [user?.staffId]);

  function paint(d, s, value) {
    setFillError(false);
    setGrid(prev => {
      const next = prev.map(row => [...row]);
      next[d][s] = value;
      return next;
    });
  }

  function handleCellDown(d, s) {
    const newVal = grid[d][s] === mode ? null : mode;
    isPaintingRef.current = true;
    paintValRef.current   = newVal;
    paint(d, s, newVal);
  }

  function handleCellEnter(d, s) {
    setHoverCell({ d, s });
    if (isPaintingRef.current) paint(d, s, paintValRef.current);
  }

  function clearDay(d) {
    setGrid(prev => {
      const next = prev.map(row => [...row]);
      next[d] = new Array(SLOTS.length).fill(null);
      return next;
    });
  }

  async function handleSubmit() {
    const hasUnfilled = grid.some(row => row.some(cell => cell === null));
    if (hasUnfilled) { setFillError(true); return; }
    setFillError(false);
    setSubmitError('');
    setSaving(true);
    try {
      await availabilityApi.submit(user.staffId, { days: gridToDays(grid) });
    } catch (err) {
      setSubmitError(err.message || 'Failed to submit availability. Please try again.');
      setSaving(false);
      return;
    }
    setSaving(false);
    addNotification({
      type: 'availability',
      title: 'Availability Template Submitted',
      message: buildMessage(user?.name ?? 'Staff', grid, ''),
      from: user?.name ?? 'Staff',
      recipients: 'manager',
    }).catch(() => {});
    setSubmitted(true);
  }

  // ── Manager guard ─────────────────────────────────────────────────────────────

  if (user?.role === 'manager') {
    return (
      <div className="p-5 rounded-md border glass-surface" style={{ borderColor: 'var(--color-border)' }}>
        <h2 className="text-xl font-bold mb-1" style={{ color: 'var(--color-text)' }}>Availability</h2>
        <p className="text-sm" style={{ color: 'var(--color-text-dim)' }}>
          Availability submissions are for staff members. View submitted availability in Notifications.
        </p>
      </div>
    );
  }

  // ── Success state ─────────────────────────────────────────────────────────────

  if (submitted) {
    return (
      <div className="p-8 rounded-md border text-center glass-surface" style={{ borderColor: 'var(--color-border)' }}>
        <div
          className="w-12 h-12 rounded-full flex items-center justify-center text-lg font-bold mb-5 mx-auto"
          style={{ border: '2px solid var(--color-accent)', color: 'var(--color-accent-bright)' }}
        >✓</div>
        <h3 className="text-lg font-semibold mb-2" style={{ color: 'var(--color-text)' }}>Availability Sent</h3>
        <p className="text-sm" style={{ color: 'var(--color-text-dim)' }}>
          Your weekly availability template has been sent to the manager
        </p>
        <button
          onClick={() => setSubmitted(false)}
          className="mt-6 text-xs underline underline-offset-2 cursor-pointer hover:opacity-80"
          style={{ color: 'var(--color-text-dim)', background: 'none', border: 'none' }}
        >Update availability</button>
      </div>
    );
  }

  // ── Main view ─────────────────────────────────────────────────────────────────

  return (
    <div>
      {/* Controls bar. On a phone the title (centred, with its description)
          takes its own line and the four controls sit together on the line below
          it; from lg up it's all one row as before. Sits on the same glass card
          as the other pages' headers. */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3 mb-4 p-4 sm:p-5 rounded-md border glass-surface"
        style={{ borderColor: 'var(--color-border)' }}>
        <div className="text-center lg:text-left lg:mr-1">
          <h2 className="text-base font-bold leading-tight" style={{ color: 'var(--color-text)' }}>My Availability</h2>
          <p className="text-xs" style={{ color: 'var(--color-text-dim)' }}>Click and drag to paint your weekly template</p>
        </div>

        <div className="hidden lg:block" style={{ width: 1, height: 28, background: 'var(--color-border)', flexShrink: 0 }} />

        <div className="flex items-center gap-1.5 lg:gap-3 flex-1 min-w-0">
        {/* Paint mode */}
        {[
          { val: 'available',   label: 'Available',   activeBg: 'rgba(74,124,94,0.18)',  color: 'var(--color-green)', activeBorder: 'rgba(74,124,94,0.6)',  swatch: 'rgba(74,124,94,0.75)',  swatchBorder: 'rgba(74,124,94,1)'  },
          { val: 'unavailable', label: 'Unavailable', activeBg: 'rgba(200,64,64,0.15)',  color: 'var(--color-red)',   activeBorder: 'rgba(200,64,64,0.55)', swatch: 'rgba(200,64,64,0.65)', swatchBorder: 'rgba(200,64,64,1)'  },
        ].map(({ val, label, activeBg, color, activeBorder, swatch, swatchBorder }) => (
          <button
            key={val}
            onClick={() => setMode(val)}
            className="flex items-center gap-1.5 px-2.5 lg:px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-all whitespace-nowrap"
            style={{
              background: mode === val ? activeBg      : 'var(--color-surface)',
              color:      mode === val ? color         : 'var(--color-text-dim)',
              border:     `1px solid ${mode === val ? activeBorder : 'var(--color-border)'}`,
            }}
          >
            <span className="w-2.5 h-2.5 rounded-sm inline-block shrink-0"
              style={{ background: swatch, border: `1px solid ${swatchBorder}` }} />
            {label}
          </button>
        ))}

        <RippleButton
          onClick={handleSubmit}
          disabled={saving}
          className="px-3 lg:px-5 py-1.5 rounded-lg text-xs lg:text-sm font-semibold whitespace-nowrap"
          style={{ opacity: saving ? 0.6 : 1 }}
        >{saving ? 'Sending…' : 'Send'}</RippleButton>

        <div className="flex-1" />

        <RippleButton
          onClick={() => setGrid(emptyGrid())}
          tone="red"
          className="text-xs font-semibold px-2.5 lg:px-3 py-1.5 rounded-lg whitespace-nowrap"
        >Clear all</RippleButton>
        </div>
      </div>

      {/* Submit error */}
      {submitError && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg mb-3 text-sm"
          style={{ background: 'rgba(200,64,64,0.12)', border: '1px solid rgba(200,64,64,0.35)', color: 'var(--color-red)' }}>
          <span>{submitError}</span>
          <button onClick={() => setSubmitError('')} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 16, lineHeight: 1, opacity: 0.7 }}>✕</button>
        </div>
      )}

      {/* Validation error */}
      {fillError && (
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg mb-3 text-sm"
          style={{ background: 'rgba(200,64,64,0.12)', border: '1px solid rgba(200,64,64,0.35)', color: 'var(--color-red)' }}>
          <span>Please mark every time slot as available or unavailable before sending</span>
          <button onClick={() => setFillError(false)} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 16, lineHeight: 1, opacity: 0.7 }}>✕</button>
        </div>
      )}

      {/* Grid */}
      <div
        className="rounded-md border glass-surface"
        style={{
          borderColor: 'var(--color-border)',
          userSelect:  'none',
          WebkitUserSelect: 'none',
          overflowX: 'auto',
        }}
        onMouseLeave={() => setHoverCell(null)}
      >
        <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', width: '100%' }}>
          <colgroup>
            <col style={{ width: 52 }} />
            {DAYS.map(d => <col key={d} />)}
          </colgroup>

          <thead>
            <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
              <th style={{ padding: '8px 8px 6px' }} />
              {DAYS.map((day, di) => (
                <th key={day} style={{ padding: '8px 4px 6px', textAlign: 'center' }}>
                  <div className="text-xs font-bold" style={{ color: 'var(--color-text)' }}>{day}</div>
                  <button
                    onClick={() => clearDay(di)}
                    title={`Clear ${day}`}
                    className="text-[10px] cursor-pointer hover:opacity-70 mt-1"
                    style={{ color: 'var(--color-text-dim)', background: 'none', border: 'none', lineHeight: 1, display: 'block', margin: '4px auto 0' }}
                  >✕</button>
                </th>
              ))}
            </tr>
          </thead>

          <tbody>
            {SLOTS.map((t, si) => {
              const isHour = Number.isInteger(t);
              return (
                <tr key={t} style={{ borderTop: isHour ? '1px solid var(--color-border)' : '1px solid transparent' }}>
                  <td style={{ padding: '0 8px', height: ROW_HEIGHT, verticalAlign: 'top', paddingTop: 2 }}>
                    {isHour && (
                      <span style={{ fontSize: 10, color: 'var(--color-text-dim)', whiteSpace: 'nowrap', lineHeight: 1 }}>
                        {formatTime(t)}
                      </span>
                    )}
                  </td>
                  {DAYS.map((_, di) => {
                    const value = grid[di][si];
                    const isHov = hoverCell?.d === di && hoverCell?.s === si;
                    return (
                      <td
                        key={di}
                        onMouseDown={e => { e.preventDefault(); handleCellDown(di, si); }}
                        onMouseEnter={() => handleCellEnter(di, si)}
                        style={{
                          height: ROW_HEIGHT,
                          cursor: 'crosshair',
                          background:   cellBg(value, isHov, mode),
                          borderLeft:   `1px solid ${cellBorderColor(value)}`,
                          borderBottom: `1px solid ${cellBorderColor(value)}`,
                          transition:   'background 0.04s',
                        }}
                      />
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

    </div>
  );
}
