import { describe, it, expect } from "vitest";
import { shiftWords, dropDecision } from "./staffDmMessages.js";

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
