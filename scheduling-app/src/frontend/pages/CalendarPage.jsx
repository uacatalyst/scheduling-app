import { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useScheduleContext } from '../context/ScheduleContext';
import { useAuth } from '../context/AuthContext';
import { EVENT_TYPES } from '../../data/mockData';
import { eventFields, onlyShownFields, eventTypeLabel } from '../utils/eventCategory';
import { StaffNeededInput } from '../components/StaffNeededInput';
import { getEventsForDate, toDateStr, buildSavedScheduleMap, personForDate, timeSteps, EVENT_MIN_LEN } from '../utils/scheduleUtils';
import { schedulesApi } from '../utils/api';
import { ArrowLeftIcon } from '../components/ArrowLeftIcon';
import { ArrowRightIcon } from '../components/ArrowRightIcon';
import { RippleButton } from '../components/RippleButton';
import { useFillToWindowBottom } from '../hooks/useFillToWindowBottom';

function fmtT(t) {
  const h   = Math.floor(t);
  const m   = Math.round((t % 1) * 60);
  const suf = h >= 12 ? 'p' : 'a';
  const h12 = h > 12 ? h - 12 : h === 0 ? 12 : h;
  return m === 0 ? `${h12}${suf}` : `${h12}:${String(m).padStart(2, '0')}${suf}`;
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const H_START = 7, H_END = 20;
const TIME_STEPS = timeSteps(H_START, H_END);

function getCalendarCells(year, month) {
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrev = new Date(year, month, 0).getDate();
  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;

  const cells = [];

  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push({ date: new Date(year, month - 1, daysInPrev - i), current: false });
  }

  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ date: new Date(year, month, d), current: true });
  }

  let nextDay = 1;
  while (cells.length < totalCells) {
    cells.push({ date: new Date(year, month + 1, nextDay++), current: false });
  }

  return cells;
}


function isSameDay(a, b) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function CalTimeSelect({ value, onChange, min, max }) {
  const opts = TIME_STEPS.filter(t => t >= (min ?? H_START) && t <= (max ?? H_END));
  const inp = { width: '100%', padding: '6px 8px', borderRadius: 6, fontSize: 12, background: 'var(--color-muted)', border: '1px solid var(--color-border)', color: 'var(--color-text)' };
  return (
    <select value={value} onChange={e => onChange(parseFloat(e.target.value))} style={inp}>
      {opts.map(t => <option key={t} value={t}>{fmtT(t)}</option>)}
    </select>
  );
}

function EditEventModal({ evt, onSave, onClose }) {
  const [form, setForm] = useState({ name: evt.name, type: evt.type, start: evt.start, end: evt.end, staffNeeded: evt.staffNeeded, notes: evt.notes || '', attendees: evt.attendees || '' });
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const inp = { width: '100%', padding: '6px 8px', borderRadius: 6, fontSize: 12, boxSizing: 'border-box', background: 'var(--color-muted)', border: '1px solid var(--color-border)', color: 'var(--color-text)' };
  const lbl = { display: 'block', fontSize: 11, fontWeight: 600, color: 'var(--color-text-dim)', marginBottom: 4 };
  // Only the fields this kind of event has (utils/eventCategory.js).
  const shows = eventFields(evt.category);
  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.6)' }} onClick={onClose} onMouseDown={e => e.stopPropagation()}>
      <div className="w-full max-w-sm mx-4 rounded-xl border p-5" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-base font-bold" style={{ color: 'var(--color-text)' }}>Edit Event</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--color-text-dim)', cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>
        <div className="flex flex-col gap-3">
          <div><label style={lbl}>Event Name</label><input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} style={inp}/></div>
          {shows.type && (
          <div><label style={lbl}>Type</label>
            <select value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))} style={inp}>
              {EVENT_TYPES.map(t => <option key={t} value={t}>{t[0].toUpperCase()+t.slice(1)}</option>)}
            </select>
          </div>
          )}
          <div className="flex gap-3">
            <div className="flex-1"><label style={lbl}>Start</label><CalTimeSelect value={form.start} onChange={v => setForm(f => ({ ...f, start: Math.min(v, f.end - EVENT_MIN_LEN) }))} max={form.end - EVENT_MIN_LEN}/></div>
            <div className="flex-1"><label style={lbl}>End</label><CalTimeSelect value={form.end} onChange={v => setForm(f => ({ ...f, end: Math.max(v, f.start + EVENT_MIN_LEN) }))} min={form.start + EVENT_MIN_LEN}/></div>
          </div>
          <div><label style={lbl}>Staff Needed</label><StaffNeededInput value={form.staffNeeded} onChange={n => setForm(f => ({ ...f, staffNeeded: n }))} style={inp}/></div>
          {shows.attendees && <div><label style={lbl}>Number/Type of Attendees</label><input value={form.attendees} maxLength={200} onChange={e => setForm(f => ({ ...f, attendees: e.target.value }))} style={inp}/></div>}
          {shows.details && <div><label style={lbl}>Details</label><textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={2} style={{ ...inp, resize: 'none' }}/></div>}
        </div>
        <div className="flex gap-2 mt-5 justify-end">
          <button onClick={onClose} style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, cursor: 'pointer', background: 'var(--color-muted)', color: 'var(--color-text-dim)', border: '1px solid var(--color-border)' }}>Cancel</button>
          <button onClick={() => onSave(onlyShownFields(form, evt.category))} style={{ padding: '7px 16px', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer', background: 'var(--color-button)', color: 'var(--color-button-text)', border: 'none' }}>Save Changes</button>
        </div>
      </div>
    </div>
  );
}

function EventsPopover({ date, events, x, cellTop, cellBottom, onClose, onEditEvent, onNavigate, canEdit }) {
  const ref = useRef(null);
  const [top, setTop] = useState(cellBottom + 6);

  useEffect(() => {
    const onKey  = e => { if (e.key === 'Escape') onClose(); };
    const onDown = e => { if (ref.current && !ref.current.contains(e.target)) onClose(); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown); };
  }, [onClose]);

  // After mount, flip above the cell if the popover would go off the bottom of the viewport
  useEffect(() => {
    if (ref.current) {
      const h = ref.current.getBoundingClientRect().height;
      if (cellBottom + 6 + h > window.innerHeight - 12) {
        setTop(cellTop - h - 6);
      }
    }
  }, [cellTop, cellBottom]);

  const label = date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  const W = 260;
  const left = Math.min(x, window.innerWidth - W - 12);

  return (
    <div ref={ref} style={{
      position: 'fixed', top, left, width: W, zIndex: 9999,
      background: 'var(--color-surface)', border: '1px solid var(--color-border)',
      borderRadius: 10, boxShadow: '0 8px 28px rgba(0,0,0,0.45)', overflow: 'hidden',
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 12px', borderBottom: '1px solid var(--color-border)' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text)' }}>{label}</span>
        <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-text-dim)', fontSize: 16, lineHeight: 1, padding: '0 2px' }}>✕</button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px' }}>
        {events.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--color-text-dim)', padding: '6px 4px' }}>
            {canEdit ? 'No events scheduled' : "You're not working any events this day"}
          </div>
        )}
        {events.map(evt => {
          const row = (
            <>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: '#7c5cbf', flexShrink: 0, marginTop: 3 }}/>
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-text)' }}>{evt.name}</div>
                <div style={{ fontSize: 10, color: 'var(--color-text-dim)', marginTop: 2 }}>
                  {fmtT(evt.start)} – {fmtT(evt.end)} · {eventTypeLabel(evt)}
                </div>
                {evt.attendees && (
                  <div style={{ fontSize: 10, color: 'var(--color-text-dim)', marginTop: 1 }}>{evt.attendees}</div>
                )}
                {canEdit && evt.staffNeeded > 0 && (
                  <div style={{ fontSize: 10, color: 'var(--color-text-dim)', marginTop: 1 }}>
                    {evt.assignedStaff?.length ?? 0}/{evt.staffNeeded} staff assigned
                  </div>
                )}
              </div>
            </>
          );
          const base = { display: 'flex', alignItems: 'flex-start', gap: 7, padding: '6px 8px', borderRadius: 7, background: 'rgba(124,92,191,0.12)', border: '1px solid rgba(124,92,191,0.2)', textAlign: 'left', width: '100%' };

          // Only managers can edit an event, so for everyone else this is a
          // plain read-only row rather than a button that can't do anything.
          if (!canEdit) {
            return <div key={evt.id} style={{ ...base, boxSizing: 'border-box' }}>{row}</div>;
          }
          return (
            <button key={evt.id} onClick={() => onEditEvent(evt)}
              style={{ ...base, cursor: 'pointer' }}
              onMouseEnter={e => e.currentTarget.style.background = 'rgba(124,92,191,0.22)'}
              onMouseLeave={e => e.currentTarget.style.background = 'rgba(124,92,191,0.12)'}>
              {row}
            </button>
          );
        })}
      </div>

      <div style={{ padding: '6px 8px 8px', borderTop: '1px solid var(--color-border)' }}>
        <RippleButton onClick={onNavigate} rippleSize="18em"
          style={{ width: '100%', padding: '6px 10px', borderRadius: 7, fontSize: 12, fontWeight: 600 }}>
          {/* Employees land on the whole week in My Schedule, not a single day. */}
          {canEdit ? 'Open Daily Schedule →' : 'Open Week Schedule →'}
        </RippleButton>
      </div>
    </div>
  );
}

function DayCell({ date, isCurrentMonth, isToday, isSelected, onClick, myShifts, myDeskShifts, events, onOverflowClick }) {
  const dateEvents = getEventsForDate(date, events);
  const shown = dateEvents.slice(0, 2);
  const overflow = dateEvents.length - shown.length;

  return (
    <div
      onClick={onClick}
      className="relative flex flex-col cursor-pointer"
      style={{
        minHeight: 110,
        padding: '8px',
        borderRight: '1px solid var(--color-border)',
        borderBottom: '1px solid var(--color-border)',
        background: isSelected ? 'var(--color-muted)' : isToday ? 'var(--color-today-tint)' : 'transparent',
        opacity: isCurrentMonth ? 1 : 0.3,
        transition: 'background 0.1s',
      }}
      onMouseEnter={e => {
        if (!isSelected && !isToday) e.currentTarget.style.background = 'var(--color-muted)';
      }}
      onMouseLeave={e => {
        if (!isSelected && !isToday) e.currentTarget.style.background = 'transparent';
      }}
    >
      {/* Day number */}
      <div className="flex justify-end mb-1.5">
        {isToday ? (
          <span
            className="w-6 h-6 flex items-center justify-center rounded-full text-xs font-bold leading-none"
            style={{ background: 'var(--color-button)', color: 'white' }}
          >
            {date.getDate()}
          </span>
        ) : (
          <span
            className="w-6 h-6 flex items-center justify-center text-xs leading-none"
            style={{
              fontWeight: isCurrentMonth ? 500 : 400,
              color: isCurrentMonth ? 'var(--color-text)' : 'var(--color-text-dim)',
            }}
          >
            {date.getDate()}
          </span>
        )}
      </div>

      {/* Shift / desk indicators — one pill per shift, since a day can have several */}
      <div className="flex flex-col gap-0.5 mb-0.5">
        {myShifts.map(sh => (
          <div
            key={sh.id ?? `s${sh.start}-${sh.end}`}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded leading-tight"
            style={{ background: 'rgba(74,124,94,0.6)', color: 'white', fontSize: 10 }}
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: 'var(--color-green)' }} />
            <span>{fmtT(sh.start)} – {fmtT(sh.end)}</span>
          </div>
        ))}
        {myDeskShifts.map(dk => (
          <div
            key={dk.id ?? `d${dk.start}-${dk.end}`}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded leading-tight"
            style={{ background: 'rgba(176,126,40,0.65)', color: 'white', fontSize: 10 }}
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: 'var(--color-yellow)' }} />
            <span>Desk {fmtT(dk.start)} – {fmtT(dk.end)}</span>
          </div>
        ))}
      </div>

      {/* Events */}
      <div className="flex flex-col gap-0.5 flex-1">
        {shown.map(evt => (
          <div
            key={evt.id}
            className="flex items-start gap-1 px-1.5 py-0.5 rounded leading-tight"
            style={{ background: 'rgba(124,92,191,0.65)', color: 'white' }}
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0 mt-0.5"
              style={{ background: '#7c5cbf' }}
            />
            <div className="flex flex-col min-w-0">
              <span className="truncate" style={{ fontSize: 10 }}>{evt.name}</span>
              <span style={{ fontSize: 9, opacity: 0.7 }}>{fmtT(evt.start)} – {fmtT(evt.end)}</span>
            </div>
          </div>
        ))}
        {overflow > 0 && (
          <button
            onClick={e => { e.stopPropagation(); onOverflowClick(e, date, dateEvents); }}
            style={{ background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left', padding: '1px 4px', borderRadius: 4, fontSize: 10, color: 'var(--color-text-dim)', fontWeight: 600 }}
            onMouseEnter={e => e.currentTarget.style.color = 'var(--color-text)'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--color-text-dim)'}
          >
            +{overflow} more
          </button>
        )}
      </div>

    </div>
  );
}

export default function CalendarPage() {
  const today = new Date();
  const [viewYear,  setViewYear]  = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const [popover,    setPopover]    = useState(null); // { date, events, x, y }
  const [editingEvt, setEditingEvt] = useState(null);
  const { currentDate, goToDate, staff, events, updateEvent } = useScheduleContext();
  const { user } = useAuth();
  const navigate = useNavigate();
  const me = user?.staffId ? staff.find(s => s.id === user.staffId) : null;
  const isManager = user?.role === 'manager';

  // A manager is planning the whole studio, so they see every event. An
  // employee is looking at their own calendar, so an event they aren't working
  // is just noise alongside their shifts — show only the ones they're on.
  const visibleEvents = useMemo(
    () => (isManager ? events : events.filter(e => (e.assignedStaff ?? []).includes(me?.id))),
    [events, isManager, me?.id],
  );

  const cells = useMemo(() => getCalendarCells(viewYear, viewMonth), [viewYear, viewMonth]);

  // Saved schedules covering every cell on screen — including the leading and
  // trailing days that belong to the neighbouring months. Without this the grid
  // would fall back to the weekly template and never show real reschedules.
  const [savedByDate, setSavedByDate] = useState({});

  useEffect(() => {
    let cancelled = false;
    const from = toDateStr(cells[0].date);
    const to   = toDateStr(cells[cells.length - 1].date);
    schedulesApi.getRange(from, to)
      .then(rows => { if (!cancelled) setSavedByDate(buildSavedScheduleMap(rows)); })
      .catch(() => { if (!cancelled) setSavedByDate({}); });
    return () => { cancelled = true; };
  }, [cells]);

  const myDayOn = useMemo(
    () => (date) => personForDate(date, savedByDate, staff, me?.id),
    [savedByDate, staff, me?.id],
  );

  function prevMonth() {
    if (viewMonth === 0) { setViewYear(y => y - 1); setViewMonth(11); }
    else setViewMonth(m => m - 1);
  }

  function nextMonth() {
    if (viewMonth === 11) { setViewYear(y => y + 1); setViewMonth(0); }
    else setViewMonth(m => m + 1);
  }

  function goToToday() {
    setViewYear(today.getFullYear());
    setViewMonth(today.getMonth());
  }

  function handleDayClick(e, date) {
    const dateEvts = getEventsForDate(date, visibleEvents);
    const rect = e.currentTarget.getBoundingClientRect();
    setPopover({ date, events: dateEvts, x: rect.left, cellTop: rect.top, cellBottom: rect.bottom });
  }

  function handleOverflowClick(e, date, evts) {
    const rect = e.currentTarget.getBoundingClientRect();
    setPopover({ date, events: evts, x: rect.left, cellTop: rect.top, cellBottom: rect.bottom });
  }

  // A manager opens that day in the Daily Schedule, which follows the shared
  // current date. An employee opens My Schedule on that day's week — passed in
  // router state, because My Schedule keeps its own week and never read the
  // shared date, so it always landed on the current week.
  function navigateToDay(date) {
    setPopover(null);
    setEditingEvt(null);
    if (user?.role === 'manager') {
      goToDate(date);
      navigate('/');
    } else {
      navigate('/my-schedule', { state: { weekOf: toDateStr(date) } });
    }
  }

  const isViewingCurrentMonth =
    viewYear === today.getFullYear() && viewMonth === today.getMonth();

  const totalEventsThisMonth = cells
    .filter(c => c.current)
    .reduce((sum, c) => sum + getEventsForDate(c.date, visibleEvents).length, 0);

  const monthCells = cells.filter(c => c.current);

  // Days actually worked and the real length of those shifts, rather than
  // "template days × default shift length".
  const myShiftsThisMonth = me
    ? monthCells.filter(c => (myDayOn(c.date)?.shifts.length ?? 0) > 0).length
    : 0;

  const myHoursThisMonth = me
    ? Math.round(
        monthCells.reduce(
          (sum, c) => sum + (myDayOn(c.date)?.shifts ?? []).reduce((h, sh) => h + (sh.end - sh.start), 0),
          0,
        ) * 10,
      ) / 10
    : 0;

  const gridRef = useRef(null);
  useFillToWindowBottom(gridRef);

  return (
    <div>
      {/* Page header. On a phone it stacks: the title centred on its own line,
          the month arrows centred directly under it, and the Today button (when
          shown) tucked into the title line's right corner so neither line is
          pushed off centre. The description and stats are desktop only. */}
      <div
        className="relative flex flex-col gap-2 lg:flex-row lg:items-center lg:gap-3 p-4 sm:p-5 rounded-md mb-6 border glass-surface"
        style={{ borderColor: 'var(--color-border)' }}
      >
        {/* Left: title */}
        <div className="text-center lg:text-left lg:flex-1 lg:min-w-0">
          <h2 className="text-xl font-bold" style={{ color: 'var(--color-text)' }}>Events by Month</h2>
          <p className="text-sm mt-1 hidden lg:block" style={{ color: 'var(--color-text-dim)' }}>
            {user?.role === 'manager' ? 'Click any day to see events and open the daily schedule' : 'Click any day to view your schedule for that week'}
          </p>
        </div>

        {/* Center: month navigation */}
        <div className="flex items-center justify-center gap-2 sm:gap-3 shrink-0">
          <button
            onClick={prevMonth}
            className="px-3 py-1.5 rounded-md text-sm border cursor-pointer hover:opacity-80 transition-opacity flex items-center justify-center"
            style={{ background: 'var(--color-muted)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
          >
            <ArrowLeftIcon size={16} />
          </button>
          <span className="text-base font-semibold min-w-36 text-center" style={{ color: 'var(--color-text)' }}>
            {MONTHS[viewMonth]} {viewYear}
          </span>
          <button
            onClick={nextMonth}
            className="px-3 py-1.5 rounded-md text-sm border cursor-pointer hover:opacity-80 transition-opacity flex items-center justify-center"
            style={{ background: 'var(--color-muted)', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
          >
            <ArrowRightIcon size={16} />
          </button>
        </div>

        {/* Right: stats + today */}
        <div className="absolute top-4 right-4 sm:top-5 sm:right-5 lg:static lg:flex-1 flex items-center justify-end gap-3 sm:gap-6 lg:pr-8">
          {[
            // A manager now sees only the event count; Shifts/Hours stay for
            // employees, for whom they're about their own month.
            ...(user?.role === 'manager'
              ? []
              : [{ label: 'Shifts', value: myShiftsThisMonth }, { label: 'Hours', value: myHoursThisMonth }]
            ),
            { label: 'Events', value: totalEventsThisMonth },
          ].map(({ label, value }) => (
            <div key={label} className="text-center hidden lg:block">
              <div className="text-xl font-bold" style={{ color: 'var(--color-accent-bright)' }}>{value}</div>
              <div className="text-xs uppercase tracking-wide" style={{ color: 'var(--color-text-dim)' }}>{label}</div>
            </div>
          ))}
          {!isViewingCurrentMonth && (
            <button
              onClick={goToToday}
              className="px-2.5 py-1 text-xs lg:px-3 lg:py-1.5 lg:text-sm rounded-lg font-medium border cursor-pointer hover:opacity-80 transition-opacity"
              style={{ background: 'transparent', borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
            >
              Today
            </button>
          )}
        </div>
      </div>

      {/* Calendar grid. Reaches the bottom of the window (measured, see
          useFillToWindowBottom) and the weeks share the height, rather than
          stopping at the cells' natural height. Only a minimum, so a short
          window still gets the 110px row floor below and scrolls. */}
      <div
        ref={gridRef}
        className="rounded-md border overflow-hidden glass-surface"
        style={{
          borderColor: 'var(--color-border)',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Day-of-week header row */}
        <div
          className="grid grid-cols-7 border-b"
          style={{ borderColor: 'var(--color-border)' }}
        >
          {DAY_HEADERS.map((day, i) => (
            <div
              key={day}
              className="py-2.5 text-center text-xs font-semibold uppercase tracking-wider"
              style={{
                color: 'var(--color-text-dim)',
                borderRight: i < 6 ? '1px solid var(--color-border)' : 'none',
              }}
            >
              {day}
            </div>
          ))}
        </div>

        {/* Day cells */}
        <div className="grid grid-cols-7" style={{ flex: 1, gridAutoRows: 'minmax(110px, 1fr)' }}>
          {cells.map(({ date, current }, i) => {
            const mine = me ? myDayOn(date) : null;
            return (
              <DayCell
                key={i}
                date={date}
                isCurrentMonth={current}
                isToday={isSameDay(date, today)}
                isSelected={isSameDay(date, currentDate)}
                onClick={e => handleDayClick(e, date)}
                myShifts={mine?.shifts ?? []}
                myDeskShifts={mine?.deskShifts ?? []}
                events={visibleEvents}
                onOverflowClick={handleOverflowClick}
              />
            );
          })}
        </div>
      </div>

      {popover && (
        <EventsPopover
          date={popover.date}
          events={popover.events}
          x={popover.x}
          cellTop={popover.cellTop}
          cellBottom={popover.cellBottom}
          onClose={() => setPopover(null)}
          onEditEvent={evt => { setEditingEvt(evt); }}
          onNavigate={() => navigateToDay(popover.date)}
          canEdit={isManager}
        />
      )}
      {editingEvt && (
        <EditEventModal
          evt={editingEvt}
          onSave={form => { updateEvent(editingEvt.id, form); setEditingEvt(null); }}
          onClose={() => setEditingEvt(null)}
        />
      )}
    </div>
  );
}
