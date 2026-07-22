import plist from "plist";
import type { Recurrence } from "./types";

export type CalEntry = Partial<Record<"Month" | "Day" | "Weekday" | "Hour" | "Minute", number>>;

export function calendarForOneTime(d: Date): CalEntry {
  return { Month: d.getMonth() + 1, Day: d.getDate(), Hour: d.getHours(), Minute: d.getMinutes() };
}

export function calendarForRecurrence(r: Recurrence): CalEntry | CalEntry[] {
  switch (r.kind) {
    case "daily": return { Hour: r.hour, Minute: r.minute };
    case "weekly": return { Weekday: r.weekday, Hour: r.hour, Minute: r.minute };
    case "weekdays": return [1, 2, 3, 4, 5].map((Weekday) => ({ Weekday, Hour: r.hour, Minute: r.minute }));
    case "monthly": return { Day: r.day, Hour: r.hour, Minute: r.minute };
    case "hourly": return { Minute: r.minute };
  }
}

/**
 * S1: the plist is *serialized*, never string-templated. User text only ever
 * enters via `programArgs`, where the `plist` library escapes it as inert
 * string data — it can never introduce new launchd keys.
 */
export function buildPlist(input: { label: string; programArgs: string[]; calendar: CalEntry | CalEntry[] }): string {
  const doc = {
    Label: input.label,
    ProgramArguments: input.programArgs,
    StartCalendarInterval: input.calendar,
    RunAtLoad: false,
    ProcessType: "Interactive",
  };
  return plist.build(doc as plist.PlistValue);
}
