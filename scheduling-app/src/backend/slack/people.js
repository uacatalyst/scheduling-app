"use strict";

// Links staff on the roster to their Slack accounts, and keeps their Slack
// profile pictures current.
//
//   - A manager types someone's Slack email (or just their NetID) on Manage
//     Staff. Slack is asked which account uses that email; the account's ID,
//     name and photo are saved on the staff record. The email itself isn't kept.
//   - Once a day, every linked person's name and photo are re-read from Slack,
//     since the photo's address changes whenever they change their picture.
//
// Needs SLACK_BOT_TOKEN with the users:read and users:read.email scopes, and is
// off with SLACK_ENABLED=false. Reads Slack only; never writes to it.

const { webApi } = require("@slack/bolt");
const Staff = require("../models/Staff");
const { candidateEmails, profileOf } = require("./peopleFields");

const DAY = 24 * 60 * 60 * 1000;

function isEnabled() {
  if (String(process.env.SLACK_ENABLED).toLowerCase() === "false") return false;
  return Boolean(process.env.SLACK_BOT_TOKEN);
}

let client = null;
function slack() {
  client ??= new webApi.WebClient(process.env.SLACK_BOT_TOKEN, { logLevel: webApi.LogLevel.ERROR });
  return client;
}

const describe = err => err?.data?.error ?? err?.message ?? String(err);

/**
 * The Slack account behind the first of these emails that has one, or null.
 * Throws only when Slack itself can't be reached or refuses the bot.
 */
async function findSlackMember(emails) {
  for (const email of emails) {
    try {
      const { user } = await slack().users.lookupByEmail({ email });
      if (user) return user;
    } catch (err) {
      if (describe(err) !== "users_not_found") throw err;
    }
  }
  return null;
}

/** Every account in the workspace, all pages. */
async function allMembers() {
  const members = [];
  let cursor;
  do {
    const page = await slack().users.list({ limit: 200, cursor });
    members.push(...(page.members ?? []));
    cursor = page.response_metadata?.next_cursor;
  } while (cursor);
  return members;
}

/** Re-reads each linked person's Slack name and photo, saving any that changed. */
async function refreshStaffPhotos() {
  if (!isEnabled()) return;
  try {
    const linked = await Staff.find({ slackUserId: { $type: "string" } }, { slackUserId: 1, slackName: 1, avatarUrl: 1 }).lean();
    if (!linked.length) return;
    const byId = new Map((await allMembers()).map(m => [m.id, m]));
    for (const person of linked) {
      const member = byId.get(person.slackUserId);
      // Gone from Slack (or deactivated): keep the link, drop the photo.
      const next = member && !member.deleted
        ? profileOf(member)
        : { slackUserId: person.slackUserId, slackName: person.slackName, avatarUrl: null };
      if (next.slackName !== person.slackName || next.avatarUrl !== (person.avatarUrl ?? null)) {
        await Staff.updateOne({ _id: person._id }, { $set: { slackName: next.slackName, avatarUrl: next.avatarUrl } });
      }
    }
  } catch (err) {
    console.error(`[slack] refreshing staff photos failed: ${describe(err)}`);
  }
}

/** Starts the daily photo refresh. Returns whether it's on. */
function startStaffPhotoJobs() {
  if (!isEnabled()) return false;
  // Not straight away: give the database a moment to connect after a restart.
  setTimeout(refreshStaffPhotos, 2 * 60 * 1000).unref();
  setInterval(refreshStaffPhotos, DAY).unref();
  return true;
}

module.exports = { isEnabled, findSlackMember, refreshStaffPhotos, startStaffPhotoJobs, candidateEmails, profileOf };
