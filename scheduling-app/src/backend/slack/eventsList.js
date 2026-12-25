"use strict";

// Copies events made in the app into the Slack Events List (the Events tab in
// #catalyst-general), and keeps their Status current.
//
//   - Creating a CATalyst External Event adds one List item per date (see
//     eventsListFields.js for what goes in each cell). Internal events, and
//     events made before the External/Internal popup, stay out of Slack.
//     Repeating events are skipped too, though only internal ones can repeat.
//   - Every hour, items the app made whose date has passed are switched from
//     Upcoming to Completed. Items people add in Slack are never touched.
//   - Editing an event in the app updates its items: name, time, details,
//     attendees, workers needed, and People (the assigned staff's linked Slack
//     accounts). A date added gets a new item, a date removed
//     loses its item. Status and "Alert Scheduling Channel?" are left as they
//     are, since people set those in Slack.
//   - Deleting an event in the app deletes the items it made for it.
//   - Nothing done in Slack comes back to the app.
//
// Off unless SLACK_EVENTS_LIST_ID is set (the ID in the List's link, starting
// with F) along with SLACK_BOT_TOKEN, and always off with SLACK_ENABLED=false.
// Doesn't need the Socket Mode connection — these are plain Web API calls.
//
// Nothing here may break the app: a Slack failure is logged, the event is still
// saved, and the request that created it has already been answered.

const { webApi } = require("@slack/bolt");
const Event = require("../models/Event");
const Staff = require("../models/Staff");
const User = require("../models/User");
const { resolveColumns, optionId, itemFields, todayIn } = require("./eventsListFields");

// Which day it is decides when an event's date "has passed". Arizona keeps the
// same offset year-round; override with APP_TIME_ZONE if the studio ever moves.
const TIME_ZONE = process.env.APP_TIME_ZONE || "America/Phoenix";
const HOUR = 60 * 60 * 1000;

const listId = () => process.env.SLACK_EVENTS_LIST_ID || "";

function isEnabled() {
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false") return false;
  return Boolean(process.env.SLACK_BOT_TOKEN && listId());
}

let client = null;
function slack() {
  client ??= new webApi.WebClient(process.env.SLACK_BOT_TOKEN, { logLevel: webApi.LogLevel.ERROR });
  return client;
}

const describe = err => err?.data?.error ?? err?.message ?? String(err);

// Each List's columns, read once and reused. Dropped after any failed write so
// the next attempt re-reads them, in case the List's columns were changed.
const columnsCache = new Map();
function columnsFor(id) {
  if (!columnsCache.has(id)) {
    const loading = slack()
      .apiCall("slackLists.items.list", { list_id: id, include_list: true, limit: 1 })
      .then(res => resolveColumns(res.list?.list_metadata?.schema ?? []));
    loading.catch(() => columnsCache.delete(id));
    columnsCache.set(id, loading);
  }
  return columnsCache.get(id);
}

/** The Slack accounts of the staff assigned to `event`, for People. */
async function slackIdsFor(event) {
  const ids = event.assignedStaff ?? [];
  if (!ids.length) return [];
  const staff = await Staff.find({ _id: { $in: ids }, slackUserId: { $exists: true, $ne: null } }, { slackUserId: 1 }).lean();
  return staff.map(s => s.slackUserId).filter(Boolean);
}

/** The creating manager's Slack account, for Admins/Leads — or none. */
async function leadsFor(event) {
  if (!event.createdBy) return [];
  try {
    const manager = await User.findById(event.createdBy, { slackUserId: 1 }).lean();
    return manager?.slackUserId ? [manager.slackUserId] : [];
  } catch {
    return [];
  }
}

/**
 * Adds one List item per date of `event` and returns what was made, as
 * { listId, itemId, date, completed }. Talks to Slack only — saving the result
 * on the event is mirrorNewEvent's job. A date that fails is logged and left
 * out; the others still go through.
 */
async function createListItems(event, id = listId()) {
  const columns = await columnsFor(id);
  if (!columns.name) throw new Error("the List has no Name column");
  const today = todayIn(TIME_ZONE);
  const people = await slackIdsFor(event);
  const leads = await leadsFor(event);
  const made = [];
  for (const date of event.days ?? []) {
    try {
      const res = await slack().apiCall("slackLists.items.create", {
        list_id: id,
        initial_fields: itemFields(event, date, columns, today, { people, leads }),
      });
      made.push({ listId: id, itemId: res.item.id, date, completed: date < today });
    } catch (err) {
      columnsCache.delete(id);
      console.error(`[slack] couldn't add "${event.name}" on ${date} to the Events List: ${describe(err)}`);
    }
  }
  return made;
}

/**
 * Called after an event is created. Not awaited by the route: the manager's
 * request is answered first, and this finishes in the background.
 */
async function mirrorNewEvent(event) {
  if (!isEnabled() || event.category !== "external" || event.repeating || !event.days?.length) return;
  try {
    const made = await createListItems(event);
    if (made.length) {
      const saved = await Event.updateOne({ _id: event._id }, { $push: { slackItems: { $each: made } } });
      // Deleted while its items were being made: nothing will ever delete them
      // now, so do it here rather than leave rows for an event that's gone.
      if (saved.matchedCount === 0) await deleteListItems(event.name, made);
    }
  } catch (err) {
    console.error(`[slack] couldn't add "${event.name}" to the Events List: ${describe(err)}`);
  }
}

/**
 * Deletes List items the app made, as { listId, itemId, date }. An item already
 * gone from Slack counts as done. Each failure is logged and the rest go ahead.
 */
async function deleteListItems(name, items) {
  for (const item of items) {
    try {
      await slack().apiCall("slackLists.items.delete", { list_id: item.listId, id: item.itemId });
    } catch (err) {
      const code = describe(err);
      if (code === "record_not_found" || code === "invalid_row_id") continue;
      console.error(`[slack] couldn't delete "${name}" on ${item.date} from the Events List: ${code}`);
    }
  }
}

/**
 * Called after an event is deleted, with the deleted document. Removes every
 * List item made for it — in whichever List each was made, so a switch to a new
 * List still cleans up the old one. Not awaited by the route. Never throws.
 */
async function removeDeletedEvent(event) {
  const items = event?.slackItems ?? [];
  if (!items.length) return;
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false" || !process.env.SLACK_BOT_TOKEN) {
    console.error(`[slack] "${event.name}" was deleted, but Slack is off — remove its ${items.length} Events List item(s) by hand`);
    return;
  }
  try {
    await deleteListItems(event.name, items);
  } catch (err) {
    console.error(`[slack] couldn't remove "${event.name}" from the Events List: ${describe(err)}`);
  }
}

// ── Edits ─────────────────────────────────────────────────────────────────────

// The event fields that appear in the List — assigned staff among them, as
// People. Edits to anything else leave Slack alone.
const LISTED_FIELDS = ["name", "start", "end", "notes", "attendees", "staffNeeded", "days", "assignedStaff"];

/** Whether a set of changes to an event touches anything the List shows. */
const affectsList = changes => LISTED_FIELDS.some(f => changes[f] !== undefined);

// People set these in Slack; an edit in the app mustn't overwrite them.
const KEPT_IN_SLACK = ["status", "alert"];

const isMissingRow = code => code === "invalid_row_id" || code === "row_not_found" || code === "record_not_found";

// Slack doesn't document clearing a cell. If our way of doing it is refused
// once, stop sending it rather than log the same refusal on every edit.
let clearingWorks = true;

/**
 * Brings an event's List items in line with the event as it now stands.
 * Re-reads the event, so whatever the latest saved state is wins.
 */
async function syncEvent(eventId) {
  if (!isEnabled()) return;
  const event = await Event.findById(eventId).lean();
  if (!event) return;
  const id = listId();
  // Whatever has items in the List currently set is kept in step with it —
  // including events older than the External/Internal choice, which have no
  // category but were copied in under the rules of the time. An event never
  // copied to this List stays out.
  const items = (event.slackItems ?? []).filter(i => i.listId === id);
  if (!items.length) {
    // Expected for internal events. For an external one it means the app has
    // no record of its rows, so say so rather than skip without a trace.
    if (event.category === "external" && !event.repeating) {
      console.log(`[slack] "${event.name}" was edited, but the app has no Events List rows on record for it (made before the sync, or while Slack was off), so Slack wasn't updated`);
    }
    return;
  }

  const columns = await columnsFor(id);
  const today = todayIn(TIME_ZONE);
  const people = await slackIdsFor(event);
  const leads = await leadsFor(event);
  const days = new Set(event.days ?? []);
  const forget = async gone => {
    if (!gone.length) return;
    await Event.updateOne({ _id: event._id }, { $pull: { slackItems: { listId: id, itemId: { $in: gone } } } });
  };

  // Dates taken off the event.
  const removed = items.filter(i => !days.has(i.date));
  if (removed.length) {
    await deleteListItems(event.name, removed);
    await forget(removed.map(i => i.itemId));
  }

  // Dates added to it.
  const have = new Set(items.map(i => i.date));
  const added = [...days].filter(d => !have.has(d)).sort();
  if (added.length) {
    const made = await createListItems({ ...event, days: added }, id);
    if (made.length) await Event.updateOne({ _id: event._id }, { $push: { slackItems: { $each: made } } });
  }

  // Dates it kept: rewrite their cells.
  const skip = new Set(KEPT_IN_SLACK.map(f => columns[f]?.id).filter(Boolean));
  const vanished = [];
  for (const item of items.filter(i => days.has(i.date))) {
    const cells = itemFields(event, item.date, columns, today, { people, leads })
      .filter(f => !skip.has(f.column_id))
      .map(f => ({ row_id: item.itemId, ...f }));
    try {
      await slack().apiCall("slackLists.items.update", { list_id: id, cells });
    } catch (err) {
      const code = describe(err);
      // Deleted in Slack: stop tracking it.
      if (isMissingRow(code)) { vanished.push(item.itemId); continue; }
      columnsCache.delete(id);
      console.error(`[slack] couldn't update "${event.name}" on ${item.date} in the Events List: ${code}`);
      continue;
    }

    // A details or attendees box emptied in the app, or the last linked person
    // taken off: itemFields leaves blank fields out, so the old value would stay
    // unless it's cleared.
    const blank = {
      details: !String(event.notes ?? "").trim() && { rich_text: [] },
      attendees: !String(event.attendees ?? "").trim() && { rich_text: [] },
      people: !people.length && { user: [] },
    };
    const emptied = Object.keys(blank).filter(f => columns[f] && blank[f]);
    if (clearingWorks && emptied.length) {
      try {
        await slack().apiCall("slackLists.items.update", {
          list_id: id,
          cells: emptied.map(f => ({ row_id: item.itemId, column_id: columns[f].id, ...blank[f] })),
        });
      } catch (err) {
        clearingWorks = false;
        console.error(`[slack] Slack refused clearing a cell (${describe(err)}); emptied details, attendees or People will keep their old value in Slack`);
      }
    }
  }
  await forget(vanished);
}

// One sync at a time per event, so two quick edits can't both add the same
// new date. A later edit waits for the earlier one, then syncs the latest state.
const syncing = new Map();

/**
 * Called after an event is edited, with what changed. Not awaited by the route;
 * never throws.
 */
function syncEditedEvent(eventId, changes) {
  if (!isEnabled() || !affectsList(changes)) return;
  const key = String(eventId);
  const run = (syncing.get(key) ?? Promise.resolve())
    .then(() => syncEvent(eventId))
    .catch(err => console.error(`[slack] couldn't update event ${key} in the Events List: ${describe(err)}`))
    .finally(() => { if (syncing.get(key) === run) syncing.delete(key); });
  syncing.set(key, run);
  return run;
}

/** Sets one item's Status to Completed. Slack only; no database. */
async function markItemCompleted(id, itemId) {
  const columns = await columnsFor(id);
  const completed = optionId(columns.status, "Completed");
  if (!completed) throw new Error("the List's Status column has no Completed option");
  await slack().apiCall("slackLists.items.update", {
    list_id: id,
    cells: [{ row_id: itemId, column_id: columns.status.id, select: [completed] }],
  });
}

/**
 * Switches every app-made item dated before today to Completed and records
 * that on the event, so it's done once. Only items in the List currently set
 * are looked at — ones left in an earlier (test) List are ignored.
 */
async function completePastItems() {
  if (!isEnabled()) return;
  const id = listId();
  const today = todayIn(TIME_ZONE);
  const events = await Event.find(
    { slackItems: { $elemMatch: { listId: id, completed: false, date: { $lt: today } } } },
    { name: 1, slackItems: 1 },
  ).lean();

  for (const event of events) {
    for (const item of event.slackItems) {
      if (item.listId !== id || item.completed || item.date >= today) continue;
      try {
        await markItemCompleted(id, item.itemId);
      } catch (err) {
        // An item someone deleted in Slack can never be updated, so stop
        // trying; anything else is retried next hour.
        if (describe(err) !== "invalid_row_id") {
          columnsCache.delete(id);
          console.error(`[slack] couldn't mark "${event.name}" on ${item.date} Completed: ${describe(err)}`);
          continue;
        }
      }
      await Event.updateOne(
        { _id: event._id, "slackItems.itemId": item.itemId },
        { $set: { "slackItems.$.completed": true } },
      );
    }
  }
}

/** Starts the hourly Completed check (first run a minute after startup). */
function startEventsListJobs() {
  if (!isEnabled()) return false;
  const run = () => completePastItems().catch(err => {
    console.error(`[slack] checking for past events failed: ${describe(err)}`);
  });
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, HOUR).unref();
  return true;
}

module.exports = {
  isEnabled,
  listId,
  createListItems,
  mirrorNewEvent,
  removeDeletedEvent,
  syncEditedEvent,
  affectsList,
  markItemCompleted,
  completePastItems,
  startEventsListJobs,
};
