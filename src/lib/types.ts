export type Recurrence =
  | { kind: "daily"; hour: number; minute: number }
  | { kind: "weekly"; weekday: number; hour: number; minute: number } // 0=Sun..6=Sat
  | { kind: "weekdays"; hour: number; minute: number } // Mon–Fri
  | { kind: "monthly"; day: number; hour: number; minute: number } // day 1..31
  | { kind: "hourly"; minute: number };

export interface Reminder {
  id: string; // UUID
  text: string; // notification body, untrusted user input
  fireAt: string; // ISO-8601 LOCAL time (no timezone suffix), next occurrence
  recurrence: Recurrence | null;
  plistPath: string;
  createdAt: string; // ISO-8601 local
}

export interface Store {
  version: 1;
  reminders: Reminder[];
}

export const EMPTY_STORE: Store = { version: 1, reminders: [] };
