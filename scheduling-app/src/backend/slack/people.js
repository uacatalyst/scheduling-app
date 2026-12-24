"use strict";

// Links staff on the roster, and manager accounts, to their Slack accounts,
// and keeps their Slack names and profile pictures current.
//
//   - On Manage Staff, someone's Slack email (or just their NetID) is typed in.
//     Slack is asked which account uses that email; the account's ID, name and
//     photo are saved on the staff record or the manager's login. The email
//     itself isn't kept.
//   - Once a day, every linked person's name and photo are re-read from Slack,
//     since the photo's address changes whenever they change their picture.
//
// Needs SLACK_BOT_TOKEN with the users:read and users:read.email scopes, and is
// off with SLACK_ENABLED=false. Reads Slack only; never writes to it.

const { webApi } = require("@slack/bolt");
const Staff = require("../models/Staff");
const User = require("../models/User");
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

/**
 * The Slack account to link for what was typed on Manage Staff, as { member },
 * or why there isn't one, as { status, error } ready to send back.
 */
async function lookupForLink(input) {
  if (!isEnabled()) return { status: 503, error: "Slack isn't connected on this server" };
  const emails = candidateEmails(input);
  if (!emails.length) return { status: 400, error: "Enter an email address or a NetID" };
  let member;
  try {
    member = await findSlackMember(emails);
  } catch (err) {
    console.error(`[slack] looking up a Slack account failed: ${describe(err)}`);
    return { status: 502, error: "Couldn't reach Slack, try again in a minute" };
  }
  if (!member || member.is_bot) return { status: 404, error: `No Slack account uses ${emails.join(" or ")}` };
  if (member.deleted) return { status: 404, error: "That Slack account has been deactivated" };
  return { member };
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

/**
 * Re-reads each linked person's Slack name and photo, saving any that changed:
 * staff on the roster and manager accounts alike.
 */
async function refreshStaffPhotos() {
  if (!isEnabled()) return;
  try {
    const fields = { slackUserId: 1, slackName: 1, avatarUrl: 1 };
    const isLinked = { $type: "string" };
    const groups = [
      [Staff, await Staff.find({ slackUserId: isLinked }, fields).lean()],
      [User, await User.find({ role: "manager", slackUserId: isLinked }, fields).lean()],
    ];
    if (!groups.some(([, people]) => people.length)) return;
    const byId = new Map((await allMembers()).map(m => [m.id, m]));
    for (const [Model, people] of groups) {
      for (const person of people) {
        const member = byId.get(person.slackUserId);
        // Gone from Slack (or deactivated): keep the link, drop the photo.
        const next = member && !member.deleted
          ? profileOf(member)
          : { slackUserId: person.slackUserId, slackName: person.slackName, avatarUrl: null };
        if (next.slackName !== person.slackName || next.avatarUrl !== (person.avatarUrl ?? null)) {
          await Model.updateOne({ _id: person._id }, { $set: { slackName: next.slackName, avatarUrl: next.avatarUrl } });
        }
      }
    }
  } catch (err) {
    console.error(`[slack] refreshing Slack photos failed: ${describe(err)}`);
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

module.exports = { isEnabled, findSlackMember, lookupForLink, refreshStaffPhotos, startStaffPhotoJobs, candidateEmails, profileOf };
