"use strict";

// Sends a staff member a Slack DM from the CATalyst bot, through the Slack
// account they're linked to on Manage Staff. Employees live in Slack more than
// in the app, so news meant for them goes here first.
//
// Never throws: every outcome comes back as { sent: true } or
// { sent: false, reason }, so the caller can fall back to an in-app
// notification for someone Slack can't reach.
//
// Needs SLACK_BOT_TOKEN with the chat:write scope, and is off with
// SLACK_ENABLED=false.

const { webApi } = require("@slack/bolt");
const Staff = require("../models/Staff");
const { reasonFor } = require("./eventAlert");

function isEnabled() {
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false") return false;
  return Boolean(process.env.SLACK_BOT_TOKEN);
}

// Gives up after 10 seconds and two retries rather than the client's default
// of retrying for minutes, so a slow Slack can't hold up the fallback.
let client = null;
function slack() {
  client ??= new webApi.WebClient(process.env.SLACK_BOT_TOKEN, {
    logLevel: webApi.LogLevel.ERROR,
    timeout: 10 * 1000,
    retryConfig: { retries: 2 },
  });
  return client;
}

const describe = err => err?.data?.error ?? err?.code ?? err?.message ?? String(err);

/** DMs staff member `staffId`. Resolves to { sent } and, when not sent, a reason. */
async function dmStaff(staffId, text) {
  if (!isEnabled()) return { sent: false, reason: "Slack isn't set up on the server" };
  let person;
  try {
    person = await Staff.findById(staffId, { name: 1, slackUserId: 1 }).lean();
  } catch (err) {
    return { sent: false, reason: `couldn't look them up (${err.message})` };
  }
  if (!person) return { sent: false, reason: "they're no longer on the roster" };
  if (!person.slackUserId) return { sent: false, reason: "not linked to Slack" };

  try {
    // A user ID as the channel opens (or reuses) the bot's DM with them.
    await slack().chat.postMessage({ channel: person.slackUserId, text });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: reasonFor(describe(err)) };
  }
}

module.exports = { dmStaff };
