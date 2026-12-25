import { describe, it, expect } from "vitest";
import { shiftWords, dropDecision, eventCancelled } from "./staffDmMessages.js";

describe("shiftWords", () => {
  it("names one shift by its hours", () => {
    expect(shiftWords([{ start: 9, end: 13 }])).toBe("9am-1pm shift");
  });

  it("lists several shifts", () => {
    expect(shiftWords([{ start: 9, end: 12 }, { start: 14, end: 17.5 }])).toBe("shifts (9am-12pm, 2pm-5:30pm)");
  });

  it("falls back to just \"shift\" with no hours", () => {
    expect(shiftWords(undefined)).toBe("shift");
    expect(shiftWords([])).toBe("shift");
    expect(shiftWords([{ start: "x", end: null }])).toBe("shift");
  });
});

describe("dropDecision", () => {
  const request = {
    date: "2027-01-12",
    dayLabel: "Tuesday, January 12, 2027",
    requesterShifts: [{ start: 9, end: 13 }],
  };

  it("says an approved drop is off their schedule", () => {
    expect(dropDecision(request, "approved")).toBe(
      "A manager approved dropping your 9am-1pm shift on Tuesday, January 12, 2027. It's off your schedule now.",
    );
  });

  it("says a denied drop is still theirs", () => {
    expect(dropDecision(request, "denied")).toBe(
      "A manager didn't approve dropping your 9am-1pm shift on Tuesday, January 12, 2027, so you're still scheduled for it.",
    );
  });

  it("works out the day when the request has no label", () => {
    expect(dropDecision({ date: "2027-01-12" }, "denied")).toContain("your shift on Tue, Jan 12");
  });
});

describe("eventCancelled", () => {
  const event = { name: "Science Night", start: 17, end: 20, days: ["2027-01-21"] };

  it("names the manager, event, date and hours", () => {
    expect(eventCancelled(event, "Alex Rivera"))
      .toBe("Alex Rivera cancelled Science Night on Thu, Jan 21, 5pm-8pm. You're no longer scheduled for it.");
  });

  it("counts extra dates and notes a weekly repeat", () => {
    expect(eventCancelled({ ...event, days: ["2027-01-28", "2027-01-21", "2027-02-04"] }, "Alex"))
      .toMatch(/on Thu, Jan 21 and 2 more dates, 5pm-8pm/);
    expect(eventCancelled({ ...event, repeating: true }, "Alex")).toMatch(/Jan 21, repeating weekly,/);
  });

  it('says "A manager" without a name', () => {
    expect(eventCancelled(event, "")).toMatch(/^A manager cancelled/);
  });
});
