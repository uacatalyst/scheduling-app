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
//   - Editing or deleting an event in the app does not change Slack yet.
//
// Off unless SLACK_EVENTS_LIST_ID is set (the ID in the List's link, starting
// with F) along with SLACK_BOT_TOKEN, and always off with SLACK_ENABLED=false.
// Doesn't need the Socket Mode connection — these are plain Web API calls.
//
// Nothing here may break the app: a Slack failure is logged, the event is still
// saved, and the request that created it has already been answered.

const { webApi } = require("@slack/bolt");
const Event = require("../models/Event");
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
  const made = [];
  for (const date of event.days ?? []) {
    try {
      const res = await slack().apiCall("slackLists.items.create", {
        list_id: id,
        initial_fields: itemFields(event, date, columns, today),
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
      await Event.updateOne({ _id: event._id }, { $push: { slackItems: { $each: made } } });
    }
  } catch (err) {
    console.error(`[slack] couldn't add "${event.name}" to the Events List: ${describe(err)}`);
  }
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
  markItemCompleted,
  completePastItems,
  startEventsListJobs,
};
