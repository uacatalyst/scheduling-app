import React, { useState, useEffect, useRef, useMemo, useCallback, useImperativeHandle } from 'react';
import { useScheduleContext } from '../context/ScheduleContext';
import { useTemplates } from '../context/TemplatesContext';
import { useDragAutoScroll } from '../hooks/useDragAutoScroll';
import { useStickyHeader } from '../hooks/useStickyHeader';
import { buildAlerts, formatTime, removeShiftAndSweep, sweepDutiesAfterResize, clearDaySchedule, withRangeStart, newShiftAt, hourAtPointer, editStampOf, describeEditStamp, formatEditTime, getEventsForDate, stretchShiftsToCoverEvents, mergeStaffShifts, buildSavedScheduleMap, deskBoundsFor, vrBoundsFor, dutyBoundsFor, oneOnOneLabel, snapStep, STEP, MIN_BAR_LEN, timeSteps, EVENT_MIN_LEN } from '../utils/scheduleUtils';
import { HOURS_START, HOURS_END, EVENT_TYPES } from '../../data/mockData';
// Availability comes from ScheduleContext (backed by the database), not from a
// hardcoded file — see the note on `availability` in hooks/useSchedule.js.
import { schedulesApi, isConflict } from '../utils/api';
import { ApplyTemplateCalendarModal } from '../components/ApplyTemplateCalendarModal';
import { RangeCalendar } from '../components/RangeCalendar';
import { ArrowLeftIcon } from '../components/ArrowLeftIcon';
import { ArrowRightIcon } from '../components/ArrowRightIcon';
import { DeleteIcon } from '../components/DeleteIcon';
import { ContextMenu } from '../components/ContextMenu';
import { BarColorPicker } from '../components/BarColorPicker';
// Hidden for now — see the header below. Kept so it can come straight back.
// import { VrToggle } from '../components/VrToggle';
import { RippleButton } from '../components/RippleButton';
import { useSettings } from '../context/SettingsContext';
import { eventFields, onlyShownFields } from '../utils/eventCategory';
import { StaffFace } from '../components/StaffFace';
import { StaffNeededInput } from '../components/StaffNeededInput';

const TOTAL_HOURS = HOURS_END - HOURS_START;
const NAME_COL    = 140;
const ROW_H       = 46;
const ALL_DAYS    = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TIME_STEPS = timeSteps(HOURS_START, HOURS_END);

// ── Utilities ──────────────────────────────────────────────────────────────────
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate() + n); return d; }
function toDateStr(date)  { return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`; }

function getMondayOf(date) {
  const d = new Date(date);
  const dow = d.getDay();
  d.setDate(d.getDate() + (dow === 0 ? -6 : 1 - dow));
  return d;
}

function normalizeStaff(s) {
  const shifts = s.shifts ?? (s.shiftStart != null ? [{ id: `s${s.id}-0`, start: s.shiftStart, end: s.shiftEnd }] : []);
  const deskShifts = s.deskShifts ?? (s.deskStart != null ? [{ id: `d${s.id}-0`, start: s.deskStart, end: s.deskEnd }] : []);
  const vrShifts = s.vrShifts ?? (s.vrStart != null ? [{ id: `v${s.id}-0`, start: s.vrStart, end: s.vrEnd }] : []);
  // No legacy scalar pair — 1-1s only ever existed as an array.
  const oneOnOnes = s.oneOnOnes ?? [];
  return { ...s, shifts, deskShifts, vrShifts, oneOnOnes, scheduled: shifts.length > 0 };
}

function blankStaff(s) {
  return normalizeStaff({ ...s, shifts: [], deskShifts: [], vrShifts: [], oneOnOnes: [], scheduled: false, shiftStart: null, shiftEnd: null, deskStart: null, deskEnd: null, vrStart: null, vrEnd: null });
}

function sortByShift(arr) {
  return [...arr].sort((a, b) => {
    const aMin = a.shifts?.length ? Math.min(...a.shifts.map(s => s.start)) : Infinity;
    const bMin = b.shifts?.length ? Math.min(...b.shifts.map(s => s.start)) : Infinity;
    return aMin - bMin;
  });
}

// Merge live staff identity/metadata (name, maxHoursPerWeek, etc.) with a saved/
// cached/template shift override list. Staff removed from the roster since the
// override was captured are dropped; staff added since show up blank/unscheduled;
// everyone else keeps their saved shifts but current live metadata.
function mergeStaffOverrides(liveStaff, overrides) {
  const overrideMap = new Map((overrides ?? []).map(s => [s.id, s]));
  return liveStaff.map(person => {
    const override = overrideMap.get(person.id);
    if (!override) return blankStaff(person);
    const { shifts, deskShifts, vrShifts, oneOnOnes } = normalizeStaff(override);
    return normalizeStaff({ ...person, shifts, deskShifts, vrShifts, oneOnOnes });
  });
}

// A date with no saved schedule has nobody on it. This used to fall back to the
// hardcoded weeklyTemplates seed, so an unsaved day briefly rendered invented
// shifts against real names before the fetch landed and replaced them.
function getStaffForDate(date, getDaySchedule, allStaff) {
  const saved = getDaySchedule(toDateStr(date)) ?? getDaySchedule(date.toDateString());
  return sortByShift(mergeStaffOverrides(allStaff, saved ?? []));
}


// Content signature of a day's events, so a DayEditor can be memoized against
// event *content* rather than array identity (getEventsForDate returns a fresh
// array every render). Used by DayEditor's memo comparator below.
function eventsSig(dayEvents) {
  return dayEvents.map(e => `${e.id}:${e.start}:${e.end}:${e.name}:${e.type}:${e.staffNeeded}:${e.assignedStaff.join(',')}`).join('|');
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

function pct(h) { return `${((h - HOURS_START) / TOTAL_HOURS) * 100}%`; }
function posStyle(start, end) {
  return { left: `${((start-HOURS_START)/TOTAL_HOURS)*100}%`, width: `${((end-start)/TOTAL_HOURS)*100}%` };
}

// Hour grid lines depend only on module constants — compute once so the value is
// reference-stable and doesn't defeat StaffRow memoization.
const HOURS      = Array.from({ length: TOTAL_HOURS }, (_, i) => HOURS_START + i);
// The :30 marks only — whole hours have their own, stronger line.
const HALF_HOURS = Array.from({ length: TOTAL_HOURS }, (_, i) => HOURS_START + i + 0.5);

// ── Shared sub-components ──────────────────────────────────────────────────────

// Compact per-day events list — same info as the Daily view's Special Events
// panel (name, time, staff-fill count, delete) minus the assigned-staff chips
// and the Add Event button, since the weekly grid is already dense.
function DayEventsList({ events, staff, onDelete }) {
  if (events.length === 0) return null;
  return (
    <div style={{ padding:'6px 10px', borderTop:'1px solid var(--color-border)', display:'flex', flexDirection:'column', gap:4 }}>
      <div style={{ fontSize:10, fontWeight:600, textTransform:'uppercase', letterSpacing:'0.05em', color:'var(--color-text-dim)' }}>Special Events</div>
      {events.map(evt => {
        const assignedCount = staff.filter(s => evt.assignedStaff.includes(s.id)).length;
        const filled = assignedCount >= evt.staffNeeded;
        return (
          <div key={evt.id} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:6, padding:'3px 8px', borderRadius:6, background:'var(--color-bar-event-fill)', border:'1px solid var(--color-bar-event-border)' }}>
            <div style={{ display:'flex', alignItems:'center', gap:6, minWidth:0, flex:1 }}>
              <span style={{ fontSize:11, fontWeight:600, color:'var(--color-text)', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{evt.name}</span>
              <span style={{ fontSize:9, color:'var(--color-text-dim)', flexShrink:0 }}>{formatTime(evt.start)}–{formatTime(evt.end)}</span>
            </div>
            <div style={{ display:'flex', alignItems:'center', gap:5, flexShrink:0 }}>
              <span style={{ fontSize:9, fontWeight:600, padding:'1px 5px', borderRadius:4, background: filled ? '#1a2a1a' : '#2a1010', color: filled ? '#6ab888' : '#f07070' }}>
                {assignedCount}/{evt.staffNeeded}
              </span>
              <button onClick={() => onDelete(evt)} title="Delete event"
                style={{ fontSize:10, lineHeight:1, padding:'2px 5px', borderRadius:4, cursor:'pointer', background:'transparent', color:'var(--color-red)', border:'1px solid var(--color-red)', display:'flex', alignItems:'center' }}>
                <DeleteIcon size={12} />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DragChip({ label, isActive, color, borderColor, bg, icon, onDragStart, onDragEnd }) {
  return (
    <div draggable onDragStart={onDragStart} onDragEnd={onDragEnd} title={label}
      style={{ display:'flex', alignItems:'center', gap:5, padding:'4px 9px', borderRadius:4, border:`1px dashed ${isActive ? color : borderColor}`, color: isActive ? color : 'var(--color-text-dim)', background: isActive ? bg : 'transparent', cursor:'grab', fontSize:11, fontWeight:500, userSelect:'none', maxWidth:140 }}>
      <span style={{ pointerEvents:'none' }}>{icon}</span>
      <span style={{ pointerEvents:'none', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{label}</span>
    </div>
  );
}


function TimeSelect({ value, onChange, min, max }) {
  const opts = TIME_STEPS.filter(t => t >= (min ?? HOURS_START) && t <= (max ?? HOURS_END));
  return (
    <select value={value} onChange={e => onChange(parseFloat(e.target.value))}
      style={{ width:'100%', padding:'6px 8px', borderRadius:6, fontSize:13, background:'var(--color-muted)', border:'1px solid var(--color-border)', color:'var(--color-text)' }}>
      {opts.map(t => <option key={t} value={t}>{formatTime(t)}</option>)}
    </select>
  );
}

function EditModal({ target, orderedStaff, dayEvents, onSave, onClose }) {
  const [form, setForm] = useState(() => {
    if (target.type === 'shift') { const sh = target.isNew ? target : orderedStaff[target.staffIndex].shifts[target.shiftIndex]; return { shiftStart: sh.start, shiftEnd: sh.end }; }
    if (target.type === 'desk')  { const dk = orderedStaff[target.staffIndex].deskShifts[target.deskIndex]; return { deskStart: dk.start, deskEnd: dk.end }; }
    if (target.type === 'vr')    { const v = orderedStaff[target.staffIndex].vrShifts[target.vrIndex]; return { vrStart: v.start, vrEnd: v.end }; }
    if (target.type === 'oneOnOne') { const o = orderedStaff[target.staffIndex].oneOnOnes[target.oneOnOneIndex]; return { oooKind: o.kind ?? '', oooWith: o.withWhom ?? '', oooStart: o.start, oooEnd: o.end }; }
    const evt = dayEvents.find(e => e.id === target.eventId);
    return { name: evt?.name||'', type: evt?.type||'program', start: evt?.start||9, end: evt?.end||10, staffNeeded: evt?.staffNeeded||1, notes: evt?.notes||'', attendees: evt?.attendees||'', category: evt?.category??null, repeating: !!evt?.repeating, repeatFrom: evt?.repeatFrom??null, repeatUntil: evt?.repeatUntil??null, days: evt?.days??[] };
  });
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const title = target.type === 'shift' ? (target.isNew ? 'New Shift' : 'Edit Shift') : target.type === 'desk' ? 'Edit Desk Shift' : target.type === 'vr' ? 'Edit VR Shift' : target.type === 'oneOnOne' ? 'Edit 1-1' : 'Edit Event';
  const staffName = (target.type === 'shift' || target.type === 'desk' || target.type === 'vr' || target.type === 'oneOnOne') ? orderedStaff[target.staffIndex]?.name : null;
  const fl = { display:'block', fontSize:12, color:'var(--color-text-dim)', marginBottom:4 };
  const ti = { width:'100%', padding:'6px 8px', borderRadius:6, fontSize:13, boxSizing:'border-box', background:'var(--color-muted)', border:'1px solid var(--color-border)', color:'var(--color-text)' };
  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center" style={{ background:'rgba(0,0,0,0.6)' }} onClick={onClose}>
      <div className="w-full max-w-sm mx-4 rounded-xl border p-5" style={{ background:'var(--color-surface)', borderColor:'var(--color-border)', boxShadow:'0 8px 32px rgba(0,0,0,0.5)' }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-bold" style={{ color:'var(--color-text)' }}>{title}</h3>
            {staffName && <p className="text-xs mt-0.5" style={{ color:'var(--color-text-dim)' }}>{staffName}</p>}
          </div>
          <button onClick={onClose} style={{ background:'none', border:'none', color:'var(--color-text-dim)', cursor:'pointer', fontSize:18 }}>✕</button>
        </div>
        <div className="flex flex-col gap-3">
          {target.type === 'shift' && (<>
            <div><label style={fl}>Shift Start</label><TimeSelect value={form.shiftStart} onChange={v=>setForm(f=>{const r=withRangeStart({start:f.shiftStart,end:f.shiftEnd},v);return {...f,shiftStart:r.start,shiftEnd:r.end};})} max={HOURS_END-MIN_BAR_LEN}/></div>
            <div><label style={fl}>Shift End</label><TimeSelect value={form.shiftEnd} onChange={v=>setForm(f=>({...f,shiftEnd:Math.max(v,f.shiftStart+MIN_BAR_LEN)}))} min={form.shiftStart+MIN_BAR_LEN}/></div>
          </>)}
          {target.type === 'desk' && (<>
            <div><label style={fl}>Desk Start</label><TimeSelect value={form.deskStart} onChange={v=>setForm(f=>({...f,deskStart:Math.min(v,f.deskEnd-MIN_BAR_LEN)}))} max={form.deskEnd-MIN_BAR_LEN}/></div>
            <div><label style={fl}>Desk End</label><TimeSelect value={form.deskEnd} onChange={v=>setForm(f=>({...f,deskEnd:Math.max(v,f.deskStart+MIN_BAR_LEN)}))} min={form.deskStart+MIN_BAR_LEN}/></div>
          </>)}
          {target.type === 'vr' && (<>
            <div><label style={fl}>VR Start</label><TimeSelect value={form.vrStart} onChange={v=>setForm(f=>({...f,vrStart:Math.min(v,f.vrEnd-MIN_BAR_LEN)}))} max={form.vrEnd-MIN_BAR_LEN}/></div>
            <div><label style={fl}>VR End</label><TimeSelect value={form.vrEnd} onChange={v=>setForm(f=>({...f,vrEnd:Math.max(v,f.vrStart+MIN_BAR_LEN)}))} min={form.vrStart+MIN_BAR_LEN}/></div>
          </>)}
          {target.type === 'oneOnOne' && (<>
            {/* Both free text: the type of 1-1, and who it's with. Either may be
                left blank — a 1-1 is created by dropping it on the grid and
                labelled afterwards, so a half-filled one has to be saveable. */}
            <div><label style={fl}>Type of 1-1</label><input type="text" autoFocus maxLength={200} value={form.oooKind} onChange={e=>setForm(f=>({...f,oooKind:e.target.value}))} placeholder="e.g. Embroidery, Laser, CNC" style={ti}/></div>
            <div><label style={fl}>1-1 with</label><input type="text" maxLength={200} value={form.oooWith} onChange={e=>setForm(f=>({...f,oooWith:e.target.value}))} placeholder="Who the 1-1 is with" style={ti}/></div>
            <div style={{fontSize:11,color:'var(--color-text-dim)',marginTop:-4}}>
              Shows on the bar as <strong style={{color:'var(--color-text)'}}>{oneOnOneLabel({kind:form.oooKind,withWhom:form.oooWith},{short:true})}</strong>
              {' — '}{oneOnOneLabel({kind:form.oooKind,withWhom:form.oooWith})} on hover
            </div>
            <div className="flex gap-3">
              <div className="flex-1"><label style={fl}>Start</label><TimeSelect value={form.oooStart} onChange={v=>setForm(f=>({...f,oooStart:Math.min(v,f.oooEnd-MIN_BAR_LEN)}))} max={form.oooEnd-MIN_BAR_LEN}/></div>
              <div className="flex-1"><label style={fl}>End</label><TimeSelect value={form.oooEnd} onChange={v=>setForm(f=>({...f,oooEnd:Math.max(v,f.oooStart+MIN_BAR_LEN)}))} min={form.oooStart+MIN_BAR_LEN}/></div>
            </div>
          </>)}
          {target.type === 'event' && (<>
            <div><label style={fl}>Event Name</label><input type="text" value={form.name} onChange={e=>setForm(f=>({...f,name:e.target.value}))} style={ti}/></div>
            {/* Only the fields this kind of event has (utils/eventCategory.js). */}
            {eventFields(form.category).type && <div><label style={fl}>Type</label><select value={form.type} onChange={e=>setForm(f=>({...f,type:e.target.value}))} style={ti}>{EVENT_TYPES.map(t=><option key={t} value={t}>{t[0].toUpperCase()+t.slice(1)}</option>)}</select></div>}
            <div className="flex gap-3">
              <div className="flex-1"><label style={fl}>Start</label><TimeSelect value={form.start} onChange={v=>setForm(f=>({...f,start:Math.min(v,f.end-EVENT_MIN_LEN)}))} max={form.end-EVENT_MIN_LEN}/></div>
              <div className="flex-1"><label style={fl}>End</label><TimeSelect value={form.end} onChange={v=>setForm(f=>({...f,end:Math.max(v,f.start+EVENT_MIN_LEN)}))} min={form.start+EVENT_MIN_LEN}/></div>
            </div>
            <div><label style={fl}>Staff Needed</label><StaffNeededInput value={form.staffNeeded} onChange={n=>setForm(f=>({...f,staffNeeded:n}))} style={ti}/></div>
            {eventFields(form.category).attendees && <div><label style={fl}>Number/Type of Attendees</label><input value={form.attendees} maxLength={200} onChange={e=>setForm(f=>({...f,attendees:e.target.value}))} style={ti}/></div>}
            {eventFields(form.category).details && <div><label style={fl}>Details</label><textarea value={form.notes} onChange={e=>setForm(f=>({...f,notes:e.target.value}))} rows={2} style={{...ti,resize:'none'}}/></div>}
            {/* Only single-date events can repeat weekly. */}
            {eventFields(form.category).repeat && (<>
            <label className="flex items-center gap-2 select-none"
              style={{ cursor: (form.days?.length ?? 0) > 1 ? 'not-allowed' : 'pointer', opacity: (form.days?.length ?? 0) > 1 ? 0.5 : 1 }}>
              <input type="checkbox" disabled={(form.days?.length ?? 0) > 1} checked={form.repeating && (form.days?.length ?? 0) <= 1}
                onChange={e=>setForm(f=>({...f,repeating:e.target.checked,...(e.target.checked?{}:{repeatFrom:null,repeatUntil:null})}))}
                style={{ width:15, height:15, accentColor:'var(--color-accent)', cursor:(form.days?.length ?? 0) > 1 ? 'not-allowed' : 'pointer' }}/>
              <span className="text-sm" style={{ color:'var(--color-text-dim)' }}>Repeats weekly</span>
            </label>
            {(form.days?.length ?? 0) > 1 && (
              <p style={{fontSize:11,color:'var(--color-text-dim)',marginTop:-6}}>
                This event has {form.days.length} dates — repetition is only available for single-date events
              </p>
            )}
            {form.repeating && (form.days?.length ?? 0) <= 1 && (<div>
              <label style={fl}>How long should it repeat?</label>
              <RangeCalendar from={form.repeatFrom} until={form.repeatUntil}
                onChange={({from,until})=>setForm(f=>({...f,repeatFrom:from,repeatUntil:until}))}
                highlightDow={form.days?.[0] ? new Date(form.days[0]+'T00:00:00').getDay() : undefined}/>
              <p style={{fontSize:11,color:'var(--color-text-dim)',marginTop:6}}>Leave empty to repeat indefinitely</p>
            </div>)}
            </>)}
          </>)}
        </div>
        <div className="flex gap-2 mt-5 justify-end">
          <button onClick={onClose} style={{ padding:'7px 16px', borderRadius:8, fontSize:13, cursor:'pointer', background:'var(--color-muted)', color:'var(--color-text-dim)', border:'1px solid var(--color-border)' }}>Cancel</button>
          <button onClick={()=>onSave(form)} style={{ padding:'7px 16px', borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer', background:'var(--color-button)', color:'var(--color-button-text)', border:'none' }}>Save Changes</button>
        </div>
      </div>
    </div>
  );
}

function WarningModal({ title, message, confirmLabel, onConfirm, onCancel }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-[9998] flex items-center justify-center" style={{ background:'rgba(0,0,0,0.6)' }} onClick={onCancel}>
      <div className="w-full max-w-sm mx-4 rounded-xl border p-5" style={{ background:'var(--color-surface)', borderColor:'var(--color-border)', boxShadow:'0 8px 32px rgba(0,0,0,0.5)' }} onClick={e=>e.stopPropagation()}>
        <div className="flex items-start gap-3 mb-4">
          <span style={{ fontSize:22, lineHeight:1.2 }}>⚠️</span>
          <div>
            <h3 className="text-base font-bold" style={{ color:'var(--color-text)' }}>{title}</h3>
            <p className="text-sm mt-1.5 leading-snug" style={{ color:'var(--color-text-dim)' }}>
              {message}
            </p>
          </div>
        </div>
        <div className="flex gap-2 justify-end">
          <button onClick={onCancel} style={{ padding:'7px 16px', borderRadius:8, fontSize:13, cursor:'pointer', background:'var(--color-muted)', color:'var(--color-text-dim)', border:'1px solid var(--color-border)' }}>Cancel</button>
          <button onClick={onConfirm} style={{ padding:'7px 16px', borderRadius:8, fontSize:13, fontWeight:600, cursor:'pointer', background:'var(--color-button)', color:'var(--color-button-text)', border:'none' }}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

// ── StaffRow ────────────────────────────────────────────────────────────────────
// One timeline row, memoized so a shift resize (which only mutates ONE person's
// object) re-renders just that row instead of all 15. Handlers are reached through
// a stable ref (`handlers`) so DayEditor recreating them each render doesn't break
// the memo; every other prop is sliced per-row so it stays reference-stable unless
// this row's data actually changed.
const StaffRow = React.memo(function StaffRow({
  person, rowIndex, isLast, finalized,
  // Resolved by the parent rather than looked up here, so this stays a plain
  // memoized row and no longer needs `dow` at all. The array is
  // reference-stable for a given person/day, so shallow memo still holds.
  availBlocks,
  preview, isHover, activeDragType, draggingBarInfo, activeBar, dayEvents, handlers,
}) {
  const h = handlers.current;
  // Read from context rather than a prop: a settings change has to reach these
  // rows even though the memo comparator above doesn't know about it, and a
  // context update bypasses React.memo, which is exactly what's wanted.
  const { vrEnabled } = useSettings();
  const currentDragT = activeDragType ?? draggingBarInfo?.type;
  const tbHighlight  = activeDragType==='shift'
    ? { background:'rgba(74,124,94,0.15)', borderColor:'var(--color-green)' }
    : activeDragType==='vr'
      ? { background:'var(--color-bar-vr-fill-soft)', borderColor:'var(--color-bar-vr-bright)' }
    : activeDragType==='desk'
      ? { background:'var(--color-bar-desk-fill-soft)', borderColor:'var(--color-bar-desk-bright)' }
    : activeDragType==='oneOnOne'
      ? { background:'var(--color-bar-oneone-fill-soft)', borderColor:'var(--color-bar-oneone-bright)' }
      : { background:'var(--color-bar-event-fill-soft)', borderColor:'var(--color-bar-event-bright)' };

  return (
    <div style={{ display:'flex', borderBottom: !isLast ? '1px solid var(--color-border)' : 'none', opacity: person.shifts.length>0 ? 1 : 0.38, transition:'opacity 0.15s' }}>
      {/* Name */}
      <div style={{ width:NAME_COL, flexShrink:0, display:'flex', alignItems:'center', gap:4, padding:'0 6px', height:ROW_H, borderRight:'1px solid var(--color-border)' }}
        onContextMenu={e=>{ if(!e.defaultPrevented&&!finalized&&person.shifts.length===0){ e.preventDefault(); h.handleNewShiftContextMenu(rowIndex, null); } }}>
        <div style={{ width:18, height:18, borderRadius:'50%', background:'var(--color-muted)', color:'var(--color-text-dim)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:8, fontWeight:700, flexShrink:0 }}>
          <StaffFace id={person.id} name={person.name} />
        </div>
        <div style={{ minWidth:0, flex:1 }}>
          <div style={{ fontSize:11, fontWeight:600, color:'var(--color-text)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{person.name}</div>
          <div style={{ fontSize:9, color:'var(--color-text-dim)', marginTop:1 }}>
            {person.shifts.length>0 ? (person.shifts.length===1 ? `${formatTime(person.shifts[0].start)}–${formatTime(person.shifts[0].end)}` : `${person.shifts.length} shifts`) : 'Unscheduled'}
          </div>
        </div>
      </div>
      {/* Timeline */}
      <div data-timeline="true" style={{ flex:1, position:'relative', height:ROW_H }}
        onContextMenu={e=>{ if(!e.defaultPrevented&&!finalized&&person.shifts.length===0){ e.preventDefault(); h.handleNewShiftContextMenu(rowIndex, hourAtPointer(e, e.currentTarget)); } }}
        onDragOver={e=>{
          const hasT=!!activeDragType; const hasB=!!draggingBarInfo;
          if(!hasT&&!hasB) return; e.preventDefault(); e.stopPropagation();
          if(hasT) h.handleTimelineDragOver(e,rowIndex); if(hasB) h.handleBarDragOver(e,rowIndex);
        }}
        onDrop={e=>{
          const hasT=!!activeDragType; const hasB=!!draggingBarInfo;
          if(!hasT&&!hasB) return; e.preventDefault(); e.stopPropagation();
          if(hasT) h.handleTimelineDrop(rowIndex); if(hasB) h.handleBarDrop(e,rowIndex);
        }}
      >
        {/* Grid lines */}
        {HOURS.map(hr => hr>HOURS_START && <div key={hr} style={{position:'absolute',top:0,bottom:0,left:pct(hr),width:1,background:'rgba(255,255,255,0.13)',pointerEvents:'none'}}/>)}
        {HALF_HOURS.map(hr => <div key={hr} style={{position:'absolute',top:0,bottom:0,left:pct(hr),width:1,background:'rgba(255,255,255,0.05)',pointerEvents:'none'}}/>)}

        {/* Availability */}
        {availBlocks.map((blk,bi) => (
          <div key={`av-${bi}`} style={{position:'absolute',top:0,bottom:0,...posStyle(blk.start,blk.end),background:'rgba(96,165,250,0.10)',border:'1px solid rgba(96,165,250,0.22)',borderRadius:4,zIndex:0,pointerEvents:'none'}}/>
        ))}

        {/* Toolbar drop highlight */}
        {activeDragType&&activeDragType!=='event'&&isHover && (
          <div style={{position:'absolute',inset:0,borderRadius:4,...tbHighlight,border:'1px dashed',zIndex:20,pointerEvents:'none'}}/>
        )}

        {/* Preview ghost — positioned via transform (translateX) so moving it each
            frame is a compositor-only update, not a layout pass. Width is the drag's
            fixed duration, so it stays constant during a drag and doesn't re-layout;
            only translateX changes tick-to-tick. (No scaleX, which would distort the
            dashed border.) */}
        {preview&&preview.start!==null && (
          <div style={{position:'absolute',pointerEvents:'none',borderRadius:4,top:(ROW_H-26)/2,left:0,height:26,width:`${((preview.end-preview.start)/TOTAL_HOURS)*100}%`,transform:`translateX(${((preview.start-HOURS_START)/(preview.end-preview.start))*100}%)`,background:preview.valid?(currentDragT==='shift'?'rgba(74,124,94,0.35)':currentDragT==='desk'?'var(--color-bar-desk-fill-strong)':currentDragT==='vr'?'var(--color-bar-vr-fill-strong)':currentDragT==='oneOnOne'?'var(--color-bar-oneone-fill-strong)':'var(--color-bar-event-fill-strong)'):'rgba(200,64,64,0.25)',border:`2px dashed ${preview.valid?(currentDragT==='shift'?'var(--color-green)':currentDragT==='desk'?'var(--color-bar-desk-bright)':currentDragT==='vr'?'var(--color-bar-vr-bright)':currentDragT==='oneOnOne'?'var(--color-bar-oneone-bright)':'var(--color-bar-event-bright)'):'var(--color-red)'}`,zIndex:22}}/>
        )}

        {/* Shift bars */}
        {person.shifts.map((sh,shIdx) => {
          const isAct=activeBar?.type==='shift'&&activeBar?.staffIndex===rowIndex&&activeBar?.shiftIndex===shIdx;
          const isDrg=draggingBarInfo?.type==='shift'&&draggingBarInfo?.staffIndex===rowIndex&&draggingBarInfo?.shiftIndex===shIdx;
          return (
            <div key={sh.id} draggable={!finalized}
              style={{position:'absolute',height:24,borderRadius:4,overflow:'hidden',userSelect:'none',top:'50%',transform:'translateY(-50%)',...posStyle(sh.start,sh.end),background:'var(--color-green)',opacity:isDrg?0.3:isAct?0.85:0.6,cursor:finalized?'default':'grab',boxShadow:isAct?'0 0 0 2px var(--color-green)':'none',zIndex:isAct?10:1}}
              onDragStart={e=>{e.stopPropagation();!finalized&&h.handleShiftBarDragStart(e,rowIndex,shIdx);}}
              onDragEnd={h.handleBarDragEnd}
              onContextMenu={e=>{e.preventDefault();!finalized&&h.handleBarContextMenu(e,{type:'shift',staffIndex:rowIndex,shiftIndex:shIdx});}}>
              {!finalized&&<div style={{position:'absolute',left:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.18)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleBarMouseDown(e,rowIndex,shIdx,'left');}}/>}
              {!finalized&&<div style={{position:'absolute',right:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.18)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleBarMouseDown(e,rowIndex,shIdx,'right');}}/>}
            </div>
          );
        })}

        {/* Desk bars */}
        {person.deskShifts.map((dk,di) => {
          const isAct=activeBar?.type==='desk'&&activeBar?.staffIndex===rowIndex&&activeBar?.deskIndex===di;
          const isDrg=draggingBarInfo?.type==='desk'&&draggingBarInfo?.staffIndex===rowIndex&&draggingBarInfo?.deskIndex===di;
          return (
            <div key={dk.id} draggable={!finalized}
              style={{position:'absolute',height:24,borderRadius:4,overflow:'hidden',userSelect:'none',top:'50%',transform:'translateY(-50%)',...posStyle(dk.start,dk.end),background:'var(--color-bar-desk)',opacity:isDrg?0.3:isAct?1:0.75,cursor:finalized?'default':'grab',boxShadow:isAct?'0 0 0 2px var(--color-bar-desk-bright)':'none',zIndex:isAct?10:2}}
              onDragStart={e=>{e.stopPropagation();!finalized&&h.handleDeskBarDragStart(e,rowIndex,di);}}
              onDragEnd={h.handleBarDragEnd}
              onContextMenu={e=>{e.preventDefault();!finalized&&h.handleBarContextMenu(e,{type:'desk',staffIndex:rowIndex,deskIndex:di});}}>
              {!finalized&&<div style={{position:'absolute',left:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleDeskBarMouseDown(e,rowIndex,di,'left');}}/>}
              <span style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',fontSize:9,color:'white',fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',paddingLeft:10,paddingRight:10,pointerEvents:'none'}}>Desk</span>
              {!finalized&&<div style={{position:'absolute',right:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleDeskBarMouseDown(e,rowIndex,di,'right');}}/>}
            </div>
          );
        })}

        {/* VR bars — same behaviour as desk, different post. Higher z-index so
            that on the overlap the alerts flag, this stays clickable. */}
        {vrEnabled && person.vrShifts.map((v,vi) => {
          const isAct=activeBar?.type==='vr'&&activeBar?.staffIndex===rowIndex&&activeBar?.vrIndex===vi;
          const isDrg=draggingBarInfo?.type==='vr'&&draggingBarInfo?.staffIndex===rowIndex&&draggingBarInfo?.vrIndex===vi;
          return (
            <div key={v.id} draggable={!finalized}
              style={{position:'absolute',height:24,borderRadius:4,overflow:'hidden',userSelect:'none',top:'50%',transform:'translateY(-50%)',...posStyle(v.start,v.end),background:'var(--color-bar-vr)',opacity:isDrg?0.3:isAct?1:0.75,cursor:finalized?'default':'grab',boxShadow:isAct?'0 0 0 2px var(--color-bar-vr-bright)':'none',zIndex:isAct?10:3}}
              onDragStart={e=>{e.stopPropagation();!finalized&&h.handleVrBarDragStart(e,rowIndex,vi);}}
              onDragEnd={h.handleBarDragEnd}
              onContextMenu={e=>{e.preventDefault();!finalized&&h.handleBarContextMenu(e,{type:'vr',staffIndex:rowIndex,vrIndex:vi});}}>
              {!finalized&&<div style={{position:'absolute',left:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleVrBarMouseDown(e,rowIndex,vi,'left');}}/>}
              <span style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',fontSize:9,color:'white',fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',paddingLeft:10,paddingRight:10,pointerEvents:'none'}}>VR</span>
              {!finalized&&<div style={{position:'absolute',right:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleVrBarMouseDown(e,rowIndex,vi,'right');}}/>}
            </div>
          );
        })}

        {/* 1-1 bars — a meeting inside a shift rather than a staffed post, so
            unlike desk and VR nothing requires one and any number of people can
            be in one at once. Placement still avoids the other in-shift bars
            because they all share this vertical band. */}
        {(person.oneOnOnes ?? []).map((ooo,oi) => {
          const isAct=activeBar?.type==='oneOnOne'&&activeBar?.staffIndex===rowIndex&&activeBar?.oneOnOneIndex===oi;
          const isDrg=draggingBarInfo?.type==='oneOnOne'&&draggingBarInfo?.staffIndex===rowIndex&&draggingBarInfo?.oneOnOneIndex===oi;
          return (
            <div key={ooo.id} draggable={!finalized} title={oneOnOneLabel(ooo)}
              style={{position:'absolute',height:24,borderRadius:4,overflow:'hidden',userSelect:'none',top:'50%',transform:'translateY(-50%)',...posStyle(ooo.start,ooo.end),background:'var(--color-bar-oneone)',opacity:isDrg?0.3:isAct?1:0.85,cursor:finalized?'default':'grab',boxShadow:isAct?'0 0 0 2px var(--color-bar-oneone-bright)':'none',zIndex:isAct?10:4}}
              onDragStart={e=>{e.stopPropagation();!finalized&&h.handleOneOnOneBarDragStart(e,rowIndex,oi);}}
              onDragEnd={h.handleBarDragEnd}
              onContextMenu={e=>{e.preventDefault();!finalized&&h.handleBarContextMenu(e,{type:'oneOnOne',staffIndex:rowIndex,oneOnOneIndex:oi});}}>
              {!finalized&&<div style={{position:'absolute',left:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleOneOnOneBarMouseDown(e,rowIndex,oi,'left');}}/>}
              <span style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',fontSize:9,color:'var(--color-bar-text)',fontWeight:600,whiteSpace:'nowrap',overflow:'hidden',paddingLeft:10,paddingRight:10,pointerEvents:'none'}}>{oneOnOneLabel(ooo,{short:true})}</span>
              {!finalized&&<div style={{position:'absolute',right:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleOneOnOneBarMouseDown(e,rowIndex,oi,'right');}}/>}
            </div>
          );
        })}

        {/* Event bars */}
        {dayEvents.filter(ev=>ev.assignedStaff.includes(person.id)).map(evt => {
          const isAct=activeBar?.type==='event'&&activeBar?.eventId===evt.id;
          const isDrg=draggingBarInfo?.type==='event'&&draggingBarInfo?.eventId===evt.id;
          return (
            <div key={evt.id} draggable={!finalized}
              style={{position:'absolute',height:24,borderRadius:4,overflow:'hidden',userSelect:'none',top:'50%',transform:'translateY(-50%)',...posStyle(evt.start,evt.end),background:'var(--color-bar-event)',opacity:isDrg?0.3:isAct?1:0.9,cursor:finalized?'default':'grab',boxShadow:isAct?'0 0 0 2px var(--color-bar-event-bright)':'none',zIndex:isAct?10:3}}
              onDragStart={e=>{e.stopPropagation();!finalized&&h.handleEventBarDragStart(e,evt.id,person.id);}}
              onDragEnd={h.handleBarDragEnd}
              onContextMenu={e=>{e.preventDefault();!finalized&&h.handleBarContextMenu(e,{type:'event',eventId:evt.id,staffId:person.id});}}
              title={evt.name}>
              {!finalized&&<div style={{position:'absolute',left:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleEventBarMouseDown(e,evt.id,'left');}}/>}
              <span style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',fontSize:10,fontWeight:600,color:'var(--color-bar-text)',paddingLeft:10,paddingRight:10,whiteSpace:'nowrap',overflow:'hidden',pointerEvents:'none'}}>{evt.name}</span>
              {!finalized&&<div style={{position:'absolute',right:0,top:0,width:7,height:'100%',cursor:'ew-resize',background:'rgba(255,255,255,0.15)',zIndex:2}} onMouseDown={e=>{e.stopPropagation();e.preventDefault();h.handleEventBarMouseDown(e,evt.id,'right');}}/>}
            </div>
          );
        })}
      </div>
    </div>
  );
});

// ── DayEditor ──────────────────────────────────────────────────────────────────

const DayEditor = React.memo(React.forwardRef(function DayEditor({ date, allStaff, dayEvents, getDaySchedule, saveDaySchedule, assignStaffToEvent, unassignStaffFromEvent, updateEvent, removeEvent, templates, onFinalizedChange, onLoadingChange, onReloadDay, onHoursChange, getAvailability, eventsLoaded }, ref) {
  // NOTE: `availability` is also passed in but deliberately not destructured —
  // nothing in here reads it. It exists so the memo comparator below can detect
  // that a fetch landed; React.memo sees every prop whether destructured or not.
  const dow     = date.getDay();
  const dateStr = toDateStr(date);
  const isToday = dateStr === toDateStr(new Date());

  // VR switched off studio-wide removes it from this editor entirely: no chip to
  // drag, no bars drawn, no alerts, and no VR turn counted when deciding whether
  // something else can be placed (an invisible obstacle would just look broken).
  // Saved VR turns stay in state and are written back untouched on save, so this
  // is reversible — see SettingsContext.
  const { vrEnabled } = useSettings();
  const disabledDuties = useMemo(() => (vrEnabled ? [] : ['vr']), [vrEnabled]);
  const vrOf = p => (vrEnabled ? (p?.vrShifts ?? []) : []);

  const [orderedStaff,   setOrderedStaff]   = useState(() => getStaffForDate(date, getDaySchedule, allStaff));
  const [finalized,      setFinalized]      = useState(true);   // days default to finalized until edited
  const [activeBar,      setActiveBar]      = useState(null);
  const [activeDragType, setActiveDragType] = useState(null);
  const [draggingEvtId,  setDraggingEvtId]  = useState(null);
  const [hoverRow,       setHoverRow]       = useState(null);
  const [draggingBarInfo,setDraggingBarInfo]= useState(null);

  // Seven day editors stacked means the page is very long; without this a drag
  // can only reach whatever happens to be on screen when it starts.
  useDragAutoScroll(Boolean(activeDragType || draggingBarInfo));
  const [contextMenu,    setContextMenu]    = useState(null);
  const [editModal,      setEditModal]      = useState(null);
  const [pendingWarning,   setPendingWarning]   = useState(null);
  const [trashOver,      setTrashOver]      = useState(false);
  const [previewInfo,    setPreviewInfo]    = useState(null);
  const [applyTplOpen,   setApplyTplOpen]   = useState(false);
  const [finalizeWarn,   setFinalizeWarn]   = useState(null);   // alert list
  const [now,            setNow]            = useState(() => new Date());

  // Only today's box needs a live clock for "on shift now" — the other 6 don't tick.
  useEffect(() => {
    if (!isToday) return;
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, [isToday]);

  const trashRef = useRef(null);
  const handlersRef = useRef(null);
  const alertsRef = useRef([]);   // holds the last non-drag alerts so the strip doesn't flicker/shift mid-drag

  // Preview-ghost updates are coalesced to one per animation frame. Native
  // `dragover` fires in bursts (often several times per frame); throttling the
  // state update keeps rendering to ≤1/frame. `latestPreviewRef` holds the
  // synchronous truth so a drop never lands on a one-frame-stale value.
  const previewRafRef     = useRef(0);
  const pendingPreviewRef = useRef(undefined);
  const latestPreviewRef  = useRef(null);

  // Timeline row rects only change when the layout actually changes (window
  // resize), not on every dragover tick — caching avoids forcing a synchronous
  // reflow on every mousemove-equivalent event during a drag.
  const rowRectCacheRef = useRef(new Map());
  function getRowRect(e, rowIdx) {
    const cached = rowRectCacheRef.current.get(rowIdx);
    if (cached && cached.el === e.currentTarget) return cached.rect;
    const rect = e.currentTarget.getBoundingClientRect();
    rowRectCacheRef.current.set(rowIdx, { el: e.currentTarget, rect });
    return rect;
  }
  useEffect(() => {
    function onResize() { rowRectCacheRef.current.clear(); }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => () => { if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current); }, []);

  // Skips the change-detector's next pass right after a load/finalize, so
  // restoring saved data isn't mistaken for an edit that should unfinalize the day.
  const justLoadedRef    = useRef(true);
  // This day's rows and its hour row, for pinning the hours while scrolling.
  const dayRowsRef       = useRef(null);
  const timeHeadRef      = useRef(null);
  useStickyHeader(dayRowsRef, timeHeadRef);
  // True once this day's saved copy has arrived (or is known not to exist).
  // Nothing may be auto-saved before then: what's on screen is a placeholder,
  // and saving it would overwrite the real day. See the change watcher below.
  const loadedRef        = useRef(false);
  // Whether the change watcher's previous pass had real data to compare against.
  const wasReadyRef      = useRef(false);
  const baselineSigRef   = useRef('');
  const autoSaveTimerRef = useRef(null);

  // The version of this day as loaded. Sent with every save so a second tab or
  // manager editing the same date can't silently overwrite this one — a save
  // replaces the whole day, so the loser of that race loses everything, not just
  // one field. In a ref because the debounced auto-save must read the current
  // value, not one captured when its timer was set.
  const versionRef = useRef(0);
  // { by, at } of whoever saved this day first; false when there's no conflict.
  const [conflict, setConflict] = useState(false);
  // Who last edited / finalized this day, as the server stamped it.
  const [stamp, setStamp] = useState(null);
  function adoptSaved(saved) {
    versionRef.current = saved.version ?? versionRef.current + 1;
    setStamp(editStampOf(saved));
  }

  // Stale copy: retrying can't help, so report it once and stop.
  const handleSaveError = useCallback((err) => {
    if (isConflict(err)) setConflict({ by: err.lastEditedBy ?? null, at: err.lastEditedAt ?? null });
    else console.warn(`Schedule save failed (${dateStr}):`, err.message);
  }, [dateStr]);

  // Fetch the saved schedule for this date from the backend — the in-memory/
  // template default set above is just the initial guess. Also exposed via the
  // imperative handle so an external change (e.g. a template applied to this
  // date from elsewhere) can force a re-sync without remounting the day.
  const reloadFromBackend = useCallback(() => {
    onLoadingChange(dateStr, true);
    // A save queued now was built from what's on screen before this load — by
    // definition not the day's real contents — so it must never fire.
    loadedRef.current = false;
    clearTimeout(autoSaveTimerRef.current);
    return schedulesApi.getDay(dateStr)
      .then(saved => {
        // Merge saved shift overrides onto the live roster (not the raw snapshot) so
        // staff added/removed/edited via Manage Staff since this was saved show up
        // correctly. Older docs saved before the finalized field existed default to finalized.
        setOrderedStaff(sortByShift(mergeStaffOverrides(allStaff, saved.staff)));
        setFinalized(saved.finalized ?? true);
        versionRef.current = saved.version ?? 0;
        setStamp(editStampOf(saved));
        setConflict(false);
        justLoadedRef.current = true;
        loadedRef.current = true;

        // Publish into the shared day cache. Until this, the cache was written
        // only by edits, so anything reading it on a freshly loaded week — the
        // over-hours banner, AddEventPage's staff list — saw nothing and fell
        // back to invented data. Both key formats, matching the save path
        // below, because readers disagree on which one they use.
        //
        // Safe to do here: daySchedules isn't a prop to this component, and the
        // memo comparator above only tracks reference-stable props, so writing
        // it re-renders the page without re-running this fetch.
        saveDaySchedule(dateStr, saved.staff);
        saveDaySchedule(new Date(dateStr + 'T00:00:00').toDateString(), saved.staff);
      })
      .catch(() => {
        // 404 or backend unreachable — keep the in-memory default, and leave the
        // cache alone so an absent day stays absent rather than being recorded
        // as empty.
        // Version 0 means "expect no saved row", which is exactly the 404 case.
        versionRef.current = 0;
        setStamp(null);
        setConflict(false);
        justLoadedRef.current = true;
        loadedRef.current = true;
      })
      .finally(() => onLoadingChange(dateStr, false));
  }, [dateStr, allStaff, onLoadingChange, saveDaySchedule]);

  useEffect(() => { reloadFromBackend(); }, [reloadFromBackend]);

  // Auto-unfinalize: any real edit to staff/events while finalized flips the day
  // back to a draft and persists it, so a refresh doesn't silently revert to "finalized".
  useEffect(() => {
    const sig = JSON.stringify({ staff: orderedStaff, events: dayEvents });
    // Only a change made on top of real data is an edit. Until both this day's
    // saved copy and the events list have loaded, whatever changes on screen is
    // the page filling in, so it becomes the baseline instead of being saved.
    //
    // This used to be the cause of whole days being wiped: the events list
    // landing before the day's own fetch looked like an edit, queued a save of
    // the still-empty placeholder, and the day's fetch then landed in time to
    // hand that save a valid version — so the server accepted an empty day.
    const ready = loadedRef.current && eventsLoaded;
    if (!ready || justLoadedRef.current || !wasReadyRef.current) {
      wasReadyRef.current = ready;
      justLoadedRef.current = false;
      baselineSigRef.current = sig;
      return;
    }
    if (sig === baselineSigRef.current) return;
    baselineSigRef.current = sig;

    if (finalized) setFinalized(false);

    clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      schedulesApi
        .saveDay(dateStr, {
          staff: staffForSave(), events: dayEvents, finalized: false,
          expectedVersion: versionRef.current,
        })
        .then(saved => { adoptSaved(saved); })
        .catch(handleSaveError);
    }, 600);
  }, [orderedStaff, dayEvents, eventsLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Being assigned to an event means being scheduled to work it, so shifts are
  // widened to cover assigned events on the way out. Dragging an event onto a
  // row already does this; enforcing it at every save is what covers the paths
  // that have no drag — above all repeating events, whose assignedStaff list is
  // shared by every occurrence and so never gets dropped onto a later day's row.
  function staffForSave() {
    // Merge after stretching — see the matching note in DailySchedulePage.
    return mergeStaffShifts(stretchShiftsToCoverEvents(orderedStaff, dayEvents));
  }

  // Commit this day: persist to in-memory schedule state (both key formats the
  // rest of the app reads) and push to the backend as finalized.
  function commitFinalize() {
    // Never publish a placeholder over the real day.
    if (!loadedRef.current) return;
    const staff = staffForSave();
    saveDaySchedule(dateStr, staff);
    saveDaySchedule(date.toDateString(), staff);
    schedulesApi
      .saveDay(dateStr, {
        staff, events: dayEvents, finalized: true,
        expectedVersion: versionRef.current,
      })
      .then(saved => { adoptSaved(saved); })
      .catch(handleSaveError);
    // This save itself shouldn't be mistaken for the next edit by the auto-unfinalize watcher.
    justLoadedRef.current = true;
    setFinalized(true);
  }

  async function handleUnfinalize() {
    if (!loadedRef.current) return;
    setFinalized(false);
    try {
      const saved = await schedulesApi.saveDay(dateStr, {
        staff: staffForSave(), events: dayEvents, finalized: false,
        expectedVersion: versionRef.current,
      });
      adoptSaved(saved);
    } catch (err) {
      console.warn('Schedule save failed — unfinalized locally only:', err.message);
    }
    justLoadedRef.current = true;
  }

  // Report this day's finalized state to the parent so "Finalize All" stays
  // accurate — including when this day auto-unfinalizes itself from an edit.
  useEffect(() => {
    onFinalizedChange(dateStr, finalized);
  }, [finalized, dateStr, onFinalizedChange]);

  // Let the parent's "Finalize All" inspect and commit this day without lifting
  // its (local) editing state up. The handle is rebuilt every render, so each
  // method always closes over the day's current state.
  useImperativeHandle(ref, () => ({
    isFinalized: () => finalized,
    getIssues:   () => buildAlerts(orderedStaff.filter(s => s.shifts?.length > 0), dayEvents, dow, { disabledDuties }).filter(a => a.type !== 'blue'),
    commit:      commitFinalize,
    unfinalize:  handleUnfinalize,
    reload:      reloadFromBackend,
    label:       `${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dow]} · ${date.toLocaleDateString('en-US', { month:'short', day:'numeric' })}`,
  }));

  const hours     = HOURS;

  // Throttled preview update (drag-over path): keeps latestPreviewRef current
  // synchronously, but only flushes to state once per animation frame.
  function commitPreview(value) {
    latestPreviewRef.current  = value;
    pendingPreviewRef.current = value;
    if (!previewRafRef.current) {
      previewRafRef.current = requestAnimationFrame(() => {
        previewRafRef.current = 0;
        setPreviewInfo(pendingPreviewRef.current);
      });
    }
  }
  // Immediate preview update (clears / drop): cancels any pending frame so the
  // ghost disappears without a one-frame lag.
  function setPreviewNow(value) {
    if (previewRafRef.current) { cancelAnimationFrame(previewRafRef.current); previewRafRef.current = 0; }
    latestPreviewRef.current  = value;
    pendingPreviewRef.current = value;
    setPreviewInfo(value);
  }

  function endDrag() { setActiveDragType(null); setDraggingEvtId(null); setHoverRow(null); setPreviewNow(null); }

  // ── Toolbar drag-over preview ───────────────────────────────────────────────
  function handleTimelineDragOver(e, rowIdx) {
    setHoverRow(rowIdx);
    if (!activeDragType) return;
    const rect = getRowRect(e, rowIdx);
    const raw  = HOURS_START + ((e.clientX - rect.left) / rect.width) * TOTAL_HOURS;
    const p    = orderedStaff[rowIdx];
    if (activeDragType === 'shift') {
      const dur = 2;
      const start = snapStep(clamp(raw - dur/2, HOURS_START, HOURS_END - dur));
      commitPreview({ staffIndex: rowIdx, start, end: start+dur, valid: !p.shifts.some(s => start < s.end && start+dur > s.start) });
    } else if (activeDragType === 'desk') {
      const dur  = 1;
      const host = p.shifts.find(sh => raw >= sh.start && raw <= sh.end);
      if (!host) { commitPreview({ staffIndex: rowIdx, start: null, end: null, valid: false }); return; }
      const start = snapStep(clamp(raw - dur/2, host.start, host.end - dur));
      const end   = start + dur;
      const pEvts = dayEvents.filter(ev => ev.assignedStaff.includes(p.id));
      commitPreview({ staffIndex: rowIdx, start, end, valid: !p.deskShifts.some(d => start < d.end && end > d.start) && !(p.oneOnOnes ?? []).some(o => start < o.end && end > o.start) && !pEvts.some(ev => start < ev.end && end > ev.start) });
    } else if (activeDragType === 'vr') {
      const dur  = 1;
      const host = p.shifts.find(sh => raw >= sh.start && raw <= sh.end);
      if (!host) { commitPreview({ staffIndex: rowIdx, start: null, end: null, valid: false }); return; }
      const start = snapStep(clamp(raw - dur/2, host.start, host.end - dur));
      const end   = start + dur;
      const pEvts = dayEvents.filter(ev => ev.assignedStaff.includes(p.id));
      // Desk counts as a conflict too — separate rooms.
      commitPreview({ staffIndex: rowIdx, start, end, valid: !vrOf(p).some(v => start < v.end && end > v.start) && !p.deskShifts.some(d => start < d.end && end > d.start) && !(p.oneOnOnes ?? []).some(o => start < o.end && end > o.start) && !pEvts.some(ev => start < ev.end && end > ev.start) });
    } else if (activeDragType === 'oneOnOne') {
      // Inside a host shift, like any duty. No cross-person check: two people can
      // be in separate 1-1s at once. The conflict set is this row's other in-band
      // bars, which only exists to stop them drawing on top of each other.
      const dur  = 1;
      const host = p.shifts.find(sh => raw >= sh.start && raw <= sh.end);
      if (!host) { commitPreview({ staffIndex: rowIdx, start: null, end: null, valid: false }); return; }
      const start = snapStep(clamp(raw - dur/2, host.start, host.end - dur));
      const end   = start + dur;
      const pEvts = dayEvents.filter(ev => ev.assignedStaff.includes(p.id));
      commitPreview({ staffIndex: rowIdx, start, end, valid: !(p.oneOnOnes ?? []).some(o => start < o.end && end > o.start) && !p.deskShifts.some(d => start < d.end && end > d.start) && !vrOf(p).some(v => start < v.end && end > v.start) && !pEvts.some(ev => start < ev.end && end > ev.start) });
    } else if (activeDragType === 'event' && draggingEvtId != null) {
      const evt = dayEvents.find(ev => ev.id === draggingEvtId); if (!evt) return;
      const hasDeskConflict  = p.deskShifts?.some(d => d.start < evt.end && d.end > evt.start);
      const hasEventConflict = dayEvents.some(o => o.id !== evt.id && o.assignedStaff.includes(p.id) && o.start < evt.end && o.end > evt.start);
      commitPreview({ staffIndex: rowIdx, start: evt.start, end: evt.end, valid: !evt.assignedStaff.includes(p.id) && !hasDeskConflict && !hasEventConflict });
    }
  }

  // ── Shift resize ────────────────────────────────────────────────────────────
  function handleBarMouseDown(e, si, shIdx, mode) {
    const tl = e.currentTarget.closest('[data-timeline]');
    const tw  = tl.getBoundingClientRect().width;
    const sx  = e.clientX;
    const sh0 = orderedStaff[si].shifts[shIdx];
    const i0  = sh0.start; const e0 = sh0.end;
    const others = orderedStaff[si].shifts.filter((_,j) => j !== shIdx);
    setActiveBar({ type:'shift', staffIndex:si, shiftIndex:shIdx, mode });
    document.body.style.cursor = 'ew-resize'; document.body.style.userSelect = 'none';
    function onMove(me) {
      const d = ((me.clientX-sx)/tw)*TOTAL_HOURS;
      setOrderedStaff(prev => {
        const next = [...prev]; const p = {...next[si], shifts:[...next[si].shifts]}; const s = {...p.shifts[shIdx]};
        if (mode==='left') s.start = snapStep(clamp(i0+d, HOURS_START, e0-MIN_BAR_LEN));
        else               s.end   = snapStep(clamp(e0+d, i0+MIN_BAR_LEN, HOURS_END));
        if (!others.some(o => s.start < o.end && s.end > o.start)) p.shifts[shIdx] = s;
        next[si] = p; return next;
      });
    }
    function onUp() {
      setActiveBar(null); document.body.style.cursor = document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp);
      // Desk/VR/1-1 time the shift no longer covers goes with it.
      setOrderedStaff(p => { const next=[...p]; next[si]=sweepDutiesAfterResize(next[si], { start:i0, end:e0 }); return sortByShift(next); });
    }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  }

  // ── Desk resize ─────────────────────────────────────────────────────────────
  function handleDeskBarMouseDown(e, si, di, mode) {
    const tl  = e.currentTarget.closest('[data-timeline]');
    const tw  = tl.getBoundingClientRect().width;
    const sx  = e.clientX;
    const dk0 = orderedStaff[si].deskShifts[di];
    const i0  = dk0.start; const e0 = dk0.end;
    const others  = orderedStaff[si].deskShifts.filter((_,j) => j !== di);
    const pEvts   = dayEvents.filter(ev => ev.assignedStaff.includes(orderedStaff[si].id));
    // See deskBoundsFor — the old fallback widened to the whole studio day
    // precisely when no shift contained the turn.
    const { lo, hi } = deskBoundsFor(orderedStaff[si], dk0);
    setActiveBar({ type:'desk', staffIndex:si, deskIndex:di, mode });
    document.body.style.cursor = 'ew-resize'; document.body.style.userSelect = 'none';
    function onMove(me) {
      const d = ((me.clientX-sx)/tw)*TOTAL_HOURS;
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[si],deskShifts:[...next[si].deskShifts]}; const dk={...p.deskShifts[di]};
        if (mode==='left') dk.start = snapStep(clamp(i0+d, lo, e0-MIN_BAR_LEN));
        else               dk.end   = snapStep(clamp(e0+d, i0+MIN_BAR_LEN, hi));
        if (!others.some(o=>dk.start<o.end&&dk.end>o.start) && !pEvts.some(ev=>dk.start<ev.end&&dk.end>ev.start)) p.deskShifts[di]=dk;
        next[si]=p; return next;
      });
    }
    function onUp() {
      setActiveBar(null); document.body.style.cursor = document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  }

  // ── Event resize ────────────────────────────────────────────────────────────
  function handleEventBarMouseDown(e, evtId, mode) {
    const tl  = e.currentTarget.closest('[data-timeline]');
    const tw  = tl.getBoundingClientRect().width;
    const sx  = e.clientX;
    const evt = dayEvents.find(ev => ev.id === evtId);
    const i0  = evt.start; const e0 = evt.end;
    setActiveBar({ type:'event', eventId:evtId, mode });
    document.body.style.cursor = 'ew-resize'; document.body.style.userSelect = 'none';
    function onMove(me) {
      const d = ((me.clientX-sx)/tw)*TOTAL_HOURS;
      if (mode==='left') updateEvent(evtId, { start: snapStep(clamp(i0+d, HOURS_START, e0-EVENT_MIN_LEN)) });
      else               updateEvent(evtId, { end:   snapStep(clamp(e0+d, i0+EVENT_MIN_LEN, HOURS_END)) });
    }
    function onUp() {
      setActiveBar(null); document.body.style.cursor = document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp);
    }
    window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
  }

  // ── Bar drag start ──────────────────────────────────────────────────────────
  function handleShiftBarDragStart(e, si, shIdx) {
    e.dataTransfer.effectAllowed = 'move';
    const p = orderedStaff[si]; const sh = p.shifts[shIdx];
    setDraggingBarInfo({ type:'shift', staffIndex:si, shiftIndex:shIdx, shiftId:sh.id, personId:p.id, duration:sh.end-sh.start, originalStart:sh.start, originalEnd:sh.end });
  }
  // ── VR resize ───────────────────────────────────────────────────────────────
  function handleVrBarMouseDown(e, si, vi, mode) {
    const tl = e.currentTarget.closest('[data-timeline]');
    const { width: tw } = tl.getBoundingClientRect();
    const sx = e.clientX;
    const v0 = orderedStaff[si].vrShifts[vi];
    const iS = v0.start, iE = v0.end;
    const others = orderedStaff[si].vrShifts.filter((_,j) => j !== vi);
    const desks  = orderedStaff[si].deskShifts ?? [];
    const pEvts  = dayEvents.filter(ev => ev.assignedStaff.includes(orderedStaff[si].id));
    const { lo, hi } = vrBoundsFor(orderedStaff[si], v0);
    setActiveBar({ type:'vr', staffIndex:si, vrIndex:vi, mode });
    document.body.style.cursor='ew-resize'; document.body.style.userSelect='none';
    function onMove(me){
      const d=((me.clientX-sx)/tw)*TOTAL_HOURS;
      setOrderedStaff(prev=>{
        const next=[...prev]; const p={...next[si],vrShifts:[...next[si].vrShifts]}; const v={...p.vrShifts[vi]};
        if(mode==='left') v.start=snapStep(clamp(iS+d,lo,iE-MIN_BAR_LEN)); else v.end=snapStep(clamp(iE+d,iS+MIN_BAR_LEN,hi));
        if(!others.some(o=>v.start<o.end&&v.end>o.start)&&!desks.some(dk=>v.start<dk.end&&v.end>dk.start)&&!pEvts.some(ev=>v.start<ev.end&&v.end>ev.start)) p.vrShifts[vi]=v;
        next[si]=p; return next;
      });
    }
    function onUp(){ setActiveBar(null); document.body.style.cursor=document.body.style.userSelect=''; window.removeEventListener('mousemove',onMove); window.removeEventListener('mouseup',onUp); }
    window.addEventListener('mousemove',onMove); window.addEventListener('mouseup',onUp);
  }

  function handleVrBarDragStart(e, si, vi) {
    e.dataTransfer.effectAllowed='move';
    const v = orderedStaff[si].vrShifts[vi];
    setDraggingBarInfo({ type:'vr', staffIndex:si, vrIndex:vi, vrId:v.id, duration:v.end-v.start, originalStart:v.start, originalEnd:v.end });
  }

  // ── 1-1 resize ──────────────────────────────────────────────────────────────
  // Same shape as the desk and VR handlers: host-shift bounds, and a conflict set
  // of the row's other in-band bars. The two text fields ride along on the spread.
  function handleOneOnOneBarMouseDown(e, si, oi, mode) {
    const tl = e.currentTarget.closest('[data-timeline]');
    const { width: tw } = tl.getBoundingClientRect();
    const sx = e.clientX;
    const o0 = orderedStaff[si].oneOnOnes[oi];
    const iS = o0.start, iE = o0.end;
    const others = orderedStaff[si].oneOnOnes.filter((_,j) => j !== oi);
    const duties = [...(orderedStaff[si].deskShifts ?? []), ...vrOf(orderedStaff[si])];
    const pEvts  = dayEvents.filter(ev => ev.assignedStaff.includes(orderedStaff[si].id));
    const { lo, hi } = dutyBoundsFor(orderedStaff[si], o0);
    setActiveBar({ type:'oneOnOne', staffIndex:si, oneOnOneIndex:oi, mode });
    document.body.style.cursor='ew-resize'; document.body.style.userSelect='none';
    function onMove(me){
      const d=((me.clientX-sx)/tw)*TOTAL_HOURS;
      setOrderedStaff(prev=>{
        const next=[...prev]; const p={...next[si],oneOnOnes:[...next[si].oneOnOnes]}; const o={...p.oneOnOnes[oi]};
        if(mode==='left') o.start=snapStep(clamp(iS+d,lo,iE-MIN_BAR_LEN)); else o.end=snapStep(clamp(iE+d,iS+MIN_BAR_LEN,hi));
        if(!others.some(oo=>o.start<oo.end&&o.end>oo.start)&&!duties.some(dk=>o.start<dk.end&&o.end>dk.start)&&!pEvts.some(ev=>o.start<ev.end&&o.end>ev.start)) p.oneOnOnes[oi]=o;
        next[si]=p; return next;
      });
    }
    function onUp(){ setActiveBar(null); document.body.style.cursor=document.body.style.userSelect=''; window.removeEventListener('mousemove',onMove); window.removeEventListener('mouseup',onUp); }
    window.addEventListener('mousemove',onMove); window.addEventListener('mouseup',onUp);
  }

  function handleOneOnOneBarDragStart(e, si, oi) {
    e.dataTransfer.effectAllowed='move';
    const o = orderedStaff[si].oneOnOnes[oi];
    setDraggingBarInfo({ type:'oneOnOne', staffIndex:si, oneOnOneIndex:oi, oneOnOneId:o.id, duration:o.end-o.start, originalStart:o.start, originalEnd:o.end });
  }

  function handleDeskBarDragStart(e, si, di) {
    e.dataTransfer.effectAllowed = 'move';
    const dk = orderedStaff[si].deskShifts[di];
    setDraggingBarInfo({ type:'desk', staffIndex:si, deskIndex:di, deskId:dk.id, duration:dk.end-dk.start, originalStart:dk.start, originalEnd:dk.end });
  }
  function handleEventBarDragStart(e, evtId, staffId) {
    e.dataTransfer.effectAllowed = 'move';
    const evt = dayEvents.find(ev => ev.id === evtId);
    setDraggingBarInfo({ type:'event', eventId:evtId, staffId, duration:evt.end-evt.start });
  }

  // ── Bar drag end ─────────────────────────────────────────────────────────────
  function handleBarDragEnd() {
    setPreviewNow(null);
    setDraggingBarInfo(null);
    setOrderedStaff(p => sortByShift(p));
  }

  // ── Clear day ───────────────────────────────────────────────────────────────
  // Saves through the normal auto-save, so it's version-checked like any edit.
  function clearDay() {
    const { staff, clearEventIds } = clearDaySchedule(orderedStaff, dayEvents);
    setOrderedStaff(sortByShift(staff));
    clearEventIds.forEach(id => updateEvent(id, { assignedStaff: [] }));
  }

  // ── Context menu ────────────────────────────────────────────────────────────
  function handleBarContextMenu(e, target) { setContextMenu({ x:e.clientX, y:e.clientY, target }); }
  function handleContextMenuDelete() {
    const { target } = contextMenu; setContextMenu(null);
    if (target.type === 'shift') {
      // Sweeps the same way the trash does — deleting a shift from the menu used
      // to leave its desk/VR/1-1 bars and event assignments stranded on the row.
      const person = orderedStaff[target.staffIndex];
      const { person: swept, events } = removeShiftAndSweep(
        person, target.shiftIndex,
        dayEvents.filter(ev => ev.assignedStaff.includes(person.id)),
      );
      setOrderedStaff(prev => {
        const next=[...prev]; next[target.staffIndex]=swept; return sortByShift(next);
      });
      events.forEach(ev => unassignStaffFromEvent(ev.id, person.id));
    } else if (target.type === 'vr') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[target.staffIndex]};
        p.vrShifts=p.vrShifts.filter((_,j)=>j!==target.vrIndex); next[target.staffIndex]=p; return next;
      });
    } else if (target.type === 'desk') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[target.staffIndex]};
        p.deskShifts=p.deskShifts.filter((_,j)=>j!==target.deskIndex); next[target.staffIndex]=p; return next;
      });
    } else if (target.type === 'oneOnOne') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[target.staffIndex]};
        p.oneOnOnes=(p.oneOnOnes ?? []).filter((_,j)=>j!==target.oneOnOneIndex); next[target.staffIndex]=p; return next;
      });
    } else if (target.type === 'event') {
      unassignStaffFromEvent(target.eventId, target.staffId);
    }
  }
  function handleContextMenuEdit() { setEditModal(contextMenu.target); setContextMenu(null); }
  // Right-clicking an unscheduled person opens the shift editor for a new shift.
  function handleNewShiftContextMenu(staffIndex, hour) {
    setEditModal({ type:'shift', staffIndex, isNew:true, ...newShiftAt(hour) });
  }
  async function handleDeleteEvent(evt) {
    try {
      await removeEvent(evt.id);
    } catch (err) {
      console.warn('Failed to delete event:', err.message);
    }
  }
  function handleEditSave(data) {
    const t = editModal; setEditModal(null);
    if (t.type === 'shift' && t.isNew) {
      setOrderedStaff(prev => {
        const next=[...prev]; const p=next[t.staffIndex];
        next[t.staffIndex]={...p,scheduled:true,shifts:[...(p.shifts??[]),{id:`s${Date.now()}`,start:data.shiftStart,end:data.shiftEnd}]};
        return sortByShift(next);
      });
    } else if (t.type === 'shift') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[t.staffIndex],shifts:[...next[t.staffIndex].shifts]};
        const before=p.shifts[t.shiftIndex];
        p.shifts[t.shiftIndex]={...before,start:data.shiftStart,end:data.shiftEnd};
        next[t.staffIndex]=sweepDutiesAfterResize(p, before); return sortByShift(next);
      });
    } else if (t.type === 'vr') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[t.staffIndex],vrShifts:[...next[t.staffIndex].vrShifts]};
        p.vrShifts[t.vrIndex]={...p.vrShifts[t.vrIndex],start:data.vrStart,end:data.vrEnd};
        next[t.staffIndex]=p; return next;
      });
    } else if (t.type === 'desk') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[t.staffIndex],deskShifts:[...next[t.staffIndex].deskShifts]};
        p.deskShifts[t.deskIndex]={...p.deskShifts[t.deskIndex],start:data.deskStart,end:data.deskEnd};
        next[t.staffIndex]=p; return next;
      });
    } else if (t.type === 'oneOnOne') {
      setOrderedStaff(prev => {
        const next=[...prev]; const p={...next[t.staffIndex],oneOnOnes:[...next[t.staffIndex].oneOnOnes]};
        p.oneOnOnes[t.oneOnOneIndex]={...p.oneOnOnes[t.oneOnOneIndex],kind:data.oooKind.trim(),withWhom:data.oooWith.trim(),start:data.oooStart,end:data.oooEnd};
        next[t.staffIndex]=p; return next;
      });
    } else if (t.type === 'event') {
      updateEvent(t.eventId, onlyShownFields({ name:data.name, type:data.type, start:data.start, end:data.end, staffNeeded:data.staffNeeded, notes:data.notes, attendees:data.attendees, repeating:data.repeating, repeatFrom:data.repeatFrom, repeatUntil:data.repeatUntil }, data.category));
    }
  }

  // ── Bar drag-over (live reposition + cross-row ghost) ───────────────────────
  function handleBarDragOver(e, rowIdx) {
    if (!draggingBarInfo) return;
    const rect = getRowRect(e, rowIdx);
    const raw  = HOURS_START + ((e.clientX-rect.left)/rect.width)*TOTAL_HOURS;
    const { type, staffIndex:si, shiftIndex:shIdx, deskIndex:di, vrIndex:vi, oneOnOneIndex:oi, eventId, duration } = draggingBarInfo;
    const same = si === rowIdx;
    if (type === 'shift') {
      const ns = snapStep(clamp(raw-duration/2, HOURS_START, HOURS_END-duration)); const ne = ns+duration;
      if (same) {
        setPreviewNow(null);
        setOrderedStaff(prev => {
          const next=[...prev]; const p={...next[si],shifts:[...next[si].shifts]};
          const others=p.shifts.filter((_,j)=>j!==shIdx);
          if (!others.some(o=>ns<o.end&&ne>o.start)) p.shifts[shIdx]={...p.shifts[shIdx],start:ns,end:ne};
          next[si]=p; return next;
        });
      } else {
        commitPreview({ staffIndex:rowIdx, start:ns, end:ne, valid:!orderedStaff[rowIdx].shifts.some(s=>ns<s.end&&ne>s.start) });
      }
    } else if (type === 'desk') {
      if (same) {
        setPreviewNow(null);
        setOrderedStaff(prev => {
          const next=[...prev]; const p={...next[si],deskShifts:[...next[si].deskShifts]};
          const host=p.shifts.find(sh=>raw>=sh.start&&raw<=sh.end); if (!host) return prev;
          const ns=snapStep(clamp(raw-duration/2,host.start,host.end-duration)); const ne=ns+duration;
          const others=p.deskShifts.filter((_,j)=>j!==di);
          const pEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(p.id));
          if (!others.some(o=>ns<o.end&&ne>o.start)&&!(p.oneOnOnes??[]).some(o=>ns<o.end&&ne>o.start)&&!pEvts.some(ev=>ns<ev.end&&ne>ev.start)) p.deskShifts[di]={...p.deskShifts[di],start:ns,end:ne};
          next[si]=p; return next;
        });
      } else {
        const tgt=orderedStaff[rowIdx]; const host=tgt.shifts.find(sh=>raw>=sh.start&&raw<=sh.end);
        if (!host) { commitPreview({staffIndex:rowIdx,start:null,end:null,valid:false}); return; }
        const ns=snapStep(clamp(raw-duration/2,host.start,host.end-duration)); const ne=ns+duration;
        const tEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(tgt.id));
        commitPreview({staffIndex:rowIdx,start:ns,end:ne,valid:!tgt.deskShifts.some(d=>ns<d.end&&ne>d.start)&&!(tgt.oneOnOnes??[]).some(o=>ns<o.end&&ne>o.start)&&!tEvts.some(ev=>ns<ev.end&&ne>ev.start)});
      }
    } else if (type === 'vr') {
      if (same) {
        setPreviewNow(null);
        setOrderedStaff(prev => {
          const next=[...prev]; const p={...next[si],vrShifts:[...next[si].vrShifts]};
          const host=p.shifts.find(sh=>raw>=sh.start&&raw<=sh.end); if (!host) return prev;
          const ns=snapStep(clamp(raw-duration/2,host.start,host.end-duration)); const ne=ns+duration;
          const others=p.vrShifts.filter((_,j)=>j!==vi);
          const pEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(p.id));
          if (!others.some(o=>ns<o.end&&ne>o.start)&&!(p.deskShifts??[]).some(d=>ns<d.end&&ne>d.start)&&!(p.oneOnOnes??[]).some(o=>ns<o.end&&ne>o.start)&&!pEvts.some(ev=>ns<ev.end&&ne>ev.start)) p.vrShifts[vi]={...p.vrShifts[vi],start:ns,end:ne};
          next[si]=p; return next;
        });
      } else {
        const tgt=orderedStaff[rowIdx]; const host=tgt.shifts.find(sh=>raw>=sh.start&&raw<=sh.end);
        if (!host) { commitPreview({staffIndex:rowIdx,start:null,end:null,valid:false}); return; }
        const ns=snapStep(clamp(raw-duration/2,host.start,host.end-duration)); const ne=ns+duration;
        const tEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(tgt.id));
        commitPreview({staffIndex:rowIdx,start:ns,end:ne,valid:!tgt.vrShifts.some(v=>ns<v.end&&ne>v.start)&&!(tgt.deskShifts??[]).some(d=>ns<d.end&&ne>d.start)&&!(tgt.oneOnOnes??[]).some(o=>ns<o.end&&ne>o.start)&&!tEvts.some(ev=>ns<ev.end&&ne>ev.start)});
      }
    } else if (type === 'oneOnOne') {
      if (same) {
        setPreviewNow(null);
        setOrderedStaff(prev => {
          const next=[...prev]; const p={...next[si],oneOnOnes:[...next[si].oneOnOnes]};
          const host=p.shifts.find(sh=>raw>=sh.start&&raw<=sh.end); if (!host) return prev;
          const ns=snapStep(clamp(raw-duration/2,host.start,host.end-duration)); const ne=ns+duration;
          const others=p.oneOnOnes.filter((_,j)=>j!==oi);
          const pEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(p.id));
          if (!others.some(o=>ns<o.end&&ne>o.start)&&!(p.deskShifts??[]).some(d=>ns<d.end&&ne>d.start)&&!vrOf(p).some(v=>ns<v.end&&ne>v.start)&&!pEvts.some(ev=>ns<ev.end&&ne>ev.start)) p.oneOnOnes[oi]={...p.oneOnOnes[oi],start:ns,end:ne};
          next[si]=p; return next;
        });
      } else {
        const tgt=orderedStaff[rowIdx]; const host=tgt.shifts.find(sh=>raw>=sh.start&&raw<=sh.end);
        if (!host) { commitPreview({staffIndex:rowIdx,start:null,end:null,valid:false}); return; }
        const ns=snapStep(clamp(raw-duration/2,host.start,host.end-duration)); const ne=ns+duration;
        const tEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(tgt.id));
        commitPreview({staffIndex:rowIdx,start:ns,end:ne,valid:!(tgt.oneOnOnes??[]).some(o=>ns<o.end&&ne>o.start)&&!(tgt.deskShifts??[]).some(d=>ns<d.end&&ne>d.start)&&!vrOf(tgt).some(v=>ns<v.end&&ne>v.start)&&!tEvts.some(ev=>ns<ev.end&&ne>ev.start)});
      }
    } else if (type === 'event' && !same) {
      const evt=dayEvents.find(ev=>ev.id===eventId); if (!evt) return;
      const tgt=orderedStaff[rowIdx];
      commitPreview({staffIndex:rowIdx,start:evt.start,end:evt.end,valid:!evt.assignedStaff.includes(tgt.id)&&!tgt.deskShifts?.some(d=>d.start<evt.end&&d.end>evt.start)&&!dayEvents.some(o=>o.id!==eventId&&o.assignedStaff.includes(tgt.id)&&o.start<evt.end&&o.end>evt.start)});
    }
  }

  // ── Bar drop (cross-row) ────────────────────────────────────────────────────
  function handleBarDrop(e, rowIdx) {
    if (!draggingBarInfo) return;
    const { type, staffIndex:si, shiftIndex:shIdx, deskIndex:di, vrIndex:vi, oneOnOneIndex:oi, eventId, staffId } = draggingBarInfo;
    if (si === rowIdx) return;
    const preview = latestPreviewRef.current;   // synchronous truth — never a frame stale
    if (!preview || preview.staffIndex !== rowIdx || !preview.valid || preview.start === null) return;
    setPreviewNow(null); setDraggingBarInfo(null);
    const { start, end } = preview;
    if (type === 'shift') {
      const tgt=orderedStaff[rowIdx];
      const srcId=orderedStaff[si].id; const tgtId=tgt.id; const capIdx=shIdx;
      const doTransfer=()=>setOrderedStaff(prev=>{
        const next=[...prev];
        const sii=prev.findIndex(s=>s.id===srcId); const tii=prev.findIndex(s=>s.id===tgtId);
        if(sii===-1||tii===-1) return prev;
        const src={...next[sii]}; src.shifts=src.shifts.filter((_,j)=>j!==capIdx); src.scheduled=src.shifts.length>0; next[sii]=src;
        const t={...next[tii]}; t.shifts=[...t.shifts,{id:`s${Date.now()}`,start,end}]; t.scheduled=true; next[tii]=t;
        return next;
      });
      doTransfer();
    } else if (type === 'desk') {
      const doMove=()=>setOrderedStaff(prev=>{
        const next=[...prev];
        const src={...next[si]}; src.deskShifts=src.deskShifts.filter((_,j)=>j!==di); next[si]=src;
        const tg={...next[rowIdx]}; tg.deskShifts=[...tg.deskShifts,{id:`d${Date.now()}`,start,end}]; next[rowIdx]=tg;
        return next;
      });
      const conflict=orderedStaff.find((s,ii)=>ii!==rowIdx&&ii!==si&&s.deskShifts?.some(d=>start<d.end&&end>d.start));
      if (conflict) {
        setPendingWarning({title:'Desk Conflict',message:`${conflict.name} is already on desk ${formatTime(start)}–${formatTime(end)}. Move anyway?`,confirmLabel:'Move Anyway',onConfirm:()=>{doMove();setPendingWarning(null);},onCancel:()=>setPendingWarning(null)});
      } else doMove();
    } else if (type === 'vr') {
      const doMove=()=>setOrderedStaff(prev=>{
        const next=[...prev];
        const src={...next[si]}; src.vrShifts=src.vrShifts.filter((_,j)=>j!==vi); next[si]=src;
        const tg={...next[rowIdx]}; tg.vrShifts=[...tg.vrShifts,{id:`v${Date.now()}`,start,end}]; next[rowIdx]=tg;
        return next;
      });
      const conflict=orderedStaff.find((s,ii)=>ii!==rowIdx&&ii!==si&&s.vrShifts?.some(v=>start<v.end&&end>v.start));
      if (conflict) {
        setPendingWarning({title:'VR Conflict',message:`${conflict.name} is already on VR ${formatTime(start)}–${formatTime(end)}. Move anyway?`,confirmLabel:'Move Anyway',onConfirm:()=>{doMove();setPendingWarning(null);},onCancel:()=>setPendingWarning(null)});
      } else doMove();
    } else if (type === 'oneOnOne') {
      // No cross-person conflict prompt: a 1-1 isn't a post only one person can
      // hold, so another row having one at the same time is normal. Text fields
      // travel with it.
      setOrderedStaff(prev=>{
        const next=[...prev];
        const src={...next[si]}; const moved=src.oneOnOnes[oi];
        src.oneOnOnes=src.oneOnOnes.filter((_,j)=>j!==oi); next[si]=src;
        const tg={...next[rowIdx]}; tg.oneOnOnes=[...(tg.oneOnOnes??[]),{...moved,id:`o${Date.now()}`,start,end}]; next[rowIdx]=tg;
        return next;
      });
    } else if (type === 'event') {
      assignEventWithShiftCheck(eventId, rowIdx, { alsoUnassignStaffId: staffId });
    }
  }

  // ── Event assignment ────────────────────────────────────────────────────────
  function assignEventWithShiftCheck(evtId, tgtIdx, { alsoUnassignStaffId=null }={}) {
    const evt=dayEvents.find(ev=>ev.id===evtId); const person=orderedStaff[tgtIdx];
    if (!evt||!person) return;
    const isCovered=person.shifts.some(s=>s.start<=evt.start&&s.end>=evt.end);
    const pid=person.id;
    const doAssign=()=>{
      if (alsoUnassignStaffId) unassignStaffFromEvent(evtId,alsoUnassignStaffId);
      assignStaffToEvent(evtId,pid);
      if (!isCovered) {
        setOrderedStaff(prev=>{
          const pIdx=prev.findIndex(s=>s.id===pid); if(pIdx===-1) return prev;
          const next=[...prev]; const p={...next[pIdx]};
          const hIdx=p.shifts.findIndex(s=>s.start<=evt.end&&s.end>=evt.start);
          if (hIdx!==-1) { p.shifts=[...p.shifts]; p.shifts[hIdx]={...p.shifts[hIdx],start:Math.min(p.shifts[hIdx].start,evt.start),end:Math.max(p.shifts[hIdx].end,evt.end)}; }
          else { p.shifts=[...p.shifts,{id:`s${Date.now()}`,start:evt.start,end:evt.end}]; p.scheduled=true; }
          next[pIdx]=p; return next;
        });
      }
    };
    if (!isCovered) {
      const hasPartial=person.shifts.some(s=>s.start<=evt.end&&s.end>=evt.start);
      setPendingWarning({
        title:hasPartial?'Shift Doesn\'t Cover Event':'No Shift During Event',
        message:hasPartial
          ?<><strong style={{color:'var(--color-text)'}}>{person.name}</strong>'s shift doesn't fully cover <em>{evt.name}</em>. It will be extended.</>
          :<><strong style={{color:'var(--color-text)'}}>{person.name}</strong> has no shift during <em>{evt.name}</em>. A new shift will be created.</>,
        confirmLabel:hasPartial?'Assign & Extend Shift':'Assign & Create Shift',
        onConfirm:()=>{doAssign();setPendingWarning(null);},
        onCancel:()=>setPendingWarning(null),
      });
    } else doAssign();
  }

  // ── Timeline drop (toolbar chips) ───────────────────────────────────────────
  function handleTimelineDrop(si) {
    const preview = latestPreviewRef.current;   // synchronous truth — never a frame stale
    if (activeDragType === 'shift') {
      const p=orderedStaff[si];
      let ns,ne;
      if (preview?.staffIndex===si&&preview.valid) { ns=preview.start; ne=preview.end; }
      else { ns=firstFreeSlot(p.shifts,2); if(ns===null){endDrag();return;} ne=ns+2; }
      const doPlace=()=>setOrderedStaff(prev=>{
        const next=[...prev]; const pp={...next[si]}; pp.scheduled=true;
        pp.shifts=[...pp.shifts,{id:`s${Date.now()}`,start:ns,end:ne}]; next[si]=pp; return sortByShift(next);
      });
      doPlace();
    } else if (activeDragType === 'desk') {
      const p=orderedStaff[si]; const pEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(p.id));
      let ns=null;
      if (preview?.staffIndex===si&&preview.valid&&preview.start!==null) ns=preview.start;
      else { const avoid=[...pEvts,...(p.oneOnOnes??[]),...vrOf(p)]; for (const sh of p.shifts) { const slot=firstFreeSlot(p.deskShifts,1,sh.start,sh.end,avoid); if(slot!==null){ns=slot;break;} } }
      if (ns!==null) {
        const ne=ns+1;
        const doPlace=()=>setOrderedStaff(prev=>{
          const next=[...prev]; const pp={...next[si]};
          pp.deskShifts=[...pp.deskShifts,{id:`d${Date.now()}`,start:ns,end:ne}]; next[si]=pp; return next;
        });
        const conflict=orderedStaff.find((s,ii)=>ii!==si&&s.deskShifts?.some(d=>ns<d.end&&ne>d.start));
        if (conflict) { endDrag(); setPendingWarning({title:'Desk Conflict',message:`${conflict.name} is already on desk ${formatTime(ns)}–${formatTime(ne)}. Place anyway?`,confirmLabel:'Place Anyway',onConfirm:()=>{doPlace();setPendingWarning(null);},onCancel:()=>setPendingWarning(null)}); return; }
        doPlace();
      }
    } else if (activeDragType === 'vr') {
      const p=orderedStaff[si]; const pEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(p.id));
      let ns=null;
      if (preview?.staffIndex===si&&preview.valid&&preview.start!==null) ns=preview.start;
      // Existing desk turns are passed as things to avoid, so an auto-placed VR
      // turn never lands on top of one.
      else { const avoid=[...pEvts,...(p.deskShifts??[]),...(p.oneOnOnes??[])]; for (const sh of p.shifts) { const slot=firstFreeSlot(p.vrShifts,1,sh.start,sh.end,avoid); if(slot!==null){ns=slot;break;} } }
      if (ns!==null) {
        const ne=ns+1;
        const doPlace=()=>setOrderedStaff(prev=>{
          const next=[...prev]; const pp={...next[si]};
          pp.vrShifts=[...pp.vrShifts,{id:`v${Date.now()}`,start:ns,end:ne}]; next[si]=pp; return next;
        });
        const conflict=orderedStaff.find((s,ii)=>ii!==si&&s.vrShifts?.some(v=>ns<v.end&&ne>v.start));
        if (conflict) { endDrag(); setPendingWarning({title:'VR Conflict',message:`${conflict.name} is already on VR ${formatTime(ns)}–${formatTime(ne)}. Place anyway?`,confirmLabel:'Place Anyway',onConfirm:()=>{doPlace();setPendingWarning(null);},onCancel:()=>setPendingWarning(null)}); return; }
        doPlace();
      }
    } else if (activeDragType === 'oneOnOne') {
      const p=orderedStaff[si]; const pEvts=dayEvents.filter(ev=>ev.assignedStaff.includes(p.id));
      let ns=null;
      if (preview?.staffIndex===si&&preview.valid&&preview.start!==null) ns=preview.start;
      else { const avoid=[...pEvts,...(p.deskShifts??[]),...vrOf(p)]; for (const sh of p.shifts) { const slot=firstFreeSlot(p.oneOnOnes??[],1,sh.start,sh.end,avoid); if(slot!==null){ns=slot;break;} } }
      // Nowhere inside a shift to put it — a row with no shift can't host a 1-1.
      if (ns===null) { endDrag(); return; }
      const ne=ns+1;
      // Index the new turn lands at, captured before the append so the editor
      // opened below addresses the right one.
      const newIndex=(p.oneOnOnes??[]).length;
      setOrderedStaff(prev=>{
        const next=[...prev]; const pp={...next[si]};
        pp.oneOnOnes=[...(pp.oneOnOnes??[]),{id:`o${Date.now()}`,start:ns,end:ne,kind:'',withWhom:''}]; next[si]=pp; return next;
      });
      // A 1-1 means nothing until it says what it is and who it's with, so the
      // editor opens immediately rather than leaving an unlabelled bar behind.
      setEditModal({ type:'oneOnOne', staffIndex:si, oneOnOneIndex:newIndex });
    } else if (activeDragType === 'event' && draggingEvtId != null) {
      assignEventWithShiftCheck(draggingEvtId, si);
    }
    endDrag();
  }

  // Freeze the alerts strip while a drag/resize is in progress so it doesn't
  // pop in/out (shifting the page) on every tick — recompute only once the
  // gesture ends (activeBar/draggingBarInfo/activeDragType all cleared).
  const draggingNow    = !!(activeBar || draggingBarInfo || activeDragType);
  if (!draggingNow) alertsRef.current = buildAlerts(orderedStaff.filter(s => s.shifts?.length > 0), dayEvents, dow, { disabledDuties });
  const alerts         = alertsRef.current;

  // Each person's hours on this day, reported up so the weekly over-hours banner
  // tracks edits as they're made — the page's shared schedule cache is only
  // refreshed on load and on finalize, never by the autosave. Held while a drag
  // or resize is in progress, exactly like the alerts strip above, and only sent
  // when a total actually changed, so an edit that doesn't move anyone's hours
  // never re-renders the page.
  const hoursSigRef = useRef('');
  useEffect(() => {
    if (draggingNow) return;
    const hours = {};
    orderedStaff.forEach(person => {
      const total = (person.shifts ?? []).reduce((sum, sh) => sum + (sh.end - sh.start), 0);
      if (total > 0) hours[person.id] = total;
    });
    const sig = JSON.stringify(hours);
    if (sig === hoursSigRef.current) return;
    hoursSigRef.current = sig;
    onHoursChange(dateStr, hours);
  }, [orderedStaff, draggingNow, dateStr, onHoursChange]);

  const dayName        = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dow];
  const monthDay       = date.toLocaleDateString('en-US', { month:'short', day:'numeric' });
  const scheduledToday = orderedStaff.filter(s => s.shifts?.length > 0);
  const nowHour        = now.getHours() + now.getMinutes() / 60;
  const onShiftNow     = scheduledToday.filter(s => s.shifts.some(sh => sh.start <= nowHour && sh.end > nowHour)).length;

  // Stable handle StaffRow reaches through — reassigned each render so the row
  // always calls the latest closures, but the ref object itself never changes,
  // so it doesn't defeat StaffRow's memo.
  handlersRef.current = {
    handleTimelineDragOver, handleBarDragOver, handleTimelineDrop, handleBarDrop,
    handleShiftBarDragStart, handleDeskBarDragStart, handleVrBarDragStart, handleOneOnOneBarDragStart, handleEventBarDragStart,
    handleBarDragEnd, handleBarContextMenu, handleBarMouseDown, handleDeskBarMouseDown, handleVrBarMouseDown,
    handleOneOnOneBarMouseDown, handleEventBarMouseDown, handleNewShiftContextMenu,
  };

  return (
    <div className="glass-surface" style={{ marginBottom:10, borderRadius:6, border:`1px solid ${isToday?'var(--color-today)':'var(--color-border)'}`, overflow:'hidden', contain:'content' }}>

      {/* Day header */}
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'10px 14px', background:isToday?'var(--color-today-tint)':'var(--color-muted)', borderBottom:'1px solid var(--color-border)' }}>
        {/* Baseline, not center: the title, Today tag and stamp are different
            sizes, and Nunito's tall descent makes centered boxes put the small
            text visibly higher than the title. */}
        <div style={{ display:'flex', alignItems:'baseline', gap:9 }}>
          <span style={{ fontSize:15, fontWeight:700, color:isToday?'var(--color-today)':'var(--color-text)' }}>{dayName} · {monthDay}</span>
          {isToday && <span style={{ fontSize:10, fontWeight:600, color:'var(--color-today)', textTransform:'uppercase', letterSpacing:'0.06em', background:'var(--color-today-chip)', padding:'2px 6px', borderRadius:4 }}>Today</span>}
          {describeEditStamp(stamp, finalized) && (
            <span style={{ fontSize:11, fontWeight:700, color:'var(--color-today)' }}>{describeEditStamp(stamp, finalized)}</span>
          )}
        </div>
        <div style={{ display:'flex', gap:12, alignItems:'center' }}>
          {isToday && (
            <div style={{ display:'flex', gap:12, fontSize:12, color:'var(--color-text-dim)' }}>
              <span><strong style={{ color:'var(--color-button)' }}>{scheduledToday.length}</strong> on shift today</span>
              <span><strong style={{ color:'var(--color-button)' }}>{onShiftNow}</strong> on shift now</span>
            </div>
          )}
          {!finalized && (
            <RippleButton
              onClick={clearDay}
              disabled={scheduledToday.length === 0 && !dayEvents.some(ev => ev.assignedStaff.length > 0)}
              tone="red"
              rippleSize="11em"
              style={{ padding:'4px 13px', borderRadius:7, fontSize:12, fontWeight:600, whiteSpace:'nowrap',
                opacity: scheduledToday.length === 0 && !dayEvents.some(ev => ev.assignedStaff.length > 0) ? 0.5 : 1 }}>
              Clear Day
            </RippleButton>
          )}
          {/* Green rather than the accent, matching Finalize All in the page
              header — the two do the same thing at different scopes. */}
          <RippleButton
            onClick={finalized ? handleUnfinalize : ()=>{
              const issues=buildAlerts(orderedStaff.filter(s=>s.shifts?.length>0),dayEvents,dow,{ disabledDuties }).filter(a=>a.type!=='blue');
              if(issues.length>0){setFinalizeWarn(issues);}else{commitFinalize();}
            }}
            tone={finalized ? 'done' : 'green'}
            rippleSize="11em"
            style={{ padding:'4px 13px', borderRadius:7, fontSize:12, fontWeight:600, whiteSpace:'nowrap' }}>
            {finalized?'✓ Finalized':'Finalize'}
          </RippleButton>
        </div>
      </div>

      {/* This day is stale — something saved it elsewhere, so nothing further
          from this editor will land. Shown per day, since the other six may be
          perfectly fine. */}
      {conflict && (
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, padding:'6px 10px', borderBottom:'1px solid var(--color-red)', background:'rgba(200,64,64,0.12)' }}>
          <span style={{ fontSize:11, color:'#f07070' }}>
            <strong>{conflict.by ? `Changed by ${conflict.by}${conflict.at ? ` at ${formatEditTime(conflict.at)}` : ''}.` : 'Changed elsewhere.'}</strong> Edits to this day aren&apos;t saving — reload to pick up the newer version.
          </span>
          <button
            onClick={() => reloadFromBackend().then(() => setConflict(false))}
            style={{ padding:'2px 10px', borderRadius:6, fontSize:11, fontWeight:600, cursor:'pointer', background:'var(--color-red)', color:'white', border:'none', flexShrink:0 }}>
            Reload
          </button>
        </div>
      )}

      {/* Alerts strip */}
      {alerts.length > 0 && (
        <div style={{ padding:'4px 10px', borderBottom:'1px solid var(--color-border)', display:'flex', flexDirection:'column', gap:2 }}>
          {alerts.map((a,i) => (
            <div key={i} style={{ fontSize:11, color:'var(--color-text-dim)', display:'flex', alignItems:'center', gap:6 }}>
              <span style={{ width:6, height:6, borderRadius:'50%', background:a.type==='understaffed'?'var(--color-green)':a.type==='event'?'var(--color-bar-event-dot)':a.type==='vr'?'var(--color-bar-vr-dot)':a.type==='oneOnOne'?'var(--color-bar-oneone-dot)':a.type==='yellow'?'var(--color-bar-desk-dot)':'var(--color-accent-bright)', flexShrink:0 }}/>
              {a.text}
            </div>
          ))}
        </div>
      )}

      {/* Toolbar */}
      {!finalized && (
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8, padding:'5px 10px', borderBottom:'1px solid var(--color-border)' }}>
          <div style={{ display:'flex', alignItems:'center', gap:5, flexWrap:'wrap', flex:1 }}>
            <DragChip label="New Shift" isActive={activeDragType==='shift'} color="var(--color-green)" borderColor="#2a4a38" bg="rgba(74,124,94,0.15)"
              icon={<div style={{width:12,height:8,borderRadius:2,background:'currentColor',opacity:0.8}}/>}
              onDragStart={e=>{e.dataTransfer.effectAllowed='copy';setActiveDragType('shift');}} onDragEnd={endDrag}/>
            {vrEnabled && <DragChip label="New VR Shift" isActive={activeDragType==='vr'} color="var(--color-bar-vr-dot)" borderColor="var(--color-bar-vr)" bg="var(--color-bar-vr-fill)"
              icon={<div style={{width:14,height:10,borderRadius:2,border:'1.5px solid currentColor'}}/>}
              onDragStart={e=>{e.dataTransfer.effectAllowed='copy';setActiveDragType('vr');}} onDragEnd={endDrag}/>}
            <DragChip label="New Desk Shift" isActive={activeDragType==='desk'} color="var(--color-bar-desk-dot)" borderColor="var(--color-bar-desk)" bg="var(--color-bar-desk-fill)"
              icon={<div style={{width:12,height:8,borderRadius:2,border:'1.5px solid currentColor'}}/>}
              onDragStart={e=>{e.dataTransfer.effectAllowed='copy';setActiveDragType('desk');}} onDragEnd={endDrag}/>
            <DragChip label="New 1-1" isActive={activeDragType==='oneOnOne'} color="var(--color-bar-oneone-dot)" borderColor="var(--color-bar-oneone)" bg="var(--color-bar-oneone-fill)"
              icon={<div style={{width:12,height:8,borderRadius:2,border:'1.5px solid currentColor'}}/>}
              onDragStart={e=>{e.dataTransfer.effectAllowed='copy';setActiveDragType('oneOnOne');}} onDragEnd={endDrag}/>
            {dayEvents.length > 0 && <div style={{width:1,alignSelf:'stretch',background:'var(--color-border)',margin:'0 2px'}}/>}
            {dayEvents.map(evt => (
              <DragChip key={evt.id} label={evt.name} isActive={activeDragType==='event'&&draggingEvtId===evt.id}
                color="var(--color-bar-event-dot)" borderColor="var(--color-bar-event)" bg="var(--color-bar-event-fill)"
                icon={<div style={{width:8,height:8,borderRadius:'50%',background:'currentColor'}}/>}
                onDragStart={e=>{e.dataTransfer.effectAllowed='copy';setActiveDragType('event');setDraggingEvtId(evt.id);}} onDragEnd={endDrag}/>
            ))}
          </div>
          <div ref={trashRef}
            onDragOver={e=>e.preventDefault()}
            onDragEnter={()=>setTrashOver(true)}
            onDragLeave={e=>{if(!trashRef.current?.contains(e.relatedTarget))setTrashOver(false);}}
            onDrop={()=>{
              setTrashOver(false);
              if (draggingBarInfo) {
                const {type,staffIndex:si,shiftIndex:shIdx,deskIndex:di,vrIndex:vi,oneOnOneIndex:oi,eventId,staffId}=draggingBarInfo;
                if(type==='shift'){
                  // Clear the desk time, VR time, 1-1s and event assignments that
                  // sat on this shift too — otherwise they stay drawn on a row
                  // that's no longer scheduled. The extent captured at drag start
                  // is what's compared against, not the bar's current position:
                  // dragging it up here moved it (see removeShiftAndSweep).
                  const person = orderedStaff[si];
                  const { person: swept, events } = removeShiftAndSweep(
                    person, shIdx,
                    dayEvents.filter(ev => ev.assignedStaff.includes(person.id)),
                    draggingBarInfo.originalStart != null
                      ? { start: draggingBarInfo.originalStart, end: draggingBarInfo.originalEnd }
                      : null,
                  );
                  setOrderedStaff(prev=>{const next=[...prev];next[si]=swept;return sortByShift(next);});
                  events.forEach(ev => unassignStaffFromEvent(ev.id, person.id));
                }
                else if(type==='desk'){setOrderedStaff(prev=>{const next=[...prev];const p={...next[si]};p.deskShifts=p.deskShifts.filter((_,j)=>j!==di);next[si]=p;return next;});}
                else if(type==='vr'){setOrderedStaff(prev=>{const next=[...prev];const p={...next[si]};p.vrShifts=p.vrShifts.filter((_,j)=>j!==vi);next[si]=p;return next;});}
                else if(type==='oneOnOne'){setOrderedStaff(prev=>{const next=[...prev];const p={...next[si]};p.oneOnOnes=(p.oneOnOnes??[]).filter((_,j)=>j!==oi);next[si]=p;return next;});}
                else if(type==='event'){unassignStaffFromEvent(eventId,staffId);}
                setDraggingBarInfo(null);
              }
              endDrag();
            }}
            style={{ display:'flex', alignItems:'center', gap:5, padding:'4px 10px', borderRadius:8, fontSize:11, fontWeight:500, cursor:'default', userSelect:'none', flexShrink:0, border:`1px solid ${trashOver?'var(--color-red)':'var(--color-border)'}`, color:trashOver?'#f07070':'var(--color-text-dim)', background:trashOver?'rgba(200,64,64,0.12)':'transparent' }}>
            <DeleteIcon size={12} /> Remove
          </div>
        </div>
      )}

      {/* Time header + Staff rows. The hour row stays pinned to the top of the
          window while this day's rows scroll past, then leaves with the last
          row (useStickyHeader — plain sticky can't work here, see the hook).
          On a phone the timeline keeps a readable width and slides sideways
          instead of crushing every bar into the screen, like Everyone's
          Schedule. The hour row is inside the slide, so it moves with the bars.
          Desktop keeps the full-width, non-scrolling layout. Drag and resize
          math reads the timeline's on-screen rect, so it holds while scrolled —
          except the cached row rects the drop preview uses, which go stale the
          moment the rows slide, so scrolling drops them. */}
      <div ref={dayRowsRef} className="overflow-x-auto lg:overflow-visible"
        onScroll={() => rowRectCacheRef.current.clear()}>
      <div className="min-w-[900px] lg:min-w-0">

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

      <div>
        {orderedStaff.map((person, i) => (
          <StaffRow
            key={person.id}
            person={person}
            rowIndex={i}
            isLast={i === orderedStaff.length - 1}
            finalized={finalized}
            preview={previewInfo?.staffIndex === i ? previewInfo : null}
            isHover={hoverRow === i}
            activeDragType={activeDragType}
            draggingBarInfo={draggingBarInfo}
            activeBar={activeBar}
            dayEvents={dayEvents}
            availBlocks={getAvailability(person.id, dow)}
            handlers={handlersRef}
          />
        ))}
      </div>

      </div>
      </div>
      {/* end time header + staff rows wrapper */}

      <DayEventsList events={dayEvents} staff={orderedStaff} onDelete={handleDeleteEvent} />

      {/* Modals */}
      {contextMenu && <ContextMenu x={contextMenu.x} y={contextMenu.y} onEdit={handleContextMenuEdit} onDelete={handleContextMenuDelete} onClose={()=>setContextMenu(null)}/>}
      {editModal && <EditModal target={editModal} orderedStaff={orderedStaff} dayEvents={dayEvents} onSave={handleEditSave} onClose={()=>setEditModal(null)}/>}
      {pendingWarning && <WarningModal title={pendingWarning.title} message={pendingWarning.message} confirmLabel={pendingWarning.confirmLabel} onConfirm={pendingWarning.onConfirm} onCancel={pendingWarning.onCancel}/>}
      {applyTplOpen && <ApplyTemplateCalendarModal templates={templates} allStaff={allStaff} saveDaySchedule={saveDaySchedule} onClose={()=>setApplyTplOpen(false)} onApplyStaff={(newStaff,ds)=>{if(newStaff) onReloadDay(ds);}}/>}
      {finalizeWarn && (
        <WarningModal
          title="Schedule Has Issues"
          message={
            <div>
              <p style={{ marginBottom:8 }}>The following issues were found:</p>
              <ul style={{ listStyle:'none', padding:0, display:'flex', flexDirection:'column', gap:4 }}>
                {finalizeWarn.map((a,i) => (
                  <li key={i} style={{ display:'flex', alignItems:'flex-start', gap:6, fontSize:12 }}>
                    <span style={{ width:8, height:8, borderRadius:'50%', background:a.type==='understaffed'?'var(--color-green)':a.type==='event'?'var(--color-bar-event-dot)':a.type==='vr'?'var(--color-bar-vr-dot)':a.type==='oneOnOne'?'var(--color-bar-oneone-dot)':'var(--color-bar-desk-dot)', flexShrink:0, marginTop:3 }}/>
                    <span style={{ color:'var(--color-text-dim)' }}>{a.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          }
          confirmLabel="Finalize Anyway"
          onConfirm={()=>{setFinalizeWarn(null);commitFinalize();}}
          onCancel={()=>setFinalizeWarn(null)}
        />
      )}
    </div>
  );
}), (prev, next) => {
  // Custom comparison: only re-render if core props change, ignore templates changes
  return prev.date === next.date &&
         prev.allStaff === next.allStaff &&
         eventsSig(prev.dayEvents) === eventsSig(next.dayEvents) &&
         prev.getDaySchedule === next.getDaySchedule &&
         prev.saveDaySchedule === next.saveDaySchedule &&
         prev.assignStaffToEvent === next.assignStaffToEvent &&
         prev.unassignStaffFromEvent === next.unassignStaffFromEvent &&
         prev.updateEvent === next.updateEvent &&
         prev.removeEvent === next.removeEvent &&
         prev.onFinalizedChange === next.onFinalizedChange &&
         prev.onLoadingChange === next.onLoadingChange &&
         prev.onReloadDay === next.onReloadDay &&
         prev.onHoursChange === next.onHoursChange &&
         // getAvailability is reference-stable, so this is effectively free;
         // `availability` is the one that actually changes, and it has to be
         // compared or a landed fetch would never redraw the blue bars.
         prev.getAvailability === next.getAvailability &&
         prev.availability === next.availability &&
         prev.eventsLoaded === next.eventsLoaded;
});

// ── Page ───────────────────────────────────────────────────────────────────────

export default function WeeklyViewPage() {
  const { events, currentDate, getDaySchedule, staff, saveDaySchedule, assignStaffToEvent, unassignStaffFromEvent, updateEvent, removeEvent, setWeeklyViewLoading, availability, getAvailability, eventsLoaded } = useScheduleContext();
  const { templates, addTemplate } = useTemplates();
  const [weekStart,    setWeekStart]    = useState(() => getMondayOf(currentDate));
  const [saveModal,    setSaveModal]    = useState(false);
  const [applyTplOpen, setApplyTplOpen] = useState(false);
  const [tplName,      setTplName]      = useState('');
  const [tplDesc,      setTplDesc]      = useState('');
  const [nameError,    setNameError]    = useState('');
  const [finalizeAllWarn,  setFinalizeAllWarn]  = useState(null);  // [{ label, issues }]

  // Each DayEditor reports its own finalized state here (via onFinalizedChange)
  // whenever it changes — including auto-unfinalizing itself from an edit — so
  // "Finalize All" always reflects the real state instead of a stale toggle.
  const [finalizedMap, setFinalizedMap] = useState({});
  const handleFinalizedChange = useCallback((key, isFinalized) => {
    setFinalizedMap(prev => prev[key] === isFinalized ? prev : { ...prev, [key]: isFinalized });
  }, []);

  // Each DayEditor reports its staff's hours for its date (via onHoursChange) as
  // they change, keyed by date. The over-hours banner sums these, so it reflects
  // what's on screen now rather than what was last loaded or finalized.
  const [hoursByDay, setHoursByDay] = useState({});
  const handleHoursChange = useCallback((key, hours) => {
    setHoursByDay(prev => ({ ...prev, [key]: hours }));
  }, []);

  // Each DayEditor reports whether it's still loading its saved schedule from
  // the backend — drives the header spinner while any day is fetching.
  const [loadingMap, setLoadingMap] = useState({});
  const handleLoadingChange = useCallback((key, isLoading) => {
    setLoadingMap(prev => prev[key] === isLoading ? prev : { ...prev, [key]: isLoading });
  }, []);

  // Imperative handles to each mounted DayEditor, keyed by day string. Lets
  // "Finalize All" read each day's issues / commit it without lifting its
  // local editing state into the parent (which would re-introduce cross-day
  // re-renders). The per-key ref-setter callbacks live in `daySetters` below
  // (stable per week, so the hot edit path doesn't detach/reattach refs).
  const dayHandles = useRef({});

  // Lets any ApplyTemplateCalendarModal instance (whichever day's "Apply
  // Template" button opened it) force a re-sync of a *different* day's data
  // from the backend — needed since applying a template can touch dates other
  // than the one the modal happened to be opened from.
  const reloadDay = useCallback((key) => {
    dayHandles.current[key]?.reload();
  }, []);

  function allDayHandles() {
    return weekData.map(d => dayHandles.current[d.key]).filter(Boolean);
  }
  function pendingDays() {
    return allDayHandles().filter(h => !h.isFinalized());
  }
  function handleFinalizeAll() {
    if (weekFinalized) { allDayHandles().forEach(h => h.unfinalize()); return; }
    const pending = pendingDays();
    if (pending.length === 0) return;
    const withIssues = pending.map(h => ({ label: h.label, issues: h.getIssues() })).filter(x => x.issues.length > 0);
    if (withIssues.length > 0) { setFinalizeAllWarn(withIssues); return; }
    pending.forEach(h => h.commit());
  }
  function confirmFinalizeAll() {
    pendingDays().forEach(h => h.commit());
    setFinalizeAllWarn(null);
  }

  const weekDays = useMemo(() => Array.from({ length:7 }, (_,i) => addDays(weekStart,i)), [weekStart]);

  // Each day's events for the week. getEventsForDate returns a fresh array
  // every render, but that no longer forces all 7 memoized DayEditors to
  // re-render on every parent update (an auto-save, or updateEvent firing on
  // each mousemove of an event resize): DayEditor's memo comparator compares
  // event *content* via eventsSig, so only the day whose events actually
  // changed re-renders. `date` stays reference-stable because it comes from
  // the weekDays memo, so the comparator's `prev.date === next.date` holds.
  const weekData = weekDays.map(date => ({
    date,
    key: toDateStr(date),
    dayEvents: getEventsForDate(date, events),
  }));

  // Stable ref-setter callback per day key, rebuilt only when the week changes
  // (not on every event edit), so DayEditor refs aren't detached/reattached on
  // the hot path. Derived via useMemo rather than lazily populating a ref
  // during render (which mutates a ref mid-render). dayHandles.current is still
  // written only when React attaches the ref, in the commit phase.
  const daySetters = useMemo(() => {
    const map = {};
    weekDays.forEach(date => {
      const key = toDateStr(date);
      map[key] = el => { dayHandles.current[key] = el; };
    });
    return map;
  }, [weekDays]);

  // A day that hasn't reported in yet defaults to finalized, matching each
  // DayEditor's own default — so the button doesn't flash "Finalize All" on load.
  const weekFinalized = weekData.every(d => finalizedMap[d.key] ?? true);
  // A day that hasn't reported in yet defaults to still-loading — otherwise the very
  // first render (before any DayEditor's fetch effect has fired) would read as "not
  // loading" and immediately clear the spinner set the instant the nav link was clicked.
  const weekLoading    = weekData.some(d => loadingMap[d.key] ?? true);

  // Mirror the loading state into shared context so the sidebar nav link can show
  // a spinner while this page isn't necessarily mounted to read it directly. Clear
  // it on unmount so navigating away doesn't leave the sidebar spinner stuck on.
  useEffect(() => {
    setWeeklyViewLoading(weekLoading);
  }, [weekLoading, setWeeklyViewLoading]);
  useEffect(() => () => setWeeklyViewLoading(false), [setWeeklyViewLoading]);

  const maxHoursById = useMemo(() => {
    const m = new Map(); staff.forEach(s => { if(s.maxHoursPerWeek!=null) m.set(s.id,s.maxHoursPerWeek); }); return m;
  }, [staff]);

  // Live weekly totals, summed from what each day box last reported. Only this
  // week's dates count — a day from the previous week can linger in hoursByDay
  // after navigating, but it's never one of weekDays.
  const overHoursAlerts = useMemo(() => {
    const totals = new Map();
    weekDays.forEach(date => {
      Object.entries(hoursByDay[toDateStr(date)] ?? {}).forEach(([id, hrs]) => {
        totals.set(Number(id), (totals.get(Number(id)) ?? 0) + hrs);
      });
    });
    const nameById = new Map(staff.map(s => [s.id, s.name]));
    return [...totals.entries()]
      .filter(([id, total]) => { const mx = maxHoursById.get(id); return mx != null && total > mx; })
      .map(([id, total]) => ({ name: nameById.get(id) ?? 'Unknown', total, max: maxHoursById.get(id) }))
      .sort((a, b) => (b.total - b.max) - (a.total - a.max));
  }, [weekDays, hoursByDay, staff, maxHoursById]);

  function prevWeek() { setWeekStart(d => addDays(d,-7)); }
  function nextWeek() { setWeekStart(d => addDays(d,7)); }

  async function handleSaveTemplate() {
    const trimmed = tplName.trim();
    if (!trimmed) { setNameError('Template name is required'); return; }

    // Read the week from the backend rather than trusting getDaySchedule. That
    // cache is only ever written by an edit — the per-day fetch in DayEditor
    // keeps its result in local state — so on a freshly loaded week every lookup
    // missed and fell through to the hardcoded `weeklyTemplates` seed data. This
    // silently captured mock shifts as the manager's template instead of the
    // schedule they were looking at.
    //
    // The cache stays as a second choice: it holds an edit that hasn't been
    // flushed by the debounced save yet, which the backend wouldn't have. A day
    // with neither captures as empty, which is what "never saved" means.
    let savedByDate;
    try {
      savedByDate = buildSavedScheduleMap(
        await schedulesApi.getRange(toDateStr(weekDays[0]), toDateStr(weekDays[6])),
      );
    } catch {
      setNameError('Could not read this week from the server. Try again.');
      return;
    }

    const days = Object.fromEntries(weekDays.map((date,i) => {
      const src = savedByDate[toDateStr(date)]
        ?? getDaySchedule(toDateStr(date))
        ?? getDaySchedule(date.toDateString())
        ?? [];
      return [ALL_DAYS[i], { staff: src.map(normalizeStaff).filter(s=>s.shifts?.length>0) }];
    }));

    // A duplicate name isn't rejected — addTemplate numbers the copy.
    try {
      await addTemplate({ type:'week', name:trimmed, description:tplDesc.trim(), days });
    } catch (err) {
      setNameError(err.message || 'Failed to save template');
      return;
    }
    setSaveModal(false); setTplName(''); setTplDesc(''); setNameError('');
  }

  const weekLabel = (() => {
    const s = weekStart.toLocaleDateString('en-US',{month:'short',day:'numeric'});
    const e = weekDays[6].toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
    return `${s} – ${e}`;
  })();

  // Used by the two week-nav arrows only.
  const navBtn = { padding:'7px 15px', borderRadius:7, border:'1px solid var(--color-border)', background:'var(--color-muted)', color:'var(--color-text)', fontSize:13, cursor:'pointer' };
  const ti = { width:'100%', padding:'8px 10px', borderRadius:7, fontSize:13, background:'var(--color-muted)', color:'var(--color-text)', outline:'none', boxSizing:'border-box' };

  return (
    <div style={{ fontFamily:'inherit' }}>
      {/* Page header.
          Everything sits in normal flow and is allowed to wrap. The title and the
          button group used to be absolutely positioned against a centred week
          nav, which looks right on a wide screen but takes both out of flow — so
          at narrow widths nothing could push anything else aside and the buttons
          simply printed over the title and arrows.
          The two side regions share flex:1, which keeps the nav optically centred
          when there's room without needing absolute positioning to do it.
          Sits on the same glass card as the Daily header. Lifted above the cards
          below it for the same reason too: glass-surface makes each card its own
          stacking context, so without this the bar-color picker's popover would
          paint under the day cards.
          On a phone it stacks instead: the title and the week nav each get a
          centred line, then all the actions share one centred line — Apply, Save
          as Template, Finalize All, then the color picker — with their text
          scaled to the screen width so the four fit side by side. The order-*
          classes do the reshuffle, so the desktop row keeps its order. */}
      <div className="p-4 sm:p-5 rounded-md mb-6 border glass-surface"
        style={{ display:'flex', flexWrap:'wrap', alignItems:'center', gap:14, borderColor:'var(--color-border)', position:'relative', zIndex:20 }}>
        <h2 className="w-full text-center lg:w-auto lg:text-left"
          style={{ flex:'1 1 auto', fontSize:22, fontWeight:700, color:'var(--color-text)', margin:0, whiteSpace:'nowrap' }}>
          Weekly Schedule
        </h2>
        <div className="w-full justify-center lg:w-auto"
          style={{ display:'flex', alignItems:'center', gap:10, flexShrink:0 }}>
          <button onClick={prevWeek} style={{ ...navBtn, display:'flex', alignItems:'center', justifyContent:'center' }}><ArrowLeftIcon size={19} /></button>
          <span style={{ fontSize:14, fontWeight:500, color:'var(--color-text)', minWidth:190, textAlign:'center' }}>{weekLabel}</span>
          <button onClick={nextWeek} style={{ ...navBtn, display:'flex', alignItems:'center', justifyContent:'center' }}><ArrowRightIcon size={19} /></button>
        </div>
        <div className="w-full flex flex-wrap justify-center items-center gap-1 lg:w-auto lg:justify-end lg:gap-3"
          style={{ flex:'1 1 auto' }}>
          {/* Studio-wide switch for the VR post, and the bar color picker. Both
              are settings rather than edits to the schedule, so neither is gated
              on whether the week is finalized. */}
          <div className="order-4 lg:order-none" style={{ display:'flex' }}>
            <BarColorPicker align="right" />
          </div>
          {/* VR switch hidden for now; uncomment (and its import) to bring it back. */}
          {/* <VrToggle /> */}
          {/* The same accent button with the ripple hover as the Daily header's,
              so the two pages' action rows match. On a phone the text scales
              with the screen (9–12px) and the padding tightens, so the whole row
              fits on one line; if a very narrow screen still can't, it wraps
              centred rather than running off the card. */}
          <RippleButton onClick={()=>setApplyTplOpen(true)}
            className="order-1 lg:order-none px-1 py-1.5 text-[length:clamp(9px,2.6vw,12px)] lg:px-3.5 lg:text-[13px]"
            style={{ borderRadius:8, fontWeight:600, whiteSpace:'nowrap' }}>
            Apply Template
          </RippleButton>
          <RippleButton onClick={()=>{setTplName('');setTplDesc('');setNameError('');setSaveModal(true);}}
            rippleSize="20em"
            className="order-2 lg:order-none px-1 py-1.5 text-[length:clamp(9px,2.6vw,12px)] lg:px-3.5 lg:text-[13px]"
            style={{ borderRadius:8, fontWeight:600, whiteSpace:'nowrap' }}>
            Save as Weekly Template
          </RippleButton>
          {/* Separates the template actions from finalizing, which is the one
              action here that publishes the week. Desktop only — there's no
              room for it in the phone row. */}
          <div aria-hidden="true" className="hidden lg:block" style={{ width:1, height:22, background:'#fff', flexShrink:0 }} />
          <RippleButton onClick={handleFinalizeAll}
            tone={weekFinalized ? 'done' : 'green'}
            className="order-3 lg:order-none px-1 py-1.5 text-[length:clamp(9px,2.6vw,12px)] lg:px-3.5 lg:text-[13px]"
            style={{ borderRadius:8, fontWeight:600, whiteSpace:'nowrap' }}>
            {weekFinalized ? '✓ All Finalized' : 'Finalize All'}
          </RippleButton>
        </div>
      </div>

      {/* Over-hours alert */}
      {overHoursAlerts.length > 0 && (
        <div style={{ marginBottom:12, padding:'10px 14px', borderRadius:10, border:'1px solid rgba(220,80,60,0.4)', background:'rgba(200,60,40,0.08)', display:'flex', flexDirection:'column', gap:4 }}>
          <div style={{ fontSize:12, fontWeight:700, color:'var(--color-red)', marginBottom:2 }}>⚠ Over Weekly Hour Limit</div>
          {overHoursAlerts.map(({name,total,max})=>(
            <div key={name} style={{ fontSize:12, color:'var(--color-text-dim)', display:'flex', gap:6 }}>
              <span style={{ color:'var(--color-text)', fontWeight:600 }}>{name}</span>
              <span>is scheduled for <strong style={{ color:'var(--color-red)' }}>{total%1===0?total:total.toFixed(1)}h</strong> — limit is {max}h</span>
            </div>
          ))}
        </div>
      )}

      {/* Day editors */}
      <div>
        {weekData.map(({ date, key, dayEvents }) => (
          <DayEditor
            key={key}
            ref={daySetters[key]}
            date={date}
            allStaff={staff}
            dayEvents={dayEvents}
            availability={availability}
            getAvailability={getAvailability}
            eventsLoaded={eventsLoaded}
            getDaySchedule={getDaySchedule}
            saveDaySchedule={saveDaySchedule}
            assignStaffToEvent={assignStaffToEvent}
            unassignStaffFromEvent={unassignStaffFromEvent}
            updateEvent={updateEvent}
            removeEvent={removeEvent}
            templates={templates}
            onFinalizedChange={handleFinalizedChange}
            onLoadingChange={handleLoadingChange}
            onReloadDay={reloadDay}
            onHoursChange={handleHoursChange}
          />
        ))}
      </div>

      {/* Save as Weekly Template modal */}
      {saveModal && (
        <div style={{ position:'fixed', inset:0, zIndex:1000, display:'flex', alignItems:'center', justifyContent:'center', background:'rgba(0,0,0,0.55)' }} onClick={e=>{if(e.target===e.currentTarget)setSaveModal(false);}}>
          <div style={{ background:'var(--color-surface)', border:'1px solid var(--color-border)', borderRadius:14, padding:28, width:360, boxShadow:'0 8px 32px rgba(0,0,0,0.4)' }}>
            <h3 style={{ margin:'0 0 16px', fontSize:16, fontWeight:700, color:'var(--color-text)' }}>Save as Weekly Template</h3>
            <div style={{ marginBottom:12 }}>
              <label style={{ display:'block', fontSize:12, fontWeight:600, color:'var(--color-text-dim)', marginBottom:5 }}>Template Name *</label>
              <input autoFocus value={tplName} onChange={e=>{setTplName(e.target.value);setNameError('');}} onKeyDown={e=>e.key==='Enter'&&handleSaveTemplate()}
                style={{...ti, border:`1px solid ${nameError?'var(--color-red)':'var(--color-border)'}`}}/>
              {nameError && <div style={{ fontSize:11, color:'var(--color-red)', marginTop:4 }}>{nameError}</div>}
            </div>
            <div style={{ marginBottom:20 }}>
              <label style={{ display:'block', fontSize:12, fontWeight:600, color:'var(--color-text-dim)', marginBottom:5 }}>Description (optional)</label>
              <input value={tplDesc} onChange={e=>setTplDesc(e.target.value)} style={{...ti, border:'1px solid var(--color-border)'}}/>
            </div>
            <div style={{ display:'flex', gap:10, justifyContent:'flex-end' }}>
              <button onClick={()=>setSaveModal(false)} style={{ padding:'8px 16px', borderRadius:8, border:'1px solid var(--color-border)', background:'var(--color-muted)', color:'var(--color-text)', fontSize:13, cursor:'pointer' }}>Cancel</button>
              <button onClick={handleSaveTemplate} style={{ padding:'8px 16px', borderRadius:8, border:'none', background:'var(--color-button)', color:'var(--color-button-text)', fontSize:13, fontWeight:600, cursor:'pointer' }}>Save Template</button>
            </div>
          </div>
        </div>
      )}

      {applyTplOpen && (
        <ApplyTemplateCalendarModal templates={templates} allStaff={staff} saveDaySchedule={saveDaySchedule} onClose={()=>setApplyTplOpen(false)} onApplyStaff={(newStaff,ds)=>{if(newStaff) reloadDay(ds);}}/>
      )}

      {finalizeAllWarn && (
        <WarningModal
          title="Some Days Have Issues"
          message={
            <div>
              <p style={{ marginBottom:10 }}>
                {finalizeAllWarn.length} {finalizeAllWarn.length===1?'day has':'days have'} scheduling issues. Finalize the whole week anyway?
              </p>
              <div style={{ display:'flex', flexDirection:'column', gap:10, maxHeight:280, overflowY:'auto' }}>
                {finalizeAllWarn.map((d,i) => (
                  <div key={i}>
                    <div style={{ fontSize:12, fontWeight:700, color:'var(--color-text)', marginBottom:4 }}>{d.label}</div>
                    <ul style={{ listStyle:'none', padding:0, display:'flex', flexDirection:'column', gap:3 }}>
                      {d.issues.map((a,j) => (
                        <li key={j} style={{ display:'flex', alignItems:'flex-start', gap:6, fontSize:12 }}>
                          <span style={{ width:7, height:7, borderRadius:'50%', background:a.type==='understaffed'?'var(--color-green)':a.type==='event'?'var(--color-bar-event-dot)':a.type==='vr'?'var(--color-bar-vr-dot)':a.type==='oneOnOne'?'var(--color-bar-oneone-dot)':'var(--color-bar-desk-dot)', flexShrink:0, marginTop:4 }}/>
                          <span style={{ color:'var(--color-text-dim)' }}>{a.text}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          }
          confirmLabel="Finalize All Anyway"
          onConfirm={confirmFinalizeAll}
          onCancel={()=>setFinalizeAllWarn(null)}
        />
      )}
    </div>
  );
}
