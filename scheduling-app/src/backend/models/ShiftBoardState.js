"use strict";
const { Schema, model } = require("mongoose");

// What the shift board watcher last saw on the Slack shift board: each
// posting's volunteers, by posting ID. One document per board.
//
// Kept in the database rather than in memory so a restart picks up where it
// left off: someone who volunteers while the server is down is still noticed on
// the first look after it's back. The first look at a board (no document yet)
// only records what's there, so people who volunteered before the app was
// watching are never sent to a manager.
const shiftBoardStateSchema = new Schema({
  listId: { type: String, required: true, unique: true },
  // { [postingId]: [slackUserId, ...] }
  seen: { type: Schema.Types.Mixed, default: {} },
  startedAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

module.exports = model("ShiftBoardState", shiftBoardStateSchema);
