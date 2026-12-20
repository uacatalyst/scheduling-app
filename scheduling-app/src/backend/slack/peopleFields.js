"use strict";

// The pure parts of linking staff to Slack (see people.js), kept apart so they
// can be tested without Slack or a database.

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NETID = /^[a-z0-9][a-z0-9._-]*$/;

// UA NetIDs are the start of both staff (arizona.edu) and student
// (email.arizona.edu) addresses, so a bare NetID is tried as both.
const NETID_DOMAINS = ["arizona.edu", "email.arizona.edu"];

/**
 * The emails to look up for what the manager typed: a full email as-is, or a
 * bare NetID at each UA domain. Empty when it's neither.
 */
function candidateEmails(input) {
  const value = String(input ?? "").trim().toLowerCase();
  if (!value) return [];
  if (value.includes("@")) return EMAIL.test(value) ? [value] : [];
  return NETID.test(value) ? NETID_DOMAINS.map(domain => `${value}@${domain}`) : [];
}

/**
 * What the app keeps from a Slack account: its ID, the person's name as Slack
 * shows it, and their photo. The photo is null for anyone still on Slack's
 * default picture, so the app keeps showing their initials instead.
 */
function profileOf(member) {
  const p = member.profile ?? {};
  const name = [p.real_name, member.real_name, p.display_name, member.name]
    .map(n => (n ?? "").trim())
    .find(Boolean) ?? "";
  return {
    slackUserId: member.id,
    slackName: name,
    avatarUrl: p.is_custom_image ? (p.image_192 || p.image_72 || null) : null,
  };
}

module.exports = { candidateEmails, profileOf };
