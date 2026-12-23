import { useState, useEffect, useMemo, useRef } from 'react';
import { useScheduleContext } from '../context/ScheduleContext';
import { useAuth } from '../context/AuthContext';
import { formatTime, getStaffForDate, mergeStaffOverrides, toDateStr, getEventsForDate, oneOnOneLabel } from '../utils/scheduleUtils';
import { BarDivider } from '../components/BarDivider';
import { useSettings } from '../context/SettingsContext';
import { StaffFace } from '../components/StaffFace';
import { HOURS_START, HOURS_END } from '../../data/mockData';
import { schedulesApi } from '../utils/api';
import { ArrowLeftIcon } from '../components/ArrowLeftIcon';
import { ArrowRightIcon } from '../components/ArrowRightIcon';
import { useStickyHeader } from '../hooks/useStickyHeader';

const TOTAL_HOURS = HOURS_END - HOURS_START;
const NAME_COL    = 140;
const ROW_H       = 46;

function pct(h) { return `${((h - HOURS_START) / TOTAL_HOURS) * 100}%`; }
function posStyle(start, end) {
  return { left: `${((start - HOURS_START) / TOTAL_HOURS) * 100}%`, width: `${((end - start) / TOTAL_HOURS) * 100}%` };
}

function getMondayOf(date) {
  const d = new Date(date);
  const dow = d.getDay();
  d.setDate(d.getDate() + (dow === 0 ? -6 : 1 - dow));
  return d;
}
function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate() + n); return d; }


function sortByShift(arr) {
  return [...arr].sort((a, b) => {
    const aMin = a.shifts?.length ? Math.min(...a.shifts.map(s => s.start)) : Infinity;
    const bMin = b.shifts?.length ? Math.min(...b.shifts.map(s => s.start)) : Infinity;
    return aMin - bMin;
  });
}

// ── Read-only day box ────────────────────────────────────────────────────────────

function ReadOnlyDayBox({ date, staff, events, currentStaffId }) {
  const { vrEnabled } = useSettings();
  const dow      = date.getDay();
  const isToday  = toDateStr(date) === toDateStr(new Date());
  const dayName  = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dow];
  const monthDay = date.toLocaleDateString('en-US', { month:'short', day:'numeric' });
  const hours    = Array.from({ length: TOTAL_HOURS }, (_, i) => HOURS_START + i);

  // The hour row stays pinned to the top of the window while this day's rows
  // scroll past, then leaves with the last row — same as the manager's view.
  const dayRowsRef  = useRef(null);
  const timeHeadRef = useRef(null);
  useStickyHeader(dayRowsRef, timeHeadRef);

  return (
    <div className="glass-surface" style={{ marginBottom:10, borderRadius:6, border:`1px solid ${isToday?'var(--color-today)':'var(--color-border)'}`, overflow:'hidden' }}>
      {/* Day header */}
      <div style={{ display:'flex', alignItems:'center', gap:8, padding:'6px 10px', background:isToday?'var(--color-today-tint)':'var(--color-muted)', borderBottom:'1px solid var(--color-border)' }}>
        <span style={{ fontSize:13, fontWeight:700, color:isToday?'var(--color-today)':'var(--color-text)' }}>{dayName} · {monthDay}</span>
        {isToday && <span style={{ fontSize:9, fontWeight:600, color:'var(--color-today)', textTransform:'uppercase', letterSpacing:'0.06em', background:'var(--color-today-chip)', padding:'1px 5px', borderRadius:4 }}>Today</span>}
      </div>

      {/* Hour header + staff rows, wrapped so the pinned hour row can't follow
          past this day's last row. */}
      {/* On a narrow screen (a phone) the day keeps a readable width and
          slides sideways, like My Schedule, instead of crushing the timeline.
          The hour row is inside the slide, so it moves with the bars. */}
      <div ref={dayRowsRef} style={{ overflowX:'auto' }}>
      <div style={{ minWidth:900 }}>
      <div ref={timeHeadRef} style={{ display:'flex', borderBottom:'1px solid var(--color-border)', position:'relative', zIndex:15, background:'var(--color-surface)' }}>
        <div style={{ width:NAME_COL, flexShrink:0, padding:'3px 8px', fontSize:10, textTransform:'uppercase', letterSpacing:'0.04em', color:'var(--color-text-dim)', borderRight:'1px solid var(--color-border)' }}>Staff</div>
        <div style={{ flex:1, display:'flex' }}>
          {hours.map((h,hi) => (
            // One hour wide exactly (minWidth 0) and flex-centred, so the label
            // stays centred over its hour even when it's wider than the cell.
            <div key={h} style={{ flex:1, minWidth:0, padding:'3px 0', fontSize:9, display:'flex', justifyContent:'center', whiteSpace:'nowrap', color:'var(--color-text-dim)', borderRight: hi < hours.length-1 ? '1px solid var(--color-border)' : 'none' }}>{formatTime(h)}</div>
          ))}
        </div>
      </div>

      {/* Staff rows — read-only, no drag handles, no resize, no context menu */}
      <div>
        {staff.map((person, i) => {
          const isMe = person.id === currentStaffId;
          return (
          <div key={person.id} style={{ display:'flex', borderBottom: i < staff.length-1 ? '1px solid var(--color-border)' : 'none', opacity: person.shifts?.length>0 ? 1 : 0.38, background: isMe ? 'rgba(33,111,138,0.16)' : undefined }}>
            <div style={{ width:NAME_COL, flexShrink:0, display:'flex', alignItems:'center', gap:4, padding:'0 6px', height:ROW_H, borderRight:'1px solid var(--color-border)' }}>
              <div style={{ width:18, height:18, borderRadius:'50%', background: isMe ? 'var(--color-accent)' : 'var(--color-muted)', color: isMe ? 'white' : 'var(--color-text-dim)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:8, fontWeight:700, flexShrink:0 }}>
                <StaffFace id={person.id} name={person.name} />
              </div>
              <div style={{ minWidth:0, flex:1 }}>
                <div style={{ fontSize:11, fontWeight:600, color: isMe ? 'var(--color-accent)' : 'var(--color-text)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', display:'flex', alignItems:'center', gap:4 }}>
                  <span style={{overflow:'hidden', textOverflow:'ellipsis'}}>{person.name}</span>
                  {isMe && <span style={{ fontSize:8, fontWeight:700, color:'white', background:'var(--color-accent)', padding:'1px 4px', borderRadius:3, flexShrink:0 }}>YOU</span>}
                </div>
                <div style={{ fontSize:9, color:'var(--color-text-dim)', marginTop:1 }}>
                  {person.shifts?.length>0 ? (person.shifts.length===1 ? `${formatTime(person.shifts[0].start)}–${formatTime(person.shifts[0].end)}` : `${person.shifts.length} shifts`) : 'Unscheduled'}
                </div>
              </div>
            </div>
            <div style={{ flex:1, position:'relative', height:ROW_H }}>
              {hours.map(h => h>HOURS_START && <div key={h} style={{position:'absolute',top:0,bottom:0,left:pct(h),width:1,background:'var(--color-border)',opacity:0.4,pointerEvents:'none'}}/>)}

              {(person.shifts??[]).map((sh,_i,list) => (
                <div key={sh.id}
                  style={{position:'absolute',height:24,borderRadius:4,top:'50%',transform:'translateY(-50%)',...posStyle(sh.start,sh.end),background:'var(--color-green)',opacity:0.6}}
                  title={`${person.name}: ${formatTime(sh.start)} – ${formatTime(sh.end)}`}
                >
                  <BarDivider bars={list} bar={sh} />
                </div>
              ))}

              {(person.deskShifts??[]).map((dk,_i,list) => (
                <div key={dk.id}
                  style={{position:'absolute',height:24,borderRadius:4,top:'50%',transform:'translateY(-50%)',...posStyle(dk.start,dk.end),background:'var(--color-bar-desk)',opacity:0.75,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden'}}
                  title={`${person.name}: Desk ${formatTime(dk.start)} – ${formatTime(dk.end)}`}
                >
                  <span style={{fontSize:9,color:'var(--color-bar-text)',fontWeight:600,whiteSpace:'nowrap',pointerEvents:'none'}}>Desk</span>
                  <BarDivider bars={list} bar={dk} />
                </div>
              ))}

              {vrEnabled && (person.vrShifts??[]).map((v,_i,list) => (
                <div key={v.id}
                  style={{position:'absolute',height:24,borderRadius:4,top:'50%',transform:'translateY(-50%)',...posStyle(v.start,v.end),background:'var(--color-bar-vr)',opacity:0.75,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden',zIndex:3}}
                  title={`${person.name}: VR ${formatTime(v.start)} – ${formatTime(v.end)}`}
                >
                  <span style={{fontSize:9,color:'var(--color-bar-text)',fontWeight:600,whiteSpace:'nowrap',pointerEvents:'none'}}>VR</span>
                  <BarDivider bars={list} bar={v} />
                </div>
              ))}

              {(person.oneOnOnes??[]).map((ooo,_i,list) => (
                <div key={ooo.id}
                  style={{position:'absolute',height:24,borderRadius:4,top:'50%',transform:'translateY(-50%)',...posStyle(ooo.start,ooo.end),background:'var(--color-bar-oneone)',opacity:0.85,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden',zIndex:4}}
                  title={`${person.name}: ${oneOnOneLabel(ooo)}`}
                >
                  <span style={{fontSize:9,color:'var(--color-bar-text)',fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',paddingLeft:6,paddingRight:6,pointerEvents:'none'}}>{oneOnOneLabel(ooo,{short:true})}</span>
                  <BarDivider bars={list} bar={ooo} />
                </div>
              ))}

              {events.filter(ev=>ev.assignedStaff.includes(person.id)).map((evt,_i,list) => (
                <div key={evt.id}
                  style={{position:'absolute',height:24,borderRadius:4,top:'50%',transform:'translateY(-50%)',...posStyle(evt.start,evt.end),background:'var(--color-bar-event)',opacity:0.9,display:'flex',alignItems:'center',justifyContent:'center',overflow:'hidden'}}
                  title={evt.name}
                >
                  <span style={{fontSize:10,fontWeight:600,color:'var(--color-bar-text)',whiteSpace:'nowrap',overflow:'hidden',paddingLeft:6,paddingRight:6,pointerEvents:'none'}}>{evt.name}</span>
                  <BarDivider bars={list} bar={evt} />
                </div>
              ))}
            </div>
          </div>
          );
        })}
      </div>
      </div>
      </div>
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default function TeamSchedulePage() {
  const { staff, events, getDaySchedule, setTeamScheduleLoading } = useScheduleContext();
  const { user } = useAuth();
  const [weekStart, setWeekStart] = useState(() => getMondayOf(new Date()));
  // { [dateStr]: staffArray | null } — null means "checked, nothing saved, use template"
  const [savedByKey, setSavedByKey] = useState({});

  const weekDays = useMemo(() => Array.from({ length:7 }, (_,i) => addDays(weekStart,i)), [weekStart]);

  // Fetch all 7 days' saved schedules, driving the sidebar nav spinner: on
  // while any day is still in flight, off once every day has resolved (or the
  // week changes and a new batch starts). Without this, the spinner set the
  // instant the nav link was clicked would never clear.
  useEffect(() => {
    let cancelled = false;
    let pending = weekDays.length;
    setTeamScheduleLoading(true);
    const done = () => { if (!cancelled && --pending === 0) setTeamScheduleLoading(false); };
    weekDays.forEach(date => {
      const key = toDateStr(date);
      schedulesApi.getDay(key)
        .then(saved => { if (!cancelled) setSavedByKey(prev => ({ ...prev, [key]: saved.staff })); })
        .catch(() => { if (!cancelled) setSavedByKey(prev => ({ ...prev, [key]: null })); })
        .finally(done);
    });
    return () => { cancelled = true; };
  }, [weekDays, setTeamScheduleLoading]);

  // Clear the spinner if the user navigates away mid-fetch.
  useEffect(() => () => setTeamScheduleLoading(false), [setTeamScheduleLoading]);

  function staffForDate(date) {
    const key = toDateStr(date);
    const saved = savedByKey[key];
    return saved
      ? sortByShift(mergeStaffOverrides(staff, saved))
      : sortByShift(getStaffForDate(date, getDaySchedule, staff));
  }

  const weekLabel = (() => {
    const s = weekStart.toLocaleDateString('en-US',{month:'short',day:'numeric'});
    const e = weekDays[6].toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
    return `${s} – ${e}`;
  })();

  // The logged-in employee's own scheduled hours across the displayed week,
  // summed from the same per-day data the grid renders (so it always agrees
  // with what they see). Managers have no staffId, so they get nothing.
  const myWeek = (() => {
    if (user?.staffId == null) return null;
    const hours = weekDays.reduce((total, date) => {
      const shifts = staffForDate(date).find(p => p.id === user.staffId)?.shifts ?? [];
      return total + shifts.reduce((sum, s) => sum + (s.end - s.start), 0);
    }, 0);
    return { hours };
  })();

  const fmtHours = h => (Number.isInteger(h) ? `${h}` : h.toFixed(1));

  const navBtn = { padding:'4px 12px', borderRadius:6, border:'1px solid var(--color-border)', background:'var(--color-muted)', color:'var(--color-text)', fontSize:13, cursor:'pointer' };

  return (
    <div style={{ fontFamily:'inherit' }}>
      {/* Wraps rather than overlapping on a narrow screen — the title and hours
          used to be absolutely positioned either side of a centred week nav,
          which takes them out of flow so nothing could push anything aside.
          Matching flex on both sides keeps the nav centred without that.
          On a phone the title and the week nav each get their own centred line,
          and the hours count is left out.
          Sits on the same glass card as My Schedule's header. */}
      <div className="p-4 sm:p-5 rounded-md mb-6 border glass-surface"
        style={{ display:'flex', flexWrap:'wrap', alignItems:'center', gap:10, borderColor:'var(--color-border)' }}>
        <h2 className="w-full text-center lg:w-auto lg:text-left"
          style={{ flex:'1 1 auto', fontSize:18, fontWeight:700, color:'var(--color-text)', margin:0, whiteSpace:'nowrap' }}>
          Everyone's Schedule
        </h2>

        <div className="w-full justify-center lg:w-auto"
          style={{ display:'flex', alignItems:'center', gap:10, flexShrink:0 }}>
          <button onClick={()=>setWeekStart(d=>addDays(d,-7))} style={{ ...navBtn, display:'flex', alignItems:'center', justifyContent:'center' }}><ArrowLeftIcon size={16} /></button>
          <span style={{ fontSize:14, fontWeight:500, color:'var(--color-text)', minWidth:190, textAlign:'center' }}>{weekLabel}</span>
          <button onClick={()=>setWeekStart(d=>addDays(d,7))} style={{ ...navBtn, display:'flex', alignItems:'center', justifyContent:'center' }}><ArrowRightIcon size={16} /></button>
        </div>

        {/* The employee's own hours for this week. Desktop only; `display` lives
            in the classes so the phone can hide it. */}
        <div className="hidden lg:flex" style={{ flex:'1 1 auto', justifyContent:'flex-end', fontSize:18, fontWeight:700, color:'var(--color-accent-bright)', whiteSpace:'nowrap' }}>
          {myWeek ? `${fmtHours(myWeek.hours)} hours` : ''}
        </div>
      </div>

      {weekDays.map(date => {
        const key = toDateStr(date);
        return (
          <ReadOnlyDayBox
            key={key}
            date={date}
            staff={staffForDate(date)}
            events={getEventsForDate(date, events)}
            currentStaffId={user?.staffId}
          />
        );
      })}
    </div>
  );
}
