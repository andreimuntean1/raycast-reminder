import { describe, it, expect } from "vitest";
import plist from "plist";
import { calendarForOneTime, calendarForRecurrence, buildPlist } from "../src/lib/plist";

describe("calendar mapping", () => {
  it("one-time uses a full calendar dict", () => {
    expect(calendarForOneTime(new Date(2026, 6, 22, 17, 0, 0)))
      .toEqual({ Month: 7, Day: 22, Hour: 17, Minute: 0 });
  });

  it("daily -> hour+minute only", () => {
    expect(calendarForRecurrence({ kind: "daily", hour: 8, minute: 0 }))
      .toEqual({ Hour: 8, Minute: 0 });
  });

  it("weekly -> weekday+hour+minute", () => {
    expect(calendarForRecurrence({ kind: "weekly", weekday: 1, hour: 9, minute: 0 }))
      .toEqual({ Weekday: 1, Hour: 9, Minute: 0 });
  });

  it("weekdays -> array of five dicts (Mon..Fri)", () => {
    expect(calendarForRecurrence({ kind: "weekdays", hour: 8, minute: 30 }))
      .toEqual([1, 2, 3, 4, 5].map((Weekday) => ({ Weekday, Hour: 8, Minute: 30 })));
  });

  it("hourly -> minute only", () => {
    expect(calendarForRecurrence({ kind: "hourly", minute: 0 })).toEqual({ Minute: 0 });
  });
});

describe("buildPlist", () => {
  const base = {
    label: "dev.andreimuntean.raycastreminder.11111111-1111-4111-8111-111111111111",
    programArgs: ["/path/Reminder.app/Contents/MacOS/Reminder", "--oneshot", "--id", "x", "--", "Call mom"],
    calendar: { Month: 7, Day: 22, Hour: 17, Minute: 0 },
  };

  it("round-trips through the plist parser with RunAtLoad false", () => {
    const xml = buildPlist(base);
    const parsed = plist.parse(xml) as Record<string, unknown>;
    expect(parsed.Label).toBe(base.label);
    expect(parsed.ProgramArguments).toEqual(base.programArgs);
    expect(parsed.RunAtLoad).toBe(false);
    expect(parsed.StartCalendarInterval).toEqual(base.calendar);
  });

  // S1: injection — malicious text must remain inert data, never new keys.
  it("neutralizes plist-injection attempts in user text", () => {
    const evil = "</string></array><key>ProgramArguments</key><array><string>/bin/sh</string><string>-c</string><string>touch /tmp/pwned</string></array>";
    const xml = buildPlist({ ...base, programArgs: [base.programArgs[0], "--", evil] });
    const parsed = plist.parse(xml) as Record<string, unknown>;
    // Exactly the two args we passed; the payload is a single inert string.
    expect(parsed.ProgramArguments).toEqual([base.programArgs[0], "--", evil]);
  });

  it("preserves special characters (& < > newline) as data", () => {
    const text = "A & B < C > D\nnext line";
    const xml = buildPlist({ ...base, programArgs: [base.programArgs[0], "--", text] });
    const parsed = plist.parse(xml) as Record<string, unknown>;
    expect((parsed.ProgramArguments as string[])[2]).toBe(text);
  });
});
