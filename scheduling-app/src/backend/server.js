'use strict';
require('dotenv').config();

// ── REST API (Express) ─────────────────────────────────────────────────────────
// Started first and independently — Slack is optional and must never prevent
// the API from serving.
require('./api');

// ── Slack bot (Socket Mode) — optional ────────────────────────────────────────
const { createSlackApp, isConfigured, missingVars } = require('./slack/slackClient');

// Bolt's Socket Mode client keeps retrying the connection in the background,
// so a bad token surfaces as an unhandled rejection *after* start() already
// settled — outside any try/catch below. Node's default is to crash on that,
// which would take the REST API down with it. Log loudly and keep serving.
// (Trade-off: this also swallows unrelated unhandled rejections, so treat
// anything logged here as a real bug to chase down.)
process.on('unhandledRejection', (err) => {
  console.error('[unhandled rejection]', err?.message ?? err);
});

// ── Slack Events List — optional ───────────────────────────────────────────────
// Independent of the Socket Mode bot below: it only needs the bot token and the
// List's ID (see slack/eventsList.js).
const { startEventsListJobs, listId: eventsListId } = require('./slack/eventsList');
console.log(
  startEventsListJobs()
    ? `[slack] Events List sync on (List ${eventsListId()})`
    : String(process.env.SLACK_ENABLED).toLowerCase() === 'false'
      ? '[slack] Events List sync off via SLACK_ENABLED=false'
      : '[slack] Events List sync off — needs SLACK_EVENTS_LIST_ID and SLACK_BOT_TOKEN',
);

// ── Staff photos from Slack — optional ─────────────────────────────────────────
// Re-reads linked staff members' Slack profile pictures daily (see
// slack/people.js). Linking itself happens on Manage Staff.
const { startStaffPhotoJobs } = require('./slack/people');
console.log(
  startStaffPhotoJobs()
    ? '[slack] Staff photo refresh on (daily)'
    : '[slack] Staff photo refresh off — needs SLACK_BOT_TOKEN',
);

// ── Shift board in Slack — optional ────────────────────────────────────────────
// Sends people who volunteer on the board to the managers' notifications for
// approval (see slack/shiftBoard.js).
const { startShiftBoardWatch, boardId: shiftBoardId } = require('./slack/shiftBoard');
console.log(
  startShiftBoardWatch()
    ? `[slack] Shift board watch on (List ${shiftBoardId()})`
    : '[slack] Shift board watch off — needs SLACK_SHIFT_BOARD_ID and SLACK_BOT_TOKEN',
);

(async () => {
  if (!isConfigured()) {
    const missing = missingVars();
    console.log(
      missing.length
        ? `[slack] disabled — missing ${missing.join(', ')}. REST API is running.`
        : '[slack] disabled via SLACK_ENABLED=false. REST API is running.',
    );
    return;
  }

  try {
    await createSlackApp().start();
    console.log('CATalyst backend connected to Slack (Socket Mode)');
  } catch (err) {
    console.error(`[slack] failed to start: ${err.message} — REST API is still running.`);
  }
})();
