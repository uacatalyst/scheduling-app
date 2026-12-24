"use strict";
const { Schema, model } = require("mongoose");

// type: 'time_off' | 'pickup'
//
//   time_off  Drop Shift: giving a whole day back to the manager to deal with.
//   pickup    A post on the shift board: someone puts up all or part of one of
//             their shifts, anyone else can claim it, and the claim goes to the
//             manager. staffId/staffName are the poster, targetStaffId/targetName
//             whoever claimed it (null while it's still up for grabs), and
//             requesterShift the hours posted.
//
// status:
//   open       on the shift board, not claimed yet (pickup only)
//   pending    on the manager's desk: a drop request, or a claimed pickup
//   approved   manager approved; the schedule change has been applied
//   denied     manager said no to a drop request (a denied pickup goes back to
//              'open' instead, so the shift returns to the board)
//   withdrawn  taken back before a decision: a drop request while pending, a
//              board post while still open, or a Slack volunteer who took their
//              name off (or whose posting was deleted)
//   covered    a Slack volunteer passed over because the manager approved
//              someone else for the whole posting
//
// A pickup with `slack` set came from the shift board in Slack (see
// slack/shiftBoard.js): one request per person who volunteered on a posting,
// pending from the start. Its poster or volunteer may not be linked on Manage
// Staff yet, so staffId and targetStaffId can be null until they are; the
// manager can't approve it until both are filled in. Denying it doesn't reopen
// it, since the board lives in Slack.
//
// Rows from the retired coworker cover/swap flow may still carry type 'cover' or
// 'swap' and status 'pending_peer' or 'declined'. They're all decided or
// withdrawn (see utils/retireSwapRequests.js), so nothing acts on them; the
// values stay in the enums so those rows still validate if ever re-saved.
const requestSchema = new Schema(
  {
    type: { type: String, enum: ["time_off", "pickup", "cover", "swap"], required: true },
    status: {
      type: String,
      enum: ["open", "pending_peer", "pending", "approved", "denied", "declined", "withdrawn", "covered"],
      default: "pending",
    },
    staffId: { type: Number, default: null, required: function () { return !this.slack; } },
    staffName: { type: String, required: true },
    targetStaffId: { type: Number, default: null },
    targetName: { type: String, default: null },
    date: { type: String, required: true }, // YYYY-MM-DD
    dayLabel: { type: String, default: "" },
    // The poster's shifts that day when a drop or post was made, as
    // [{ start, end }]. Approval compares against it and refuses if the day has
    // since been rescheduled, rather than acting on hours nobody asked about.
    requesterShifts: { type: [Schema.Types.Mixed], default: undefined },
    // The hours posted to the shift board, as { start, end }. Pickup only.
    requesterShift: { type: Schema.Types.Mixed, default: undefined },
    note: { type: String, default: "" },
    // Where a shift board volunteer came from in Slack. Absent on everything
    // made in the app.
    slack: {
      type: new Schema(
        {
          listId: { type: String, required: true },
          itemId: { type: String, required: true },
          posterSlackId: { type: String, default: null },
          volunteerSlackId: { type: String, required: true },
          title: { type: String, default: "" },
          // The Time column as typed, and what the time reader made of it:
          // postedShift is { start, end } or null, hoursNote why it's unsure.
          timeText: { type: String, default: "" },
          postedShift: { type: Schema.Types.Mixed, default: null },
          hoursSure: { type: Boolean, default: false },
          hoursNote: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: undefined,
    },
    createdAt: { type: Date, default: Date.now, index: true }, // sorted by on every list fetch
  },
  {
    toJSON: {
      transform(doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  },
);

// Finds a posting's volunteers quickly, and keeps a volunteer from being
// recorded twice for the same posting while still undecided.
requestSchema.index({ "slack.itemId": 1, "slack.volunteerSlackId": 1 }, { sparse: true });

module.exports = model("Request", requestSchema);
