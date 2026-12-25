"use strict";

const { Schema, model } = require("mongoose");

const eventSchema = new Schema(
  {
    _id: { type: Number },
    name: { type: String, required: true },
    type: { type: String },
    start: { type: Number, required: true }, // This is for program, service, workshop, meeting, etc
    end: { type: Number, required: true },
    staffNeeded: { type: Number, default: 1 },
    assignedStaff: [{ type: Number }], // Going to be the array of staff ids
    notes: { type: String, default: "" },
    // "Number/Type of Attendees", e.g. "20 high schoolers". Free text.
    attendees: { type: String, default: "" },
    // The manager account (User id) that created the event, stamped by the
    // server from the signed-in account — never taken from the request. Fills
    // "Admins/Leads" in the Slack Events List. Unset on events made before it
    // was recorded.
    createdBy: { type: String, default: undefined },
    // Picked from the Add Event popup. External events go to the Slack Events
    // List; internal ones don't. Unset on events made before the popup existed.
    category: { type: String, enum: ["external", "internal"] },
    days: [{ type: String }], // YYYY-MM-DD strings
    repeating: { type: Boolean, default: false },
    // Optional bounds on a weekly recurrence (YYYY-MM-DD). Unset means
    // open-ended on that side, which is how repeating events behaved before
    // these existed.
    repeatFrom: { type: String, default: null },
    repeatUntil: { type: String, default: null },
    // Bumped on every write. An update may carry the version it was based on,
    // and then only applies if that is still current — so two managers (or two
    // tabs) cannot silently overwrite each other. Enforced only when the client
    // sends `expectedVersion`, matching Schedule: a client that does not send
    // one keeps the previous last-write-wins behaviour rather than breaking.
    //
    // Documents written before this field existed have no `version`, which the
    // routes treat as 0 so they keep working without a migration.
    version: { type: Number, default: 0 },
    // The items this event was copied into in the Slack Events List, one per
    // date (see slack/eventsList.js). Kept so the app can later change exactly
    // the items it made — today, marking them Completed once their date has
    // passed. `listId` is stored per item because the List can be switched (a
    // test copy, then the real one) and an item only exists in the List it was
    // made in. Written only by the server; the routes never take it from a request.
    slackItems: {
      type: [{
        _id: false,
        listId: String,
        itemId: String,
        date: String, // YYYY-MM-DD, the item's date in Slack
        completed: { type: Boolean, default: false },
      }],
      default: undefined,
    },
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

module.exports = model("Event", eventSchema);
