import * as chrono from "chrono-node";
import type { Recurrence } from "./types";

export interface ParseResult {
  fireAt: Date;
  recurrence: Recurrence | null;
  text: string;
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};

// "8am" | "8:30" | "9 am" | "17:00" -> { hour, minute }
function parseClock(s: string): { hour: number; minute: number } | null {
  const m = s.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const minute = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && hour < 12) hour += 12;
  if (ap === "am" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function stripAndTrim(input: string, phrase: string): string {
  return input.replace(phrase, "").replace(/\s{2,}/g, " ").trim().replace(/[,\s]+$/, "").trim();
}

function detectRecurrence(input: string): { recurrence: Recurrence; text: string } | null {
  const lc = input.toLowerCase();

  // every hour
  let m = lc.match(/\bevery hour\b/);
  if (m) return { recurrence: { kind: "hourly", minute: 0 }, text: stripAndTrim(input, m[0]) };

  // every weekday at TIME
  m = lc.match(/\bevery weekday(?:s)?(?:\s+at)?\s+([0-9: ]+(?:am|pm)?)/);
  if (m) {
    const t = parseClock(m[1]);
    if (t) return { recurrence: { kind: "weekdays", ...t }, text: stripAndTrim(input, m[0]) };
  }

  // every WEEKDAY at TIME
  m = lc.match(/\bevery (sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+at)?\s+([0-9: ]+(?:am|pm)?)/);
  if (m) {
    const t = parseClock(m[2]);
    if (t) return { recurrence: { kind: "weekly", weekday: WEEKDAYS[m[1]], ...t }, text: stripAndTrim(input, m[0]) };
  }

  // every day at TIME
  m = lc.match(/\bevery day(?:\s+at)?\s+([0-9: ]+(?:am|pm)?)/);
  if (m) {
    const t = parseClock(m[1]);
    if (t) return { recurrence: { kind: "daily", ...t }, text: stripAndTrim(input, m[0]) };
  }

  // on the Nth at TIME -> monthly
  m = lc.match(/\bon the (\d{1,2})(?:st|nd|rd|th)?(?:\s+at)?\s+([0-9: ]+(?:am|pm)?)/);
  if (m) {
    const day = parseInt(m[1], 10);
    const t = parseClock(m[2]);
    if (t && day >= 1 && day <= 31) return { recurrence: { kind: "monthly", day, ...t }, text: stripAndTrim(input, m[0]) };
  }

  return null;
}

export function nextOccurrence(rec: Recurrence, ref: Date = new Date()): Date {
  const d = new Date(ref);
  d.setSeconds(0, 0);
  switch (rec.kind) {
    case "hourly": {
      const next = new Date(d);
      next.setMinutes(rec.minute, 0, 0);
      if (next <= ref) next.setHours(next.getHours() + 1);
      return next;
    }
    case "daily": {
      const next = new Date(d);
      next.setHours(rec.hour, rec.minute, 0, 0);
      if (next <= ref) next.setDate(next.getDate() + 1);
      return next;
    }
    case "weekdays": {
      const next = new Date(d);
      next.setHours(rec.hour, rec.minute, 0, 0);
      if (next <= ref) next.setDate(next.getDate() + 1);
      while (next.getDay() === 0 || next.getDay() === 6) next.setDate(next.getDate() + 1);
      return next;
    }
    case "weekly": {
      const next = new Date(d);
      next.setHours(rec.hour, rec.minute, 0, 0);
      let delta = (rec.weekday - next.getDay() + 7) % 7;
      if (delta === 0 && next <= ref) delta = 7;
      next.setDate(next.getDate() + delta);
      return next;
    }
    case "monthly": {
      const next = new Date(d);
      next.setDate(rec.day);
      next.setHours(rec.hour, rec.minute, 0, 0);
      if (next <= ref) next.setMonth(next.getMonth() + 1, rec.day);
      return next;
    }
  }
}

export function parse(input: string, ref: Date = new Date()): ParseResult | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const rec = detectRecurrence(trimmed);
  if (rec) {
    return { fireAt: nextOccurrence(rec.recurrence, ref), recurrence: rec.recurrence, text: rec.text || trimmed };
  }

  const results = chrono.parse(trimmed, ref, { forwardDate: true });
  if (results.length === 0) return null;
  const first = results[0];
  const fireAt = first.start.date();
  const text = stripAndTrim(trimmed, first.text) || trimmed;
  return { fireAt, recurrence: null, text };
}
