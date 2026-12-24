"use strict";
const router = require("express").Router();
const mongoose = require("mongoose");
const User = require("../models/User");
const { requireManager } = require("../middleware/auth");
const { sendWriteError } = require("../utils/respond");
const slackPeople = require("../slack/people");

// The manager accounts and their Slack links, for the "Managers on Slack"
// section of Manage Staff. Every manager sees the list.
//
// Who can change a link: each manager their own, and the owner anyone's. The
// link decides who gets the app's Slack messages meant for managers, and who
// the bot treats as a manager when someone acts from Slack, in a workspace
// that's all of UA Libraries. So a manager can't point a colleague's account at
// a different Slack user.

router.use(requireManager);

const canChange = (req, id) => req.user.owner || req.user.id === String(id);

function row(req, m) {
  return {
    id: String(m._id),
    name: m.name,
    owner: !!m.owner,
    isMe: req.user.id === String(m._id),
    canEdit: canChange(req, m._id),
    slackUserId: m.slackUserId ?? null,
    slackName: m.slackName ?? null,
    avatarUrl: m.avatarUrl ?? null,
  };
}

const FIELDS = { name: 1, owner: 1, slackUserId: 1, slackName: 1, avatarUrl: 1, createdAt: 1 };

/** The manager account `id`, if the request may change its link; otherwise answers and returns null. */
async function editableManager(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) { res.status(404).json({ error: "Not found" }); return null; }
  if (!canChange(req, id)) {
    res.status(403).json({ error: "You can only link your own Slack account" });
    return null;
  }
  const manager = await User.findOne({ _id: id, role: "manager" }, { _id: 1 }).lean();
  if (!manager) { res.status(404).json({ error: "Not found" }); return null; }
  return manager;
}

// GET /api/managers
router.get("/", async (req, res) => {
  try {
    const managers = await User.find({ role: "manager" }, FIELDS).sort({ createdAt: 1 }).lean();
    res.json(managers.map(m => row(req, m)));
  } catch (err) {
    sendWriteError(res, err);
  }
});

// PUT /api/managers/:id/slack   { email }
// Links a manager to the Slack account using this email (or NetID).
router.put("/:id/slack", async (req, res) => {
  try {
    const manager = await editableManager(req, res);
    if (!manager) return;

    const { member, status, error } = await slackPeople.lookupForLink(req.body?.email);
    if (!member) return res.status(status).json({ error });

    const clash = await User.findOne({ _id: { $ne: manager._id }, role: "manager", slackUserId: member.id }).lean();
    if (clash) {
      return res.status(409).json({ error: `That Slack account is already linked to ${clash.name}` });
    }

    // Only the Slack fields are written: this is a login record, and a full
    // save would also fill in defaults for any older field it's missing.
    const updated = await User.findOneAndUpdate(
      { _id: manager._id, role: "manager" },
      { $set: slackPeople.profileOf(member) },
      { new: true, projection: FIELDS },
    ).lean();
    if (!updated) return res.status(404).json({ error: "Not found" });
    res.json(row(req, updated));
  } catch (err) {
    sendWriteError(res, err);
  }
});

// DELETE /api/managers/:id/slack
router.delete("/:id/slack", async (req, res) => {
  try {
    const manager = await editableManager(req, res);
    if (!manager) return;
    const updated = await User.findOneAndUpdate(
      { _id: manager._id, role: "manager" },
      { $unset: { slackUserId: 1, slackName: 1, avatarUrl: 1 } },
      { new: true, projection: FIELDS },
    ).lean();
    if (!updated) return res.status(404).json({ error: "Not found" });
    res.json(row(req, updated));
  } catch (err) {
    sendWriteError(res, err);
  }
});

module.exports = router;
