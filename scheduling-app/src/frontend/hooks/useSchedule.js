import { useState, useEffect, useCallback, useRef } from 'react';
import { initialStaff, initialEvents } from '../../data/mockData';
import mockAvailability from '../../data/mockAvailability';
import { staffApi, eventsApi, availabilityApi } from '../utils/api';
import { useLiveRefetch } from './useLiveRefetch';
import { useAuth } from '../context/AuthContext';

// Returned for anyone with no availability on a given day. A shared constant, not
// a fresh `[]` per call: the weekly view passes these blocks straight into a
// shallow-memoized StaffRow, and a new array each render would defeat the memo.
const NO_AVAILABILITY = Object.freeze([]);

export function useSchedule() {
  const { user } = useAuth();
  const [staff, setStaff] = useState(initialStaff);

  // Load staff from the API on mount; fall back to mock data if the server is unreachable.
  useEffect(() => {
    staffApi.getAll()
      .then(data => setStaff(data))
      .catch(() => { /* backend not running — mock data stays */ });
  }, []);
  const [events, setEvents] = useState(initialEvents);
  // False until the first events fetch settles. The schedule editors treat a
  // change in a day's events as an edit to save, so until the real list has
  // arrived they must not — the swap from placeholder to real events is not
  // something the manager did.
  const [eventsLoaded, setEventsLoaded] = useState(false);

  // Load events from the API on mount; fall back to mock data if the server is unreachable.
  useEffect(() => {
    eventsApi.getAll()
      .then(data => setEvents(data))
      .catch(() => { /* backend not running — mock data stays */ })
      .finally(() => setEventsLoaded(true));
  }, []);

  // Live ref of events so assign/unassignStaffToEvent can stay referentially
  // stable (no [events] dep). Without this, every event edit gives the
  // memoized weekly-view DayEditors new callback props and re-renders all 7
  // days on every mousemove of an event resize.
  const eventsRef = useRef(events);
  useEffect(() => { eventsRef.current = events; }, [events]);

  // ── Availability ────────────────────────────────────────────────────────────
  // The single source for "when can this person work", shaped
  // { [staffId]: { [dayOfWeek]: [{ start, end }] } }.
  //
  // This used to be split: the three schedule editors read the hardcoded
  // src/data/mockAvailability.js while the generator, the manager's availability
  // page and the employee's own submissions all used the database. They agreed
  // only until somebody actually changed their availability in the app — after
  // which the editors drew stale blue bars and flagged perfectly valid shifts as
  // "outside availability". Everything reads this now; the mock file is only
  // seed data for the backend's seed:availability script.
  //
  // Starts empty rather than seeded with mock data. An empty map is honest — it
  // says "nothing loaded yet" — whereas pre-seeding means any view reading this
  // before the fetch lands silently gets sample data and looks plausible while
  // being wrong, which is the exact bug this whole source was consolidated to
  // kill. Mock data is used only as an explicit offline fallback below.
  const [availability, setAvailability] = useState({});

  // Scoped to what the caller is allowed to see, mirroring the API: a manager
  // reads the whole roster; an employee reads only their own record. Doing it
  // per-role rather than manager-only matters — gating the fetch entirely would
  // leave employees with a permanently empty (previously: permanently mock) map,
  // so any employee-facing view added later would quietly render the wrong thing.
  const loadAvailability = useCallback(async () => {
    const isManager = user?.role === 'manager';
    const staffId = user?.staffId ?? null;
    if (!isManager && staffId == null) return;

    try {
      let byStaff = {};
      if (isManager) {
        const rows = await availabilityApi.getAll();
        rows.forEach(row => { byStaff[row.staffId] = row.days ?? {}; });
      } else {
        // Employees may read exactly one record — their own. Everyone else
        // correctly resolves to no availability, matching what the server allows.
        const row = await availabilityApi.getOne(staffId).catch(() => null);
        byStaff = row ? { [staffId]: row.days ?? {} } : {};
      }

      // Only swap the object when something actually changed. The identity of
      // this state is what memoized consumers compare, so replacing it on every
      // poll would re-render all seven weekly-view days every 45 seconds for
      // nothing.
      setAvailability(prev =>
        JSON.stringify(prev) === JSON.stringify(byStaff) ? prev : byStaff,
      );
    } catch {
      // Backend unreachable. Sample data keeps the editors usable offline in dev,
      // and only ever a manager sees it — an employee falling back to sample data
      // would be showing them somebody else's hours as their own.
      if (isManager) setAvailability(prev => (prev === mockAvailability ? prev : mockAvailability));
    }
  }, [user?.role, user?.staffId]);

  // Refetched on focus and a slow poll, so a manager building a schedule picks up
  // an availability submission without reloading the page.
  useLiveRefetch(loadAvailability, Boolean(user));

  // Read through a ref so the getter's identity never changes. The weekly view's
  // DayEditor is React.memo'd with a hand-written comparator; an unstable
  // callback prop there re-renders all seven days on every mousemove. Components
  // that need to re-render when availability *arrives* should depend on the
  // `availability` object itself, which this deliberately doesn't close over.
  const availabilityRef = useRef(availability);
  useEffect(() => { availabilityRef.current = availability; }, [availability]);

  const getAvailability = useCallback(
    (staffId, dayOfWeek) =>
      availabilityRef.current?.[staffId]?.[dayOfWeek] ?? NO_AVAILABILITY,
    [],
  );

  const [currentDate, setCurrentDate] = useState(new Date());
  const [daySchedules, setDaySchedules] = useState({});

  // Set by the Weekly view (manager) / Team Schedule (employee) while fetching
  // each day's saved schedule, so the persistent sidebar nav can show a loading
  // indicator next to the link.
  const [weeklyViewLoading, setWeeklyViewLoading] = useState(false);
  const [teamScheduleLoading, setTeamScheduleLoading] = useState(false);

  // Keep a live ref of daySchedules so getDaySchedule can stay a stable
  // reference (no dependency on the latest state). This lets React.memo'd
  // consumers like the weekly view skip re-rendering when a sibling saves.
  const daySchedulesRef = useRef(daySchedules);
  useEffect(() => { daySchedulesRef.current = daySchedules; }, [daySchedules]);

  // Returns the saved event, plus `alert` ({ sent, failed }) when the request
  // asked for Slack DMs. `alert` is a one-off report for the form, not part of
  // the event, so it's kept out of the events list.
  const addEvent = useCallback(async (event) => {
    const { alert, ...created } = await eventsApi.create(event);
    setEvents(prev => [...prev, created]);
    return alert ? { ...created, alert } : created;
  }, []);

  // updateEvent fires on every mousemove while resizing an event bar, so the
  // network call is debounced per-event — otherwise a single drag would fire
  // dozens of PATCH requests at the live Atlas cluster.
  const updateEventTimersRef = useRef({});
  const updateEvent = useCallback((id, changes) => {
    setEvents(prev => prev.map(e => e.id === id ? { ...e, ...changes } : e));
    clearTimeout(updateEventTimersRef.current[id]);
    updateEventTimersRef.current[id] = setTimeout(() => {
      eventsApi.update(id, changes).catch(() => {});
    }, 400);
  }, []);

  const removeEvent = useCallback(async (id) => {
    await eventsApi.remove(id);
    setEvents(prev => prev.filter(e => e.id !== id));
  }, []);

  const assignStaffToEvent = useCallback((eventId, staffId) => {
    const evt = eventsRef.current.find(e => e.id === eventId);
    if (!evt || evt.assignedStaff.includes(staffId)) return;
    const assignedStaff = [...evt.assignedStaff, staffId];
    setEvents(prev => prev.map(e => e.id === eventId ? { ...e, assignedStaff } : e));
    eventsApi.update(eventId, { assignedStaff }).catch(() => {});
  }, []);

  const unassignStaffFromEvent = useCallback((eventId, staffId) => {
    const evt = eventsRef.current.find(e => e.id === eventId);
    if (!evt) return;
    const assignedStaff = evt.assignedStaff.filter(id => id !== staffId);
    setEvents(prev => prev.map(e => e.id === eventId ? { ...e, assignedStaff } : e));
    eventsApi.update(eventId, { assignedStaff }).catch(() => {});
  }, []);

  const updateStaffMaxHours = useCallback((staffId, maxHoursPerWeek) => {
    setStaff(prev =>
      prev.map(s => s.id === staffId ? { ...s, maxHoursPerWeek } : s)
    );
    staffApi.update(staffId, { maxHoursPerWeek }).catch(() => {});
  }, []);

  // Awaited, unlike the other staff updates: a rename can be refused (a name
  // already on the roster), and the Manage Staff dialog has to show why.
  const updateStaffName = useCallback(async (staffId, name) => {
    const updated = await staffApi.update(staffId, { name });
    setStaff(prev => prev.map(s => s.id === staffId ? { ...s, name: updated.name } : s));
    return updated;
  }, []);

  // Linking or unlinking someone's Slack account changes their photo.
  const setSlackFields = (staffId, updated) =>
    setStaff(prev => prev.map(s => s.id === staffId
      ? { ...s, slackUserId: updated.slackUserId, slackName: updated.slackName, avatarUrl: updated.avatarUrl }
      : s));

  const linkStaffSlack = useCallback(async (staffId, email) => {
    const updated = await staffApi.linkSlack(staffId, email);
    setSlackFields(staffId, updated);
    return updated;
  }, []);

  const unlinkStaffSlack = useCallback(async (staffId) => {
    const updated = await staffApi.unlinkSlack(staffId);
    setSlackFields(staffId, updated);
    return updated;
  }, []);

  const addStaff = useCallback(async (person) => {
    const created = await staffApi.create(person);
    setStaff(prev => [...prev, created]);
    return created;
  }, []);

  const removeStaff = useCallback(async (staffId) => {
    await staffApi.remove(staffId);
    setStaff(prev => prev.filter(s => s.id !== staffId));
  }, []);


  const goToNextDay = useCallback(() => {
    setCurrentDate(prev => {
      const d = new Date(prev);
      d.setDate(d.getDate() + 1);
      return d;
    });
  }, []);

  const goToPrevDay = useCallback(() => {
    setCurrentDate(prev => {
      const d = new Date(prev);
      d.setDate(d.getDate() - 1);
      return d;
    });
  }, []);

  const goToDate = useCallback((date) => {
    setCurrentDate(new Date(date));
  }, []);

  const saveDaySchedule = useCallback((dateString, staffArray) => {
    setDaySchedules(prev => ({ ...prev, [dateString]: staffArray }));
  }, []);

  const getDaySchedule = useCallback((dateString) => {
    return daySchedulesRef.current[dateString] ?? null;
  }, []);

  return {
    staff,
    events,
    eventsLoaded,
    // `availability` is the re-render signal (its identity changes when a fetch
    // lands); `getAvailability` is the stable reader. Memoized consumers need
    // both — see the comment where they're defined.
    availability,
    getAvailability,
    currentDate,
    addEvent,
    updateEvent,
    removeEvent,
    assignStaffToEvent,
    unassignStaffFromEvent,
    updateStaffMaxHours,
    updateStaffName,
    linkStaffSlack,
    unlinkStaffSlack,
    addStaff,
    removeStaff,
    goToNextDay,
    goToPrevDay,
    goToDate,
    saveDaySchedule,
    getDaySchedule,
    daySchedules,
    weeklyViewLoading,
    setWeeklyViewLoading,
    teamScheduleLoading,
    setTeamScheduleLoading,
  };
}
