import { describe, expect, test } from "bun:test";
import { isUpgradePlanNotice, quotaNoticeUntil } from "../server";

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-11-10T10:00:00Z");

describe("quotaNoticeUntil", () => {
  test("Copilot's monthly quota reply blocks for the default hour", () => {
    const text = "Error: You have exceeded your monthly quota (Request ID: 9F2A-1B3C).";
    expect(quotaNoticeUntil(text, now)).toBe(now + HOUR);
  });

  test("out of quota and quota has been exceeded are notices", () => {
    expect(quotaNoticeUntil("You are out of quota for this model.", now)).toBe(now + HOUR);
    expect(quotaNoticeUntil("The quota has been exceeded.", now)).toBe(now + HOUR);
  });

  test("Antigravity's reset time is read from the notice", () => {
    const text = "⚠ Individual quota reached. Try again later. Resets in 144h15m35s.";
    expect(quotaNoticeUntil(text, now)).toBe(now + 144 * HOUR + 15 * 60_000 + 35_000);
  });

  test("a CLEAN or ESCALATE review is never a notice, even when it mentions quota", () => {
    const review = `CLEAN\n\nChecked the quota block keys and the chain order. ${"No findings. ".repeat(40)}`;
    expect(review.length).toBeGreaterThan(400);
    expect(quotaNoticeUntil(review, now)).toBeNull();
    expect(quotaNoticeUntil("CLEAN. Exceeded the quota check in the diff, no issues.", now)).toBeNull();
  });

  test("a long reply is not a notice", () => {
    const long = `Reviewed the change. The quota reached limit is not touched. ${"x".repeat(400)}`;
    expect(quotaNoticeUntil(long, now)).toBeNull();
  });

  test("ordinary text and empty replies are not notices", () => {
    expect(quotaNoticeUntil("Fixed the parser and ran the tests.", now)).toBeNull();
    expect(quotaNoticeUntil("", now)).toBeNull();
    expect(quotaNoticeUntil(null, now)).toBeNull();
  });
});

describe("isUpgradePlanNotice", () => {
  test("the whole reply is the upgrade sentence, including trimmed whitespace and a trailing period", () => {
    expect(isUpgradePlanNotice("Upgrade your plan to continue")).toBe(true);
    expect(isUpgradePlanNotice("  Upgrade your plan to continue  ")).toBe(true);
    expect(isUpgradePlanNotice("upgrade your plan to continue.")).toBe(true);
    expect(quotaNoticeUntil("Upgrade your plan to continue", now)).toBeNull();
  });

  test("a longer reply that contains the sentence is not the notice", () => {
    const long = `Upgrade your plan to continue. ${"The rest of the reply stays. ".repeat(20)}`;
    expect(long.length).toBeGreaterThan(400);
    expect(isUpgradePlanNotice(long)).toBe(false);
    expect(isUpgradePlanNotice("Upgrade your plan to continue, then retry the request.")).toBe(false);
  });

  test("a CLEAN report that mentions the sentence is not the notice", () => {
    const review = `CLEAN\n\nUpgrade your plan to continue is not a finding. ${"No findings. ".repeat(20)}`;
    expect(isUpgradePlanNotice(review)).toBe(false);
  });

  test("ordinary text, empty replies, and null are not the notice", () => {
    expect(isUpgradePlanNotice("Fixed the parser and ran the tests.")).toBe(false);
    expect(isUpgradePlanNotice("")).toBe(false);
    expect(isUpgradePlanNotice(null)).toBe(false);
  });
});
