import { describe, it, expect } from "vitest";
import { BOARD_COLUMNS, labelOf, readPosting, compareBoard, shortDate, describeChange } from "./shiftBoardFields.js";
import { resolveColumns } from "./eventsListFields.js";

// The board's schema as Slack returns it, trimmed to what's read. Column IDs
// are made up; keys are the real board's.
const schema = [
  { id: "C_TITLE", key: "name", name: "Event", type: "text" },
  { id: "C_DATE", key: "date", name: "Date", type: "date" },
  {
    id: "C_TYPE", key: "Col07NA5RJZ0V", name: "Type", type: "select",
    options: { choices: [
      { value: "OptShifts", label: "Shifts" },
      { value: "OptFound", label: "Coverage Found" },
      { value: "OptNone", label: "No Coverage Found" },
    ] },
  },
  { id: "C_TIME", key: "Col07NFGQJDPW", name: "Time", type: "text" },
  { id: "C_BY", key: "Col07NFJNE7RS", name: "Requested By:", type: "created_by" },
  { id: "C_VOL", key: "Col07ND4C60R0", name: "Volunteer(s)", type: "user" },
];
const columns = resolveColumns(schema, BOARD_COLUMNS);

const item = (overrides = {}) => ({
  id: "Rec1",
  created_by: "UPOSTER",
  fields: [
    { column_id: "C_TITLE", text: "Front desk" },
    { column_id: "C_DATE", date: ["2026-12-30"] },
    { column_id: "C_TYPE", select: ["OptShifts"] },
    { column_id: "C_TIME", text: " 12 to 3 " },
    { column_id: "C_BY", user: ["UPOSTER"] },
    { column_id: "C_VOL", user: ["UVOL1"] },
  ],
  ...overrides,
});

const posting = (overrides = {}) => ({ ...readPosting(item(), columns), ...overrides });

describe("resolveColumns with the board's columns", () => {
  it("finds every column the watcher reads", () => {
    expect(Object.keys(columns).sort()).toEqual(["date", "poster", "time", "title", "type", "volunteers"]);
  });

  it("falls back to the name people see when the key differs", () => {
    const renamedKeys = schema.map(c => ({ ...c, key: `other_${c.id}` }));
    expect(resolveColumns(renamedKeys, BOARD_COLUMNS).volunteers.id).toBe("C_VOL");
  });
});

describe("readPosting", () => {
  it("reads every cell", () => {
    expect(readPosting(item(), columns)).toEqual({
      id: "Rec1",
      title: "Front desk",
      date: "2026-12-30",
      type: "Shifts",
      timeText: "12 to 3",
      hours: { start: 12, end: 15, sure: true },
      poster: "UPOSTER",
      volunteers: ["UVOL1"],
    });
  });

  it("reads blank cells as empty", () => {
    const p = readPosting({ id: "Rec2", fields: [] }, columns);
    expect(p).toMatchObject({ title: "", date: null, type: null, timeText: "", poster: null, volunteers: [] });
    expect(p.hours).toMatchObject({ start: null, sure: false });
  });

  it("falls back to the item's creator when Requested By is missing", () => {
    const p = readPosting({ id: "Rec3", created_by: "UMAKER", fields: [] }, columns);
    expect(p.poster).toBe("UMAKER");
  });

  it("lists each volunteer once", () => {
    const p = readPosting(item({ fields: [{ column_id: "C_VOL", user: ["UA", "UB", "UA"] }] }), columns);
    expect(p.volunteers).toEqual(["UA", "UB"]);
  });
});

describe("labelOf", () => {
  it("turns an option ID into its label", () => {
    expect(labelOf(columns.type, "OptFound")).toBe("Coverage Found");
  });

  it("is null for no option or one it doesn't know", () => {
    expect(labelOf(columns.type, undefined)).toBeNull();
    expect(labelOf(columns.type, "OptGone")).toBeNull();
    expect(labelOf(undefined, "OptFound")).toBeNull();
  });
});

describe("compareBoard", () => {
  const seenWith = entries => new Map(entries);

  it("finds nothing when the board hasn't changed", () => {
    const { changes } = compareBoard(seenWith([["Rec1", ["UVOL1"]]]), [posting()]);
    expect(changes).toEqual([]);
  });

  it("notices a new volunteer", () => {
    const p = posting({ volunteers: ["UVOL1", "UVOL2"] });
    const { changes, seen } = compareBoard(seenWith([["Rec1", ["UVOL1"]]]), [p]);
    expect(changes).toEqual([{ kind: "volunteered", posting: p, userId: "UVOL2" }]);
    expect(seen.get("Rec1")).toEqual(["UVOL1", "UVOL2"]);
  });

  it("notices two people volunteering at once", () => {
    const p = posting({ volunteers: ["UA", "UB"] });
    const { changes } = compareBoard(seenWith([["Rec1", []]]), [p]);
    expect(changes.map(c => c.userId)).toEqual(["UA", "UB"]);
  });

  it("notices someone taking their name off", () => {
    const p = posting({ volunteers: [] });
    const { changes } = compareBoard(seenWith([["Rec1", ["UVOL1"]]]), [p]);
    expect(changes).toEqual([{ kind: "withdrew", posting: p, userId: "UVOL1" }]);
  });

  it("notices a swap as one withdrawal and one new volunteer", () => {
    const p = posting({ volunteers: ["UVOL2"] });
    const { changes } = compareBoard(seenWith([["Rec1", ["UVOL1"]]]), [p]);
    expect(changes.map(c => [c.kind, c.userId])).toEqual([["volunteered", "UVOL2"], ["withdrew", "UVOL1"]]);
  });

  it("counts everyone on a brand-new posting as new", () => {
    const p = posting({ id: "RecNew", volunteers: ["UA"] });
    const { changes } = compareBoard(seenWith([]), [p]);
    expect(changes).toEqual([
      { kind: "posted", posting: p },
      { kind: "volunteered", posting: p, userId: "UA" },
    ]);
  });

  it("drops a deleted posting without a change", () => {
    const { changes, seen } = compareBoard(seenWith([["Rec1", ["UVOL1"]], ["RecGone", ["UA"]]]), [posting()]);
    expect(changes).toEqual([]);
    expect([...seen.keys()]).toEqual(["Rec1"]);
  });
});

describe("shortDate", () => {
  it("names the weekday without timezone drift", () => {
    expect(shortDate("2026-12-30")).toBe("Wed, Dec 30");
    expect(shortDate("2027-01-01")).toBe("Fri, Jan 1");
  });

  it("says when there's no date", () => {
    expect(shortDate(null)).toBe("no date");
    expect(shortDate("someday")).toBe("no date");
  });
});

describe("describeChange", () => {
  const names = new Map([["UPOSTER", "Pat"], ["UVOL1", "Sam"]]);
  const today = "2026-12-24";

  it("describes a volunteer whose hours read cleanly", () => {
    const line = describeChange({ kind: "volunteered", posting: posting(), userId: "UVOL1" }, { names, today });
    expect(line).toBe(`Sam volunteered for Pat's "Front desk" on Wed, Dec 30, 12pm-3pm`);
  });

  it("flags hours a manager should check", () => {
    const p = posting({ timeText: "8am - 1pm (or the latter half of that)" });
    p.hours = { start: 8, end: 13, sure: false, reason: `Check the hours: it also says "or the latter half of that"` };
    const line = describeChange({ kind: "volunteered", posting: p, userId: "UVOL1" }, { names, today });
    expect(line).toContain("read as 8am-1pm, a manager should check");
    expect(line).toContain("latter half");
  });

  it("flags a blank Time", () => {
    const p = posting({ timeText: "", hours: { start: null, end: null, sure: false, reason: "No time was given" } });
    const line = describeChange({ kind: "posted", posting: p }, { names, today });
    expect(line).toBe(`new posting: Pat's "Front desk" on Wed, Dec 30, Time is blank, no hours read (No time was given)`);
  });

  it("says when someone isn't linked on Manage Staff", () => {
    const line = describeChange({ kind: "volunteered", posting: posting(), userId: "UNEW" }, { names, today });
    expect(line).toMatch(/^Slack user UNEW \(not linked in Manage Staff\) volunteered/);
  });

  it("shows Slack IDs when the database couldn't be asked", () => {
    const line = describeChange({ kind: "volunteered", posting: posting(), userId: "UVOL1" }, { names: null, today });
    expect(line).toBe(`Slack user UVOL1 volunteered for Slack user UPOSTER's "Front desk" on Wed, Dec 30, 12pm-3pm`);
  });

  it("notes a past date and a posting already covered", () => {
    const p = posting({ date: "2026-12-01", type: "Coverage Found" });
    const line = describeChange({ kind: "volunteered", posting: p, userId: "UVOL1" }, { names, today });
    expect(line).toContain("(its date has passed, and it's already marked Coverage Found)");
  });

  it("describes someone taking their name off", () => {
    const line = describeChange({ kind: "withdrew", posting: posting(), userId: "UVOL1" }, { names, today });
    expect(line).toBe(`Sam took their name off Pat's "Front desk" on Wed, Dec 30`);
  });

  it("shortens a long title and names an untitled one", () => {
    const long = describeChange({ kind: "withdrew", posting: posting({ title: "x".repeat(200) }), userId: "UVOL1" }, { names, today });
    expect(long).toContain(`"${"x".repeat(79)}…"`);
    const blank = describeChange({ kind: "withdrew", posting: posting({ title: "" }), userId: "UVOL1" }, { names, today });
    expect(blank).toContain("Pat's untitled posting");
  });
});
