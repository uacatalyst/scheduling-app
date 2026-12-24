import { describe, it, expect } from "vitest";
import { parseShiftTime } from "./shiftTimes.js";

// Every distinct Time value on the real Slack shift board (Sept–Dec 2026), with
// the hours it should read as. Decimal hours: 14.5 is 2:30 PM.
const FROM_THE_BOARD = [
  ["12 to 3", 12, 15],
  ["12-3", 12, 15],
  ["12:30pm-4:00pm", 12.5, 16],
  ["12pm - 1:30pm", 12, 13.5],
  ["12:30pm - 4pm", 12.5, 16],
  ["12pm - 6:30pm", 12, 18.5],
  ["8am - 12pm", 8, 12],
  ["12pm - 4pm", 12, 16],
  ["8am - 10am", 8, 10],
  ["2pm - 5pm", 14, 17],
  ["3pm - 6pm", 15, 18],
  ["1pm - 4:30pm", 13, 16.5],
  ["1pm - 5pm", 13, 17],
  ["1pm - 6:30pm", 13, 18.5],
  ["8am - 11:30am", 8, 11.5],
  ["8am - 1pm", 8, 13],
  ["12pm - 5:30pm", 12, 17.5],
  ["9am - 1pm", 9, 13],
  ["8am-11am", 8, 11],
  ["2-5pm", 14, 17],
  ["12PM to 6:30PM", 12, 18.5],
  ["1-6", 13, 18],
  ["9:30am - 12:15pm", 9.5, 12.25],
  ["12-4pm", 12, 16],
  ["4PM to 6:30PM", 16, 18.5],
  ["8-11am", 8, 11],
  ["3-5pm", 15, 17],
  ["11-5", 11, 17],
  ["9:30-1:45", 9.5, 13.75],
  ["3-6:30", 15, 18.5],
  ["3:30 - 6pm", 15.5, 18],
  ["10:30-12:15", 10.5, 12.25],
  ["9am - 12pm", 9, 12],
  ["8am - 2pm", 8, 14],
  ["3pm - 6:30pm", 15, 18.5],
  ["4pm - 6:30pm", 16, 18.5],
  ["11am - 5pm", 11, 17],
];

describe("parseShiftTime: every format on the real board", () => {
  it.each(FROM_THE_BOARD)("%s", (text, start, end) => {
    expect(parseShiftTime(text)).toEqual({ start, end, sure: true });
  });

  it("flags the one with extra words, but still offers its best reading", () => {
    const r = parseShiftTime("8am - 1pm (or the latter half of that)");
    expect(r).toMatchObject({ start: 8, end: 13, sure: false });
    expect(r.reason).toContain("or the latter half of that");
  });
});

describe("parseShiftTime: other ways people write times", () => {
  it.each([
    ["noon-4", 12, 16],
    ["12–3", 12, 15],          // en dash
    ["1 — 5 PM", 13, 17],      // em dash
    ["9 a.m. - 1 p.m.", 9, 13],
    ["10 until 2", 10, 14],
    ["13:00-17:00", 13, 17],   // 24-hour
    ["11:45-12:15", 11.75, 12.25],
    ["9am-1", 9, 13],
    ["12-12:30", 12, 12.5],
  ])("%s", (text, start, end) => {
    expect(parseShiftTime(text)).toEqual({ start, end, sure: true });
  });
});

describe("parseShiftTime: what it won't guess at quietly", () => {
  it("asks when a time could be AM or PM", () => {
    const r = parseShiftTime("7-8");
    expect(r.sure).toBe(false);
    expect(r.reason).toContain("AM from PM");
  });

  it("asks about hours off the 15-minute grid", () => {
    expect(parseShiftTime("8:10-9am")).toMatchObject({ start: 8 + 10 / 60, end: 9, sure: false });
  });

  it("asks when there's more than one range", () => {
    expect(parseShiftTime("8-10, 2-4")).toMatchObject({ start: 8, end: 10, sure: false });
  });

  it("asks about hours outside the studio's", () => {
    expect(parseShiftTime("5am-9am")).toMatchObject({ start: 5, end: 9, sure: false });
  });

  it("gives no hours when there are none to read", () => {
    for (const text of ["", "   ", "whole shift", "all day", undefined, null]) {
      expect(parseShiftTime(text)).toMatchObject({ start: null, end: null, sure: false });
    }
  });

  it("gives no hours for impossible times or a backwards range", () => {
    expect(parseShiftTime("25-26")).toMatchObject({ start: null, sure: false });
    expect(parseShiftTime("3:75-5")).toMatchObject({ start: null, sure: false });
    expect(parseShiftTime("5pm-3pm")).toMatchObject({ start: null, sure: false });
  });

  it("doesn't read a word starting with a or p as am/pm", () => {
    expect(parseShiftTime("12-3 at the desk")).toMatchObject({ start: 12, end: 15, sure: false });
  });
});
