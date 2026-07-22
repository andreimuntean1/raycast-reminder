# raycast-reminder — Design Spec

**Date:** 2026-07-22 (notifier mechanism revised same day during implementation — see §9)
**Author:** Andrei Muntean
**Status:** Approved design, in implementation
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
4. **Notify script + `terminal-notifier`** — a small Node script launchd invokes, which displays the notification via the `terminal-notifier` CLI and self-cleans one-time reminders. (Originally designed as a compiled Swift `.app` around `UNUserNotificationCenter`; abandoned during implementation — see §9.)

```
Create Reminder (Raycast)
  └─ chrono-node + recurrence parser → {fireAt, recurrence}
  └─ write entry → reminders.json
  └─ generate plist → ~/Library/LaunchAgents/<label>.plist
  └─ launchctl bootstrap

  ...time passes...

launchd fires <label>.plist
  └─ exec node notify.js --title … --body … [--oneshot --id X]
        └─ terminal-notifier: persistent alert + sound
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
- `ProgramArguments` invokes the resolved Node binary on the notify script, with (one-time only) `--oneshot --id <id>` and the reminder text after a `--` separator.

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

## 9. Component: notify script + `terminal-notifier`

### 9.0 Rejected approach: compiled Swift `.app` around `UNUserNotificationCenter`

The original design (below, struck through in spirit but kept for the record) called for a minimal Swift `.app` bundle using `UNUserNotificationCenter`. **This was built and empirically tested against a real `launchd` GUI-domain agent during implementation, and found fundamentally broken**, not merely buggy:

- `requestAuthorization` returned `granted: false` with `UNErrorCodeNotificationsNotAllowed` — **no system permission prompt ever appeared**, regardless of ad-hoc signing, explicit `lsregister` registration, or installing the bundle under `~/Applications` instead of a temp/support directory. None of these variables changed the outcome.
- This matches a root cause an Apple DTS engineer gave on the [Apple Developer Forums](https://developer.apple.com/forums/thread/804854) for the identical scenario ("posting a local notification from a launch agent"): notification authorization requires the requesting process to be running in an interactive, foreground-capable app context. A process `launchd` spawns fresh for each firing — regardless of how it's bundled or signed — never has that context, so the OS auto-denies without prompting.
- Apple's own recommendation there is either the legacy `CFUserNotification` API (a non-Notification-Center modal alert, "quite unpleasant" from Swift) or splitting the design into a permanently-running, already-authorized user-level component that a launchd job merely signals — a persistent-process architecture this project explicitly wants to avoid for a personal-use tool.
- `osascript display notification` was also tested under the identical real-launchd-agent conditions as a candidate replacement: it exited cleanly with no error (its normal success signature), but the notification **did not visibly appear** — a silent failure, which is worse than a loud one and exactly the invisible-failure mode this project exists to eliminate.
- `terminal-notifier` was tested under the same conditions and **did deliver visibly**, confirmed by the user. It is adopted as the notifier.

This is a deliberate departure from the "zero runtime dependencies" goal in the original design: a Homebrew-installed `terminal-notifier` binary is now a hard requirement. That tradeoff is accepted because the alternative (the Swift/`UNUserNotificationCenter` approach) does not work at all for this architecture, at any implementation quality.

### 9.1 Design

- **Dependency:** `terminal-notifier` (Homebrew: `brew install terminal-notifier`). Its absolute path is resolved once (checking common Homebrew prefixes, falling back to `which`) and hard-errors with the install instruction if not found — no silent fallback to a weaker notifier.
- **Fire script:** a plain Node script (`notify.js`, CommonJS, no build step) written into the extension's support directory. `launchd` invokes it as `<node> <notify.js> [--oneshot --id <uuid>] [--missed] -- <text>`, where `<node>` is the absolute Node binary path resolved via `process.execPath` at the time the reminder is created (documented dependency: Node must remain installed at that path for reminders to keep firing — reasonable for a personal dev-machine tool that already requires Node to build the extension itself).
- **Delivery:** the script shells out to `terminal-notifier` via arg-array exec (S2) — `-title "Reminder"` (or `"Reminder (missed)"`), `-message <text>`, `-sound default`. `launchd` is the scheduler; the script only displays "now."
- **No priming step required.** Unlike the abandoned `UNUserNotificationCenter` design, `terminal-notifier` delivered successfully on its very first-ever invocation on a clean machine, spawned cold by a real `launchd` GUI-domain agent — no foreground priming call was needed empirically. (If a first-run permission prompt is ever observed in practice, it is a one-time, visible hiccup — not the silent, permanent denial the Swift approach produced.)
- **`--oneshot` self-clean:** after delivering, the script reuses the same TypeScript store/lock/launchctl modules the extension itself uses (§6, §7) — `removeReminder(id)`, `bootout(id)`, and removing its own plist — rather than re-implementing that protocol in a second language. This eliminates the dual-implementation risk the Swift design had (the self-clean logic existed once in TypeScript and once in Swift, and had to stay in lockstep). The plist path and label are still **derived from the validated `--id` argument** (§15 S4), never read as a free-form path from `reminders.json`.
- **Argument handling:** everything after `--` is treated as literal data (S2); `--id` is validated against the UUID pattern before it is used to build any path.

CLI:

```
node notify.js [--oneshot --id <uuid>] [--missed] -- Call mom
```

## 10. Component: Raycast extension (TypeScript)

Two commands.

### 10.1 Create Reminder (`view`)
- Single natural-language text field (primary), matching the old extension's feel — minimalist, no gradients, Phosphor icons.
- Parse with `chrono-node` for absolute/relative times ("in 20 minutes", "tomorrow 9am", "at 5pm"); custom recurrence parser for the §8 phrases.
- Show the **interpreted result** ("Fires 22 Jul 2026, 17:00" / "Every Monday at 09:00") for confirmation before commit.
- On submit: generate id → write index entry (under §6 lock) → generate plist (serializer, §7) → `launchctl bootstrap` (arg-array exec) → success toast.
- Before first use, verifies `terminal-notifier` is installed (§9), hard-erroring with the `brew install terminal-notifier` instruction if not. No priming call is needed — see §9.1.

### 10.2 Reminders (`view`, list)
- Reads `reminders.json`, shows upcoming sorted by next `fireAt`, Phosphor icons per kind (one-time vs recurring).
- Actions: **Delete** (`bootout` + `rm` plist + splice index), **Edit** (delete-and-recreate through the Create flow prefilled).
- Empty state with minimalist copy.

### 10.3 Shared lib
- `parser.ts` — NL → `{fireAt, recurrence}`.
- `plist.ts` — rule → plist XML string.
- `store.ts` — atomic read/write of `reminders.json`.
- `launchctl.ts` — bootstrap / bootout wrappers.
- `notifier.ts` — resolve the `terminal-notifier` binary path (hard-error if missing); write the `notify.js` fire script into the support directory.
- `lock.ts` — `flock`-based exclusive lock wrapping every `store.ts` read-modify-write (§6).

## 11. Safety backstop (reconcile-on-open)

Non-critical mitigation for the Mac-off gap, without relying on Raycast background refresh for the primary path:

- On extension launch, scan `reminders.json` for one-time entries whose `fireAt` is in the past but still present (never fired because the Mac was off).
- Fire each late via `terminal-notifier` marked "missed," then clean up.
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
  - `notify.js` delivers a persistent alert with sound via `terminal-notifier`, fired from a real `launchd` GUI-domain agent (not just invoked directly from a shell — the two behave differently for notification delivery, per §9.0).
  - One-shot self-clean removes plist + index entry after firing.
  - Recurring repeats and does not self-clean.
  - Sleep/wake: reminder scheduled during sleep fires on wake.
  - Reconcile-on-open fires an overdue one-time reminder (and does not double-fire with launchd wake).

## 14. File layout (planned)

```
raycast-reminder/
├── package.json                 # Raycast manifest + deps (chrono-node)
├── SPEC.md
├── assets/                      # Phosphor icons
├── notify/
│   └── notify.js                # fire script invoked by launchd (§9)
├── src/
│   ├── create-reminder.tsx
│   ├── reminders.tsx
│   └── lib/
│       ├── parser.ts
│       ├── plist.ts
│       ├── store.ts
│       ├── lock.ts
│       ├── launchctl.ts
│       └── notifier.ts
└── tests/
```

## 15. Security & Robustness (threat model)

Reminder `text` is untrusted input that flows into a persisted plist, a launchd job, exec calls, and a shared JSON file. Consolidated rules — each also referenced from its component section:

| # | Risk | Rule |
|---|---|---|
| S1 | **plist / launchd-key injection** — text like `</string>…<key>ProgramArguments</key>…` injects arbitrary keys → arbitrary code at scheduled time. | Generate the plist with a plist serializer (`plist` npm / `plutil`), never string templating. User text lives only as `ProgramArguments` array data. Validate output with `plutil -lint`. (§7) |
| S2 | **Argument / shell injection** — `; rm -rf ~`, quotes, or leading `--flag` in text. | All exec via arg-array (`execFile`/`spawn`), never a shell string. User text passed after `--`, never in flag position. (§7, §9) |
| S3 | *(retired)* Originally: TCC permission loss on rebuild of a compiled Swift helper. Moot — `terminal-notifier` is an external, stable Homebrew binary; the extension never builds or signs anything. See §9.0 for why the Swift approach was abandoned. | — |
| S4 | **Arbitrary-path delete** — `notify.js` `rm`s a path taken from the (writable) index. | The script derives plist path/label from a UUID-validated `--id`, never from a free-form JSON field. (§9) |
| S5 | **Lost updates / double-fire** — concurrent read-modify-write on `reminders.json`. | Exclusive `flock` around every mutation; check-then-act inside the lock. (§6, §11) |

Trust boundary note: all components run as the same local user, so this is integrity/robustness hardening (a malformed or self-inflicted reminder must not corrupt state or execute unintended code), not a privilege boundary.

## 16. Scale assumptions

One plist + one loaded launchd job per reminder. Sized for personal use (order tens, low hundreds) — no bound is enforced. This is a conscious tradeoff: thousands of simultaneous agents would degrade launchd and the list/reconcile scans, which is out of scope for this project.

## 17. Open considerations (resolved defaults)

- **Notifier identity:** notifications appear under `terminal-notifier`'s own bundled app identity (stable across our updates, since we never rebuild it).
- **`terminal-notifier` missing:** hard-error with `brew install terminal-notifier` guidance rather than silent fallback.
- **Node binary path:** resolved via `process.execPath` at reminder-creation time and baked into each plist; requires Node to remain installed at that path (acceptable for a personal dev-machine tool).
- **Timezone:** local time only (Mac-only scope).
