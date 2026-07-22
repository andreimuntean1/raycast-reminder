# raycast-reminder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A personal-use Raycast extension that creates one-time and recurring reminders from natural language and fires reliable, persistent local macOS notifications via `launchd`.

**Architecture:** The Raycast extension (TypeScript) parses natural language into a fire time + optional recurrence rule, persists it to a lock-guarded JSON file, and generates one `launchd` LaunchAgent per reminder. At the scheduled wall-clock time `launchd` invokes a small Node fire script (`notify.js`) that displays the notification via the `terminal-notifier` CLI and, for one-time reminders, self-cleans by reusing the extension's own store/lock/launchctl modules. All user text is treated as untrusted and never reaches a shell or a string-templated plist.

> **Revision note:** the original design used a compiled Swift `.app` around `UNUserNotificationCenter`. That was built and empirically tested against a real `launchd` GUI-domain agent during implementation and found fundamentally broken — `requestAuthorization` silently auto-denies with no system prompt for any process `launchd` spawns fresh, regardless of signing or bundle registration (matches a root cause an Apple DTS engineer gave for the identical scenario on the [Apple Developer Forums](https://developer.apple.com/forums/thread/804854)). `osascript display notification` was tested next and also failed silently (exited clean, nothing appeared on screen). `terminal-notifier` was tested last and delivered visibly under the same real-launchd conditions, confirmed by the user. See `SPEC.md` §9.0 for the full account. Tasks 1–5 below are unaffected; Tasks 6–10 reflect the revised design.

**Tech Stack:** TypeScript, `@raycast/api`, `chrono-node` (NL time parsing), `plist` (safe plist serialization), Vitest (tests), `terminal-notifier` (Homebrew, notification delivery), `launchd`/`launchctl`.

## Global Constraints

Copied verbatim from `SPEC.md`. Every task's requirements implicitly include this section.

- Delivery target is **Mac-only, local**. No network, accounts, or cloud. (§3)
- **No gradients anywhere.** Clean, minimalist, modern UI. Phosphor icons throughout. (§2, §12)
- `terminal-notifier` (Homebrew) is a hard runtime dependency for notification delivery; hard-error with install instructions if missing. (§9, §17)
- LaunchAgent label format is `dev.andreimuntean.raycastreminder.<id>` where `<id>` is a UUID. (§7)
- Store path: `~/Library/Application Support/raycast-reminder/reminders.json`. (§6)
- **S1** — Plists are produced by a plist serializer, never string templating; validated with `plutil -lint`. (§15)
- **S2** — All process execution uses arg-array exec (`execFile`/`spawn`), never a shell string. User text passes only as data, after a `--` separator, never in flag position. (§15)
- **S4** — The fire script derives every path it deletes from a UUID-validated `--id`, never from a free-form JSON field. (§15)
- **S5** — Every read-modify-write of `reminders.json` is guarded by an exclusive cross-process lock; act only after re-checking state inside the lock. (§6, §11, §15)
- `RunAtLoad` is always `false` — a reminder must never fire merely because the agent reloaded at boot. (§7)
- Recurrence is limited to: daily, weekly (single weekday), weekdays (Mon–Fri), monthly (day-of-month), hourly. Anything else falls back to a one-time reminder. (§8)
- Scale target: tens to low hundreds of reminders; no hard bound enforced. (§16)

**Commit convention:** [Silvermine commit standards](https://github.com/silvermine/silvermine-info/blob/master/commit-history.md). Header `type: subject` ≤ 72 chars (no issue numbers in this repo); why-focused body with ` * ` list markers, body lines ≤ 90 chars. Types used here: `chore`, `feat`, `docs`, `test`.

---

## File Structure

| File | Responsibility |
|---|---|
| `package.json` | Raycast manifest (two commands), deps, scripts. |
| `tsconfig.json`, `vitest.config.ts` | TypeScript + test config. |
| `src/lib/types.ts` | Shared types: `Reminder`, `Recurrence`, `Store`. |
| `src/lib/paths.ts` | All filesystem paths + label/plist-path derivation from id. |
| `src/lib/lock.ts` | Cross-process `mkdir`-based exclusive lock (`withLock`). |
| `src/lib/store.ts` | Lock-guarded atomic read / mutate of `reminders.json`. |
| `src/lib/parser.ts` | NL → `{ fireAt, recurrence, text }`. |
| `src/lib/plist.ts` | Recurrence/one-time → calendar dict; safe plist string. |
| `src/lib/launchctl.ts` | `bootstrap` / `bootout` wrappers (arg-array exec). |
| `src/lib/notifier.ts` | Resolve `terminal-notifier` binary path (hard-error if missing); write `notify.js`. |
| `notify/notify.js` | Fire script `launchd` invokes: deliver via `terminal-notifier`, `--oneshot` self-clean. |
| `src/lib/reconcile.ts` | Fire overdue one-time reminders on open; double-fire guard. |
| `src/lib/schedule.ts` | Orchestration: create / delete a reminder end-to-end. |
| `src/create-reminder.tsx` | "Create Reminder" command (NL field + confirmation). |
| `src/reminders.tsx` | "Reminders" list command (view / delete / edit). |
| `tests/*.test.ts` | Vitest unit tests per lib module. |

Dependency order: `types`/`paths` → `lock` → `store` → (`parser`, `plist`) → `launchctl` → `notifier`/`notify.js` → `schedule` → `reconcile` → UI commands.

---

## Task 1: Project scaffold + shared declarations

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`
- Create: `src/lib/types.ts`, `src/lib/paths.ts`
- Create: `swift/` (empty dir placeholder via `.gitkeep`)

**Interfaces:**
- Produces: types `Recurrence`, `Reminder`, `Store`; path helpers `SUPPORT_DIR`, `STORE_PATH`, `LOCK_PATH`, `LAUNCH_AGENTS_DIR`, `NOTIFIER_BUNDLE_ID`, `labelFor(id)`, `plistPathFor(id)`, `isUuid(s)`.

- [ ] **Step 1: Create `package.json`**

```json
{
  "$schema": "https://www.raycast.com/schemas/extension.json",
  "name": "raycast-reminder",
  "title": "Reminder",
  "description": "Create reminders from natural language with reliable local notifications.",
  "icon": "command-icon.png",
  "author": "andreimuntean",
  "license": "MIT",
  "commands": [
    {
      "name": "create-reminder",
      "title": "Create Reminder",
      "description": "Set a reminder in natural language.",
      "mode": "view"
    },
    {
      "name": "reminders",
      "title": "Reminders",
      "description": "View, edit, and delete your reminders.",
      "mode": "view"
    }
  ],
  "dependencies": {
    "@raycast/api": "^1.80.0",
    "chrono-node": "^2.7.7",
    "plist": "^3.1.0"
  },
  "devDependencies": {
    "@types/node": "^20.0.0",
    "@types/plist": "^3.0.5",
    "@types/react": "^18.3.0",
    "typescript": "^5.5.0",
    "vitest": "^2.0.0"
  },
  "scripts": {
    "build": "ray build",
    "dev": "ray develop",
    "lint": "ray lint",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022"],
    "jsx": "react-jsx",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "resolveJsonModule": true,
    "noEmit": true
  },
  "include": ["src/**/*", "tests/**/*"]
}
```

- [ ] **Step 3: Create `vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
```

- [ ] **Step 4: Create `.gitignore`**

```
node_modules/
dist/
*.log
.DS_Store
```

- [ ] **Step 5: Create `src/lib/types.ts`**

```ts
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
```

- [ ] **Step 6: Create `src/lib/paths.ts`**

```ts
import { homedir } from "node:os";
import { join } from "node:path";

export const SUPPORT_DIR = join(homedir(), "Library", "Application Support", "raycast-reminder");
export const STORE_PATH = join(SUPPORT_DIR, "reminders.json");
export const LOCK_PATH = join(SUPPORT_DIR, "reminders.json.lock"); // used as a lock *directory*
export const LAUNCH_AGENTS_DIR = join(homedir(), "Library", "LaunchAgents");

export const LABEL_PREFIX = "dev.andreimuntean.raycastreminder";
export const NOTIFIER_BUNDLE_ID = "dev.andreimuntean.raycastreminder.notifier";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string): boolean => UUID_RE.test(s);

export function labelFor(id: string): string {
  if (!isUuid(id)) throw new Error(`refusing to build label for non-UUID id: ${id}`);
  return `${LABEL_PREFIX}.${id}`;
}

export function plistPathFor(id: string): string {
  return join(LAUNCH_AGENTS_DIR, `${labelFor(id)}.plist`);
}
```

- [ ] **Step 7: Install dependencies and verify typecheck**

Run:
```bash
npm install
npx tsc --noEmit
```
Expected: install succeeds; `tsc` exits 0 with no output.

- [ ] **Step 8: Commit**

```bash
git add package.json tsconfig.json vitest.config.ts .gitignore src/lib/types.ts src/lib/paths.ts swift/.gitkeep
git commit -m "chore: scaffold extension and shared declarations" -m " * Establishes the manifest, TypeScript config, and Vitest so every later
   task starts with a runnable test cycle and typecheck.
 * Defines the reminder types and path/label derivation in one place, since
   every module depends on ids mapping to launchd labels identically."
```

---

## Task 2: Cross-process lock + store

**Files:**
- Create: `src/lib/lock.ts`, `src/lib/store.ts`
- Test: `tests/lock.test.ts`, `tests/store.test.ts`

**Interfaces:**
- Consumes: `SUPPORT_DIR`, `LOCK_PATH`, `STORE_PATH`, types `Store`, `Reminder`, `EMPTY_STORE`.
- Produces:
  - `withLock<T>(fn: () => T | Promise<T>, opts?: { timeoutMs?: number; staleMs?: number }): Promise<T>`
  - `readStore(): Store` (no lock; raw read, returns `EMPTY_STORE` if missing/corrupt)
  - `mutateStore(fn: (s: Store) => void): Promise<void>` (lock-guarded read-modify-write, atomic write)
  - `removeReminder(id: string): Promise<boolean>` (returns true if an entry was removed)

- [ ] **Step 1: Write the failing test for the lock**

`tests/lock.test.ts`:
```ts
import { describe, it, expect, afterEach } from "vitest";
import { rmSync, existsSync } from "node:fs";
import { LOCK_PATH } from "../src/lib/paths";
import { withLock } from "../src/lib/lock";

afterEach(() => { try { rmSync(LOCK_PATH, { recursive: true, force: true }); } catch {} });

describe("withLock", () => {
  it("serializes concurrent critical sections", async () => {
    const order: string[] = [];
    const slow = withLock(async () => { order.push("a-start"); await new Promise(r => setTimeout(r, 40)); order.push("a-end"); });
    const fast = withLock(async () => { order.push("b-start"); order.push("b-end"); });
    await Promise.all([slow, fast]);
    // b must not start until a has ended
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("releases the lock even when fn throws", async () => {
    await expect(withLock(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(existsSync(LOCK_PATH)).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/lock.test.ts`
Expected: FAIL — cannot find module `../src/lib/lock`.

- [ ] **Step 3: Implement `src/lib/lock.ts`**

```ts
import { mkdirSync, rmdirSync, statSync } from "node:fs";
import { SUPPORT_DIR, LOCK_PATH } from "./paths";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Cross-process, cross-language exclusive lock using atomic mkdir.
 * The Swift notifier implements the identical protocol on the same directory.
 * Stale locks (older than staleMs) are stolen to survive a crashed holder.
 */
export async function withLock<T>(
  fn: () => T | Promise<T>,
  opts: { timeoutMs?: number; staleMs?: number } = {},
): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const staleMs = opts.staleMs ?? 30000;
  const start = Date.now();
  mkdirSync(SUPPORT_DIR, { recursive: true });

  for (;;) {
    try {
      mkdirSync(LOCK_PATH); // atomic: fails if it already exists
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      // Steal if stale.
      try {
        const age = Date.now() - statSync(LOCK_PATH).mtimeMs;
        if (age > staleMs) { rmdirSync(LOCK_PATH); continue; }
      } catch { /* lock vanished; retry */ }
      if (Date.now() - start > timeoutMs) throw new Error("withLock: timed out acquiring lock");
      await sleep(30);
    }
  }

  try {
    return await fn();
  } finally {
    try { rmdirSync(LOCK_PATH); } catch { /* already released */ }
  }
}
```

- [ ] **Step 4: Run the lock test to verify it passes**

Run: `npx vitest run tests/lock.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Write the failing test for the store**

`tests/store.test.ts`:
```ts
import { describe, it, expect, afterEach } from "vitest";
import { rmSync } from "node:fs";
import { SUPPORT_DIR } from "../src/lib/paths";
import { readStore, mutateStore, removeReminder } from "../src/lib/store";
import type { Reminder } from "../src/lib/types";

afterEach(() => { try { rmSync(SUPPORT_DIR, { recursive: true, force: true }); } catch {} });

const sample = (id: string): Reminder => ({
  id, text: "Call mom", fireAt: "2026-07-22T17:00:00", recurrence: null,
  plistPath: `/tmp/${id}.plist`, createdAt: "2026-07-22T16:40:00",
});

describe("store", () => {
  it("returns an empty store when the file is missing", () => {
    expect(readStore()).toEqual({ version: 1, reminders: [] });
  });

  it("persists a reminder across a mutate + read", async () => {
    const r = sample("11111111-1111-4111-8111-111111111111");
    await mutateStore((s) => { s.reminders.push(r); });
    expect(readStore().reminders).toEqual([r]);
  });

  it("does not lose updates under concurrent mutation", async () => {
    const a = sample("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const b = sample("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    await Promise.all([
      mutateStore((s) => { s.reminders.push(a); }),
      mutateStore((s) => { s.reminders.push(b); }),
    ]);
    const ids = readStore().reminders.map((r) => r.id).sort();
    expect(ids).toEqual([a.id, b.id].sort());
  });

  it("removeReminder deletes by id and reports whether it existed", async () => {
    const r = sample("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    await mutateStore((s) => { s.reminders.push(r); });
    expect(await removeReminder(r.id)).toBe(true);
    expect(await removeReminder(r.id)).toBe(false);
    expect(readStore().reminders).toEqual([]);
  });
});
```

- [ ] **Step 6: Run store test to verify it fails**

Run: `npx vitest run tests/store.test.ts`
Expected: FAIL — cannot find module `../src/lib/store`.

- [ ] **Step 7: Implement `src/lib/store.ts`**

```ts
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { SUPPORT_DIR, STORE_PATH } from "./paths";
import { EMPTY_STORE, type Store } from "./types";
import { withLock } from "./lock";

export function readStore(): Store {
  try {
    const raw = readFileSync(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Store;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.reminders)) return { ...EMPTY_STORE };
    return parsed;
  } catch {
    return { ...EMPTY_STORE }; // missing or corrupt
  }
}

function writeAtomic(store: Store): void {
  mkdirSync(SUPPORT_DIR, { recursive: true });
  const tmp = `${STORE_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
  renameSync(tmp, STORE_PATH); // atomic replace on same filesystem
}

export async function mutateStore(fn: (s: Store) => void): Promise<void> {
  await withLock(() => {
    const store = readStore();
    fn(store);
    writeAtomic(store);
  });
}

export async function removeReminder(id: string): Promise<boolean> {
  let removed = false;
  await mutateStore((s) => {
    const before = s.reminders.length;
    s.reminders = s.reminders.filter((r) => r.id !== id);
    removed = s.reminders.length < before;
  });
  return removed;
}
```

- [ ] **Step 8: Run all tests to verify they pass**

Run: `npx vitest run tests/lock.test.ts tests/store.test.ts`
Expected: PASS (6 tests total).

- [ ] **Step 9: Commit**

```bash
git add src/lib/lock.ts src/lib/store.ts tests/lock.test.ts tests/store.test.ts
git commit -m "feat: add lock-guarded reminders store" -m " * The extension and the external notifier both mutate reminders.json, so a
   cross-process lock is required to avoid lost updates (SPEC S5).
 * mkdir is the atomic primitive both Node and Swift can share without a native
   dependency; atomic writes alone cannot prevent read-modify-write races."
```

---

## Task 3: Natural-language parser

**Files:**
- Create: `src/lib/parser.ts`
- Test: `tests/parser.test.ts`

**Interfaces:**
- Consumes: `Recurrence` type.
- Produces:
  - `interface ParseResult { fireAt: Date; recurrence: Recurrence | null; text: string }`
  - `parse(input: string, ref?: Date): ParseResult | null` — returns `null` when no time can be determined.
  - `nextOccurrence(rec: Recurrence, ref?: Date): Date` — next fire time for a recurrence.

- [ ] **Step 1: Write the failing test**

`tests/parser.test.ts`:
```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/parser.test.ts`
Expected: FAIL — cannot find module `../src/lib/parser`.

- [ ] **Step 3: Implement `src/lib/parser.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/parser.test.ts`
Expected: PASS (all parser tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/parser.ts tests/parser.test.ts
git commit -m "feat: add natural-language reminder parser" -m " * chrono-node handles absolute/relative times but not recurrence, so a small
   dedicated matcher runs first and only unrecognized input falls back to chrono.
 * Recurrence is constrained to what launchd StartCalendarInterval can express,
   keeping the scheduler the single source of timing truth."
```

---

## Task 4: Safe plist generation (security-critical, S1)

**Files:**
- Create: `src/lib/plist.ts`
- Test: `tests/plist.test.ts`

**Interfaces:**
- Consumes: `Recurrence` type; `plist` npm package.
- Produces:
  - `type CalEntry = Partial<Record<"Month" | "Day" | "Weekday" | "Hour" | "Minute", number>>`
  - `calendarForOneTime(d: Date): CalEntry`
  - `calendarForRecurrence(r: Recurrence): CalEntry | CalEntry[]`
  - `buildPlist(input: { label: string; programArgs: string[]; calendar: CalEntry | CalEntry[] }): string`

- [ ] **Step 1: Write the failing test**

`tests/plist.test.ts`:
```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/plist.test.ts`
Expected: FAIL — cannot find module `../src/lib/plist`.

- [ ] **Step 3: Implement `src/lib/plist.ts`**

```ts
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/plist.test.ts`
Expected: PASS (all plist tests, including injection).

- [ ] **Step 5: Add a `plutil -lint` integration check (S1)**

`tests/plist.lint.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlist } from "../src/lib/plist";

describe("plutil lint", () => {
  it("emits a plist macOS accepts, even with hostile text", () => {
    const xml = buildPlist({
      label: "dev.andreimuntean.raycastreminder.11111111-1111-4111-8111-111111111111",
      programArgs: ["/x/Reminder", "--", "</string><key>Evil</key><string>1"],
      calendar: { Hour: 8, Minute: 0 },
    });
    const p = join(tmpdir(), `rr-lint-${process.pid}.plist`);
    writeFileSync(p, xml, "utf8");
    try {
      const out = execFileSync("plutil", ["-lint", p], { encoding: "utf8" });
      expect(out).toContain("OK");
    } finally {
      rmSync(p, { force: true });
    }
  });
});
```

- [ ] **Step 6: Run the lint test to verify it passes**

Run: `npx vitest run tests/plist.lint.test.ts`
Expected: PASS — `plutil` prints `... OK`.

- [ ] **Step 7: Commit**

```bash
git add src/lib/plist.ts tests/plist.test.ts tests/plist.lint.test.ts
git commit -m "feat: add injection-safe plist generation" -m " * User reminder text lands in a persisted launchd job, so string-templating the
   plist would let text inject arbitrary keys and run code (SPEC S1).
 * Serializing via the plist library and lint-checking the output keeps user text
   inert data, verified with hostile inputs and plutil -lint."
```

---

## Task 5: launchctl wrappers (S2)

**Files:**
- Create: `src/lib/launchctl.ts`
- Test: `tests/launchctl.test.ts`

**Interfaces:**
- Consumes: `labelFor`, `plistPathFor` from `paths`.
- Produces:
  - `type Exec = (file: string, args: string[]) => void` (injectable for tests)
  - `guiDomain(uid?: number): string` → e.g. `gui/501`
  - `bootstrap(plistPath: string, exec?: Exec): void`
  - `bootout(id: string, exec?: Exec): void`
  - The real default `Exec` uses `execFileSync` — no shell (S2).

- [ ] **Step 1: Write the failing test**

`tests/launchctl.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { bootstrap, bootout, guiDomain } from "../src/lib/launchctl";

describe("launchctl wrappers", () => {
  it("bootstrap calls launchctl with gui domain + plist path, no shell", () => {
    const calls: Array<[string, string[]]> = [];
    bootstrap("/Users/me/Library/LaunchAgents/foo.plist", (f, a) => { calls.push([f, a]); }, 501);
    expect(calls).toEqual([["launchctl", ["bootstrap", "gui/501", "/Users/me/Library/LaunchAgents/foo.plist"]]]);
  });

  it("bootout derives the label from a UUID id", () => {
    const calls: Array<[string, string[]]> = [];
    const id = "11111111-1111-4111-8111-111111111111";
    bootout(id, (f, a) => { calls.push([f, a]); }, 501);
    expect(calls).toEqual([["launchctl", ["bootout", `gui/501/dev.andreimuntean.raycastreminder.${id}`]]]);
  });

  it("bootout rejects a non-UUID id", () => {
    expect(() => bootout("../evil", () => {}, 501)).toThrow();
  });

  it("guiDomain uses the current uid by default", () => {
    expect(guiDomain(501)).toBe("gui/501");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/launchctl.test.ts`
Expected: FAIL — cannot find module `../src/lib/launchctl`.

- [ ] **Step 3: Implement `src/lib/launchctl.ts`**

```ts
import { execFileSync } from "node:child_process";
import { labelFor } from "./paths";

export type Exec = (file: string, args: string[]) => void;

const defaultExec: Exec = (file, args) => {
  execFileSync(file, args, { stdio: "ignore" }); // S2: arg array, no shell
};

function currentUid(uid?: number): number {
  if (typeof uid === "number") return uid;
  const fn = process.getuid; // undefined on non-POSIX; always present on macOS
  return fn ? fn.call(process) : 0;
}

export function guiDomain(uid?: number): string {
  return `gui/${currentUid(uid)}`;
}

export function bootstrap(plistPath: string, exec: Exec = defaultExec, uid?: number): void {
  exec("launchctl", ["bootstrap", guiDomain(uid), plistPath]);
}

export function bootout(id: string, exec: Exec = defaultExec, uid?: number): void {
  // labelFor throws on a non-UUID id (S4-adjacent hardening).
  exec("launchctl", ["bootout", `${guiDomain(uid)}/${labelFor(id)}`]);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/launchctl.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/launchctl.ts tests/launchctl.test.ts
git commit -m "feat: add launchctl bootstrap and bootout wrappers" -m " * Loading and unloading agents must never route user data through a shell, so
   these wrappers use arg-array exec exclusively (SPEC S2).
 * bootout derives its label from a UUID-validated id, refusing anything else, so
   a malformed id can never target an unintended agent domain."
```

---

## Task 6: `notify.js` fire script

**Files:**
- Create: `notify/notify.js`
- Test: `tests/notify-args.test.ts`, `tests/notify-paths.test.ts`

**Interfaces:**
- Produces a self-contained CommonJS Node script (no imports from `src/lib` — plain `node notify.js` cannot `require()` TypeScript sources without extra tooling, and adding a build step just for this would undercut the "small, direct fire script" goal), invoked as:
  - `node notify.js [--oneshot --id <uuid>] [--missed] -- <body>` — deliver via `terminal-notifier`, titled "Reminder" (or "Reminder (missed)"), then, if `--oneshot`, self-clean.
- It duplicates the small set of constants/protocol from `src/lib/paths.ts` and `src/lib/lock.ts` (support dir, store path, lock mkdir protocol, label format) rather than sharing code across the TS/CommonJS boundary. `tests/notify-paths.test.ts` guards this duplication by asserting `notify.js`'s path derivation agrees with `src/lib/paths.ts` for the same id, so the two can never silently drift.
- Exports (via `module.exports`, for the test in Step 4) : `parseArgs`, `isUuid`, `plistPathFor`, `labelFor`.

> Validated by unit tests for arg parsing/path derivation, plus a manual smoke test against a real `launchd` GUI-domain agent — a cold `launchd`-spawned process behaves differently from one invoked directly in a shell, per `SPEC.md` §9.0, so a direct-shell run alone would not prove delivery.

- [ ] **Step 1: Write `notify/notify.js`**

```js
#!/usr/bin/env node
"use strict";

const { execFileSync } = require("node:child_process");
const { readFileSync, writeFileSync, renameSync, rmSync, mkdirSync, statSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

// Mirrors src/lib/paths.ts — duplicated (not shared) because this script
// runs standalone via `node notify.js`, outside the TS/esbuild toolchain.
const SUPPORT_DIR = join(homedir(), "Library", "Application Support", "raycast-reminder");
const STORE_PATH = join(SUPPORT_DIR, "reminders.json");
const LOCK_PATH = join(SUPPORT_DIR, "reminders.json.lock");
const LAUNCH_AGENTS_DIR = join(homedir(), "Library", "LaunchAgents");
const LABEL_PREFIX = "dev.andreimuntean.raycastreminder";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (s) => UUID_RE.test(s);
function labelFor(id) {
  if (!isUuid(id)) throw new Error(`refusing to build label for non-UUID id: ${id}`);
  return `${LABEL_PREFIX}.${id}`;
}
function plistPathFor(id) { return join(LAUNCH_AGENTS_DIR, `${labelFor(id)}.plist`); }

function parseArgs(argv) {
  const out = { oneshot: false, missed: false, id: null, body: "" };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--oneshot") out.oneshot = true;
    else if (tok === "--missed") out.missed = true;
    else if (tok === "--id") out.id = argv[++i];
    else if (tok === "--") { out.body = argv.slice(i + 1).join(" "); break; }
  }
  return out;
}

function resolveTerminalNotifier() {
  for (const p of ["/opt/homebrew/bin/terminal-notifier", "/usr/local/bin/terminal-notifier"]) {
    try { execFileSync(p, ["-help"], { stdio: "ignore" }); return p; } catch { /* try next */ }
  }
  try { return execFileSync("which", ["terminal-notifier"], { encoding: "utf8" }).trim(); }
  catch { throw new Error("terminal-notifier not found. Install with: brew install terminal-notifier"); }
}

// mkdir-based exclusive lock, matching src/lib/lock.ts's protocol exactly so
// the two processes never race (S5). See tests/notify-paths.test.ts.
function withLock(fn) {
  mkdirSync(SUPPORT_DIR, { recursive: true });
  const deadline = Date.now() + 5000;
  for (;;) {
    try { mkdirSync(LOCK_PATH); break; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      try { if (Date.now() - statSync(LOCK_PATH).mtimeMs > 30000) { rmSync(LOCK_PATH, { recursive: true }); continue; } }
      catch { /* lock vanished; retry */ }
      if (Date.now() > deadline) break; // proceed rather than hang the fire script
    }
  }
  try { return fn(); } finally { try { rmSync(LOCK_PATH, { recursive: true }); } catch { /* already released */ } }
}

function selfClean(id) {
  if (!isUuid(id)) return; // S4: never act on a non-UUID id
  withLock(() => {
    let store;
    try { store = JSON.parse(readFileSync(STORE_PATH, "utf8")); } catch { return; }
    if (!store || !Array.isArray(store.reminders)) return;
    store.reminders = store.reminders.filter((r) => r.id !== id);
    const tmp = `${STORE_PATH}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
    renameSync(tmp, STORE_PATH);
  });
  try { execFileSync("launchctl", ["bootout", `gui/${process.getuid()}/${labelFor(id)}`]); } catch { /* already gone */ }
  try { rmSync(plistPathFor(id), { force: true }); } catch { /* ignore */ }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const binary = resolveTerminalNotifier();
  execFileSync(binary, [
    "-title", args.missed ? "Reminder (missed)" : "Reminder",
    "-message", args.body,
    "-sound", "default",
  ]); // S2: arg array, no shell; body is data only
  if (args.oneshot && args.id) selfClean(args.id);
}

if (require.main === module) main();

module.exports = { parseArgs, isUuid, labelFor, plistPathFor };
```

- [ ] **Step 2: Write the arg-parsing and path-derivation tests**

`tests/notify-args.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { parseArgs } from "../notify/notify.js";

describe("notify.js parseArgs", () => {
  it("parses a one-shot reminder", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseArgs(["--oneshot", "--id", id, "--", "Call mom"]))
      .toEqual({ oneshot: true, missed: false, id, body: "Call mom" });
  });

  it("parses a recurring reminder (no --oneshot)", () => {
    expect(parseArgs(["--", "Take pills"]))
      .toEqual({ oneshot: false, missed: false, id: null, body: "Take pills" });
  });

  it("treats a body that looks like a flag as literal data (S2)", () => {
    expect(parseArgs(["--", "--oneshot pretend flag; rm -rf ~"]).body)
      .toBe("--oneshot pretend flag; rm -rf ~");
  });

  it("marks a missed/backstop delivery", () => {
    expect(parseArgs(["--missed", "--", "Overdue"]).missed).toBe(true);
  });
});
```

`tests/notify-paths.test.ts` (guards the src/lib/paths.ts ↔ notify.js duplication):
```ts
import { describe, it, expect } from "vitest";
import { labelFor as tsLabelFor, plistPathFor as tsPlistPathFor } from "../src/lib/paths";
import { labelFor as jsLabelFor, plistPathFor as jsPlistPathFor, isUuid } from "../notify/notify.js";

const ID = "11111111-1111-4111-8111-111111111111";

describe("notify.js path derivation matches src/lib/paths.ts", () => {
  it("labelFor agrees", () => { expect(jsLabelFor(ID)).toBe(tsLabelFor(ID)); });
  it("plistPathFor agrees", () => { expect(jsPlistPathFor(ID)).toBe(tsPlistPathFor(ID)); });
  it("both reject a non-UUID id", () => {
    expect(isUuid("../evil")).toBe(false);
    expect(() => jsLabelFor("../evil")).toThrow();
  });
});
```

- [ ] **Step 3: Run tests to verify they pass**

Run: `npx vitest run tests/notify-args.test.ts tests/notify-paths.test.ts`
Expected: PASS (7 tests total).

- [ ] **Step 4: Manual smoke — real launchd delivery**

`terminal-notifier` behaves differently when invoked directly from a shell vs. spawned cold by `launchd` (§9.0) — this smoke test must go through a real agent, not a direct shell call.

```bash
brew list terminal-notifier >/dev/null 2>&1 || brew install terminal-notifier
mkdir -p /tmp/rr-smoke
cat > /tmp/rr-smoke/smoke.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>dev.andreimuntean.raycastreminder.smoketest</string>
  <key>ProgramArguments</key><array>
    <string>$(command -v node)</string>
    <string>$(pwd)/notify/notify.js</string>
    <string>--</string><string>Smoke test body</string>
  </array>
  <key>RunAtLoad</key><false/>
</dict></plist>
EOF
launchctl bootstrap gui/$(id -u) /tmp/rr-smoke/smoke.plist
launchctl kickstart -p gui/$(id -u)/dev.andreimuntean.raycastreminder.smoketest
sleep 2
launchctl bootout gui/$(id -u)/dev.andreimuntean.raycastreminder.smoketest
rm -rf /tmp/rr-smoke
```
Expected: a "Reminder" notification with body "Smoke test body" visibly appears on screen. Confirm visually — a clean exit code is not sufficient evidence (§9.0: `osascript` exited clean but delivered nothing).

- [ ] **Step 5: Commit**

```bash
git add notify/notify.js tests/notify-args.test.ts tests/notify-paths.test.ts
git commit -m "feat: add terminal-notifier fire script" -m " * UNUserNotificationCenter was empirically found to auto-deny with no prompt for
   any process launchd spawns fresh; terminal-notifier was tested under the same
   real-launchd conditions and delivered visibly (SPEC S9.0).
 * The script is standalone (no TS imports) since launchd invokes it directly via
   node; a path-derivation test guards it from drifting out of sync with paths.ts."
```

---

## Task 7: `terminal-notifier` resolution + schedule orchestration + reconcile

**Files:**
- Create: `src/lib/notifier.ts`, `src/lib/schedule.ts`, `src/lib/reconcile.ts`
- Test: `tests/notifier.test.ts`, `tests/schedule.test.ts`

**Interfaces:**
- Consumes: `parse`, `nextOccurrence`, `calendarForOneTime`, `calendarForRecurrence`, `buildPlist`, `bootstrap`, `bootout`, `mutateStore`, `removeReminder`, `readStore`, `plistPathFor`, `labelFor`.
- Produces:
  - `src/lib/notifier.ts`: `resolveTerminalNotifier(candidates?: string[]): string` (throws a friendly error if not found), `notifyScriptPath(): string` (absolute path to `notify/notify.js`).
  - `src/lib/schedule.ts`: `programArgsFor(nodePath: string, scriptPath: string, id: string, text: string, recurring: boolean): string[]`, `createReminder(parsed: ParseResult, deps?: Partial<Deps>): Promise<Reminder>`, `deleteReminder(id: string, deps?: Partial<Deps>): Promise<void>`, `reconcile(now?: Date, deps?: Partial<Deps>): Promise<string[]>`.
  - `interface Deps { writePlist; bootstrap; bootout; fireMissed; checkNotifier }` (all injectable for tests — no more `ensureApp`/`binaryPath`/priming, since `terminal-notifier` is an external stable binary, not something the extension builds).

- [ ] **Step 1: Write the failing test for `notifier.ts`**

`tests/notifier.test.ts`:
```ts
import { describe, it, expect } from "vitest";
import { resolveTerminalNotifier, notifyScriptPath } from "../src/lib/notifier";
import { existsSync } from "node:fs";

describe("resolveTerminalNotifier", () => {
  it("returns the first candidate path that exists", () => {
    // Use a fake candidate list so the test doesn't depend on whether
    // terminal-notifier is actually installed on the machine running it.
    const fakeExisting = notifyScriptPath(); // any real file on disk
    expect(resolveTerminalNotifier([fakeExisting, "/does/not/exist"])).toBe(fakeExisting);
  });

  it("throws a friendly, actionable error when nothing is found", () => {
    expect(() => resolveTerminalNotifier(["/definitely/not/here"]))
      .toThrow(/brew install terminal-notifier/);
  });
});

describe("notifyScriptPath", () => {
  it("resolves to the repo's notify/notify.js", () => {
    expect(notifyScriptPath()).toMatch(/notify[\\/]notify\.js$/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/notifier.test.ts`
Expected: FAIL — cannot find module `../src/lib/notifier`.

- [ ] **Step 3: Implement `src/lib/notifier.ts`**

```ts
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_CANDIDATES = ["/opt/homebrew/bin/terminal-notifier", "/usr/local/bin/terminal-notifier"];

function repoRoot(): string {
  // src/lib/notifier.ts -> ../../ = repo root
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function notifyScriptPath(): string {
  return join(repoRoot(), "notify", "notify.js");
}

export function resolveTerminalNotifier(candidates: string[] = DEFAULT_CANDIDATES): string {
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  try {
    const found = execFileSync("which", ["terminal-notifier"], { encoding: "utf8" }).trim();
    if (found) return found;
  } catch { /* fall through to the hard error below */ }
  throw new Error("terminal-notifier not found. Install with: brew install terminal-notifier");
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/notifier.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Write the failing test for `schedule.ts`**

`tests/schedule.test.ts`:
```ts
import { describe, it, expect, afterEach } from "vitest";
import { rmSync } from "node:fs";
import { SUPPORT_DIR } from "../src/lib/paths";
import { readStore, mutateStore } from "../src/lib/store";
import { programArgsFor, createReminder, deleteReminder, reconcile } from "../src/lib/schedule";
import type { ParseResult } from "../src/lib/parser";

afterEach(() => { try { rmSync(SUPPORT_DIR, { recursive: true, force: true }); } catch {} });

const noopDeps = () => {
  const written: string[] = [];
  const booted: string[] = [];
  const bootedOut: string[] = [];
  const missed: string[] = [];
  return {
    written, booted, bootedOut, missed,
    deps: {
      writePlist: (path: string, _xml: string) => { written.push(path); },
      bootstrap: (path: string) => { booted.push(path); },
      bootout: (id: string) => { bootedOut.push(id); },
      fireMissed: (text: string) => { missed.push(text); },
      checkNotifier: () => { /* no-op: skip the real terminal-notifier check in tests */ },
    },
  };
};

describe("programArgsFor (S2)", () => {
  it("one-time includes --oneshot --id and body after --", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(programArgsFor("/usr/bin/node", "/x/notify.js", id, "Call mom", false))
      .toEqual(["/usr/bin/node", "/x/notify.js", "--oneshot", "--id", id, "--", "Call mom"]);
  });

  it("recurring has no --oneshot and body after --", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(programArgsFor("/usr/bin/node", "/x/notify.js", id, "Take pills", true))
      .toEqual(["/usr/bin/node", "/x/notify.js", "--", "Take pills"]);
  });
});

describe("createReminder", () => {
  it("checks the notifier, persists, writes a plist, and bootstraps", async () => {
    const h = noopDeps();
    const parsed: ParseResult = { fireAt: new Date(2026, 6, 22, 17, 0, 0), recurrence: null, text: "Call mom" };
    const r = await createReminder(parsed, h.deps);
    expect(readStore().reminders.map((x) => x.id)).toEqual([r.id]);
    expect(h.written).toEqual([r.plistPath]);
    expect(h.booted).toEqual([r.plistPath]);
  });
});

describe("deleteReminder", () => {
  it("boots out and removes from the store", async () => {
    const h = noopDeps();
    const parsed: ParseResult = { fireAt: new Date(2026, 6, 22, 17, 0, 0), recurrence: null, text: "x" };
    const r = await createReminder(parsed, h.deps);
    await deleteReminder(r.id, h.deps);
    expect(h.bootedOut).toEqual([r.id]);
    expect(readStore().reminders).toEqual([]);
  });
});

describe("reconcile", () => {
  it("fires overdue one-time reminders once and removes them", async () => {
    const h = noopDeps();
    // seed an overdue one-time reminder directly
    await mutateStore((s) => s.reminders.push({
      id: "22222222-2222-4222-8222-222222222222", text: "overdue",
      fireAt: "2020-01-01T09:00:00", recurrence: null,
      plistPath: "/tmp/x.plist", createdAt: "2020-01-01T08:00:00",
    }));
    const fired = await reconcile(new Date(2026, 6, 22, 17, 0, 0), h.deps);
    expect(fired).toEqual(["22222222-2222-4222-8222-222222222222"]);
    expect(h.missed).toEqual(["overdue"]);
    expect(readStore().reminders).toEqual([]);
    // second run is a no-op (double-fire guard)
    expect(await reconcile(new Date(2026, 6, 22, 17, 0, 0), h.deps)).toEqual([]);
  });

  it("leaves recurring reminders alone", async () => {
    const h = noopDeps();
    await mutateStore((s) => s.reminders.push({
      id: "33333333-3333-4333-8333-333333333333", text: "daily",
      fireAt: "2020-01-01T08:00:00", recurrence: { kind: "daily", hour: 8, minute: 0 },
      plistPath: "/tmp/y.plist", createdAt: "2020-01-01T07:00:00",
    }));
    expect(await reconcile(new Date(2026, 6, 22, 17, 0, 0), h.deps)).toEqual([]);
    expect(readStore().reminders).toHaveLength(1);
  });
});
```

- [ ] **Step 6: Run test to verify it fails**

Run: `npx vitest run tests/schedule.test.ts`
Expected: FAIL — cannot find module `../src/lib/schedule`.

- [ ] **Step 7: Implement `src/lib/schedule.ts`**

```ts
import { randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync, rmSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { plistPathFor, labelFor, STORE_PATH } from "./paths";
import { mutateStore, readStore, removeReminder } from "./store";
import { withLock } from "./lock";
import { buildPlist, calendarForOneTime, calendarForRecurrence } from "./plist";
import { bootstrap as realBootstrap, bootout as realBootout } from "./launchctl";
import { resolveTerminalNotifier, notifyScriptPath } from "./notifier";
import type { Reminder } from "./types";
import type { ParseResult } from "./parser";

export interface Deps {
  writePlist: (path: string, xml: string) => void;
  bootstrap: (path: string) => void;
  bootout: (id: string) => void;
  fireMissed: (text: string) => void;
  checkNotifier: () => void;
}

const realDeps: Deps = {
  writePlist: (path, xml) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, xml, "utf8"); },
  bootstrap: (path) => realBootstrap(path),
  bootout: (id) => realBootout(id),
  fireMissed: (text) => {
    execFileSync(process.execPath, [notifyScriptPath(), "--missed", "--", text], { stdio: "ignore", timeout: 10000 });
  },
  checkNotifier: () => { resolveTerminalNotifier(); }, // throws a friendly error if missing
};

function merge(deps?: Partial<Deps>): Deps {
  return { ...realDeps, ...(deps ?? {}) };
}

export function programArgsFor(nodePath: string, scriptPath: string, id: string, text: string, recurring: boolean): string[] {
  // S2: user text is the final element, after the `--` sentinel — never a flag.
  return recurring
    ? [nodePath, scriptPath, "--", text]
    : [nodePath, scriptPath, "--oneshot", "--id", id, "--", text];
}

export async function createReminder(parsed: ParseResult, depsIn?: Partial<Deps>): Promise<Reminder> {
  const deps = merge(depsIn);
  deps.checkNotifier(); // fail fast in the extension, not silently at fire time
  const id = randomUUID();
  const recurring = parsed.recurrence !== null;
  const reminder: Reminder = {
    id,
    text: parsed.text,
    fireAt: toLocalIso(parsed.fireAt),
    recurrence: parsed.recurrence,
    plistPath: plistPathFor(id),
    createdAt: toLocalIso(new Date()),
  };

  const xml = buildPlist({
    label: labelFor(id),
    programArgs: programArgsFor(process.execPath, notifyScriptPath(), id, parsed.text, recurring),
    calendar: parsed.recurrence ? calendarForRecurrence(parsed.recurrence) : calendarForOneTime(parsed.fireAt),
  });

  await mutateStore((s) => { s.reminders.push(reminder); });
  deps.writePlist(reminder.plistPath, xml);
  deps.bootstrap(reminder.plistPath);
  return reminder;
}

export async function deleteReminder(id: string, depsIn?: Partial<Deps>): Promise<void> {
  const deps = merge(depsIn);
  try { deps.bootout(id); } catch { /* agent may already be gone */ }
  try { rmSync(plistPathFor(id), { force: true }); } catch { /* ignore */ }
  await removeReminder(id);
}

export async function reconcile(now: Date = new Date(), depsIn?: Partial<Deps>): Promise<string[]> {
  const deps = merge(depsIn);
  const fired: string[] = [];

  // Snapshot overdue one-time ids outside the lock, then act on each under the lock (double-fire guard).
  const overdue = readStore().reminders.filter(
    (r) => r.recurrence === null && new Date(r.fireAt).getTime() <= now.getTime(),
  );

  for (const r of overdue) {
    let stillPresent = false;
    await withLock(() => {
      const store = readStore();
      const idx = store.reminders.findIndex((x) => x.id === r.id);
      if (idx === -1) return; // someone else already handled it
      stillPresent = true;
      store.reminders.splice(idx, 1);
      const tmp = `${STORE_PATH}.reconcile.tmp`;
      writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
      renameSync(tmp, STORE_PATH);
    });
    if (stillPresent) {
      try { deps.bootout(r.id); } catch { /* ignore */ }
      try { rmSync(plistPathFor(r.id), { force: true }); } catch { /* ignore */ }
      deps.fireMissed(r.text);
      fired.push(r.id);
    }
  }
  return fired;
}

function toLocalIso(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
```

- [ ] **Step 8: Create `src/lib/reconcile.ts` (re-export for a clean import surface)**

```ts
export { reconcile } from "./schedule";
```

- [ ] **Step 9: Run test to verify it passes**

Run: `npx vitest run tests/schedule.test.ts`
Expected: PASS (all schedule + reconcile tests).

- [ ] **Step 10: Run the full suite**

Run: `npx vitest run`
Expected: PASS — all suites green.

- [ ] **Step 11: Commit**

```bash
git add src/lib/notifier.ts src/lib/schedule.ts src/lib/reconcile.ts tests/notifier.test.ts tests/schedule.test.ts
git commit -m "feat: add schedule orchestration and reconcile backstop" -m " * Creating a reminder must check terminal-notifier is installed, persist, write a
   plist, and bootstrap as one unit; injectable deps keep that flow testable
   without touching launchd or requiring terminal-notifier in the test environment.
 * reconcile fires reminders missed while the Mac was off, checking presence inside
   the lock so it never double-fires with the launchd wake path (§11)."
```

---

## Task 8: "Create Reminder" command

**Files:**
- Create: `src/create-reminder.tsx`
- Create: `assets/command-icon.png` (simple monochrome bell, no gradient)

**Interfaces:**
- Consumes: `parse` (parser), `createReminder`.

> UI task — validated by build + manual run (`ray develop`), not Vitest.

- [ ] **Step 1: Add a minimalist command icon**

Place a 512×512 monochrome PNG of a Phosphor `bell` glyph (flat, single color, **no gradient**) at `assets/command-icon.png`. Export from https://phosphoricons.com (weight: regular).

- [ ] **Step 2: Implement `src/create-reminder.tsx`**

```tsx
import { Action, ActionPanel, Form, Icon, showToast, Toast, popToRoot } from "@raycast/api";
import { useEffect, useState } from "react";
import { parse } from "./lib/parser";
import { createReminder } from "./lib/schedule";
import { resolveTerminalNotifier } from "./lib/notifier";

function describe(input: string): string {
  const r = parse(input);
  if (!r) return "Add a time, e.g. \"Call mom in 20 minutes\"";
  if (r.recurrence) {
    const rec = r.recurrence;
    const clock = "hour" in rec ? ` at ${String(rec.hour).padStart(2, "0")}:${String(rec.minute).padStart(2, "0")}` : "";
    const label =
      rec.kind === "daily" ? "Every day" :
      rec.kind === "weekly" ? `Every ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][rec.weekday]}` :
      rec.kind === "weekdays" ? "Every weekday" :
      rec.kind === "monthly" ? `Monthly on the ${rec.day}` :
      "Every hour";
    return `${label}${clock} — ${r.text}`;
  }
  return `Fires ${r.fireAt.toLocaleString()} — ${r.text}`;
}

export default function CreateReminder() {
  const [input, setInput] = useState("");

  useEffect(() => {
    // Fail fast with an actionable message if terminal-notifier isn't installed,
    // rather than finding out silently when a reminder doesn't fire later (§10.1).
    try { resolveTerminalNotifier(); } catch (e) {
      showToast({ style: Toast.Style.Failure, title: "Setup needed", message: String((e as Error).message) });
    }
  }, []);

  async function submit(values: { text: string }) {
    const parsed = parse(values.text);
    if (!parsed) {
      await showToast({ style: Toast.Style.Failure, title: "No time found", message: "Try 'in 20 minutes' or 'tomorrow at 9am'." });
      return;
    }
    try {
      await createReminder(parsed);
      await showToast({ style: Toast.Style.Success, title: "Reminder set", message: describe(values.text) });
      await popToRoot();
    } catch (e) {
      await showToast({ style: Toast.Style.Failure, title: "Could not set reminder", message: String((e as Error).message) });
    }
  }

  return (
    <Form
      actions={
        <ActionPanel>
          <Action.SubmitForm title="Set Reminder" icon={Icon.Bell} onSubmit={submit} />
        </ActionPanel>
      }
    >
      <Form.TextField
        id="text"
        title="Reminder"
        placeholder="Call mom in 20 minutes"
        value={input}
        onChange={setInput}
      />
      <Form.Description title="Preview" text={describe(input)} />
    </Form>
  );
}
```

- [ ] **Step 3: Typecheck + lint**

Run:
```bash
npx tsc --noEmit
npm run lint
```
Expected: both exit 0.

- [ ] **Step 4: Manual run**

Run: `npm run dev` (starts `ray develop`), then in Raycast run "Create Reminder", type `Test in 1 minute`, confirm the Preview updates, submit.
Expected: success toast; after ~1 minute a persistent notification "Reminder — Test" appears; the LaunchAgent self-removes afterward (`ls ~/Library/LaunchAgents | grep raycastreminder` is empty for that id).

- [ ] **Step 5: Commit**

```bash
git add src/create-reminder.tsx assets/command-icon.png
git commit -m "feat: add Create Reminder command" -m " * Checks terminal-notifier is installed up front so a missing dependency surfaces
   immediately, instead of a reminder silently failing to fire later.
 * A live preview of the parsed time/recurrence makes any misread visible before
   the reminder is committed."
```

---

## Task 9: "Reminders" list command

**Files:**
- Create: `src/reminders.tsx`

**Interfaces:**
- Consumes: `readStore`, `deleteReminder`, `reconcile`, `Reminder`/`Recurrence` types.

> UI task — validated by build + manual run.

- [ ] **Step 1: Implement `src/reminders.tsx`**

```tsx
import { Action, ActionPanel, Color, Icon, List, showToast, Toast, confirmAlert, launchCommand, LaunchType } from "@raycast/api";
import { useEffect, useState } from "react";
import { readStore } from "./lib/store";
import { deleteReminder } from "./lib/schedule";
import { reconcile } from "./lib/reconcile";
import type { Reminder } from "./lib/types";

function subtitle(r: Reminder): string {
  if (!r.recurrence) return new Date(r.fireAt).toLocaleString();
  const rec = r.recurrence;
  const clock = "hour" in rec ? ` at ${String(rec.hour).padStart(2, "0")}:${String(rec.minute).padStart(2, "0")}` : "";
  switch (rec.kind) {
    case "daily": return `Every day${clock}`;
    case "weekly": return `Every ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][rec.weekday]}${clock}`;
    case "weekdays": return `Every weekday${clock}`;
    case "monthly": return `Monthly on the ${rec.day}${clock}`;
    case "hourly": return "Every hour";
  }
}

export default function Reminders() {
  const [items, setItems] = useState<Reminder[]>([]);
  const [loading, setLoading] = useState(true);

  function refresh() {
    const all = [...readStore().reminders].sort((a, b) => new Date(a.fireAt).getTime() - new Date(b.fireAt).getTime());
    setItems(all);
  }

  useEffect(() => {
    (async () => {
      await reconcile(); // §11 backstop: fire anything missed while the Mac was off
      refresh();
      setLoading(false);
    })();
  }, []);

  async function remove(r: Reminder) {
    if (await confirmAlert({ title: "Delete reminder?", message: r.text, icon: Icon.Trash })) {
      await deleteReminder(r.id);
      await showToast({ style: Toast.Style.Success, title: "Deleted" });
      refresh();
    }
  }

  return (
    <List isLoading={loading} searchBarPlaceholder="Search reminders">
      <List.EmptyView icon={Icon.BellDisabled} title="No reminders" description="Create one with the Create Reminder command." />
      {items.map((r) => (
        <List.Item
          key={r.id}
          icon={{ source: r.recurrence ? Icon.Repeat : Icon.Bell, tintColor: Color.PrimaryText }}
          title={r.text}
          subtitle={subtitle(r)}
          actions={
            <ActionPanel>
              <Action
                title="Edit"
                icon={Icon.Pencil}
                onAction={() => launchCommand({ name: "create-reminder", type: LaunchType.UserInitiated })}
              />
              <Action title="Delete" icon={Icon.Trash} style={Action.Style.Destructive} onAction={() => remove(r)} />
            </ActionPanel>
          }
        />
      ))}
    </List>
  );
}
```

- [ ] **Step 2: Typecheck + lint**

Run:
```bash
npx tsc --noEmit
npm run lint
```
Expected: both exit 0.

- [ ] **Step 3: Manual run**

Run: `npm run dev`, open "Reminders".
Expected: pending reminders listed sorted by next fire time with Phosphor bell/repeat icons (flat, no gradient); delete removes the item and its LaunchAgent; an overdue one-time reminder fires on open (reconcile) and disappears.

- [ ] **Step 4: Full verification pass**

Run:
```bash
npx vitest run
npx tsc --noEmit
npm run lint
```
Expected: all green.

- [ ] **Step 5: Commit**

```bash
git add src/reminders.tsx
git commit -m "feat: add Reminders list command" -m " * Opening the list is also the natural moment to run the reconcile backstop, so
   anything missed while the Mac was off fires and clears on view.
 * Reminders are sorted by next fire time with flat Phosphor icons, honoring the
   minimalist, no-gradient design constraint."
```

---

## Self-Review (completed against SPEC.md)

**Spec coverage:**
- §4 launchd reliability model → Tasks 4, 5 (plist + launchctl). ✓
- §6 reminders.json + locking (S5) → Task 2. ✓
- §7 LaunchAgent plists, `RunAtLoad=false` → Task 4. ✓
- §8 recurrence patterns → Tasks 3 (parse) + 4 (calendar mapping), incl. weekdays array. ✓
- §9 notify.js + terminal-notifier resolution, `--oneshot` self-clean (S4) → Tasks 6–7. §9.0 rejected-approach record (Swift/`UNUserNotificationCenter`, `osascript`) → captured in the plan's revision note and Task 6's smoke-test rationale. ✓
- §10.1 Create command + up-front `terminal-notifier` check → Task 8. ✓
- §10.2 Reminders list + delete/edit → Task 9. ✓
- §11 reconcile + double-fire guard → Task 7. ✓
- §12 no gradients / Phosphor icons → Tasks 8–9. ✓
- §13 tests (chrono, recurrence, plist snapshot + injection, lock/store, notify.js arg/path parity) → Tasks 2–7. ✓
- §15 S1–S5 → S1 Task 4, S2 Tasks 5/6/7, S3 retired (no longer applicable — Task 6/7 rationale), S4 Tasks 6/5, S5 Tasks 2/7. ✓
- §16 scale → Global Constraints (no bound enforced). ✓

**Placeholder scan:** no TBD/TODO; every code step contains full code. ✓

**Type consistency:** `Recurrence`/`Reminder`/`Store` (Task 1) used unchanged throughout; `Deps` (Task 7) matches its test injections (`checkNotifier`/`fireMissed` replacing the retired `ensureApp`/`binaryPath`); `programArgsFor`, `createReminder`, `deleteReminder`, `reconcile` signatures match their call sites in Tasks 8–9; `notify.js`'s `labelFor`/`plistPathFor` are asserted equal to `src/lib/paths.ts`'s by `tests/notify-paths.test.ts` so the intentional duplication can't silently drift. ✓
