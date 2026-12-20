import { describe, it, expect } from "vitest";
import { candidateEmails, profileOf } from "./peopleFields.js";

describe("candidateEmails", () => {
  it("uses a full email as typed, lowercased and trimmed", () => {
    expect(candidateEmails("  Someone@Gmail.com ")).toEqual(["someone@gmail.com"]);
  });

  it("tries a bare NetID at both UA domains, staff first", () => {
    expect(candidateEmails("jtorres")).toEqual(["jtorres@arizona.edu", "jtorres@email.arizona.edu"]);
  });

  it("rejects anything that is neither", () => {
    expect(candidateEmails("")).toEqual([]);
    expect(candidateEmails(undefined)).toEqual([]);
    expect(candidateEmails("not an email")).toEqual([]);
    expect(candidateEmails("half@email")).toEqual([]);
    expect(candidateEmails("@arizona.edu")).toEqual([]);
  });
});

describe("profileOf", () => {
  const member = (profile, extra = {}) => ({ id: "U123", name: "handle", profile, ...extra });

  it("keeps the ID, the real name and the 192px photo", () => {
    expect(profileOf(member({ real_name: "Jamie Torres", is_custom_image: true, image_72: "a72", image_192: "a192" })))
      .toEqual({ slackUserId: "U123", slackName: "Jamie Torres", avatarUrl: "a192" });
  });

  it("has no photo for someone on Slack's default picture", () => {
    expect(profileOf(member({ real_name: "Jamie Torres", is_custom_image: false, image_192: "default" })).avatarUrl)
      .toBeNull();
  });

  it("falls back through the name fields", () => {
    expect(profileOf(member({ real_name: " ", display_name: "jt" })).slackName).toBe("jt");
    expect(profileOf(member({})).slackName).toBe("handle");
  });
});
