import { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { HOURS_START, HOURS_END } from '../../data/mockData';
// Availability comes from ScheduleContext (backed by the database), not from a
// hardcoded file — see the note on `availability` in hooks/useSchedule.js.
import { buildTemplateAlerts, formatTime, orphanedByShiftRemoval, sweepDutiesAfterResize, withRangeStart, WEEK_DAY_NAMES, deskBoundsFor, vrBoundsFor, snapStep, STEP, MIN_BAR_LEN, timeSteps } from '../utils/scheduleUtils';
import { useTemplates } from '../context/TemplatesContext';
import { useScheduleContext } from '../context/ScheduleContext';
import { useDragAutoScroll } from '../hooks/useDragAutoScroll';
import { DeleteIcon } from '../components/DeleteIcon';
import { ContextMenu } from '../components/ContextMenu';
import { useSettings } from '../context/SettingsContext';
import { RippleButton } from '../components/RippleButton';
import { StaffFace } from '../components/StaffFace';

const TOTAL_HOURS = HOURS_END - HOURS_START;

// The days this editor offers a tab for. Deliberately not the full week: the
// studio is closed Saturday so there is nothing to schedule, but a template
// still *stores* all seven (WEEK_DAY_NAMES) and the days without a tab are
// carried through a save untouched rather than dropped.
const TEMPLATE_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Sunday'];
const DAY_DOW = { Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Sunday: 0 };
const DAY_SHORT = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri', Sunday: 'Sun' };

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function normalizeStaff(s) {
  const shifts = s.shifts ?? (s.scheduled && s.shiftStart != null
    ? [{ id: `s${s.id}-0`, start: s.shiftStart, end: s.shiftEnd }]
    : []);
  const deskShifts = s.deskShifts ?? (s.scheduled && s.deskStart != null
    ? [{ id: `d${s.id}-0`, start: s.deskStart, end: s.deskEnd }]
    : []);
  const vrShifts = s.vrShifts ?? (s.scheduled && s.vrStart != null
    ? [{ id: `v${s.id}-0`, start: s.vrStart, end: s.vrEnd }]
    : []);
  return {
    ...s,
    shifts,
    deskShifts,
    vrShifts,
    scheduled: shifts.length > 0,
    shiftStart: s.shiftStart ?? shifts[0]?.start,
    shiftEnd:   s.shiftEnd   ?? shifts[0]?.end,
    deskStart:  s.deskStart  ?? deskShifts[0]?.start ?? null,
    deskEnd:    s.deskEnd    ?? deskShifts[0]?.end   ?? null,
    vrStart:    s.vrStart    ?? vrShifts[0]?.start   ?? null,
    vrEnd:      s.vrEnd      ?? vrShifts[0]?.end     ?? null,
  };
}

function firstFreeSlot(bars, duration, from = HOURS_START, to = HOURS_END, avoid = []) {
  let start = from;
  while (start + duration <= to) {
    if (!bars.some(b => start < b.end && start + duration > b.start) &&
        !avoid.some(b => start < b.end && start + duration > b.start)) return start;
    start = snapStep(start + STEP);
  }
  return null;
}

// ── Alerts bar ─────────────────────────────────────────────────────────────────

// Desk hours differ by weekday, so the day being edited has to come through for
// the desk-gap check to know which window applies.
const DAY_NAME_TO_DOW = {
  Sunday: 0, Monday: 1, Tuesday: 2, Wednesday: 3, Thursday: 4, Friday: 5, Saturday: 6,
};

function AlertsBar({ staff, day }) {
  const { vrEnabled } = useSettings();
  const alerts   = buildTemplateAlerts(staff, DAY_NAME_TO_DOW[day] ?? null, { disabledDuties: vrEnabled ? [] : ['vr'] });
  // A lookup, not a chain: a type missing here renders a dot with no color at
  // all rather than falling back to yellow.
  const dotColor = { red: 'var(--color-red)', yellow: 'var(--color-bar-desk-dot)', vr: 'var(--color-bar-vr-dot)', blue: 'var(--color-accent-bright)' };
  return (
    <div className="p-3 rounded-md mb-5 border glass-surface"
      style={{ borderColor: 'var(--color-border)', minHeight: 72 }}>
      <h3 className="text-sm font-semibold mb-1.5" style={{ color: 'var(--color-yellow)' }}>Alerts</h3>
      {alerts.map((a, i) => (
        <div key={i} className="flex items-center gap-2 py-0.5 text-sm" style={{ color: 'var(--color-text-dim)' }}>
          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: dotColor[a.type] }} />
          {a.text}
        </div>
      ))}
    </div>
  );
}

// ── Drag chip (toolbar source) ─────────────────────────────────────────────────

function DragChip({ label, isActive, color, borderColor, bg, icon, onDragStart, onDragEnd }) {
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      title={label}
      className="flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-medium select-none transition-all"
      style={{
        borderStyle: 'dashed',
        borderColor: isActive ? color : borderColor,
        color: isActive ? color : 'var(--color-text-dim)',
        background: isActive ? bg : 'transparent',
        cursor: 'grab',
        maxWidth: 160,
      }}
    >
      <span style={{ pointerEvents: 'none' }}>{icon}</span>
      <span className="truncate" style={{ pointerEvents: 'none' }}>{label}</span>
    </div>
  );
}

// ── Edit modal ─────────────────────────────────────────────────────────────────

const TIME_STEPS = timeSteps(HOURS_START, HOURS_END);

function TimeSelect({ value, onChange, min, max }) {
  const opts = TIME_STEPS.filter(t => t >= (min ?? HOURS_START) && t <= (max ?? HOURS_END));
  return (
    <select
      value={value}
      onChange={e => onChange(parseFloat(e.target.value))}
      style={{
        width: '100%', padding: '6px 8px', borderRadius: 6, fontSize: 13,
        background: 'var(--color-muted)', border: '1px solid var(--color-border)',
        color: 'var(--color-text)',
      }}
    >
      {opts.map(t => <option key={t} value={t}>{formatTime(t)}</option>)}
    </select>
  );
}

function EditModal({ target, orderedStaff, onSave, onClose }) {
  const [form, setForm] = useState(() => {
    if (target.type === 'shift') {
      const shift = orderedStaff[target.staffIndex].shifts[target.shiftIndex];
      return { shiftStart: shift.start, shiftEnd: shift.end };
    }
    const desk = orderedStaff[target.staffIndex].deskShifts[target.deskIndex];
    return { deskStart: desk.start, deskEnd: desk.end };
  });

  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const title = target.type === 'shift' ? 'Edit Shift' : 'Edit Desk Shift';
  const staffName = orderedStaff[target.staffIndex]?.name;

  const fieldLabel = { display: 'block', fontSize: 12, color: 'var(--color-text-dim)', marginBottom: 4 };

  return (
    <div
      className="fixed inset-0 z-[9998] flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.6)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm mx-4 rounded-xl border p-5"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-bold" style={{ color: 'var(--color-text)' }}>{title}</h3>
            {staffName && <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-dim)' }}>{staffName}</p>}
          </div>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 18, lineHeight: 1, padding: '0 4px' }}>✕</button>
        </div>

        <div className="flex flex-col gap-3">
          {target.type === 'shift' && (
            <>
              <div>
                <label style={fieldLabel}>Shift Start</label>
                <TimeSelect value={form.shiftStart} onChange={v => setForm(f => { const r = withRangeStart({ start: f.shiftStart, end: f.shiftEnd }, v); return { ...f, shiftStart: r.start, shiftEnd: r.end }; })} max={HOURS_END - MIN_BAR_LEN} />
              </div>
              <div>
                <label style={fieldLabel}>Shift End</label>
                <TimeSelect value={form.shiftEnd} onChange={v => setForm(f => ({ ...f, shiftEnd: Math.max(v, f.shiftStart + MIN_BAR_LEN) }))} min={form.shiftStart + MIN_BAR_LEN} />
              </div>
            </>
          )}
          {target.type === 'desk' && (
            <>
              <div>
                <label style={fieldLabel}>Desk Start</label>
                <TimeSelect value={form.deskStart} onChange={v => setForm(f => ({ ...f, deskStart: Math.min(v, f.deskEnd - MIN_BAR_LEN) }))} max={form.deskEnd - MIN_BAR_LEN} />
              </div>
              <div>
                <label style={fieldLabel}>Desk End</label>
                <TimeSelect value={form.deskEnd} onChange={v => setForm(f => ({ ...f, deskEnd: Math.max(v, f.deskStart + MIN_BAR_LEN) }))} min={form.deskStart + MIN_BAR_LEN} />
              </div>
            </>
          )}
          {target.type === 'vr' && (
            <>
              <div>
                <label style={fieldLabel}>VR Start</label>
                <TimeSelect value={form.vrStart} onChange={v => setForm(f => ({ ...f, vrStart: Math.min(v, f.vrEnd - MIN_BAR_LEN) }))} max={form.vrEnd - MIN_BAR_LEN} />
              </div>
              <div>
                <label style={fieldLabel}>VR End</label>
                <TimeSelect value={form.vrEnd} onChange={v => setForm(f => ({ ...f, vrEnd: Math.max(v, f.vrStart + MIN_BAR_LEN) }))} min={form.vrStart + MIN_BAR_LEN} />
              </div>
            </>
          )}
        </div>

        <div className="flex gap-2 mt-5 justify-end">
          <button
            onClick={onClose}
            style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, cursor: 'pointer', background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}
          >
            Cancel
          </button>
          <button
            onClick={() => onSave(form)}
            style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', background: 'var(--color-button)', color: 'var(--color-button-text)', border: 'none' }}
          >
            Save Changes
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Template grid ──────────────────────────────────────────────────────────────

function TemplateGrid({
  staff, currentDow, poolDragId, onPoolDrop,
  onBarMouseDown, onDeskBarMouseDown, onVrBarMouseDown, activeBar,
  activeDragType, hoverRow, onTimelineDragOver, onTimelineDrop,
  draggingBarInfo, onShiftBarDragStart, onDeskBarDragStart, onVrBarDragStart, onBarDragEnd,
  onBarDragOver, onBarDrop, onBarContextMenu,
  getPersonAvailability, previewInfo, onRemoveFromDay,
}) {
  const { vrEnabled } = useSettings();

  // Stretch the grid card down to the bottom of the page so it fills the space
  // instead of stopping at its last row. Measured rather than a fixed calc(),
  // because what sits above it varies: the alerts box grows with the number of
  // alerts and the staff pool wraps with the roster. Written straight to the DOM
  // node (no state), so measuring can never trigger a re-render loop. Only a
  // minimum — a grid with more rows than fit just grows and the page scrolls.
  const gridRef = useRef(null);
  useLayoutEffect(() => {
    const el = gridRef.current;
    const main = el?.closest('main');
    if (!el || !main) return;
    const fit = () => {
      const top = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const padBottom = parseFloat(getComputedStyle(main).paddingBottom) || 0;
      el.style.minHeight = `${Math.max(0, main.clientHeight - top - padBottom)}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  });
  const hours = Array.from({ length: TOTAL_HOURS }, (_, i) => HOURS_START + i);

  function posStyle(start, end) {
    const left  = ((start - HOURS_START) / TOTAL_HOURS) * 100;
    const width = ((end   - start)       / TOTAL_HOURS) * 100;
    return { left: `${left}%`, width: `${width}%` };
  }

  const currentDragType = activeDragType ?? draggingBarInfo?.type;

  const toolbarHighlight = activeDragType === 'shift'
    ? { background: 'rgba(74,124,94,0.15)',  borderColor: 'var(--color-green)' }
    : { background: 'var(--color-bar-desk-fill-soft)', borderColor: 'var(--color-bar-desk-bright)' };

  return (
    <>
    {/* The whole card takes a drop from the staff pool — header, name column,
        rows, and the empty space below them — not just the rows' timelines,
        which used to be the only target once anyone had been added. A drop on a
        timeline is handled there and stops propagating, so a person is never
        added twice by one drop. Outlined while a pool chip is being dragged. */}
    <div ref={gridRef} className="rounded-md border overflow-x-auto glass-surface"
      onDragOver={e => { if (poolDragId) e.preventDefault(); }}
      onDrop={e => { if (poolDragId) { e.preventDefault(); onPoolDrop(poolDragId); } }}
      style={{
        borderColor: 'var(--color-border)',
        outline: poolDragId ? '1px dashed var(--color-accent)' : 'none',
        outlineOffset: -1,
      }}>

      {/* Time header */}
      <div className="flex border-b" style={{ borderColor: 'var(--color-border)', minWidth: 972 }}>
        <div className="w-48 shrink-0 p-3 text-xs uppercase tracking-wide border-r"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-dim)' }}>Staff</div>
        <div className="flex-1 flex">
          {hours.map(h => (
            <div key={h} className="flex-1 p-2 text-xs text-center border-r last:border-r-0"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-dim)' }}>
              {formatTime(h)}
            </div>
          ))}
        </div>
      </div>

      {/* Staff rows */}
      {/* Empty day. The drop itself is handled by the card above. */}
      {staff.length === 0 ? (
        <div
          style={{
            minWidth: 972, display: 'flex', alignItems: 'center', justifyContent: 'center', height: 160,
            background: poolDragId ? 'rgba(33,111,138,0.1)' : 'transparent',
            transition: 'background 0.15s',
          }}
        >
          <span style={{ color: poolDragId ? 'var(--color-accent)' : 'var(--color-text-dim)', fontSize: 14, transition: 'color 0.15s' }}>
            {poolDragId ? '+ Drop to add to this day' : 'Nothing here yet! Drag staff members to start'}
          </span>
        </div>
      ) : (
        staff.map((person, i) => (
          <div
            key={person.id}
            className="flex border-b"
            style={{
              borderColor: 'var(--color-border)',
              minWidth: 972,
              opacity: person.shifts.length > 0 ? 1 : 0.5,
              transition: 'opacity 0.15s',
            }}
          >
            {/* Name column */}
            <div className="w-48 shrink-0 px-2 py-1.5 text-xs border-r flex items-center gap-1.5"
              style={{ borderColor: 'var(--color-border)' }}>
              <div className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0"
                style={{ background: 'var(--color-muted)', color: 'var(--color-text-dim)' }}>
                <StaffFace id={person.id} name={person.name} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-medium truncate">{person.name}</div>
                {person.shifts.length > 0 ? (
                  <div className="truncate mt-0.5" style={{ color: 'var(--color-text-dim)', fontSize: 10 }}>
                    {person.shifts.length === 1
                      ? `${formatTime(person.shifts[0].start)} – ${formatTime(person.shifts[0].end)}`
                      : `${person.shifts.length} shifts`}
                  </div>
                ) : (
                  <div className="mt-0.5" style={{ color: 'var(--color-muted)', fontSize: 10 }}>Unscheduled</div>
                )}
              </div>
              <button
                onClick={() => onRemoveFromDay(person.id)}
                title="Remove from this day"
                style={{
                  background: 'none', border: 'none', cursor: 'pointer',
                  color: 'var(--color-text-dim)', fontSize: 14, lineHeight: 1,
                  padding: '0 2px', flexShrink: 0,
                  transition: 'color 0.1s',
                }}
                onMouseEnter={e => e.currentTarget.style.color = '#f07070'}
                onMouseLeave={e => e.currentTarget.style.color = 'var(--color-text-dim)'}
              >
                ×
              </button>
            </div>

            {/* Timeline */}
            <div
              className="flex-1 relative"
              data-timeline="true"
              style={{ height: 46 }}
              onDragOver={e => {
                const hasToolbar = !!activeDragType;
                const hasBar     = !!draggingBarInfo;
                const hasPool    = !!poolDragId;
                if (!hasToolbar && !hasBar && !hasPool) return;
                e.preventDefault();
                e.stopPropagation();
                if (hasToolbar) onTimelineDragOver(e, i);
                if (hasBar)     onBarDragOver(e, i);
              }}
              onDrop={e => {
                const hasToolbar = !!activeDragType;
                const hasBar     = !!draggingBarInfo;
                const hasPool    = !!poolDragId;
                if (!hasToolbar && !hasBar && !hasPool) return;
                e.preventDefault();
                e.stopPropagation();
                if (hasPool)    { onPoolDrop(poolDragId); return; }
                if (hasToolbar) onTimelineDrop(i);
                if (hasBar)     onBarDrop(e, i);
              }}
            >
              {/* Availability background */}
              {getPersonAvailability?.(person.id, currentDow).map((block, bi) => (
                <div
                  key={`avail-${bi}`}
                  style={{
                    position: 'absolute',
                    top: 0, bottom: 0,
                    ...posStyle(block.start, block.end),
                    background: 'rgba(96, 165, 250, 0.10)',
                    border: '1px solid rgba(96, 165, 250, 0.22)',
                    borderRadius: 4,
                    zIndex: 0,
                    pointerEvents: 'none',
                  }}
                />
              ))}

              {/* Toolbar-chip drop highlight */}
              {activeDragType && hoverRow === i && (
                <div className="absolute inset-0 pointer-events-none rounded-r-lg"
                  style={{ ...toolbarHighlight, border: '1px dashed', zIndex: 20 }} />
              )}

              {/* Placement preview ghost */}
              {previewInfo?.staffIndex === i && previewInfo.start !== null && (
                <div
                  className="absolute pointer-events-none rounded"
                  style={{
                    top: '50%', transform: 'translateY(-50%)', height: 28,
                    left:  `${((previewInfo.start - HOURS_START) / TOTAL_HOURS) * 100}%`,
                    width: `${((previewInfo.end - previewInfo.start) / TOTAL_HOURS) * 100}%`,
                    background: previewInfo.valid
                      ? (currentDragType === 'shift' ? 'rgba(74,124,94,0.35)' : 'rgba(200,148,56,0.35)')
                      : 'rgba(200,64,64,0.25)',
                    border: `2px dashed ${previewInfo.valid
                      ? (currentDragType === 'shift' ? 'var(--color-green)' : 'var(--color-bar-desk-bright)')
                      : 'var(--color-red)'}`,
                    zIndex: 22,
                  }}
                />
              )}

              {/* Shift bars */}
              {person.shifts.map((shift, si) => {
                const isBarActive     = activeBar?.type === 'shift' && activeBar?.staffIndex === i && activeBar?.shiftIndex === si;
                const isShiftDragging = draggingBarInfo?.type === 'shift' && draggingBarInfo?.staffIndex === i && draggingBarInfo?.shiftIndex === si;
                return (
                  <div
                    key={shift.id}
                    draggable
                    className="absolute h-6 rounded overflow-hidden select-none"
                    style={{
                      ...posStyle(shift.start, shift.end),
                      top: '50%', transform: 'translateY(-50%)',
                      background: 'var(--color-green)',
                      opacity: isShiftDragging ? 0.3 : (isBarActive ? 0.85 : 0.6),
                      cursor: 'grab',
                      boxShadow: isBarActive ? '0 0 0 2px var(--color-green)' : 'none',
                      transition: isBarActive || isShiftDragging ? 'none' : 'box-shadow 0.1s',
                      zIndex: isBarActive ? 10 : 1,
                    }}
                    onDragStart={e => { e.stopPropagation(); onShiftBarDragStart(e, i, si); }}
                    onDragEnd={onBarDragEnd}
                    onContextMenu={e => { e.preventDefault(); onBarContextMenu(e, { type: 'shift', staffIndex: i, shiftIndex: si }); }}
                  >
                    <div
                      style={{ position: 'absolute', left: 0, top: 0, width: 7, height: '100%', cursor: 'ew-resize', background: 'rgba(255,255,255,0.18)', zIndex: 2 }}
                      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); onBarMouseDown(e, i, si, 'left'); }}
                    />
                    <div
                      style={{ position: 'absolute', right: 0, top: 0, width: 7, height: '100%', cursor: 'ew-resize', background: 'rgba(255,255,255,0.18)', zIndex: 2 }}
                      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); onBarMouseDown(e, i, si, 'right'); }}
                    />
                  </div>
                );
              })}

              {/* Desk bars */}
              {person.deskShifts.map((desk, di) => {
                const isDeskActive   = activeBar?.type === 'desk' && activeBar?.staffIndex === i && activeBar?.deskIndex === di;
                const isDeskDragging = draggingBarInfo?.type === 'desk' && draggingBarInfo?.staffIndex === i && draggingBarInfo?.deskIndex === di;
                return (
                  <div
                    key={desk.id}
                    draggable
                    className="absolute h-6 rounded overflow-hidden select-none"
                    style={{
                      ...posStyle(desk.start, desk.end),
                      top: '50%', transform: 'translateY(-50%)',
                      background: 'var(--color-bar-desk)',
                      opacity: isDeskDragging ? 0.3 : (isDeskActive ? 1 : 0.75),
                      cursor: 'grab',
                      boxShadow: isDeskActive ? '0 0 0 2px #e0b050' : 'none',
                      transition: isDeskActive || isDeskDragging ? 'none' : 'box-shadow 0.1s',
                      zIndex: isDeskActive ? 10 : 2,
                    }}
                    onDragStart={e => { e.stopPropagation(); onDeskBarDragStart(e, i, di); }}
                    onDragEnd={onBarDragEnd}
                    onContextMenu={e => { e.preventDefault(); onBarContextMenu(e, { type: 'desk', staffIndex: i, deskIndex: di }); }}
                  >
                    <div
                      style={{ position: 'absolute', left: 0, top: 0, width: 7, height: '100%', cursor: 'ew-resize', background: 'rgba(255,255,255,0.15)', zIndex: 2 }}
                      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); onDeskBarMouseDown(e, i, di, 'left'); }}
                    />
                    <span className="absolute inset-0 flex items-center justify-center pointer-events-none"
                      style={{ fontSize: 9, color: 'white', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', paddingLeft: 10, paddingRight: 10 }}>
                      Desk
                    </span>
                    <div
                      style={{ position: 'absolute', right: 0, top: 0, width: 7, height: '100%', cursor: 'ew-resize', background: 'rgba(255,255,255,0.15)', zIndex: 2 }}
                      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); onDeskBarMouseDown(e, i, di, 'right'); }}
                    />
                  </div>
                );
              })}

              {/* VR bars — same behaviour as desk, different post. Higher z-index
                  so that on the overlap the alerts flag, this stays clickable. */}
              {vrEnabled && person.vrShifts.map((vr, vi) => {
                const isVrActive   = activeBar?.type === 'vr' && activeBar?.staffIndex === i && activeBar?.vrIndex === vi;
                const isVrDragging = draggingBarInfo?.type === 'vr' && draggingBarInfo?.staffIndex === i && draggingBarInfo?.vrIndex === vi;
                return (
                  <div
                    key={vr.id}
                    draggable
                    className="absolute h-6 rounded overflow-hidden select-none"
                    style={{
                      ...posStyle(vr.start, vr.end),
                      top: '50%', transform: 'translateY(-50%)',
                      background: 'var(--color-bar-vr)',
                      opacity: isVrDragging ? 0.3 : (isVrActive ? 1 : 0.75),
                      cursor: 'grab',
                      boxShadow: isVrActive ? '0 0 0 2px #e05a62' : 'none',
                      transition: isVrActive || isVrDragging ? 'none' : 'box-shadow 0.1s',
                      zIndex: isVrActive ? 10 : 3,
                    }}
                    onDragStart={e => { e.stopPropagation(); onVrBarDragStart(e, i, vi); }}
                    onDragEnd={onBarDragEnd}
                    onContextMenu={e => { e.preventDefault(); onBarContextMenu(e, { type: 'vr', staffIndex: i, vrIndex: vi }); }}
                  >
                    <div
                      style={{ position: 'absolute', left: 0, top: 0, width: 7, height: '100%', cursor: 'ew-resize', background: 'rgba(255,255,255,0.15)', zIndex: 2 }}
                      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); onVrBarMouseDown(e, i, vi, 'left'); }}
                    />
                    <span className="absolute inset-0 flex items-center justify-center pointer-events-none"
                      style={{ fontSize: 9, color: 'white', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', paddingLeft: 10, paddingRight: 10 }}>
                      VR
                    </span>
                    <div
                      style={{ position: 'absolute', right: 0, top: 0, width: 7, height: '100%', cursor: 'ew-resize', background: 'rgba(255,255,255,0.15)', zIndex: 2 }}
                      onMouseDown={e => { e.stopPropagation(); e.preventDefault(); onVrBarMouseDown(e, i, vi, 'right'); }}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))
      )}

      {/* While a pool chip is dragged over a day that already has people, a
          strip under the rows says the drop will land — the empty-day message
          does this job when nobody's been added yet. */}
      {staff.length > 0 && poolDragId && (
        <div style={{
          minWidth: 972, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(33,111,138,0.1)', color: 'var(--color-accent)', fontSize: 13,
        }}>
          + Drop to add to this day
        </div>
      )}

    </div>

    </>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default function WeeklyTemplatesPage() {
  const { vrEnabled } = useSettings();
  const { templates, selectedId, setSelectedId, registerSelectGuard, updateTemplate, removeTemplate } = useTemplates();
  const { staff, getAvailability } = useScheduleContext();
  const [templateName,  setTemplateName]  = useState('');
  const [templateDesc,  setTemplateDesc]  = useState('');
  const [nameError,     setNameError]     = useState('');
  const [justSaved,     setJustSaved]     = useState(false);
  const [currentDay,    setCurrentDay]    = useState('Monday');
  const [orderedStaff,  setOrderedStaff]  = useState([]);
  const templateDaysRef    = useRef({});
  const savedFlashRef      = useRef(null);

  const [poolDragId,    setPoolDragId]    = useState(null);
  const [activeBar,     setActiveBar]     = useState(null);
  const [activeDragType, setActiveDragType] = useState(null);
  const [hoverRow,      setHoverRow]      = useState(null);
  const [draggingBarInfo, setDraggingBarInfo] = useState(null);

  // Same reach problem as the schedule editors, since a template can hold the
  // whole roster.
  useDragAutoScroll(Boolean(activeDragType || draggingBarInfo));
  const [contextMenu,   setContextMenu]   = useState(null);
  const [editModal,     setEditModal]     = useState(null);
  const [previewInfo,   setPreviewInfo]   = useState(null);
  const [trashOver,     setTrashOver]     = useState(false);

  const trashRef = useRef(null);
  const shiftDragActiveRef = useRef(false);

  const currentDow = DAY_DOW[currentDay] ?? 1;

  // ── Unsaved work ──────────────────────────────────────────────────────────────
  // Editing a template is entirely in-memory until Save is pressed, and nothing
  // used to notice. Clicking another template in the sidebar reloaded the editor
  // over the top of whatever had been dragged out, with no prompt and no undo.
  //
  // `loadedSigRef` is a snapshot of the template as it was loaded; comparing the
  // working state against it is what "unsaved" means here.
  const loadedIdRef  = useRef(null);
  const loadedSigRef = useRef('');

  const signatureOf = (name, desc, days) => JSON.stringify({ name, desc, days });

  // Set when a selection has been refused pending an answer: { id }.
  const [pendingSwitch, setPendingSwitch] = useState(null);

  // Deliberately a function called from callbacks rather than a value computed
  // during render: the days other than the one on screen live in a ref, and
  // reading a ref while rendering makes the result something React can't track.
  //
  // The day being edited sits in `orderedStaff` until a day switch writes it
  // back, so it has to be folded in to see the whole template.
  function isDirtyNow() {
    if (selectedId == null || loadedIdRef.current !== selectedId) return false;
    const working = signatureOf(templateName, templateDesc, {
      ...templateDaysRef.current,
      [currentDay]: orderedStaff,
    });
    return working !== loadedSigRef.current;
  }

  // Refuse a selection change while there are unsaved edits and ask instead.
  // Registered with the context so the sidebar's click is intercepted before the
  // selection moves — reacting after the fact would leave the panel highlighting
  // a template the editor hasn't opened.
  useEffect(() => registerSelectGuard(id => {
    if (id === loadedIdRef.current || !isDirtyNow()) return true;
    setPendingSwitch({ id });
    return false;
  }));

  // Closing the tab or refreshing. In-app navigation away from this page is not
  // intercepted — noted on the dialog below.
  useEffect(() => {
    const warn = e => { if (isDirtyNow()) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  });

  // Load whatever is selected, once the guard above has allowed it through.
  useEffect(() => {
    if (!selectedId || selectedId === loadedIdRef.current) return;
    const tpl = templates.find(t => t.id === selectedId);
    if (tpl) selectTemplate(tpl);
  }, [selectedId, templates]); // eslint-disable-line react-hooks/exhaustive-deps

  // setSelectedId rather than requestSelect: the guard has already been asked
  // and answered, and routing back through it would just ask again.
  function resolveSwitch(id) {
    setPendingSwitch(null);
    setSelectedId(id);
  }

  function discardAndSwitch() { resolveSwitch(pendingSwitch.id); }

  function cancelSwitch() { setPendingSwitch(null); }

  async function saveAndSwitch() {
    const { id } = pendingSwitch;
    const ok = await handleSave({ silent: true });
    // A refusal — a name clash, most likely. Stay put so the reason is visible
    // and nothing is lost.
    if (ok) resolveSwitch(id); else setPendingSwitch(null);
  }

  function sortByShift(arr) {
    return [...arr].sort((a, b) => {
      const aMin = a.shifts?.length ? Math.min(...a.shifts.map(s => s.start)) : Infinity;
      const bMin = b.shifts?.length ? Math.min(...b.shifts.map(s => s.start)) : Infinity;
      return aMin - bMin;
    });
  }

  // ── Pool ──────────────────────────────────────────────────────────────────────
  const poolStaff = useMemo(
    () => staff.filter(s => !orderedStaff.some(os => os.id === s.id)),
    [staff, orderedStaff]
  );

  function addToDay(personId) {
    const person = staff.find(s => s.id === personId);
    if (!person || orderedStaff.some(s => s.id === personId)) return;
    setOrderedStaff(prev => sortByShift([...prev, normalizeStaff(person)]));
  }

  function removeFromDay(personId) {
    setOrderedStaff(prev => sortByShift(prev.filter(s => s.id !== personId)));
  }

  // ── Day switching ─────────────────────────────────────────────────────────────
  function switchDay(newDay) {
    templateDaysRef.current[currentDay] = orderedStaff;
    setCurrentDay(newDay);
    setOrderedStaff((templateDaysRef.current[newDay] ?? []).map(normalizeStaff));
  }

  // ── Template selection ────────────────────────────────────────────────────────
  // Reconcile a saved template day's placed staff against the live roster — drops
  // anyone removed since, and uses current identity/metadata (name, maxHoursPerWeek)
  // rather than whatever was captured when the template was saved.
  function reconcileTemplateStaff(tplStaff, liveStaff) {
    const liveMap = new Map(liveStaff.map(s => [s.id, s]));
    return (tplStaff ?? [])
      .filter(s => liveMap.has(s.id))
      .map(s => normalizeStaff({ ...liveMap.get(s.id), shifts: s.shifts, deskShifts: s.deskShifts, vrShifts: s.vrShifts }));
  }

  function selectTemplate(tpl) {
    setSelectedId(tpl.id);
    setTemplateName(tpl.name);
    setTemplateDesc(tpl.description ?? '');
    setNameError('');
    if (tpl.type === 'day') {
      setCurrentDay('_day');
      templateDaysRef.current = { '_day': reconcileTemplateStaff(tpl.staff, staff) };
      setOrderedStaff(templateDaysRef.current['_day']);
    } else {
      const day = 'Monday';
      setCurrentDay(day);
      // Load every day the template holds, not just the six with tabs. Loading
      // only TEMPLATE_DAYS meant Saturday was never read, and since the save
      // writes back exactly what was loaded, opening a template and saving it
      // silently stripped Saturday out — quietly reverting templates to the
      // six-day shape and changing how they behave on apply.
      templateDaysRef.current = Object.fromEntries(
        WEEK_DAY_NAMES
          .filter(d => tpl.days?.[d])
          .map(d => [d, reconcileTemplateStaff(tpl.days[d].staff, staff)]),
      );
      // An older template may be missing one of the editable days; give it an
      // empty one so its tab has something to show.
      TEMPLATE_DAYS.forEach(d => {
        if (!templateDaysRef.current[d]) templateDaysRef.current[d] = [];
      });
      setOrderedStaff(templateDaysRef.current[day]);
    }
    // Baseline for the unsaved-changes check. Taken from the reconciled ref
    // rather than the raw template, so normalisation on load doesn't read as an
    // edit the manager never made.
    loadedIdRef.current  = tpl.id;
    loadedSigRef.current = signatureOf(tpl.name, tpl.description ?? '', templateDaysRef.current);
  }

  // ── Save ──────────────────────────────────────────────────────────────────────
  // Returns whether it saved, so "save and switch" can tell a refusal from a
  // success rather than switching away over the top of an unsaved template.
  async function handleSave({ silent = false } = {}) {
    const trimmed = templateName.trim();
    if (!trimmed) { setNameError('Template name is required'); return false; }
    const duplicate = templates.some(t => t.id !== selectedId && t.name.toLowerCase() === trimmed.toLowerCase());
    if (duplicate) { setNameError('A template with this name already exists'); return false; }
    setNameError('');
    templateDaysRef.current[currentDay] = orderedStaff;
    const existingTpl = templates.find(t => t.id === selectedId);
    const changes = existingTpl?.type === 'day'
      ? { name: trimmed, description: templateDesc.trim(), staff: templateDaysRef.current[currentDay] ?? orderedStaff }
      // Write back every day held in the ref, which is every day the template
      // arrived with — so Saturday survives a save even though nothing here
      // edits it.
      : {
        name: trimmed,
        description: templateDesc.trim(),
        days: Object.fromEntries(
          Object.keys(templateDaysRef.current).map(d => [d, { staff: templateDaysRef.current[d] ?? [] }]),
        ),
      };
    try {
      await updateTemplate(selectedId, changes);
    } catch (err) {
      setNameError(err.message || 'Failed to save template');
      return false;
    }
    // What was just written is the new baseline, so the editor stops reporting
    // unsaved changes.
    loadedSigRef.current = signatureOf(trimmed, templateDesc.trim(), templateDaysRef.current);
    if (!silent) {
      clearTimeout(savedFlashRef.current);
      setJustSaved(true);
      savedFlashRef.current = setTimeout(() => setJustSaved(false), 1200);
    }
    return true;
  }

  // ── Delete ────────────────────────────────────────────────────────────────────
  async function handleDelete() {
    try {
      await removeTemplate(selectedId);
    } catch (err) {
      setNameError(err.message || 'Failed to delete template');
      return;
    }
    loadedIdRef.current  = null;
    loadedSigRef.current = '';
    setSelectedId(null);
    setTemplateName('');
    setTemplateDesc('');
    setOrderedStaff([]);
  }

  // ── Toolbar drag ──────────────────────────────────────────────────────────────
  function endDrag() {
    setActiveDragType(null);
    setHoverRow(null);
    setPreviewInfo(null);
  }

  // ── Timeline drag-over (toolbar chips) ───────────────────────────────────────
  function handleTimelineDragOver(e, rowIndex) {
    setHoverRow(rowIndex);
    // Guard list has to name every draggable type — a type missing here reaches
    // no branch below, so the chip drags with no placement preview at all.
    if (activeDragType !== 'shift' && activeDragType !== 'desk' && activeDragType !== 'vr') return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rawHours = HOURS_START + ((e.clientX - rect.left) / rect.width) * TOTAL_HOURS;
    const person = orderedStaff[rowIndex];

    if (activeDragType === 'shift') {
      const duration = 2;
      const start = snapStep(clamp(rawHours - duration / 2, HOURS_START, HOURS_END - duration));
      const end = start + duration;
      const valid = !person.shifts.some(s => start < s.end && end > s.start);
      setPreviewInfo({ staffIndex: rowIndex, start, end, valid });
    } else if (activeDragType === 'desk') {
      const duration = 1;
      const host = person.shifts.find(sh => rawHours >= sh.start && rawHours <= sh.end);
      if (!host) {
        setPreviewInfo({ staffIndex: rowIndex, start: null, end: null, valid: false });
        return;
      }
      const start = snapStep(clamp(rawHours - duration / 2, host.start, host.end - duration));
      const end = start + duration;
      const valid = !person.deskShifts.some(d => start < d.end && end > d.start);
      setPreviewInfo({ staffIndex: rowIndex, start, end, valid });
    } else if (activeDragType === 'vr') {
      const duration = 1;
      const host = person.shifts.find(sh => rawHours >= sh.start && rawHours <= sh.end);
      if (!host) {
        setPreviewInfo({ staffIndex: rowIndex, start: null, end: null, valid: false });
        return;
      }
      const start = snapStep(clamp(rawHours - duration / 2, host.start, host.end - duration));
      const end = start + duration;
      // Desk counts as a conflict too — separate rooms.
      const valid = !person.vrShifts.some(v => start < v.end && end > v.start) &&
                    !person.deskShifts.some(d => start < d.end && end > d.start);
      setPreviewInfo({ staffIndex: rowIndex, start, end, valid });
    }
  }

  // ── Timeline drop (toolbar chips) ────────────────────────────────────────────
  function handleTimelineDrop(staffIndex) {
    if (activeDragType === 'shift') {
      const p = orderedStaff[staffIndex];
      let newStart, newEnd;
      if (previewInfo?.staffIndex === staffIndex && previewInfo.valid) {
        newStart = previewInfo.start;
        newEnd   = previewInfo.end;
      } else {
        newStart = firstFreeSlot(p.shifts, 2);
        if (newStart === null) { endDrag(); return; }
        newEnd = newStart + 2;
      }
      function doPlace() {
        setOrderedStaff(prev => {
          const next = [...prev];
          const pp = { ...next[staffIndex] };
          pp.scheduled = true;
          pp.shifts = [...pp.shifts, { id: `s${Date.now()}`, start: newStart, end: newEnd }];
          next[staffIndex] = pp;
          return sortByShift(next);
        });
      }
      doPlace();
    } else if (activeDragType === 'desk') {
      const p = orderedStaff[staffIndex];
      let newStart = null;
      if (previewInfo?.staffIndex === staffIndex && previewInfo.valid && previewInfo.start !== null) {
        newStart = previewInfo.start;
      } else {
        for (const shift of p.shifts) {
          const slot = firstFreeSlot(p.deskShifts, 1, shift.start, shift.end);
          if (slot !== null) { newStart = slot; break; }
        }
      }
      if (newStart !== null) {
        const newEnd = newStart + 1;
        setOrderedStaff(prev => {
          const next = [...prev];
          const pp = { ...next[staffIndex] };
          pp.deskShifts = [...pp.deskShifts, { id: `d${Date.now()}`, start: newStart, end: newEnd }];
          next[staffIndex] = pp;
          return next;
        });
      }
    } else if (activeDragType === 'vr') {
      const p = orderedStaff[staffIndex];
      let newStart = null;
      if (previewInfo?.staffIndex === staffIndex && previewInfo.valid && previewInfo.start !== null) {
        newStart = previewInfo.start;
      } else {
        // Existing desk turns are passed as things to avoid, so an auto-placed
        // VR turn never lands on top of one.
        for (const shift of p.shifts) {
          const slot = firstFreeSlot(p.vrShifts, 1, shift.start, shift.end, p.deskShifts ?? []);
          if (slot !== null) { newStart = slot; break; }
        }
      }
      if (newStart !== null) {
        const newEnd = newStart + 1;
        setOrderedStaff(prev => {
          const next = [...prev];
          const pp = { ...next[staffIndex] };
          pp.vrShifts = [...pp.vrShifts, { id: `v${Date.now()}`, start: newStart, end: newEnd }];
          next[staffIndex] = pp;
          return next;
        });
      }
    }
    endDrag();
  }

  // ── Shift bar resize (mouse) ──────────────────────────────────────────────────
  function handleBarMouseDown(e, staffIndex, shiftIndex, mode) {
    const timelineEl = e.currentTarget.closest('[data-timeline]');
    const { width: timelineWidth } = timelineEl.getBoundingClientRect();
    const startX       = e.clientX;
    const shift0       = orderedStaff[staffIndex].shifts[shiftIndex];
    const initialStart = shift0.start;
    const initialEnd   = shift0.end;
    const otherShifts  = orderedStaff[staffIndex].shifts.filter((_, j) => j !== shiftIndex);

    shiftDragActiveRef.current = true;
    setActiveBar({ type: 'shift', staffIndex, shiftIndex, mode });
    document.body.style.cursor     = 'ew-resize';
    document.body.style.userSelect = 'none';

    function onMove(me) {
      const delta = ((me.clientX - startX) / timelineWidth) * TOTAL_HOURS;
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[staffIndex], shifts: [...next[staffIndex].shifts] };
        const s = { ...p.shifts[shiftIndex] };
        if (mode === 'left')  s.start = snapStep(clamp(initialStart + delta, HOURS_START, initialEnd - MIN_BAR_LEN));
        else                   s.end   = snapStep(clamp(initialEnd   + delta, initialStart + MIN_BAR_LEN, HOURS_END));
        if (!otherShifts.some(os => s.start < os.end && s.end > os.start)) p.shifts[shiftIndex] = s;
        next[staffIndex] = p;
        return next;
      });
    }
    function onUp() {
      shiftDragActiveRef.current = false;
      setActiveBar(null);
      document.body.style.cursor = document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      // Desk/VR/1-1 time the shift no longer covers goes with it.
      setOrderedStaff(prev => {
        const next = [...prev];
        next[staffIndex] = sweepDutiesAfterResize(next[staffIndex], { start: initialStart, end: initialEnd });
        return sortByShift(next);
      });
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // ── Desk bar resize (mouse) ───────────────────────────────────────────────────
  function handleDeskBarMouseDown(e, staffIndex, deskIndex, mode) {
    const timelineEl = e.currentTarget.closest('[data-timeline]');
    const { width: timelineWidth } = timelineEl.getBoundingClientRect();
    const startX       = e.clientX;
    const desk0        = orderedStaff[staffIndex].deskShifts[deskIndex];
    const initialStart = desk0.start;
    const initialEnd   = desk0.end;
    const otherDesks   = orderedStaff[staffIndex].deskShifts.filter((_, j) => j !== deskIndex);
    // See deskBoundsFor: the old fallback widened to the studio day exactly when
    // the turn was already outside every shift.
    const { lo: shiftLo, hi: shiftHi } = deskBoundsFor(orderedStaff[staffIndex], desk0);

    setActiveBar({ type: 'desk', staffIndex, deskIndex, mode });
    document.body.style.cursor     = 'ew-resize';
    document.body.style.userSelect = 'none';

    function onMove(me) {
      const delta = ((me.clientX - startX) / timelineWidth) * TOTAL_HOURS;
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[staffIndex], deskShifts: [...next[staffIndex].deskShifts] };
        const d = { ...p.deskShifts[deskIndex] };
        if (mode === 'left')  d.start = snapStep(clamp(initialStart + delta, shiftLo, initialEnd - MIN_BAR_LEN));
        else                   d.end   = snapStep(clamp(initialEnd   + delta, initialStart + MIN_BAR_LEN, shiftHi));
        if (!otherDesks.some(od => d.start < od.end && d.end > od.start)) p.deskShifts[deskIndex] = d;
        next[staffIndex] = p;
        return next;
      });
    }
    function onUp() {
      setActiveBar(null);
      document.body.style.cursor = document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  // ── Bar HTML5 drag (move + trash) ─────────────────────────────────────────────
  function handleShiftBarDragStart(e, staffIndex, shiftIndex) {
    e.dataTransfer.effectAllowed = 'move';
    const person = orderedStaff[staffIndex];
    const shift  = person.shifts[shiftIndex];
    shiftDragActiveRef.current = true;
    setDraggingBarInfo({ type: 'shift', staffIndex, shiftIndex, shiftId: shift.id, personId: person.id, duration: shift.end - shift.start, originalStart: shift.start, originalEnd: shift.end });
  }

  function handleDeskBarDragStart(e, staffIndex, deskIndex) {
    e.dataTransfer.effectAllowed = 'move';
    const desk = orderedStaff[staffIndex].deskShifts[deskIndex];
    setDraggingBarInfo({ type: 'desk', staffIndex, deskIndex, deskId: desk.id, duration: desk.end - desk.start, originalStart: desk.start, originalEnd: desk.end });
  }

  // ── VR bar resize (mouse) ─────────────────────────────────────────────────────
  function handleVrBarMouseDown(e, staffIndex, vrIndex, mode) {
    const timelineEl = e.currentTarget.closest('[data-timeline]');
    const { width: timelineWidth } = timelineEl.getBoundingClientRect();
    const startX       = e.clientX;
    const vr0          = orderedStaff[staffIndex].vrShifts[vrIndex];
    const initialStart = vr0.start;
    const initialEnd   = vr0.end;
    const otherVrs     = orderedStaff[staffIndex].vrShifts.filter((_, j) => j !== vrIndex);
    const deskTurns    = orderedStaff[staffIndex].deskShifts ?? [];
    const { lo: shiftLo, hi: shiftHi } = vrBoundsFor(orderedStaff[staffIndex], vr0);

    setActiveBar({ type: 'vr', staffIndex, vrIndex, mode });
    document.body.style.cursor     = 'ew-resize';
    document.body.style.userSelect = 'none';

    function onMove(me) {
      const delta = ((me.clientX - startX) / timelineWidth) * TOTAL_HOURS;
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[staffIndex], vrShifts: [...next[staffIndex].vrShifts] };
        const v = { ...p.vrShifts[vrIndex] };
        if (mode === 'left')  v.start = snapStep(clamp(initialStart + delta, shiftLo, initialEnd - MIN_BAR_LEN));
        else                  v.end   = snapStep(clamp(initialEnd   + delta, initialStart + MIN_BAR_LEN, shiftHi));
        if (!otherVrs.some(ov => v.start < ov.end && v.end > ov.start) &&
            !deskTurns.some(d => v.start < d.end && v.end > d.start)) p.vrShifts[vrIndex] = v;
        next[staffIndex] = p;
        return next;
      });
    }
    function onUp() {
      setActiveBar(null);
      document.body.style.cursor = document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function handleVrBarDragStart(e, staffIndex, vrIndex) {
    e.dataTransfer.effectAllowed = 'move';
    const vr = orderedStaff[staffIndex].vrShifts[vrIndex];
    setDraggingBarInfo({ type: 'vr', staffIndex, vrIndex, vrId: vr.id, duration: vr.end - vr.start, originalStart: vr.start, originalEnd: vr.end });
  }

  function handleBarDragEnd() {
    shiftDragActiveRef.current = false;
    setPreviewInfo(null);
    setDraggingBarInfo(null);
    setOrderedStaff(prev => sortByShift(prev));
  }

  // ── Bar drag-over ─────────────────────────────────────────────────────────────
  function handleBarDragOver(e, rowIndex) {
    if (!draggingBarInfo) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const rawHours = HOURS_START + ((e.clientX - rect.left) / rect.width) * TOTAL_HOURS;
    const { type, staffIndex, shiftIndex, deskIndex, vrIndex, duration } = draggingBarInfo;
    const sameRow = staffIndex === rowIndex;

    if (type === 'shift') {
      const newStart = snapStep(clamp(rawHours - duration / 2, HOURS_START, HOURS_END - duration));
      const newEnd   = newStart + duration;
      if (sameRow) {
        setPreviewInfo(null);
        setOrderedStaff(prev => {
          const next = [...prev];
          const p = { ...next[staffIndex], shifts: [...next[staffIndex].shifts] };
          const otherShifts = p.shifts.filter((_, j) => j !== shiftIndex);
          if (!otherShifts.some(os => newStart < os.end && newEnd > os.start)) {
            p.shifts[shiftIndex] = { ...p.shifts[shiftIndex], start: newStart, end: newEnd };
          }
          next[staffIndex] = p;
          return next;
        });
      } else {
        const target = orderedStaff[rowIndex];
        const valid  = !target.shifts.some(s => newStart < s.end && newEnd > s.start);
        setPreviewInfo({ staffIndex: rowIndex, start: newStart, end: newEnd, valid });
      }

    } else if (type === 'desk') {
      if (sameRow) {
        setPreviewInfo(null);
        setOrderedStaff(prev => {
          const next = [...prev];
          const p = { ...next[staffIndex], deskShifts: [...next[staffIndex].deskShifts] };
          const host = p.shifts.find(sh => rawHours >= sh.start && rawHours <= sh.end);
          if (!host) return prev;
          const newStart   = snapStep(clamp(rawHours - duration / 2, host.start, host.end - duration));
          const newEnd     = newStart + duration;
          const otherDesks = p.deskShifts.filter((_, j) => j !== deskIndex);
          if (!otherDesks.some(od => newStart < od.end && newEnd > od.start)) {
            p.deskShifts[deskIndex] = { ...p.deskShifts[deskIndex], start: newStart, end: newEnd };
          }
          next[staffIndex] = p;
          return next;
        });
      } else {
        const target = orderedStaff[rowIndex];
        const host   = target.shifts.find(sh => rawHours >= sh.start && rawHours <= sh.end);
        if (!host) {
          setPreviewInfo({ staffIndex: rowIndex, start: null, end: null, valid: false });
          return;
        }
        const newStart   = snapStep(clamp(rawHours - duration / 2, host.start, host.end - duration));
        const newEnd     = newStart + duration;
        const valid      = !target.deskShifts.some(d => newStart < d.end && newEnd > d.start);
        setPreviewInfo({ staffIndex: rowIndex, start: newStart, end: newEnd, valid });
      }

    } else if (type === 'vr') {
      if (sameRow) {
        setPreviewInfo(null);
        setOrderedStaff(prev => {
          const next = [...prev];
          const p = { ...next[staffIndex], vrShifts: [...next[staffIndex].vrShifts] };
          const host = p.shifts.find(sh => rawHours >= sh.start && rawHours <= sh.end);
          if (!host) return prev;
          const newStart = snapStep(clamp(rawHours - duration / 2, host.start, host.end - duration));
          const newEnd   = newStart + duration;
          const otherVrs = p.vrShifts.filter((_, j) => j !== vrIndex);
          if (!otherVrs.some(ov => newStart < ov.end && newEnd > ov.start) &&
              !(p.deskShifts ?? []).some(d => newStart < d.end && newEnd > d.start)) {
            p.vrShifts[vrIndex] = { ...p.vrShifts[vrIndex], start: newStart, end: newEnd };
          }
          next[staffIndex] = p;
          return next;
        });
      } else {
        const target = orderedStaff[rowIndex];
        const host   = target.shifts.find(sh => rawHours >= sh.start && rawHours <= sh.end);
        if (!host) {
          setPreviewInfo({ staffIndex: rowIndex, start: null, end: null, valid: false });
          return;
        }
        const newStart = snapStep(clamp(rawHours - duration / 2, host.start, host.end - duration));
        const newEnd   = newStart + duration;
        const valid    = !target.vrShifts.some(v => newStart < v.end && newEnd > v.start) &&
                         !(target.deskShifts ?? []).some(d => newStart < d.end && newEnd > d.start);
        setPreviewInfo({ staffIndex: rowIndex, start: newStart, end: newEnd, valid });
      }
    }
  }

  // ── Bar drop ──────────────────────────────────────────────────────────────────
  function handleBarDrop(e, rowIndex) {
    if (!draggingBarInfo) return;
    const { type, staffIndex, shiftIndex, deskIndex, vrIndex } = draggingBarInfo;
    if (staffIndex === rowIndex) return;
    if (!previewInfo || previewInfo.staffIndex !== rowIndex || !previewInfo.valid || previewInfo.start === null) return;

    setPreviewInfo(null);
    setDraggingBarInfo(null);
    const { start, end } = previewInfo;

    if (type === 'shift') {
      const srcId = orderedStaff[staffIndex].id;
      const tgtId = orderedStaff[rowIndex].id;
      const capturedShiftIndex = shiftIndex;
      function doTransfer() {
        setOrderedStaff(prev => {
          const next = [...prev];
          const si = prev.findIndex(s => s.id === srcId);
          const ti = prev.findIndex(s => s.id === tgtId);
          if (si === -1 || ti === -1) return prev;
          const src = { ...next[si] };
          src.shifts    = src.shifts.filter((_, j) => j !== capturedShiftIndex);
          src.scheduled = src.shifts.length > 0;
          next[si] = src;
          const tgt = { ...next[ti] };
          tgt.shifts    = [...tgt.shifts, { id: `s${Date.now()}`, start, end }];
          tgt.scheduled = true;
          next[ti] = tgt;
          return sortByShift(next);
        });
      }
      doTransfer();

    } else if (type === 'desk') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const src = { ...next[staffIndex] };
        src.deskShifts = src.deskShifts.filter((_, j) => j !== deskIndex);
        next[staffIndex] = src;
        const tgt = { ...next[rowIndex] };
        tgt.deskShifts = [...tgt.deskShifts, { id: `d${Date.now()}`, start, end }];
        next[rowIndex] = tgt;
        return next;
      });

    } else if (type === 'vr') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const src = { ...next[staffIndex] };
        src.vrShifts = src.vrShifts.filter((_, j) => j !== vrIndex);
        next[staffIndex] = src;
        const tgt = { ...next[rowIndex] };
        tgt.vrShifts = [...tgt.vrShifts, { id: `v${Date.now()}`, start, end }];
        next[rowIndex] = tgt;
        return next;
      });
    }
  }

  // ── Bar context menu ──────────────────────────────────────────────────────────
  function handleBarContextMenu(e, target) {
    setContextMenu({ x: e.clientX, y: e.clientY, target });
  }

  function handleContextMenuDelete() {
    const { target } = contextMenu;
    setContextMenu(null);
    if (target.type === 'shift') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[target.staffIndex] };
        p.shifts    = p.shifts.filter((_, j) => j !== target.shiftIndex);
        p.scheduled = p.shifts.length > 0;
        next[target.staffIndex] = p;
        return sortByShift(next);
      });
    } else if (target.type === 'desk') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[target.staffIndex] };
        p.deskShifts = p.deskShifts.filter((_, j) => j !== target.deskIndex);
        next[target.staffIndex] = p;
        return next;
      });
    } else if (target.type === 'vr') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[target.staffIndex] };
        p.vrShifts = p.vrShifts.filter((_, j) => j !== target.vrIndex);
        next[target.staffIndex] = p;
        return next;
      });
    }
  }

  function handleContextMenuEdit() {
    setEditModal(contextMenu.target);
    setContextMenu(null);
  }

  function handleEditSave(data) {
    const t = editModal;
    setEditModal(null);
    if (t.type === 'shift') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[t.staffIndex], shifts: [...next[t.staffIndex].shifts] };
        const before = p.shifts[t.shiftIndex];
        p.shifts[t.shiftIndex] = { ...before, start: data.shiftStart, end: data.shiftEnd };
        next[t.staffIndex] = sweepDutiesAfterResize(p, before);
        return sortByShift(next);
      });
    } else if (t.type === 'desk') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[t.staffIndex], deskShifts: [...next[t.staffIndex].deskShifts] };
        p.deskShifts[t.deskIndex] = { ...p.deskShifts[t.deskIndex], start: data.deskStart, end: data.deskEnd };
        next[t.staffIndex] = p;
        return next;
      });
    } else if (t.type === 'vr') {
      setOrderedStaff(prev => {
        const next = [...prev];
        const p = { ...next[t.staffIndex], vrShifts: [...next[t.staffIndex].vrShifts] };
        p.vrShifts[t.vrIndex] = { ...p.vrShifts[t.vrIndex], start: data.vrStart, end: data.vrEnd };
        next[t.staffIndex] = p;
        return next;
      });
    }
  }

  // ── Trash handlers ────────────────────────────────────────────────────────────
  function handleTrashDragEnter() { setTrashOver(true); }
  function handleTrashDragLeave(e) {
    if (!trashRef.current?.contains(e.relatedTarget)) setTrashOver(false);
  }
  function handleTrashDrop() {
    setTrashOver(false);
    if (draggingBarInfo) {
      const { type, staffIndex, shiftIndex, deskIndex, vrIndex } = draggingBarInfo;
      if (type === 'shift') {
        // Desk time sitting on the deleted shift goes with it, unless another
        // remaining shift still covers it.
        const person   = orderedStaff[staffIndex];
        const orphaned = orphanedByShiftRemoval(
          person.shifts[shiftIndex],
          person.shifts.filter((_, j) => j !== shiftIndex),
          person.deskShifts ?? [],
          [],
          person.vrShifts ?? [],
        );
        const orphanedDeskIds = new Set(orphaned.deskShifts.map(d => d.id));
        const orphanedVrIds   = new Set(orphaned.vrShifts.map(v => v.id));

        setOrderedStaff(prev => {
          const next = [...prev];
          const p = { ...next[staffIndex] };
          p.shifts     = p.shifts.filter((_, j) => j !== shiftIndex);
          p.scheduled  = p.shifts.length > 0;
          p.deskShifts = (p.deskShifts ?? []).filter(d => !orphanedDeskIds.has(d.id));
          p.vrShifts   = (p.vrShifts   ?? []).filter(v => !orphanedVrIds.has(v.id));
          next[staffIndex] = p;
          return sortByShift(next);
        });
      } else if (type === 'desk') {
        setOrderedStaff(prev => {
          const next = [...prev];
          const p = { ...next[staffIndex] };
          p.deskShifts = p.deskShifts.filter((_, j) => j !== deskIndex);
          next[staffIndex] = p;
          return next;
        });
      } else if (type === 'vr') {
        setOrderedStaff(prev => {
          const next = [...prev];
          const p = { ...next[staffIndex] };
          p.vrShifts = p.vrShifts.filter((_, j) => j !== vrIndex);
          next[staffIndex] = p;
          return next;
        });
      }
      setDraggingBarInfo(null);
    }
    endDrag();
  }

  const selectedTemplate = templates.find(t => t.id === selectedId) ?? null;
  const visibleDays = selectedTemplate?.type === 'day'
    ? [] // day templates have no day tabs — single generic day
    : TEMPLATE_DAYS;

  return (
    <div>

      {/* ── Main area ───────────────────────────────────────────────────────── */}
      <div>
        {/* Nothing is rendered until a template is picked from the sidebar — the
            placeholder panel that used to sit here was removed. */}
        {selectedId && (
          <>
            {/* Template header */}
            <div className="p-4 rounded-md border mb-4 glass-surface"
              style={{ borderColor: 'var(--color-border)' }}>
              <div className="flex items-start gap-3">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <input
                    type="text"
                    placeholder="Template name…"
                    value={templateName}
                    onChange={e => { setTemplateName(e.target.value); setNameError(''); }}
                    style={{
                      fontSize: 20, fontWeight: 700, background: 'transparent', border: 'none',
                      borderBottom: `1px solid ${nameError ? 'var(--color-red)' : 'var(--color-border)'}`,
                      color: 'var(--color-text)', width: '100%', padding: '4px 0',
                      outline: 'none',
                    }}
                    onFocus={e => { e.currentTarget.style.borderBottomColor = 'var(--color-accent)'; }}
                    onBlur={e => { e.currentTarget.style.borderBottomColor = nameError ? 'var(--color-red)' : 'var(--color-border)'; }}
                  />
                  {nameError && (
                    <div style={{ color: 'var(--color-red)', fontSize: 11, marginTop: 4 }}>{nameError}</div>
                  )}
                  <textarea
                    placeholder="Description (optional)…"
                    value={templateDesc}
                    onChange={e => setTemplateDesc(e.target.value)}
                    rows={2}
                    style={{
                      marginTop: 8, fontSize: 13, background: 'transparent', border: 'none',
                      borderBottom: '1px solid var(--color-border)',
                      color: 'var(--color-text)', width: '100%', padding: '4px 0',
                      outline: 'none', resize: 'none', fontFamily: 'inherit',
                    }}
                    onFocus={e => { e.currentTarget.style.borderBottomColor = 'var(--color-accent)'; }}
                    onBlur={e => { e.currentTarget.style.borderBottomColor = 'var(--color-border)'; }}
                  />
                </div>
                <div style={{ display: 'flex', gap: 8, flexShrink: 0, alignItems: 'flex-start', paddingTop: 4 }}>
                  <RippleButton
                    onClick={handleSave}
                    tone={justSaved ? 'done' : 'accent'}
                    style={{ padding: '7px 18px', fontWeight: 600, fontSize: 13, transition: 'background 0.15s, color 0.15s' }}
                  >
                    {justSaved ? '✓ Saved' : 'Save'}
                  </RippleButton>
                  <RippleButton
                    onClick={handleDelete}
                    tone="red"
                    style={{ padding: '7px 18px', fontWeight: 600, fontSize: 13 }}
                  >
                    Delete
                  </RippleButton>
                </div>
              </div>
            </div>

            {/* Day tabs */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 16, flexWrap: 'wrap' }}>
              {visibleDays.map(day => {
                const isActive = day === currentDay;
                return (
                  <button
                    key={day}
                    onClick={() => switchDay(day)}
                    style={{
                      padding: '6px 14px', borderRadius: 20, fontSize: 13, cursor: 'pointer',
                      border: isActive ? 'none' : '1px solid var(--color-border)',
                      background: isActive ? 'var(--color-accent)' : 'var(--color-surface)',
                      color: isActive ? 'white' : 'var(--color-text-dim)',
                      fontWeight: isActive ? 600 : 400,
                      transition: 'all 0.15s',
                    }}
                  >
                    {DAY_SHORT[day]}
                  </button>
                );
              })}
            </div>

            {/* Alerts */}
            <AlertsBar staff={orderedStaff.filter(s => s.shifts?.length > 0)} day={currentDay} />

            {/* Staff pool — heading and chips centred. */}
            <div className="p-3 rounded-md border mb-4 glass-surface"
              style={{ borderColor: 'var(--color-border)' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text-dim)', marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.05em', textAlign: 'center' }}>
                Staff Pool (drag to add)
              </div>
              {poolStaff.length === 0 ? (
                <div style={{ fontSize: 12, color: 'var(--color-text-dim)', fontStyle: 'italic', textAlign: 'center' }}>All staff added to this day</div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 6 }}>
                  {poolStaff.map(s => (
                    <div
                      key={s.id}
                      draggable
                      onDragStart={e => { e.dataTransfer.effectAllowed = 'copy'; setPoolDragId(s.id); }}
                      onDragEnd={() => setPoolDragId(null)}
                      className="px-3 py-1.5 rounded-full text-sm border cursor-grab select-none"
                      style={{
                        background: 'var(--color-muted)', borderColor: 'var(--color-accent)',
                        color: 'var(--color-text)',
                        fontWeight: 600,
                        opacity: poolDragId === s.id ? 0.5 : 1,
                        transition: 'opacity 0.1s',
                      }}
                      title={`Drag to add ${s.name}`}
                    >
                      {s.name}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Toolbar */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <div style={{ display: 'flex', gap: 8 }}>
                <DragChip
                  label="New Shift" isActive={activeDragType === 'shift'}
                  color="var(--color-green)" borderColor="#2a4a38" bg="rgba(74,124,94,0.15)"
                  icon={<div style={{ width: 14, height: 10, borderRadius: 2, background: 'currentColor', opacity: 0.8 }} />}
                  onDragStart={e => { e.dataTransfer.effectAllowed = 'copy'; setActiveDragType('shift'); }}
                  onDragEnd={endDrag}
                />
                {vrEnabled && <DragChip
                  label="New VR Shift" isActive={activeDragType === 'vr'}
                  color="var(--color-bar-vr-dot)" borderColor="var(--color-bar-vr)" bg="var(--color-bar-vr-fill)"
                  icon={<div style={{ width: 14, height: 10, borderRadius: 2, border: '1.5px solid currentColor' }} />}
                  onDragStart={e => { e.dataTransfer.effectAllowed = 'copy'; setActiveDragType('vr'); }}
                  onDragEnd={endDrag}
                />}
                <DragChip
                  label="New Desk Shift" isActive={activeDragType === 'desk'}
                  color="var(--color-bar-desk-dot)" borderColor="var(--color-bar-desk)" bg="var(--color-bar-desk-fill)"
                  icon={<div style={{ width: 14, height: 10, borderRadius: 2, border: '1.5px solid currentColor' }} />}
                  onDragStart={e => { e.dataTransfer.effectAllowed = 'copy'; setActiveDragType('desk'); }}
                  onDragEnd={endDrag}
                />
              </div>

              {/* Trash zone */}
              <div
                ref={trashRef}
                onDragOver={e => e.preventDefault()}
                onDragEnter={handleTrashDragEnter}
                onDragLeave={handleTrashDragLeave}
                onDrop={handleTrashDrop}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg border text-sm font-medium transition-all"
                style={{
                  borderStyle: 'dashed',
                  borderColor: trashOver ? 'var(--color-red)' : 'var(--color-border)',
                  color:       trashOver ? '#f07070' : 'var(--color-text-dim)',
                  background:  trashOver ? 'rgba(200,64,64,0.12)' : 'transparent',
                  cursor: 'default',
                }}
              >
                <DeleteIcon size={14} />
                Drop here to remove
              </div>
            </div>

            {/* Grid */}
            <TemplateGrid
              staff={orderedStaff}
              currentDow={currentDow}
              poolDragId={poolDragId}
              onPoolDrop={personId => { addToDay(personId); setPoolDragId(null); }}
              onBarMouseDown={handleBarMouseDown}
              onDeskBarMouseDown={handleDeskBarMouseDown}
              onVrBarMouseDown={handleVrBarMouseDown}
              activeBar={activeBar}
              activeDragType={activeDragType}
              hoverRow={hoverRow}
              onTimelineDragOver={handleTimelineDragOver}
              onTimelineDrop={handleTimelineDrop}
              draggingBarInfo={draggingBarInfo}
              onShiftBarDragStart={handleShiftBarDragStart}
              onDeskBarDragStart={handleDeskBarDragStart}
              onVrBarDragStart={handleVrBarDragStart}
              onBarDragEnd={handleBarDragEnd}
              onBarDragOver={handleBarDragOver}
              onBarDrop={handleBarDrop}
              onBarContextMenu={handleBarContextMenu}
              getPersonAvailability={(id, dow) => getAvailability(id, dow ?? currentDow)}
              previewInfo={previewInfo}
              onRemoveFromDay={removeFromDay}
            />
          </>
        )}
      </div>

      {/* ── Context menu ──────────────────────────────────────────────────────── */}
      {contextMenu && (
        <ContextMenu
          x={contextMenu.x} y={contextMenu.y}
          onEdit={handleContextMenuEdit}
          onDelete={handleContextMenuDelete}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* ── Edit modal ─────────────────────────────────────────────────────────── */}
      {editModal && (
        <EditModal
          target={editModal}
          orderedStaff={orderedStaff}
          onSave={handleEditSave}
          onClose={() => setEditModal(null)}
        />
      )}

      {/* ── Availability warning modal ────────────────────────────────────────── */}
      {/* Switching templates with unsaved edits. The sidebar has already moved
          the selection by the time this page hears about it, so cancelling puts
          it back rather than trying to prevent the click. */}
      {pendingSwitch && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 1200, display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'rgba(0,0,0,0.55)' }}
          onClick={e => { if (e.target === e.currentTarget) cancelSwitch(); }}
        >
          <div style={{ background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 14, padding: 24, width: 380, boxShadow: '0 8px 32px rgba(0,0,0,0.45)' }}>
            <h3 style={{ margin: '0 0 8px', fontSize: 16, fontWeight: 700, color: 'var(--color-text)' }}>
              Unsaved changes
            </h3>
            <p style={{ margin: '0 0 20px', fontSize: 13, lineHeight: 1.45, color: 'var(--color-text-dim)' }}>
              Your edits to <strong style={{ color: 'var(--color-text)' }}>{templateName || 'this template'}</strong> haven&apos;t
              been saved. Opening <strong style={{ color: 'var(--color-text)' }}>{templates.find(t => t.id === pendingSwitch.id)?.name || 'Untitled'}</strong> will
              discard them.
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button
                onClick={cancelSwitch}
                style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid var(--color-border)', background: 'transparent', color: 'var(--color-text-dim)', fontSize: 13, cursor: 'pointer' }}
              >
                Stay here
              </button>
              <button
                onClick={discardAndSwitch}
                style={{ padding: '7px 14px', borderRadius: 8, border: '1px solid var(--color-red)', background: 'transparent', color: 'var(--color-red)', fontSize: 13, cursor: 'pointer' }}
              >
                Discard changes
              </button>
              <button
                onClick={saveAndSwitch}
                style={{ padding: '7px 16px', borderRadius: 8, border: 'none', background: 'var(--color-button)', color: 'var(--color-button-text)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}
              >
                Save and switch
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
