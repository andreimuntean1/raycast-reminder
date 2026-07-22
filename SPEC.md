# raycast-reminder — Design Spec

**Date:** 2026-07-22 (notifier mechanism revised twice same day during implementation — see §9)
**Author:** Andrei Muntean
**Status:** Approved design, in implementation
**Scope:** Personal-use Raycast extension (not published to the store), targeting **Raycast 2.0 Beta** primarily, for creating reminders from natural language with reliable local macOS notifications.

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
| Mac awake, Raycast running | Fires at exact wall-clock time; notification delivered. |
| Mac asleep | Runs on wake; multiple missed intervals coalesce into one. |
| Raycast **quit** | **Required to be running** — see §9.0's empirical finding: a process `launchd` spawns directly cannot itself post a visible notification on this machine, at all, regardless of tool. Delivery must be mediated by Raycast (already a legitimate, running, foreground-capable app), so `launchd`'s job is `open`-ing a Raycast deep link, not displaying the notification itself. Whether `open` auto-launches Raycast from fully quit and still delivers has **not been empirically verified** — treat "Raycast running" as a soft requirement in practice (it is normally kept resident) rather than a proven-safe path. |
| Mac powered **off** | Missed until next scheduled occurrence. **Accepted tradeoff** of Mac-only, mitigated by the reconcile backstop (§11). |

This is a materially different reliability posture than originally designed (§9.0/§9.1 record why: `launchd` cannot be the direct notification-poster on this machine, so it must delegate to an already-running app instead of being fully self-contained).

DST-safe: `StartCalendarInterval` uses local wall-clock time, so a recurring "8am" stays 8am across DST changes.

## 5. Architecture Overview

Four components:

1. **Raycast extension (TypeScript)** — parses natural language, writes the index, generates and loads LaunchAgents, renders the management UI, and includes an internal no-view command (`fire-reminder`) that performs delivery.
2. **`reminders.json`** — plain-file source of truth, read by both the interactive commands and the internal `fire-reminder` command (all of which run inside the same Raycast-hosted extension process).
3. **LaunchAgent plists** — one per reminder; `launchd` fires them at the exact time. Each one's only job is `open`-ing a Raycast deep link — it carries no user text and no notification-delivery logic itself.
4. **`terminal-notifier`** — invoked by the `fire-reminder` command (running inside Raycast, not spawned directly by `launchd`) to display the notification.

```
Create Reminder (Raycast)
  └─ chrono-node + recurrence parser → {fireAt, recurrence}
  └─ write entry → reminders.json
  └─ generate plist → ~/Library/LaunchAgents/<label>.plist
       ProgramArguments: ["/usr/bin/open", "raycast-x://extensions/.../fire-reminder?arguments={\"id\":\"<uuid>\"}"]
  └─ launchctl bootstrap

  ...time passes...

launchd fires <label>.plist
  └─ exec /usr/bin/open raycast-x://…/fire-reminder?arguments=…   (only a UUID id travels through the plist/URL)
        └─ Raycast (already running, foreground-legitimate) executes the fire-reminder command
              └─ look up the reminder by id in reminders.json
              └─ terminal-notifier: persistent alert + sound
              └─ if one-time: launchctl bootout own label
                              rm own plist
                              remove entry from reminders.json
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
- `ProgramArguments` is `["/usr/bin/open", "<deep link URL>"]` — see §9.1. The reminder's user-supplied text **never appears in the plist at all**; only a UUID id travels through the URL, looked up against `reminders.json` at fire time by the `fire-reminder` command.

**Plist generation is security-critical (see §15).** The plist is produced by a real plist serializer (`plist` npm package or `plutil`/`PlistBuddy`), **never** by string templating. Since `ProgramArguments` now contains only two fixed-shape strings (`/usr/bin/open` and a URL built from constant extension identifiers plus a UUID-validated id), the injection surface this originally guarded against is largely eliminated — the rule is kept as a hard practice regardless, since it costs nothing and removes any temptation to string-template a future field. `launchctl` is invoked via arg-array exec (`execFile`/`spawn`), never a shell string.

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

## 9. Component: `fire-reminder` command + `terminal-notifier`

### 9.0 Rejected approaches (in the order tried)

Three approaches were built and empirically tested — against a **real `launchd` GUI-domain agent** each time, not a direct shell invocation, since the two behave differently on this machine — before arriving at the design in §9.1.

**1. Compiled Swift `.app` around `UNUserNotificationCenter`.**
`requestAuthorization` returned `granted: false` with `UNErrorCodeNotificationsNotAllowed` — **no system permission prompt ever appeared**, regardless of ad-hoc signing, explicit `lsregister` registration, or installing the bundle under `~/Applications` instead of a temp/support directory. This matches a root cause an Apple DTS engineer gave on the [Apple Developer Forums](https://developer.apple.com/forums/thread/804854) for the identical scenario ("posting a local notification from a launch agent"): notification authorization requires the requesting process to be running in an interactive, foreground-capable app context, which a process `launchd` spawns fresh never has.

**2. A standalone Node script (`notify.js`) invoking `terminal-notifier` directly, launched by `launchd`.**
This was the second design (briefly implemented and unit-tested) and it also failed — but the failure mode was more surprising and took considerably more empirical isolation to pin down, because `terminal-notifier` itself is **not** gated by the `UNUserNotificationCenter` authorization API that broke approach 1:

- `osascript display notification` was tried first as a lighter-weight alternative to Swift: it exited cleanly with no error (its normal success signature) under a real `launchd` agent, but the notification **did not visibly appear** — a silent failure.
- `terminal-notifier` was tried next and, in an initial isolated test, **did** deliver visibly. Building the full `notify.js` design around it, subsequent tests under a real `launchd` agent silently failed to display anything — across every invocation variant tried (direct `ProgramArguments`, wrapped through `node`'s `execFileSync`, wrapped through a `bash` script using `exec` for process-image replacement), and this held true both with the Bash tool's sandbox enabled and explicitly disabled, and before and after restarting the Notification Center agent (`killall NotificationCenter`).
- The eventual root cause: `terminal-notifier`'s **Notification Center entry had been silently toggled off** in System Settings at some point during testing (found once the user checked System Settings directly and discovered it wasn't even listed). Even after re-enabling it, delivery for `launchd`-spawned invocations remained unreliable — some earlier queued notifications eventually surfaced minutes late, but a freshly fired one, checked after 60+ seconds, never appeared even in Notification Center's history.
- **Isolating test:** the same exact command, run by the user directly in their own Terminal.app (an interactive, foreground app), delivered instantly and reliably every time. The identical command, loaded and fired via `launchctl bootstrap`/`kickstart` (regardless of what — if anything — wrapped it), did not. This generalizes Apple's DTS explanation beyond `UNUserNotificationCenter` specifically: **on this machine, a process `launchd` spawns directly appears unable to reliably post a visible notification through any tool tested**, not just Apple's own notification API.

**3. Raycast itself as the notification poster, `launchd` only opening a deep link.**
Since Raycast is already a legitimate, running, foreground-capable app (analogous to Terminal.app in the isolating test above), the fix is to never have `launchd` spawn the notifying process at all — instead, `launchd`'s `ProgramArguments` is `["/usr/bin/open", "<raycast deep link>"]`, and the actual `terminal-notifier` call happens inside a Raycast command that the deep link triggers. Tested repeatedly under a real `launchd` agent, including three consecutive unsupervised fires with no user interaction on the last one: **delivered visibly and reliably every time.** This is the design adopted in §9.1.

This is a deliberate departure from the "zero runtime dependencies" and "launchd is fully self-contained, independent of Raycast" goals in the original design: `terminal-notifier` (Homebrew) is a hard dependency, and **Raycast itself must be running** for delivery to work (§4). Both tradeoffs are accepted because every simpler alternative tried does not work at all on this machine, at any implementation quality.

### 9.1 Design

- **Dependency:** `terminal-notifier` (Homebrew: `brew install terminal-notifier`). Resolved once via `src/lib/notifier.ts` (checking common Homebrew prefixes, falling back to `which`); hard-errors with the install instruction if not found.
- **Deep link target:** Raycast 2.0 Beta's dedicated URL scheme, `raycast-x://` (distinct from stable Raycast v1's `raycast://`; both were confirmed registered on this machine via each app's `CFBundleURLTypes`, and only the Beta scheme was used for the final validated test — see §17 for the GA-rename risk this carries). Format: `raycast-x://extensions/andreimuntean/raycast-reminder/fire-reminder?arguments=<url-encoded JSON>`, where the JSON is `{"id": "<uuid>"}` (and `{"id": "<uuid>", "missed": "1"}` for the reconcile backstop's late-fire path).
- **`fire-reminder` command** (`mode: "no-view"`, declared `arguments`: `id` required, `missed` optional): looks up the reminder by `id` in `reminders.json`, calls `terminal-notifier` via arg-array exec (S2) — `-title "Reminder"` (or `"Reminder (missed)"`), `-message <reminder.text>`, `-sound default` — then, if the looked-up reminder is one-time (`recurrence === null`), self-cleans: `launchctl bootout` its own label, remove its own plist, remove its entry from `reminders.json` (under the §6 lock). Because this command runs **inside** the same Raycast-hosted extension process, it imports the extension's own `src/lib` modules directly (`store`, `lock`, `paths`, `launchctl`) — there is no second implementation of the self-clean protocol in another language or a standalone script to keep in sync, unlike the abandoned `notify.js` design.
- **User text never enters the plist or the deep-link URL** beyond the id lookup — only a UUID travels through `launchd`'s `ProgramArguments` and the URL. This narrows the injection surface addressed by S1/S2 to essentially nothing on that path, though the rules remain in force as a hard practice (§7).
- **One-time first-use permission:** the very first time `fire-reminder` is triggered via deep link, Raycast Beta showed an approval prompt that did **not** proactively surface itself (the user had to open Raycast Beta manually to see it); once approved with "Always Allow," subsequent triggers — including unsupervised ones with no user interaction — fired silently and reliably. This is a one-time setup step, not a per-fire prompt.
- **No priming call needed** beyond that one manual first-approval — there is no equivalent of the abandoned Swift design's up-front `--prime` step, since the approval is tied to Raycast's own deep-link/command-execution permission model, not to notification authorization.

## 10. Component: Raycast extension (TypeScript)

Three commands.

### 10.1 Create Reminder (`view`)
- Single natural-language text field (primary), matching the old extension's feel — minimalist, no gradients, Phosphor icons.
- Parse with `chrono-node` for absolute/relative times ("in 20 minutes", "tomorrow 9am", "at 5pm"); custom recurrence parser for the §8 phrases.
- Show the **interpreted result** ("Fires 22 Jul 2026, 17:00" / "Every Monday at 09:00") for confirmation before commit.
- On submit: generate id → write index entry (under §6 lock) → build the `raycast-x://` deep link for that id → generate plist with `ProgramArguments = ["/usr/bin/open", <deep link>]` (serializer, §7) → `launchctl bootstrap` (arg-array exec) → success toast.
- Before first use, verifies `terminal-notifier` is installed (§9), hard-erroring with the `brew install terminal-notifier` instruction if not.

### 10.2 Fire Reminder (`no-view`, internal)
- Not user-facing — invoked only by `launchd` via the deep link built in §10.1. Declared `arguments`: `id` (required), `missed` (optional).
- Looks up the reminder by `id` in `reminders.json`, delivers via `terminal-notifier`, and — for one-time reminders only — self-cleans (§9.1).
- Requires a one-time manual "Always Allow" grant in Raycast the first time it is triggered (§9.1) — not something the extension can do programmatically; documented in the README as a required setup step.

### 10.3 Reminders (`view`, list)
- Reads `reminders.json`, shows upcoming sorted by next `fireAt`, Phosphor icons per kind (one-time vs recurring).
- Actions: **Delete** (`bootout` + `rm` plist + splice index), **Edit** (delete-and-recreate through the Create flow prefilled).
- Empty state with minimalist copy.
- Also runs the reconcile backstop (§11) on open.

### 10.4 Shared lib
- `parser.ts` — NL → `{fireAt, recurrence}`.
- `plist.ts` — rule → plist XML string.
- `store.ts` — atomic read/write of `reminders.json`.
- `launchctl.ts` — bootstrap / bootout wrappers.
- `notifier.ts` — resolve the `terminal-notifier` binary path (hard-error if missing).
- `deeplink.ts` — build the `raycast-x://extensions/andreimuntean/raycast-reminder/fire-reminder?arguments=…` URL for a given id (and optional `missed` flag).
- `lock.ts` — `flock`-based exclusive lock wrapping every `store.ts` read-modify-write (§6).

## 11. Safety backstop (reconcile-on-open)

Non-critical mitigation for the Mac-off gap, without relying on Raycast background refresh for the primary path:

- On extension launch (`Reminders` list, §10.3), scan `reminders.json` for one-time entries whose `fireAt` is in the past but still present (never fired because the Mac was off).
- Fire each late directly — this code runs inside the same Raycast-hosted process as every other command, so it calls `terminal-notifier` (marked "missed") and cleans up using the same `src/lib` modules directly, with no need to go through the deep-link mechanism at all (that indirection exists only to escape `launchd`'s direct-spawn limitation; reconcile is never spawned by `launchd`).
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
  - **Injection tests (§15):** reminder id/URL construction rejects non-UUID input; plist generation snapshot-tested for the fixed `open`+URL `ProgramArguments` shape.
  - lock/store: concurrent delete + splice under `flock` → no lost update; splice-by-id round-trip.
  - `deeplink.ts`: URL-encoding round-trip for the `arguments` JSON payload.
- **Manual:**
  - `fire-reminder` delivers a persistent alert with sound via `terminal-notifier`, triggered end-to-end via `launchd` → `open` → Raycast deep link, from a real `launchd` GUI-domain agent (not just invoked directly from a shell — the two behave very differently on this machine, per §9.0). Verified working across three consecutive fires, the last fully unsupervised.
  - One-shot self-clean removes plist + index entry after firing.
  - Recurring repeats and does not self-clean.
  - Sleep/wake: reminder scheduled during sleep fires on wake.
  - Reconcile-on-open fires an overdue one-time reminder (and does not double-fire with launchd wake).
  - First-ever `fire-reminder` trigger surfaces Raycast's one-time approval prompt; confirm "Always Allow" makes subsequent fires silent (§9.1).

## 14. File layout (planned)

```
raycast-reminder/
├── package.json                 # Raycast manifest + deps (chrono-node)
├── SPEC.md
├── assets/                      # Phosphor icons
├── src/
│   ├── create-reminder.tsx
│   ├── reminders.tsx
│   ├── fire-reminder.ts         # no-view command; internal, invoked via deep link (§9, §10.2)
│   └── lib/
│       ├── parser.ts
│       ├── plist.ts
│       ├── store.ts
│       ├── lock.ts
│       ├── launchctl.ts
│       ├── notifier.ts
│       └── deeplink.ts
└── tests/
```

## 15. Security & Robustness (threat model)

Reminder `text` is untrusted input. With the §9.1 design, it flows only into `reminders.json` and a `terminal-notifier` argument list, both resolved inside the `fire-reminder` command — it never reaches the plist, `launchd`, or a shell. Consolidated rules — each also referenced from its component section:

| # | Risk | Rule |
|---|---|---|
| S1 | *(narrowed)* Originally: plist / launchd-key injection via reminder text. Now largely moot — the plist's `ProgramArguments` contains only `/usr/bin/open` and a URL built from constant identifiers plus a UUID id; reminder text never enters it. The plist is still generated with a serializer (`plist` npm), never string templating, as a hard practice. (§7) |
| S2 | **Argument / shell injection** — via the reminder id or the `terminal-notifier` call. | All exec via arg-array (`execFile`/`spawn`), never a shell string. The deep-link id is UUID-validated before use; reminder text reaches `terminal-notifier` only as an array element (`-message <text>`), never shell-interpolated. (§9) |
| S3 | *(retired)* Originally: TCC permission loss on rebuild of a compiled Swift helper. Moot — `terminal-notifier` is an external, stable Homebrew binary; the extension never builds or signs anything. See §9.0 for why the Swift approach was abandoned. | — |
| S4 | **Arbitrary-path delete** — `fire-reminder` self-clean `rm`s a path taken from the (writable) index. | Derives plist path/label from the UUID-validated `id` argument, never from a free-form JSON field. (§9) |
| S5 | **Lost updates / double-fire** — concurrent read-modify-write on `reminders.json`. | Exclusive `flock` around every mutation; check-then-act inside the lock. (§6, §11) |

Trust boundary note: all components run as the same local user, so this is integrity/robustness hardening (a malformed or self-inflicted reminder must not corrupt state or execute unintended code), not a privilege boundary.

## 16. Scale assumptions

One plist + one loaded launchd job per reminder. Sized for personal use (order tens, low hundreds) — no bound is enforced. This is a conscious tradeoff: thousands of simultaneous agents would degrade launchd and the list/reconcile scans, which is out of scope for this project.

## 17. Open considerations (resolved defaults)

- **Target Raycast channel:** Raycast 2.0 Beta (bundle id `com.raycast-x.macos`, URL scheme `raycast-x://`), per explicit user requirement. Stable Raycast v1 (`com.raycast.macos`, `raycast://`) was used for the earlier proof-of-concept deep-link test and is not the primary target.
- **GA rename risk:** Beta apps commonly drop the "beta"/"x" qualifier at general availability — bundle id and URL scheme may change when Raycast 2.0 exits beta, silently breaking every already-scheduled plist's deep link. No mitigation beyond documenting the risk; revisit when 2.0 ships.
- **`terminal-notifier` missing:** hard-error with `brew install terminal-notifier` guidance rather than silent fallback.
- **First-run deep-link approval:** a manual, one-time "Always Allow" grant in Raycast is required and cannot be scripted; documented as a setup step (§10.2).
- **`open` auto-launch from fully-quit Raycast:** not empirically verified (§4) — treated as an open risk, not a proven-safe path.
- **Timezone:** local time only (Mac-only scope).
