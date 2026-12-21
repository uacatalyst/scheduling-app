"use strict";
const { Router } = require("express");
const mongoose = require("mongoose");

// GET /api/health — for an uptime monitor. 200 when the API can reach MongoDB,
// 503 when it can't.
//
// Public, because a monitor has no login, so it says only "ok" or "down". Every
// other route answers 401 to an anonymous request before touching the database,
// which is why none of them can stand in for this one.

// The driver waits 30 seconds for an unreachable server, longer than a monitor
// will. Give up sooner so an outage reads as a clear 503.
const TIMEOUT_MS = 5000;

// Reuse each answer briefly, so hammering this public URL can't eat into the
// free tier's operations-per-second limit.
const CACHE_MS = 10 * 1000;

async function pingDatabase() {
  if (mongoose.connection.readyState !== 1) return false;
  let timer;
  try {
    await Promise.race([
      mongoose.connection.db.admin().ping(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("ping timed out")), TIMEOUT_MS);
      }),
    ]);
    return true;
  } catch (err) {
    console.error("[health] MongoDB ping failed:", err.message);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

let cached = null;
let cachedAt = 0;

const router = Router();

router.get("/", async (req, res) => {
  if (!cached || Date.now() - cachedAt > CACHE_MS) {
    cachedAt = Date.now();
    cached = pingDatabase();
  }
  const ok = await cached;
  res.set("Cache-Control", "no-store");
  res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "down" });
});

module.exports = router;
