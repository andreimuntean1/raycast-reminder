import { describe, it, expect } from "vitest";
import { parse, nextOccurrence } from "../src/lib/parser";

const REF = new Date(2026, 6, 22, 16, 0, 0); // Wed 22 Jul 2026, 16:00 local

describe("parse — one-time", () => {
  it("parses a relative time and strips the time phrase from text", () => {
    const r = parse("Call mom in 20 minutes", REF)!;
    expect(r.recurrence).toBeNull();
    expect(r.fireAt.getTime()).toBe(new Date(2026, 6, 22, 16, 20, 0).getTime());
    expect(r.text.toLowerCase()).toContain("call mom");
    expect(r.text.toLowerCase()).not.toContain("in 20 minutes");
  });

  it("parses an absolute time today", () => {
    const r = parse("Standup at 5pm", REF)!;
    expect(r.recurrence).toBeNull();
    expect(r.fireAt.getHours()).toBe(17);
    expect(r.fireAt.getMinutes()).toBe(0);
  });

  it("returns null when there is no time", () => {
    expect(parse("just some text", REF)).toBeNull();
  });
});

describe("parse — recurrence", () => {
  it("every day at 8am", () => {
    const r = parse("Take pills every day at 8am", REF)!;
    expect(r.recurrence).toEqual({ kind: "daily", hour: 8, minute: 0 });
    expect(r.text.toLowerCase()).toContain("take pills");
  });

  it("every Monday at 9am", () => {
    const r = parse("Team sync every monday at 9am", REF)!;
    expect(r.recurrence).toEqual({ kind: "weekly", weekday: 1, hour: 9, minute: 0 });
  });

  it("every weekday at 8:30", () => {
    const r = parse("Commute every weekday at 8:30", REF)!;
    expect(r.recurrence).toEqual({ kind: "weekdays", hour: 8, minute: 30 });
  });

  it("on the 1st at 9am -> monthly", () => {
    const r = parse("Rent on the 1st at 9am", REF)!;
    expect(r.recurrence).toEqual({ kind: "monthly", day: 1, hour: 9, minute: 0 });
  });

  it("every hour", () => {
    const r = parse("Drink water every hour", REF)!;
    expect(r.recurrence).toEqual({ kind: "hourly", minute: 0 });
  });
});

describe("nextOccurrence", () => {
  it("daily rolls to tomorrow when today's time has passed", () => {
    const rec = { kind: "daily", hour: 8, minute: 0 } as const;
    expect(nextOccurrence(rec, REF)).toEqual(new Date(2026, 6, 23, 8, 0, 0));
  });

  it("daily stays today when the time is still ahead", () => {
    const rec = { kind: "daily", hour: 18, minute: 0 } as const;
    expect(nextOccurrence(rec, REF)).toEqual(new Date(2026, 6, 22, 18, 0, 0));
  });

  it("weekly finds the next matching weekday", () => {
    const rec = { kind: "weekly", weekday: 1, hour: 9, minute: 0 } as const; // Monday
    expect(nextOccurrence(rec, REF)).toEqual(new Date(2026, 6, 27, 9, 0, 0)); // next Mon
  });
});
