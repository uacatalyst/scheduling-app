import { describe, it, expect } from "vitest";
import {
  hoursText, volunteerRequest, shouldRequest, pendingUpdate, coversPosting, managerNotice, dm,
} from "./shiftBoardRequests.js";
import { parseShiftTime } from "./shiftTimes.js";

const posting = (overrides = {}) => {
  const timeText = overrides.timeText ?? "12 to 3";
  return {
    id: "Rec1",
    title: "Front desk",
    date: "2026-12-30",
    type: "Shifts",
    timeText,
    hours: parseShiftTime(timeText),
    poster: "UPOSTER",
    volunteers: ["UVOL"],
    ...overrides,
  };
};

const pat = { staffId: 4, name: "Pat" };
const sam = { staffId: 7, name: "Sam" };

describe("volunteerRequest", () => {
  it("makes a pending pickup from a posting", () => {
    expect(volunteerRequest("FBOARD", posting(), "UVOL", pat, sam)).toEqual({
      type: "pickup",
      status: "pending",
      staffId: 4,
      staffName: "Pat",
      targetStaffId: 7,
      targetName: "Sam",
      date: "2026-12-30",
      dayLabel: "Wed, Dec 30",
      requesterShift: { start: 12, end: 15 },
      slack: {
        listId: "FBOARD",
        itemId: "Rec1",
        posterSlackId: "UPOSTER",
        volunteerSlackId: "UVOL",
        title: "Front desk",
        timeText: "12 to 3",
        postedShift: { start: 12, end: 15 },
        hoursSure: true,
        hoursNote: "",
      },
    });
  });

  it("keeps the reader's doubt for the manager", () => {
    const r = volunteerRequest("FBOARD", posting({ timeText: "8am - 1pm (or the latter half of that)" }), "UVOL", pat, sam);
    expect(r.requesterShift).toEqual({ start: 8, end: 13 });
    expect(r.slack.hoursSure).toBe(false);
    expect(r.slack.hoursNote).toContain("latter half");
  });

  it("leaves the hours unset when Time can't be read", () => {
    const r = volunteerRequest("FBOARD", posting({ timeText: "" }), "UVOL", pat, sam);
    expect(r.requesterShift).toBeUndefined();
    expect(r.slack.postedShift).toBeNull();
    expect(r.slack.hoursNote).toBe("No time was given");
  });

  it("carries people who aren't linked yet with no staff id", () => {
    const r = volunteerRequest("FBOARD", posting(), "UVOL", pat, { staffId: null, name: "sam.k" });
    expect(r.targetStaffId).toBeNull();
    expect(r.targetName).toBe("sam.k");
  });
});

describe("shouldRequest", () => {
  const today = "2026-12-24";

  it("sends a volunteer on an upcoming posting", () => {
    expect(shouldRequest(posting(), "UVOL", today)).toBe(true);
    expect(shouldRequest(posting({ date: today }), "UVOL", today)).toBe(true);
  });

  it("skips a posting whose date has passed or has no date", () => {
    expect(shouldRequest(posting({ date: "2026-12-01" }), "UVOL", today)).toBe(false);
    expect(shouldRequest(posting({ date: null }), "UVOL", today)).toBe(false);
  });

  it("skips the poster signing up for their own shift", () => {
    expect(shouldRequest(posting(), "UPOSTER", today)).toBe(false);
  });
});

describe("pendingUpdate", () => {
  const request = volunteerRequest("FBOARD", posting(), "UVOL", pat, sam);

  it("does nothing when the posting hasn't changed", () => {
    expect(pendingUpdate(request, posting())).toBeNull();
  });

  it("closes the request when the posting is gone", () => {
    expect(pendingUpdate(request, undefined)).toEqual({ close: true });
  });

  it("closes the request when the volunteer took their name off", () => {
    expect(pendingUpdate(request, posting({ volunteers: ["USOMEONE"] }))).toEqual({ close: true });
  });

  it("follows a new date", () => {
    expect(pendingUpdate(request, posting({ date: "2026-12-31" }))).toEqual({
      set: { date: "2026-12-31", dayLabel: "Thu, Dec 31" },
    });
  });

  it("follows new hours, and clears them if they can't be read", () => {
    expect(pendingUpdate(request, posting({ timeText: "1-6" })).set).toMatchObject({
      requesterShift: { start: 13, end: 18 },
      "slack.timeText": "1-6",
      "slack.postedShift": { start: 13, end: 18 },
      "slack.hoursSure": true,
    });
    expect(pendingUpdate(request, posting({ timeText: "whenever" })).set).toMatchObject({
      requesterShift: null,
      "slack.postedShift": null,
      "slack.hoursSure": false,
    });
  });

  it("follows a new title", () => {
    expect(pendingUpdate(request, posting({ title: "Desk" }))).toEqual({ set: { "slack.title": "Desk" } });
  });

  it("ignores a date that isn't a date", () => {
    expect(pendingUpdate(request, posting({ date: null }))).toBeNull();
  });
});

describe("coversPosting", () => {
  const posted = { start: 12, end: 15 };

  it("is true for the whole posting or more", () => {
    expect(coversPosting({ start: 12, end: 15 }, posted)).toBe(true);
    expect(coversPosting({ start: 11, end: 16 }, posted)).toBe(true);
  });

  it("is false for part of it", () => {
    expect(coversPosting({ start: 12, end: 13.5 }, posted)).toBe(false);
    expect(coversPosting({ start: 13, end: 15 }, posted)).toBe(false);
  });

  it("counts hours nobody could read as the whole posting", () => {
    expect(coversPosting({ start: 9, end: 10 }, null)).toBe(true);
  });
});

describe("words", () => {
  const request = volunteerRequest("FBOARD", posting(), "UVOL", pat, sam);

  it("tells the managers about the posting", () => {
    expect(managerNotice(request)).toEqual({
      title: "Shift Board Volunteer",
      message: `Pat posted "Front desk" on Wed, Dec 30 (Time: "12 to 3") to the Slack shift board. Approve whoever should cover it`,
    });
  });

  it("copes with a posting with no title or time", () => {
    const bare = volunteerRequest("FBOARD", posting({ title: "", timeText: "" }), "UVOL", pat, sam);
    expect(managerNotice(bare).message).toBe("Pat posted a shift on Wed, Dec 30 to the Slack shift board. Approve whoever should cover it");
  });

  it("names people in DMs with Slack mentions", () => {
    expect(dm.approvedPoster(request)).toBe(
      "Your shift on Wed, Dec 30, 12pm-3pm, is covered: <@UVOL> is taking it. A manager approved it and the schedule is updated.",
    );
    expect(dm.approvedVolunteer(request)).toBe(
      "You're approved to cover <@UPOSTER>'s shift on Wed, Dec 30, 12pm-3pm. It's on your schedule now.",
    );
    expect(dm.coveredVolunteer(request)).toContain("Someone else is covering it");
    expect(dm.deniedVolunteer(request)).toContain("taken off its Volunteer(s)");
  });

  it("says when hours aren't set", () => {
    expect(hoursText(null)).toBe("hours not set yet");
    expect(hoursText({ start: 9.5, end: 13.75 })).toBe("9:30am-1:45pm");
  });
});
