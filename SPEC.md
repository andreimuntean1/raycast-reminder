# raycast-reminder — Design Spec

**Date:** 2026-07-22
**Author:** Andrei Muntean
**Status:** Approved design, pre-implementation
**Scope:** Personal-use Raycast extension (not published to the store) for creating reminders from natural language with reliable local macOS notifications.

---

## 1. Problem

The existing [`simple-reminder`](https://github.com/raycast/extensions/tree/351f1abf14bd550862b49e2cbfcd8d4b9fab901e/extensions/simple-reminder/) extension delivers notifications unreliably — "a lottery." Root cause is architectural, not a bug:

- Raycast background refresh timing is **not exact**; macOS chooses when to run the background command to optimize energy. On battery it slips further. The developer has no control over fire time. (Raycast API docs, "Background Refresh"; see open issue [raycast/extensions#18743](https://github.com/raycast/extensions/issues/18743) reporting the exact symptom.)
- Raycast docs state success/failure notification types are **not supported in background mode**.

No amount of tuning inside that model produces deterministic time-based notifications. A different scheduling substrate is required.

## 2. Goals

- Set a reminder in natural language and be confident it fires at the specified wall-clock time.
- Clean, minimalist, modern UI using Phosphor icons. **No gradients.**
- Reliable local notification delivery (persistent, not a vanishing banner).
- One-time and recurring reminders.
- Manage list: view upcoming, delete, edit.

## 3. Non-Goals

- Not published to the Raycast Store.
- No phone / remote push. Delivery target is **Mac-only, local** (explicit user decision).
- No snooze / notification action buttons (explicit user decision — simplifies notifier).
- No cloud infrastructure, accounts, or network dependency.

## 4. Reliability Model & Accepted Tradeoff

Scheduling substrate is macOS `launchd` (the OS-native scheduler), replacing Raycast background refresh.

| Situation at fire time | Behavior |
|---|---|
| Mac awake | Fires at exact wall-clock time. |
| Mac asleep | Runs on wake; multiple missed intervals coalesce into one. |
| Raycast quit | Irrelevant — launchd is independent of Raycast. |
| Mac powered **off** | Missed until next scheduled occurrence. **Accepted tradeoff** of Mac-only, mitigated by the reconcile backstop (§9). |

DST-safe: `StartCalendarInterval` uses local wall-clock time, so a recurring "8am" stays 8am across DST changes.

## 5. Architecture Overview

Four components:

1. **Raycast extension (TypeScript)** — parses natural language, writes the index, generates and loads LaunchAgents, renders the management UI.
2. **`reminders.json`** — plain-file source of truth, shared between the extension and the external launchd job.
3. **LaunchAgent plists** — one per reminder; launchd fires them at the exact time.
4. **`Reminder.app`** — minimal Swift notifier bundle that launchd invokes to display the notification (and self-clean one-time reminders).

```
Create Reminder (Raycast)
  └─ chrono-node + recurrence parser → {fireAt, recurrence}
  └─ write entry → reminders.json
  └─ generate plist → ~/Library/LaunchAgents/<label>.plist
  └─ launchctl bootstrap

  ...time passes...

launchd fires <label>.plist
  └─ exec Reminder.app --title … --body … [--oneshot --id X]
        └─ UNUserNotificationCenter: persistent alert + sound
        └─ if --oneshot: launchctl bootout own label
                         rm own plist
                         splice entry out of reminders.json
```

## 6. Component: `reminders.json` (source of truth)

- Path: `~/Library/Application Support/raycast-reminder/reminders.json`.
- **Not** Raycast LocalStorage: the external launchd job (running outside Raycast) must read and write it to self-clean one-time reminders. LocalStorage is only reachable from inside a running Raycast extension.
- Shape:

```jsonc
{
  "version": 1,
  "reminders": [
    {
      "id": "uuid",
      "text": "Call mom",
      "fireAt": "2026-07-22T17:00:00",   // ISO local time, next occurrence
      "recurrence": null,                 // or a recurrence rule object (§8)
      "plistPath": "/Users/…/Library/LaunchAgents/dev.andreimuntean.raycastreminder.<id>.plist",
      "createdAt": "2026-07-22T16:40:00"
    }
  ]
}
```

- **Concurrency:** every mutation is a read-modify-write guarded by an exclusive file lock (`flock` on a sibling `reminders.json.lock`), then written atomically (temp file + `rename`). Atomic write alone is **not** sufficient — it makes each write atomic but does not prevent lost updates when the extension (delete) and the launchd job (self-clean) modify concurrently. The lock serializes them. All splice/reconcile/delete paths acquire the lock. (Addresses the delete-vs-self-clean race and the double-fire race in §11.)
- Directory created on first run.

## 7. Component: LaunchAgent plists

- One plist per reminder. Location: `~/Library/LaunchAgents/`.
- Label: `dev.andreimuntean.raycastreminder.<id>`.
- Loaded with `launchctl bootstrap gui/$UID <plist>`; removed with `launchctl bootout gui/$UID/<label>`.
- `ProgramArguments` invokes the `Reminder.app` binary directly with `--title`, `--body`, and (one-time only) `--oneshot --id <id>`.

**Plist generation is security-critical (see §15).** The plist is produced by a real plist serializer (`plist` npm package or `plutil`/`PlistBuddy`), **never** by string templating, so that user-supplied `text` cannot inject launchd keys. User text is placed only in `ProgramArguments` array elements (data, never markup) — and passed after a `--` separator so it can never be parsed as a flag. `launchctl` is invoked via arg-array exec (`execFile`/`spawn`), never a shell string.

**One-time** — full calendar spec, fires once, self-cleans:

```xml
<key>StartCalendarInterval</key>
<dict>
  <key>Month</key><integer>7</integer>
  <key>Day</key><integer>22</integer>
  <key>Hour</key><integer>17</integer>
  <key>Minute</key><integer>0</integer>
</dict>
```

**Recurring** — partial dict (omitted fields = "every"):

- Daily at HH:MM → `Hour`, `Minute`.
- Weekly on weekday → `Weekday` (0–6, Sunday=0), `Hour`, `Minute`.
- Day-of-month → `Day`, `Hour`, `Minute`.
- Every hour → `Minute` only.

`RunAtLoad` is **false** — a reminder must never fire merely because the machine rebooted and reloaded the agent.

## 8. Component: Recurrence rules

Recurrence is limited to what `StartCalendarInterval` expresses cleanly. Non-goal: arbitrary intervals like "every 90 minutes" (launchd cannot express these without hacks).

Supported natural-language patterns and their mapping:

| Phrase example | Rule | Plist dict |
|---|---|---|
| `every day at 8am` | daily | `{Hour, Minute}` |
| `every Monday at 9am` | weekly | `{Weekday, Hour, Minute}` |
| `every weekday at 8:30` | weekdays (Mon–Fri) | one plist, `StartCalendarInterval` = array of 5 dicts — see note |
| `on the 1st at 9am` | monthly | `{Day, Hour, Minute}` |
| `every hour` | hourly | `{Minute}` |

`recurrence` object in the index:

```jsonc
{ "kind": "daily" | "weekly" | "weekdays" | "monthly" | "hourly",
  "hour": 8, "minute": 0,
  "weekday": 1,   // weekly only
  "day": 1 }      // monthly only
```

**Weekdays note:** `StartCalendarInterval` also accepts an **array of dicts** for multiple fire times in a single plist. "Weekdays" is implemented as one plist whose `StartCalendarInterval` is an array of five dicts (Weekday 1–5). This keeps one plist ↔ one reminder id.

Anything the recurrence parser does not recognize is treated as a one-time reminder (chrono-node result), and the Create UI shows the interpreted result for confirmation before commit, so misreads are visible.

## 9. Component: `Reminder.app` (Swift notifier)

Why a `.app` and not a bare binary: `UNUserNotificationCenter.current()` refuses to run outside an application bundle. A minimal bundle (`Info.plist` with a stable bundle id `dev.andreimuntean.raycastreminder.notifier` + compiled binary) is the smallest correct vehicle.

- **Build (once, idempotent):** compiled with `swiftc` into the extension support dir, then ad-hoc signed (`codesign -s - Reminder.app`). Requires Xcode Command Line Tools; if `swiftc` is absent, installation hard-errors with an actionable message (`xcode-select --install`).
  - **Critical — do NOT rebuild on every launch/update.** macOS TCC keys the notification-permission grant on bundle id **plus code signature (cdhash)**. An ad-hoc rebuild changes the cdhash, so a rebuild silently invalidates the existing grant → macOS drops or re-prompts and notifications silently stop, which is exactly the invisible-failure mode this project exists to eliminate. Build only when `Reminder.app` is missing or the bundled `Reminder.swift` source hash changed (store the hash next to the app). A version bump that doesn't touch the source must not rebuild.
- **Notification permission is requested up front, not at fire time** — see §10.1. Requesting authorization only "on first run" would mean the first-ever reminder shows a permission prompt instead of delivering while the user is away, silently losing that reminder.
- **Delivery:** delivers a `UNNotificationRequest` with an immediate trigger — persistent **alert** style, default sound. launchd is the scheduler; the app only displays "now." If authorization is not yet granted at fire time, it logs and exits non-fatally (the up-front prompt makes this the exception, not the rule).
- **Own identity:** notifications appear under "Reminder," which the user sets to Alert style once in System Settings → Notifications, so they persist until dismissed.
- **Lifecycle:** the app runs a short run loop until the delivery completion handler fires, then exits (must stay alive long enough for async delivery).
- **`--oneshot` self-clean:** after delivering, `launchctl bootout` its own label, then remove its plist and splice its entry out of `reminders.json` **under the §6 lock**. The plist path and label are **derived from the `--id` argument** (`dev.andreimuntean.raycastreminder.<id>` → known `~/Library/LaunchAgents` path), never read as a free-form path from `reminders.json`, so a tampered index cannot direct the helper to delete an arbitrary file (§15). Single binary, zero runtime dependencies.
- **Argument handling:** the helper treats everything after `--` as literal data and validates `--id` against a UUID pattern before using it to build any path.

CLI:

```
Reminder.app/Contents/MacOS/Reminder \
  --title "Reminder" --body "Call mom" [--oneshot --id <uuid>]
```

## 10. Component: Raycast extension (TypeScript)

Two commands.

### 10.1 Create Reminder (`view`)
- Single natural-language text field (primary), matching the old extension's feel — minimalist, no gradients, Phosphor icons.
- Parse with `chrono-node` for absolute/relative times ("in 20 minutes", "tomorrow 9am", "at 5pm"); custom recurrence parser for the §8 phrases.
- Show the **interpreted result** ("Fires 22 Jul 2026, 17:00" / "Every Monday at 09:00") for confirmation before commit.
- On submit: generate id → write index entry (under §6 lock) → generate plist (serializer, §7) → `launchctl bootstrap` (arg-array exec) → success toast.
- **First-run notification-permission priming:** the first time the extension runs (install / first Create), it invokes `Reminder.app --prime` once, which requests notification authorization so the system prompt appears while the user is actively in the app — not at some later fire time when they are away (§9).

### 10.2 Reminders (`view`, list)
- Reads `reminders.json`, shows upcoming sorted by next `fireAt`, Phosphor icons per kind (one-time vs recurring).
- Actions: **Delete** (`bootout` + `rm` plist + splice index), **Edit** (delete-and-recreate through the Create flow prefilled).
- Empty state with minimalist copy.

### 10.3 Shared lib
- `parser.ts` — NL → `{fireAt, recurrence}`.
- `plist.ts` — rule → plist XML string.
- `store.ts` — atomic read/write of `reminders.json`.
- `launchctl.ts` — bootstrap / bootout wrappers.
- `install.ts` — build + sign `Reminder.app` on first use (idempotent, source-hash gated per §9); prime notification permission via `--prime`.
- `lock.ts` — `flock`-based exclusive lock wrapping every `store.ts` read-modify-write (§6).

## 11. Safety backstop (reconcile-on-open)

Non-critical mitigation for the Mac-off gap, without relying on Raycast background refresh for the primary path:

- On extension launch, scan `reminders.json` for one-time entries whose `fireAt` is in the past but still present (never fired because the Mac was off).
- Fire each late via `Reminder.app` marked "missed," then clean up.
- **Double-fire guard:** reconcile and the launchd coalesce-on-wake path can both target the same overdue one-time reminder. Both perform a check-then-act (is the entry still present?) **inside the §6 lock**, so exactly one fires and cleans up; the loser sees the entry already gone and no-ops.
- This is a backstop only; the launchd path remains the reliable primary.

## 12. UI / Design constraints

- Clean, minimalist, modern. Phosphor icons throughout. **No gradients anywhere.**
- Similar feel to `simple-reminder` but simpler.

## 13. Testing

- **Unit (TS):**
  - `chrono` → `fireAt` mapping across relative/absolute phrases.
  - recurrence-phrase → recurrence-rule mapping (each §8 pattern + unrecognized → one-time fallback).
  - rule → plist generation (snapshot tests, including the weekdays array case and `RunAtLoad=false`).
  - **Injection tests (§15):** reminder text containing `</string>`, `&`, `<key>`, `]]>`, backticks, `; rm -rf ~`, leading `--oneshot`, embedded newlines/quotes → resulting plist parses to the intended `ProgramArguments` and no extra keys; `plutil -lint` passes; text is never interpreted as a flag.
  - lock/store: concurrent delete + splice under `flock` → no lost update; splice-by-id round-trip.
- **Manual:**
  - Helper delivers a persistent alert with sound.
  - One-shot self-clean removes plist + index entry after firing.
  - Recurring repeats and does not self-clean.
  - Sleep/wake: reminder scheduled during sleep fires on wake.
  - Reconcile-on-open fires an overdue one-time reminder (and does not double-fire with launchd wake).
  - TCC: after a no-op reinstall (source unchanged), notification permission is retained and delivery still works.

## 14. File layout (planned)

```
raycast-reminder/
├── package.json                 # Raycast manifest + deps (chrono-node)
├── SPEC.md
├── assets/                      # Phosphor icons
├── swift/
│   └── Reminder.swift           # notifier source, compiled on install
├── src/
│   ├── create-reminder.tsx
│   ├── reminders.tsx
│   └── lib/
│       ├── parser.ts
│       ├── plist.ts
│       ├── store.ts
│       ├── lock.ts
│       ├── launchctl.ts
│       └── install.ts
└── tests/
```

## 15. Security & Robustness (threat model)

Reminder `text` is untrusted input that flows into a persisted plist, a launchd job, exec calls, and a shared JSON file. Consolidated rules — each also referenced from its component section:

| # | Risk | Rule |
|---|---|---|
| S1 | **plist / launchd-key injection** — text like `</string>…<key>ProgramArguments</key>…` injects arbitrary keys → arbitrary code at scheduled time. | Generate the plist with a plist serializer (`plist` npm / `plutil`), never string templating. User text lives only as `ProgramArguments` array data. Validate output with `plutil -lint`. (§7) |
| S2 | **Argument / shell injection** — `; rm -rf ~`, quotes, or leading `--flag` in text. | All exec via arg-array (`execFile`/`spawn`), never a shell string. User text passed after `--`, never in flag position. (§7, §9) |
| S3 | **TCC permission loss on rebuild** — ad-hoc re-sign changes cdhash, silently voiding the notification grant → invisible delivery failure. | Build `Reminder.app` once, source-hash gated; never rebuild on a version bump that didn't change the source. (§9) |
| S4 | **Arbitrary-path delete** — helper `rm`s a path taken from the (writable) index. | Helper derives plist path/label from a UUID-validated `--id`, never from a free-form JSON field. (§9) |
| S5 | **Lost updates / double-fire** — concurrent read-modify-write on `reminders.json`. | Exclusive `flock` around every mutation; check-then-act inside the lock. (§6, §11) |

Trust boundary note: all components run as the same local user, so this is integrity/robustness hardening (a malformed or self-inflicted reminder must not corrupt state or execute unintended code), not a privilege boundary.

## 16. Scale assumptions

One plist + one loaded launchd job per reminder. Sized for personal use (order tens, low hundreds) — no bound is enforced. This is a conscious tradeoff: thousands of simultaneous agents would degrade launchd and the list/reconcile scans, which is out of scope for this project.

## 17. Open considerations (resolved defaults)

- **Bundle id** for notifier: `dev.andreimuntean.raycastreminder.notifier` (stable, so the Notifications settings entry persists across rebuilds).
- **swiftc missing:** hard-error with `xcode-select --install` guidance rather than silent fallback.
- **Timezone:** local time only (Mac-only scope).
