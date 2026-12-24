"use strict";

// Reads the hours someone typed in the Slack shift board's Time column, like
// "12:30pm - 4pm", "2-5pm", "12 to 3" or "9:30-1:45", into decimal hours
// (14.5 = 2:30 PM), the way the app stores times. Pure, so it can be tested.
//
// People type these however they like, and most leave out am/pm. A bare "1-6"
// can only mean 1–6 PM in a studio open 8 to 6:30, so am/pm is filled in from
// the hours the schedule can hold. Anything the reader isn't sure of comes back
// with `sure: false` and a reason, so a manager checks the hours before they
// change the schedule. It never guesses silently.

// The hours the schedule grid shows (HOURS_START/HOURS_END in
// src/data/mockData.js). A reading outside these can't be a real shift.
const GRID = { start: 7, end: 20 };

// When a time fits the grid both as AM and as PM ("7-8"), the reading inside
// the studio's usual hours wins. Postings run until 6:30, past the 6:00 close.
const USUAL = { start: 8, end: 18.5 };

const ONE_TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*(?:(am|pm|a|p)\b)?`;
const RANGE = new RegExp(String.raw`(?<![\d:])` + ONE_TIME + String.raw`\s*-\s*` + ONE_TIME + String.raw`(?![\d:])`, "g");

/** Words and dashes people use, rewritten to one form the pattern reads. */
function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\b(a|p)\.m\.?/g, "$1m")
    .replace(/\bnoon\b/g, "12pm")
    .replace(/\b(to|until|till|til|thru|through)\b/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The hours one side of a range could mean, as decimal hours. Fixed when am/pm
 * is given or it's a 24-hour time; otherwise both the AM and the PM reading.
 * Null when it isn't a time at all (25:00, 3:75).
 */
function readings(hourText, minuteText, meridiem) {
  const hour = Number(hourText);
  const minutes = minuteText === undefined ? 0 : Number(minuteText);
  if (hour > 23 || minutes > 59) return null;
  const fraction = minutes / 60;
  if (hour > 12 || hour === 0) return meridiem ? null : [hour + fraction];
  const am = (hour % 12) + fraction;
  const pm = am + 12;
  if (meridiem?.startsWith("a")) return [am];
  if (meridiem?.startsWith("p")) return [pm];
  return [am, pm];
}

const onGrid = h => Math.abs(h * 4 - Math.round(h * 4)) < 1e-9;
const within = ([start, end], { start: lo, end: hi }) => start >= lo && end <= hi;

/**
 * What the Time text says, as { start, end, sure, reason }.
 *
 *   sure: true    read cleanly — the hours are what the poster meant
 *   sure: false   a best guess (start/end set) or unreadable (start/end null);
 *                 `reason` says why, in words a manager can act on
 */
function parseShiftTime(text) {
  const raw = String(text ?? "").trim();
  if (!raw) return { start: null, end: null, sure: false, reason: "No time was given" };

  const normalized = normalize(raw);
  const matches = [...normalized.matchAll(RANGE)];
  if (!matches.length) {
    return { start: null, end: null, sure: false, reason: `Couldn't find a time range in "${raw}"` };
  }

  const m = matches[0];
  const starts = readings(m[1], m[2], m[3]);
  const ends = readings(m[4], m[5], m[6]);
  if (!starts || !ends) {
    return { start: null, end: null, sure: false, reason: `"${raw}" isn't a real time` };
  }

  const combos = starts.flatMap(s => ends.map(e => [s, e])).filter(([s, e]) => s < e);
  const fits = combos.filter(c => within(c, GRID));
  const usual = fits.filter(c => within(c, USUAL));

  let pick;
  const doubts = [];
  if (fits.length === 1) pick = fits[0];
  else if (usual.length === 1) pick = usual[0];
  else if (fits.length > 1) {
    pick = usual[0] ?? fits[0];
    doubts.push("couldn't tell AM from PM");
  } else if (combos.length) {
    pick = combos[0];
    doubts.push("those hours are outside the studio's");
  } else {
    return { start: null, end: null, sure: false, reason: `In "${raw}" the start isn't before the end` };
  }

  if (!onGrid(pick[0]) || !onGrid(pick[1])) doubts.push("it isn't on the 15-minute grid");
  if (matches.length > 1) doubts.push("it has more than one time range");

  // Anything left once the range is taken out, like "(or the latter half of
  // that)", may change what the poster meant.
  const extra = (normalized.slice(0, m.index) + " " + normalized.slice(m.index + m[0].length))
    .replace(/[^a-z0-9]+/g, " ").trim();
  if (extra && matches.length === 1) doubts.push(`it also says "${extra}"`);

  const [start, end] = pick;
  if (!doubts.length) return { start, end, sure: true };
  return { start, end, sure: false, reason: `Check the hours: ${doubts.join(", and ")}` };
}

module.exports = { parseShiftTime, GRID, USUAL };
