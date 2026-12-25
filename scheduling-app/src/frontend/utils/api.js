// Where the API lives. Set VITE_API_URL at build time to point the built
// frontend at a deployed backend; without it this stays on the local dev
// server, so nothing about running the app locally changes.
//
// Vite substitutes this during `npm run build` — it is not read at runtime. If
// the API's hostname changes, the frontend has to be rebuilt.
const BASE = import.meta.env.VITE_API_URL ?? "http://localhost:3001/api";
const TOKEN_KEY = "catalyst.token";

// Session token helpers. Stored in localStorage so a refresh keeps you logged
// in. (Trade-off: readable by any script on the page, so it's vulnerable to
// XSS — moving to an httpOnly cookie is the hardening step before production.)
export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

// Fired when the server rejects our session, so AuthContext can log out and
// bounce to /login rather than leaving the UI in a half-authenticated state.
export const UNAUTHORIZED_EVENT = "catalyst:unauthorized";

async function request(path, options = {}) {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (res.status === 401) {
    // A 401 on a request we sent a token with means that session is dead —
    // clear it and let AuthContext bounce to /login.
    if (token) {
      setToken(null);
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      throw new Error("Your session has expired. Please log in again.");
    }
    // A 401 with no token isn't an expired session — it's a rejected
    // credential (e.g. a failed login). Surface the server's actual message.
    const detail = await res.json().catch(() => null);
    throw new Error(detail?.error ?? "Invalid email or password");
  }

  if (!res.ok) {
    // Prefer the server's message when it sent one.
    const detail = await res.json().catch(() => null);
    const err = new Error(
      detail?.error ?? `${options.method ?? "GET"} ${BASE}${path} → ${res.status}`,
    );
    // Callers need to tell a lost race apart from a genuine failure: a 409 from a
    // schedule save means somebody else changed that day, and the right response
    // is to warn and offer a reload rather than to retry or report an error.
    err.status = res.status;
    if (detail?.currentVersion != null) err.currentVersion = detail.currentVersion;
    // Who won a schedule save race, so the editor can name them.
    if (detail?.lastEditedBy) err.lastEditedBy = detail.lastEditedBy;
    if (detail?.lastEditedAt) err.lastEditedAt = detail.lastEditedAt;
    throw err;
  }
  return res.json();
}

/** True when a write failed because the data moved underneath it. */
export function isConflict(err) {
  return err?.status === 409;
}

// ── Auth ──────────────────────────────────────────────────────────────────────

// Studio-wide settings, shared by every user (not per-account preferences —
// those live on authApi). Reading is open to any signed-in user; the PATCH is
// manager-only server-side.
export const settingsApi = {
  get: () => request("/settings"),
  update: (patch) => request("/settings", { method: "PATCH", body: JSON.stringify(patch) }),
};

export const authApi = {
  login: (username, password) =>
    request("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  me: () => request("/auth/me"),
  // The signed-in user's schedule bar colors, as a partial { desk?, vr?, event?,
  // oneOnOne? } of hues. A key sent as null clears it back to the app default; a
  // key left out is untouched.
  saveBarColors: (hues) =>
    request("/auth/me/bar-colors", { method: "PATCH", body: JSON.stringify(hues) }),
  // Set a new password (forced first-login change, or voluntary). Authenticated.
  // currentPassword is required for voluntary changes, ignored on the forced one.
  changePassword: (newPassword, currentPassword) =>
    request("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ newPassword, currentPassword }),
    }),
  // Manager-only: create/re-provision an account, returns a one-time { tempPassword }.
  provision: (body) =>
    request("/auth/provision", { method: "POST", body: JSON.stringify(body) }),
  // Manager-only: reset an existing employee's password, returns a new { tempPassword }.
  resetPassword: (staffId) =>
    request("/auth/reset", { method: "POST", body: JSON.stringify({ staffId }) }),
  // Owner-only: the manager accounts, and resetting or removing one of them.
  listManagers: () => request("/auth/managers"),
  resetManagerPassword: (username) =>
    request("/auth/reset", { method: "POST", body: JSON.stringify({ username }) }),
  removeManager: (id) => request(`/auth/managers/${id}`, { method: "DELETE" }),
};

// ── Staff ─────────────────────────────────────────────────────────────────────
// Routes: GET /api/staff  PATCH /api/staff/:id

export const staffApi = {
  getAll: () => request("/staff"),
  create: (body) =>
    request("/staff", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    request(`/staff/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (id) => request(`/staff/${id}`, { method: "DELETE" }),
  // Link to the Slack account using this email (or NetID), or unlink.
  linkSlack: (id, email) =>
    request(`/staff/${id}/slack`, { method: "PUT", body: JSON.stringify({ email }) }),
  unlinkSlack: (id) => request(`/staff/${id}/slack`, { method: "DELETE" }),
};

// ── Managers' Slack links ─────────────────────────────────────────────────────

export const managersApi = {
  list: () => request("/managers"),
  linkSlack: (id, email) =>
    request(`/managers/${id}/slack`, { method: "PUT", body: JSON.stringify({ email }) }),
  unlinkSlack: (id) => request(`/managers/${id}/slack`, { method: "DELETE" }),
};

// ── Events ────────────────────────────────────────────────────────────────────

export const eventsApi = {
  getAll: () => request("/events"),
  create: (body) =>
    request("/events", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    request(`/events/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (id) => request(`/events/${id}`, { method: "DELETE" }),
};

// ── Schedules ─────────────────────────────────────────────────────────────────

export const schedulesApi = {
  getDay: (date) => request(`/schedules/${date}`),
  // Saved schedules between two YYYY-MM-DD dates (inclusive), in one request.
  getRange: (from, to) => request(`/schedules?from=${from}&to=${to}`),
  saveDay: (date, body) =>
    request(`/schedules/${date}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
};

// ── Availability ──────────────────────────────────────────────────────────────

export const availabilityApi = {
  getAll: () => request("/availability"),
  getOne: (staffId) => request(`/availability/${staffId}`),
  submit: (staffId, body) =>
    request(`/availability/${staffId}`, {
      method: "PUT",
      body: JSON.stringify(body),
    }),
};

// ── Templates ─────────────────────────────────────────────────────────────────

export const templatesApi = {
  getAll: () => request("/templates"),
  create: (body) =>
    request("/templates", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    request(`/templates/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (id) => request(`/templates/${id}`, { method: "DELETE" }),
  removeAll: () => request("/templates", { method: "DELETE" }),
};

// ── Notifications ─────────────────────────────────────────────────────────────

export const notificationsApi = {
  // Server filters by the session's verified identity — no params needed.
  getAll: () => request("/notifications"),
  create: (body) =>
    request("/notifications", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    request(`/notifications/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  remove: (id) => request(`/notifications/${id}`, { method: "DELETE" }),
};

// ── Requests ──────────────────────────────────────────────────────────────────

export const requestsApi = {
  // Server filters by the session's verified identity — no params needed.
  getAll: () => request("/requests"),
  create: (body) =>
    request("/requests", { method: "POST", body: JSON.stringify(body) }),
  update: (id, body) =>
    request(`/requests/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
  // After an approval's schedule change is saved: the server sends the DMs (and
  // marks a Slack posting Coverage Found). Safe to send twice.
  announce: (id) => request(`/requests/${id}/announce`, { method: "POST" }),
};
