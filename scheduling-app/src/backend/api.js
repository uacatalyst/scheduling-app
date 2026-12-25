"use strict";
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const db = require("./db");

const app = express();

// ── Middleware ─────────────────────────────────────────────────────────────────
// Security headers. crossOriginResourcePolicy is relaxed because the frontend
// is served from a different origin than the API; helmet's same-origin default
// would block those responses outright.
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));

// Who may call this API. Defaults to the Vite dev server, so local development
// is unchanged; set CORS_ORIGIN to the deployed frontend's origin (scheme and
// host, no trailing slash — e.g. https://catalyst.example.org) in production.
// Comma-separate if more than one origin ever needs access.
const CORS_ORIGIN = (process.env.CORS_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map(o => o.trim())
  .filter(Boolean);
app.use(cors({ origin: CORS_ORIGIN }));

app.use(express.json());

// Behind nginx every request arrives from the proxy, so without this the rate
// limiters below key every login attempt in the studio to one address — and one
// person fat-fingering their password would throttle everybody. Trusting one
// hop is right for a single reverse proxy in front of this process; it is only
// safe because nothing but that proxy can reach the port.
if (process.env.TRUST_PROXY === "1") {
  app.set("trust proxy", 1);
}

// ── Routes ────────────────────────────────────────────────────────────────────
const { requireAuth } = require("./middleware/auth");

// Throttle credential guessing, in two layers. Both count only failures, so
// logging in and out normally is never penalised.
//
// Per-account first: keyed on the username being attempted, so one person
// mistyping their password can't lock anyone else out. A purely IP-based limit
// would do exactly that — everyone on the same office network, or behind a
// reverse proxy, shares one bucket.
const perAccountLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: req => String(req.body?.username ?? "").toLowerCase().trim() || "unknown",
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many failed attempts for this account. Try again in a few minutes." },
});

// Then a looser per-IP cap, to stop one source hammering many accounts. Keys off
// the real client address only with TRUST_PROXY=1 behind nginx (see above).
const perIpLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many failed attempts from this location. Try again later." },
});

// Public — logging in is how you get a session in the first place.
app.use("/api/auth/login", perAccountLoginLimiter, perIpLoginLimiter);
app.use("/api/auth", require("./routes/auth"));

// Public — an uptime monitor has no login. Reports only whether MongoDB answers.
app.use("/api/health", require("./routes/health"));

// Everything below requires a valid session. Individual routes add
// requireManager on top for manager-only actions.
app.use("/api/staff", requireAuth, require("./routes/staff"));
app.use("/api/schedules", requireAuth, require("./routes/schedules"));
app.use("/api/events", requireAuth, require("./routes/events"));
app.use("/api/availability", requireAuth, require("./routes/availability"));
app.use("/api/templates", requireAuth, require("./routes/templates"));
app.use("/api/notifications", requireAuth, require("./routes/notifications"));
app.use("/api/requests", requireAuth, require("./routes/requests"));
app.use("/api/settings", requireAuth, require("./routes/settings"));
app.use("/api/managers", requireAuth, require("./routes/managers"));

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;

db.connect()
  .then(() => require("./utils/retireSwapRequests").retireSwapRequests())
  .then(() => require("./utils/retireAppShiftBoard").retireAppShiftBoard())
  .then(() => {
    app.listen(PORT, () => {
      console.log(`REST API listening on http://localhost:${PORT}`);
    });
    // Approvals whose schedule change never finished (see the file).
    require("./utils/approvalWatch").startApprovalWatch();
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB:", err.message);
    process.exit(1);
  });

module.exports = app;
