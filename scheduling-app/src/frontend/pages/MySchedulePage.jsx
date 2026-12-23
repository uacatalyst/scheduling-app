import { useState, useMemo, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useScheduleContext } from '../context/ScheduleContext';
import { StaffFace } from '../components/StaffFace';
import { BarDivider } from '../components/BarDivider';
import { HOURS_START, HOURS_END } from '../../data/mockData';
import {
  formatTime,
  getEventsForDate,
  toDateStr,
  buildSavedScheduleMap,
  personForDate,
  oneOnOneLabel,
} from '../utils/scheduleUtils';
import { useSettings } from '../context/SettingsContext';
import { schedulesApi } from '../utils/api';
import { useFillToWindowBottom } from '../hooks/useFillToWindowBottom';
import { ArrowLeftIcon } from '../components/ArrowLeftIcon';
import { ArrowRightIcon } from '../components/ArrowRightIcon';

const TOTAL_HOURS = HOURS_END - HOURS_START;

function getWeekStart(date) {
  const d = new Date(date);
  const day = d.getDay();
  d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
  d.setHours(0, 0, 0, 0);
  return d;
}

function getWeekDays(weekStart) {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    return d;
  });
}

function posStyle(start, end) {
  const left  = ((start - HOURS_START) / TOTAL_HOURS) * 100;
  const width = ((end   - start)       / TOTAL_HOURS) * 100;
  return { left: `${left}%`, width: `${width}%` };
}

function isToday(date) {
  const t = new Date();
  return date.getFullYear() === t.getFullYear() &&
         date.getMonth()    === t.getMonth()    &&
         date.getDate()     === t.getDate();
}


// ── Week header ────────────────────────────────────────────────────────────────

function WeekHeader({ me, weekDays, onPrev, onNext, shiftsCount, hoursCount, eventsCount }) {
  const start = weekDays[0];
  const end   = weekDays[6];
  const fmtDate = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const fmtYear = d => d.getFullYear();

  // On a phone: name with the week's numbers to its right, and the week arrows
  // on their own line below. From lg up: name, arrows, numbers in one row.
  return (
    <div
      className="flex flex-wrap justify-between items-center gap-4 p-4 sm:p-5 rounded-md mb-6 border glass-surface"
      style={{ borderColor: 'var(--color-border)' }}
    >
      <div className="flex items-center gap-3 min-w-0 order-1">
        <div
          className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shrink-0"
          style={{ background: 'var(--color-accent)', color: 'white' }}
        >
          <StaffFace id={me.id} name={me.name} />
        </div>
        <div className="min-w-0">
          <div className="font-bold text-lg leading-tight truncate" style={{ color: 'var(--color-text)' }}>
            {me.name}
          </div>
        </div>
      </div>

      <div className="flex items-center justify-center gap-3 order-3 basis-full lg:order-2 lg:basis-auto">
        <button
          onClick={onPrev}
          className="px-3 py-1.5 rounded-md text-sm border cursor-pointer flex items-center justify-center"
          style={{ background: 'var(--color-muted)', borderColor: 'var(--color-border)' }}
        >
          <ArrowLeftIcon size={16} color="white" />
        </button>
        <span className="text-sm font-medium min-w-44 text-center" style={{ color: 'var(--color-text)' }}>
          {fmtDate(start)} – {fmtDate(end)}, {fmtYear(end)}
        </span>
        <button
          onClick={onNext}
          className="px-3 py-1.5 rounded-md text-sm border cursor-pointer flex items-center justify-center"
          style={{ background: 'var(--color-muted)', borderColor: 'var(--color-border)' }}
        >
          <ArrowRightIcon size={16} color="white" />
        </button>
      </div>

      <div className="flex gap-4 lg:gap-6 order-2 lg:order-3 shrink-0">
        {[
          { label: 'Shifts',  value: shiftsCount },
          { label: 'Hours',   value: hoursCount },
          { label: 'Events',  value: eventsCount },
        ].map(({ label, value }) => (
          <div key={label} className="text-center">
            <div className="text-xl font-bold" style={{ color: 'var(--color-accent-bright)' }}>{value}</div>
            <div className="text-xs uppercase tracking-wide" style={{ color: 'var(--color-text-dim)' }}>{label}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Schedule grid (read-only) ──────────────────────────────────────────────────

function MyScheduleGrid({ me, weekDays, events, personFor }) {
  const { vrEnabled } = useSettings();
  const hours = Array.from({ length: TOTAL_HOURS }, (_, i) => HOURS_START + i);

  // The week stretches to the bottom of the window and the seven days share the
  // extra height, so the schedule fills the page instead of stopping short.
  const gridRef = useRef(null);
  useFillToWindowBottom(gridRef);

  return (
    <>
      <div
        ref={gridRef}
        className="rounded-md border overflow-x-auto mb-4 glass-surface flex flex-col"
        style={{ borderColor: 'var(--color-border)' }}
      >
        <div className="flex border-b shrink-0" style={{ borderColor: 'var(--color-border)', minWidth: 900 }}>
          <div
            className="w-40 shrink-0 p-3 text-xs uppercase tracking-wide border-r"
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-dim)' }}
          >
            Date
          </div>
          <div className="flex-1 flex">
            {hours.map(h => (
              <div
                key={h}
                className="flex-1 p-2 text-xs text-center border-r last:border-r-0"
                style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-dim)' }}
              >
                {formatTime(h)}
              </div>
            ))}
          </div>
        </div>

        {weekDays.map(date => {
          // Real shifts for this date, not the recurring template default.
          const person     = personFor(date);
          const shifts     = person?.shifts ?? [];
          const deskShifts = person?.deskShifts ?? [];
          const vrShifts   = person?.vrShifts ?? [];
          const oneOnOnes  = person?.oneOnOnes ?? [];
          const scheduled  = shifts.length > 0;
          const dayEvents  = getEventsForDate(date, events).filter(e => e.assignedStaff.includes(me.id));
          const today     = isToday(date);

          return (
            <div
              key={date.toDateString()}
              className="flex border-b last:border-b-0"
              style={{
                borderColor: 'var(--color-border)',
                minWidth: 900,
                flex: '1 0 64px',
                background: today ? 'rgba(33,111,138,0.04)' : 'transparent',
                opacity: scheduled ? 1 : 0.45,
              }}
            >
              <div
                className="w-40 shrink-0 px-3 py-3 border-r flex flex-col justify-center gap-0.5"
                style={{ borderColor: 'var(--color-border)' }}
              >
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold" style={{ color: today ? 'var(--color-accent-bright)' : 'var(--color-text)' }}>
                    {date.toLocaleDateString('en-US', { weekday: 'short' })}
                  </span>
                  {today && (
                    <span
                      className="text-xs px-1.5 py-0.5 rounded font-semibold"
                      style={{ background: 'var(--color-accent)', color: 'white', fontSize: 9 }}
                    >
                      TODAY
                    </span>
                  )}
                </div>
                <span className="text-xs" style={{ color: 'var(--color-text-dim)' }}>
                  {date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                </span>
                {/* Nothing under the date on a day off — the row itself already
                    says "Not scheduled". */}
                {scheduled && (
                  <span className="text-xs mt-0.5" style={{ color: 'var(--color-text-dim)' }}>
                    {shifts.map(s => `${formatTime(s.start)} – ${formatTime(s.end)}`).join(', ')}
                  </span>
                )}
              </div>

              <div className="flex-1 relative">
                {scheduled ? (
                  <>
                    {/* One bar per shift — a day can have more than one. */}
                    {shifts.map((sh, _i, list) => (
                      <div
                        key={sh.id ?? `${sh.start}-${sh.end}`}
                        className="absolute top-3 bottom-3 rounded select-none"
                        style={{ ...posStyle(sh.start, sh.end), background: 'var(--color-green)', opacity: 0.65 }}
                      >
                        <BarDivider bars={list} bar={sh} />
                      </div>
                    ))}
                    {deskShifts.map((dk, _i, list) => (
                      <div
                        key={dk.id ?? `${dk.start}-${dk.end}`}
                        className="absolute top-3 bottom-3 rounded select-none"
                        style={{ ...posStyle(dk.start, dk.end), background: 'var(--color-bar-desk)', opacity: 0.75, zIndex: 2 }}
                      >
                        <span
                          className="absolute inset-0 flex items-center justify-center pointer-events-none"
                          style={{ fontSize: 9, color: 'var(--color-bar-text)', fontWeight: 600 }}
                        >
                          Desk
                        </span>
                        <BarDivider bars={list} bar={dk} />
                      </div>
                    ))}
                    {vrEnabled && vrShifts.map((v, _i, list) => (
                      <div
                        key={v.id ?? `${v.start}-${v.end}`}
                        className="absolute top-3 bottom-3 rounded select-none"
                        style={{ ...posStyle(v.start, v.end), background: 'var(--color-bar-vr)', opacity: 0.75, zIndex: 3 }}
                      >
                        <span
                          className="absolute inset-0 flex items-center justify-center pointer-events-none"
                          style={{ fontSize: 9, color: 'var(--color-bar-text)', fontWeight: 600 }}
                        >
                          VR
                        </span>
                        <BarDivider bars={list} bar={v} />
                      </div>
                    ))}
                    {oneOnOnes.map((ooo, _i, list) => (
                      <div
                        key={ooo.id ?? `${ooo.start}-${ooo.end}`}
                        className="absolute top-3 bottom-3 rounded select-none"
                        title={oneOnOneLabel(ooo)}
                        style={{ ...posStyle(ooo.start, ooo.end), background: 'var(--color-bar-oneone)', opacity: 0.85, zIndex: 4 }}
                      >
                        <span
                          className="absolute inset-0 flex items-center justify-center pointer-events-none"
                          style={{ fontSize: 9, color: 'var(--color-bar-text)', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', paddingLeft: 6, paddingRight: 6 }}
                        >
                          {oneOnOneLabel(ooo, { short: true })}
                        </span>
                        <BarDivider bars={list} bar={ooo} />
                      </div>
                    ))}
                    {dayEvents.map((evt, _i, list) => {
                      return (
                        <div
                          key={evt.id}
                          className="absolute top-3 bottom-3 rounded select-none"
                          title={`${evt.name} — you're working this`}
                          style={{
                            ...posStyle(evt.start, evt.end),
                            background: 'var(--color-bar-event)',
                            opacity: 0.9,
                            zIndex: 3,
                          }}
                        >
                          <span
                            className="absolute inset-0 flex items-center justify-center pointer-events-none"
                            style={{ fontSize: 10, fontWeight: 600, color: 'var(--color-bar-text)', paddingLeft: 6, paddingRight: 6, whiteSpace: 'nowrap', overflow: 'hidden' }}
                          >
                            {evt.name}
                          </span>
                          <BarDivider bars={list} bar={evt} />
                        </div>
                      );
                    })}
                  </>
                ) : (
                  <div className="absolute inset-0 flex items-center" style={{ paddingLeft: 14 }}>
                    <span className="text-xs italic" style={{ color: 'var(--color-muted)' }}>
                      Not scheduled
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

    </>
  );
}

// ── Events this week ───────────────────────────────────────────────────────────

function MyEventsPanel({ me, weekDays, events }) {
  const myEvents = weekDays.flatMap(date => {
    const dayEvents = getEventsForDate(date, events).filter(e => e.assignedStaff.includes(me.id));
    return dayEvents.map(e => ({ ...e, date }));
  });

  if (myEvents.length === 0) return null;

  return (
    <div className="mt-6">
      <h3 className="text-base font-semibold mb-3" style={{ color: 'var(--color-text)' }}>
        Events This Week
      </h3>
      <div className="flex flex-col gap-3">
        {myEvents.map((evt, i) => (
          <div
            key={i}
            className="p-4 rounded-md border flex justify-between items-start glass-surface"
            style={{ borderColor: 'var(--color-border)' }}
          >
            <div>
              <div className="font-semibold" style={{ color: 'var(--color-text)' }}>{evt.name}</div>
              <div className="text-sm mt-1" style={{ color: 'var(--color-text-dim)' }}>
                {formatTime(evt.start)} – {formatTime(evt.end)}
                {evt.attendees && <span className="ml-2">· {evt.attendees}</span>}
                {evt.notes && <span className="ml-2">· {evt.notes}</span>}
              </div>
            </div>
            <div className="text-sm shrink-0 ml-2" style={{ color: 'var(--color-text)' }}>
              {evt.date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

// Events by Month opens this page on the week of the day that was clicked,
// passed as router state ({ weekOf: 'YYYY-MM-DD' }). Parsed as a local date:
// new Date('YYYY-MM-DD') reads it as UTC midnight, which is the previous day
// anywhere west of Greenwich.
function weekOfFromState(state) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(state?.weekOf ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

export default function MySchedulePage() {
  const { user } = useAuth();
  const { staff, events } = useScheduleContext();
  const me = staff.find(s => s.id === user?.staffId);
  const location = useLocation();

  // The current week, unless the calendar sent us to a particular one.
  const [weekStart, setWeekStart] = useState(() => getWeekStart(weekOfFromState(location.state) ?? new Date()));
  const weekDays = useMemo(() => getWeekDays(weekStart), [weekStart]);

  // Saved schedules for the displayed week, so this page shows what the manager
  // actually published rather than the recurring weekly template.
  // { 'YYYY-MM-DD': staffArray } — dates absent from the map fall back to the
  // template, which is what personForDate does.
  const [savedByDate, setSavedByDate] = useState({});

  useEffect(() => {
    let cancelled = false;
    schedulesApi.getRange(toDateStr(weekDays[0]), toDateStr(weekDays[6]))
      .then(rows => { if (!cancelled) setSavedByDate(buildSavedScheduleMap(rows)); })
      .catch(() => { if (!cancelled) setSavedByDate({}); });
    return () => { cancelled = true; };
  }, [weekDays]);

  const personFor = useMemo(
    () => (date) => personForDate(date, savedByDate, staff, me?.id),
    [savedByDate, staff, me?.id],
  );

  if (!me) {
    return (
      <div className="max-w-xl mx-auto">
        <div
          className="p-6 rounded-md border text-center glass-surface"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <p className="font-semibold mb-1" style={{ color: 'var(--color-text)' }}>Manager Account</p>
          <p className="text-sm mt-1" style={{ color: 'var(--color-text-dim)' }}>
            Manager accounts don't have personal shift assignments.
            Use Daily Schedule to manage the full team.
          </p>
        </div>
      </div>
    );
  }

  // Totals come from the real shifts, so a day with two shifts counts both and
  // a shortened shift counts its actual length.
  const scheduledDays = weekDays.filter(d => (personFor(d)?.shifts?.length ?? 0) > 0);
  const hoursCount    = weekDays.reduce(
    (sum, d) => sum + (personFor(d)?.shifts ?? []).reduce((h, sh) => h + (sh.end - sh.start), 0),
    0
  );
  const eventsCount   = weekDays.reduce(
    (sum, d) => sum + getEventsForDate(d, events).filter(e => e.assignedStaff.includes(me.id)).length,
    0
  );

  function prevWeek() {
    setWeekStart(prev => { const d = new Date(prev); d.setDate(d.getDate() - 7); return d; });
  }
  function nextWeek() {
    setWeekStart(prev => { const d = new Date(prev); d.setDate(d.getDate() + 7); return d; });
  }

  return (
    <div>
      <WeekHeader
        me={me}
        weekDays={weekDays}
        onPrev={prevWeek}
        onNext={nextWeek}
        shiftsCount={scheduledDays.length}
        hoursCount={Math.round(hoursCount * 10) / 10}
        eventsCount={eventsCount}
      />
      <MyScheduleGrid me={me} weekDays={weekDays} events={events} personFor={personFor} />
      <MyEventsPanel me={me} weekDays={weekDays} events={events} />
    </div>
  );
}
