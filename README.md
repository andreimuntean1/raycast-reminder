# Reminder

A personal [Raycast](https://raycast.com) extension for creating reminders in plain English — built around one goal: **the notification fires, every time.**

> Set it and forget it. `Call the dentist tomorrow at 9am` → a notification tomorrow at 9am. No lottery.

---

## Why this exists

Most Raycast reminder extensions schedule notifications through Raycast's **background refresh**. That mechanism is fundamentally non-deterministic — macOS decides when (or whether) to run the background command to save energy, timing drifts on battery, and the developer has no control over the fire moment. The result is reminders that sometimes arrive, sometimes don't.

This extension throws that model out. Scheduling is handed to **`launchd`**, the same OS-native scheduler macOS uses for its own timed work, and delivery goes through a small, signed notifier app that posts a **persistent alert** you can't miss.

| | Background-refresh extensions | **Reminder** |
|---|---|---|
| Scheduler | Raycast background refresh (best-effort) | `launchd` (exact wall-clock) |
| Fires while Raycast is quit | ✗ | ✓ |
| Fires after waking from sleep | Unreliable | ✓ (runs on wake) |
| Notification style | Vanishing banner | Persistent alert + sound |
| Survives Mac powered off | ✗ | ✓ *(fired on next open — see below)* |

## How it works

```
Create Reminder ──▶ parse natural language ──▶ write reminders.json
                                                        │
                                          generate one LaunchAgent per reminder
                                                        │
                                              launchctl bootstrap
                                                        │
                                              … at the scheduled time …
                                                        │
                              launchd ──▶ Reminder.app  ──▶ persistent notification
                                                        └──▶ one-time jobs self-clean
```

1. **Parse.** `chrono-node` reads absolute and relative times (`in 20 minutes`, `tomorrow 9am`); a small matcher reads recurrence (`every day at 8am`, `every weekday`).
2. **Persist.** Reminders live in a lock-guarded JSON file — the shared source of truth for both the extension and the notifier.
3. **Schedule.** Each reminder becomes one `launchd` LaunchAgent with a `StartCalendarInterval` set to the exact time.
4. **Fire.** At the scheduled moment `launchd` launches `Reminder.app`, which posts a persistent alert with sound. One-time reminders remove themselves afterward.

### Reliability model

`launchd` fires at the exact wall-clock time when the Mac is awake, and **runs missed jobs on wake** if the Mac was asleep. The only gap is a Mac that is fully **powered off** at the fire time — for that, opening the **Reminders** list runs a reconcile pass that fires anything missed and clears it. The primary path never depends on Raycast being open.

## Features

- 🗣️ **Natural language** — `Submit the report in 2 hours`, `Standup at 9:30`, `Pay rent on the 1st at 9am`.
- 🔁 **Recurring reminders** — daily, weekly, weekdays, monthly, hourly.
- 🔔 **Persistent notifications** — alert style with sound; set once and they stay on screen until dismissed.
- 📋 **Manage list** — see everything upcoming, sorted; delete or edit.
- 🧹 **Self-cleaning** — one-time reminders tear down their own scheduler entry after firing.
- 🎨 **Minimalist** — Phosphor icons, flat design, no gradients.

## Natural-language syntax

| You type | Result |
|---|---|
| `Call mom in 20 minutes` | once, 20 minutes from now |
| `Standup at 5pm` | once, today at 17:00 (or tomorrow if past) |
| `Dentist tomorrow at 9am` | once, tomorrow 09:00 |
| `Take pills every day at 8am` | daily at 08:00 |
| `Team sync every Monday at 9am` | weekly, Mondays 09:00 |
| `Commute every weekday at 8:30` | Mon–Fri at 08:30 |
| `Pay rent on the 1st at 9am` | monthly, the 1st at 09:00 |
| `Drink water every hour` | top of every hour |

Anything without a recognizable time is rejected with a hint; anything with a time but no recognized recurrence becomes a one-time reminder. The Create form shows a **live preview** of the interpreted time before you commit, so misreads are always visible.

## Requirements

- macOS
- [Raycast](https://raycast.com)
- **Xcode Command Line Tools** (`xcode-select --install`) — needed once to build the notifier app. The extension builds and ad-hoc signs it on first run.

## Setup

This is a personal, unpublished extension — install it in development mode:

```bash
git clone https://github.com/andreimuntean1/raycast-reminder.git
cd raycast-reminder
npm install
npm run dev      # imports the extension into Raycast
```

On first use the extension builds `Reminder.app` and requests notification permission. To guarantee reminders stay on screen:

**System Settings → Notifications → Reminder → set the alert style to _Alerts_** (not Banners).

## Security & robustness

Reminder text is treated as untrusted input, because it flows into a persisted `launchd` job, exec calls, and a shared file:

- **No plist injection** — plists are serialized by a library and lint-checked, never string-templated, so text can never inject scheduler keys.
- **No shell** — every subprocess uses arg-array execution; user text is passed only as trailing data, never in flag position.
- **Stable notification permission** — the notifier is rebuilt only when its source actually changes, so an ad-hoc re-sign never silently voids the granted permission.
- **Scoped deletes** — the notifier derives every path it removes from a validated UUID, never from a free-form field in the JSON file.
- **No lost updates** — every change to the store happens under a cross-process lock shared by the extension and the notifier.

All components run as your own user account; this is integrity hardening, not a privilege boundary.

## Development

```bash
npm test            # Vitest unit suite (parser, plist + injection, store/lock, schedule)
npm run test:watch  # watch mode
npx tsc --noEmit    # typecheck
npm run lint        # Raycast lint
```

Project layout:

```
src/
  create-reminder.tsx   Create command (NL field + live preview)
  reminders.tsx         List command (view / delete / edit)
  lib/                  parser · plist · store · lock · launchctl · install · schedule · reconcile
swift/
  Reminder.swift        Notifier: --prime, deliver, --oneshot self-clean
tests/                  Vitest suites
```

See [`SPEC.md`](./SPEC.md) for the full design and threat model, and [`PLAN.md`](./PLAN.md) for the task-by-task implementation plan.

## License

MIT
