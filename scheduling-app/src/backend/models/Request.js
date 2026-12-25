"use strict";
const { Schema, model } = require("mongoose");

// type: 'time_off' | 'pickup'
//
//   time_off  Drop Shift: giving a whole day back to the manager to deal with.
//   pickup    Someone volunteering to cover all or part of a coworker's shift
//             posted on the shift board in Slack. staffId/staffName are the
//             poster, targetStaffId/targetName the volunteer, and
//             requesterShift the hours to hand over.
//
// status:
//   open       on the app's old shift board, not claimed yet. Retired: none
//              are made any more (see utils/retireAppShiftBoard.js)
//   pending    on the manager's desk: a drop request, or a Slack volunteer
//   approved   manager approved; the schedule change has been applied
//   denied     manager said no
//   withdrawn  taken back before a decision: a drop request while pending, a
//              Slack volunteer who took their name off (or whose posting was
//              deleted), or a leftover post from the app's old board
//   covered    a Slack volunteer passed over because the manager approved
//              someone else for the whole posting
//
// A pickup with `slack` set came from the shift board in Slack (see
// slack/shiftBoard.js): one request per person who volunteered on a posting,
// pending from the start. Its poster or volunteer may not be linked on Manage
// Staff yet, so staffId and targetStaffId can be null until they are; the
// manager can't approve it until both are filled in. Pickups made on the app's
// old shift board have no `slack`.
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
    // The hours being handed over, as { start, end }. Pickup only.
    requesterShift: { type: Schema.Types.Mixed, default: undefined },
    note: { type: String, default: "" },
    // An approval whose news hasn't gone out yet. A drop or a Slack volunteer's
    // approval is announced (DMs, Coverage Found) only once the manager's
    // browser has saved the schedule change — so nobody is told about a change
    // that didn't happen. Set on approval, cleared when announced; `approvedAt`
    // lets utils/approvalWatch.js spot an approval that never finished.
    announcePending: { type: Boolean, default: undefined },
    approvedAt: { type: Date, default: undefined },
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
