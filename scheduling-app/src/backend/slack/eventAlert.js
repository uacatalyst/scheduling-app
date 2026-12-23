"use strict";

// Sends the "Alert student workers" DMs for a new external event, one per
// assigned worker, from the CATalyst bot. The text is built in
// eventAlertMessage.js.
//
// The route waits for this before answering, because these DMs count as official
// notice of a shift: the manager needs to see, there and then, anyone who
// couldn't be reached. One worker failing never stops the others, and nothing
// here throws — every outcome comes back as a result.
//
// Needs SLACK_BOT_TOKEN with the chat:write scope, the app's Messages tab
// switched on, and is off with SLACK_ENABLED=false.

const { webApi } = require("@slack/bolt");
const Staff = require("../models/Staff");
const { buildMessage, datesFor } = require("./eventAlertMessage");

function isEnabled() {
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false") return false;
  return Boolean(process.env.SLACK_BOT_TOKEN);
}

// Its own client rather than the shared one: the manager is waiting on the Add
// Event button, so a slow Slack gives up after 10 seconds and two retries
// instead of the client's default of retrying for minutes.
let client = null;
function slack() {
  client ??= new webApi.WebClient(process.env.SLACK_BOT_TOKEN, {
    logLevel: webApi.LogLevel.ERROR,
    timeout: 10 * 1000,
    retryConfig: { retries: 2 },
  });
  return client;
}

// How many DMs are in flight at once. Plenty for a studio's worth of workers,
// and gentle on Slack's rate limits.
const CONCURRENCY = 5;

const describe = err => err?.data?.error ?? err?.code ?? err?.message ?? String(err);

/** A Slack error code → something a manager can act on. */
function reasonFor(code) {
  switch (code) {
    case "channel_not_found":
    case "user_not_found":
      return "Slack couldn't find their account — relink them on Manage Staff";
    case "account_inactive":
    case "user_disabled":
      return "their Slack account is deactivated";
    case "cannot_dm_bot":
      return "the linked Slack account is a bot";
    case "not_authed":
    case "invalid_auth":
    case "missing_scope":
      return "the Slack app isn't set up to send messages";
    case "ratelimited":
    case "slack_webapi_request_error":
    case "ETIMEDOUT":
      return "Slack didn't respond in time";
    default:
      return `Slack refused the message (${code})`;
  }
}

/** Runs `work` over `items`, at most `limit` at a time, keeping order. */
async function mapLimited(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * DMs every assigned worker on `event`.
 *
 * Returns { sent: [{ staffId, name }], failed: [{ staffId, name, reason }] }.
 * `alert` is the request's already-validated { message, datesByStaff? }, and
 * `managerName` fills {manager}.
 */
async function sendEventAlert(event, alert, managerName) {
  const ids = [...new Set(event.assignedStaff ?? [])];
  const sent = [];
  const failed = [];
  if (ids.length === 0) return { sent, failed };

  let people;
  try {
    people = await Staff.find({ _id: { $in: ids } }, { name: 1, slackUserId: 1 }).lean();
  } catch (err) {
    console.error(`[slack] couldn't load staff to alert for "${event.name}": ${err.message}`);
    return { sent, failed: ids.map(staffId => ({ staffId, name: null, reason: "the app couldn't look them up" })) };
  }
  const byId = new Map(people.map(p => [p._id, p]));

  if (!isEnabled()) {
    for (const id of ids) failed.push({ staffId: id, name: byId.get(id)?.name ?? null, reason: "Slack isn't set up on the server" });
    return { sent, failed };
  }

  const outcomes = await mapLimited(ids, CONCURRENCY, async staffId => {
    const person = byId.get(staffId);
    const name = person?.name ?? null;
    if (!person) return { staffId, name, reason: "they're no longer on the roster" };
    if (!person.slackUserId) return { staffId, name, reason: "not linked to Slack" };

    try {
      const text = buildMessage(alert.message, {
        managerName,
        event,
        dates: datesFor(alert, event, staffId),
      });
      // A user ID as the channel opens (or reuses) the bot's DM with them.
      await slack().chat.postMessage({ channel: person.slackUserId, text });
      return { staffId, name };
    } catch (err) {
      const code = describe(err);
      console.error(`[slack] couldn't DM ${name} about "${event.name}": ${code}`);
      return { staffId, name, reason: reasonFor(code) };
    }
  });

  for (const outcome of outcomes) (outcome.reason ? failed : sent).push(outcome);
  console.log(`[slack] alert for "${event.name}": ${sent.length} sent, ${failed.length} not sent`);
  return { sent, failed };
}

module.exports = { isEnabled, sendEventAlert, reasonFor };
