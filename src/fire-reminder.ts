import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import type { LaunchProps } from "@raycast/api";
import { readStore, removeReminder } from "./lib/store";
import { bootout } from "./lib/launchctl";
import { plistPathFor, isUuid } from "./lib/paths";
import { resolveTerminalNotifier } from "./lib/notifier";

export default async function Command(props: LaunchProps<{ arguments: Arguments.FireReminder }>) {
  const { id, missed } = props.arguments;
  if (!isUuid(id)) return; // S4: refuse to act on a malformed id

  const reminder = readStore().reminders.find((r) => r.id === id);
  if (!reminder) return; // already cleaned up (e.g. by reconcile) — no-op, avoids a double-fire

  const binary = resolveTerminalNotifier();
  execFileSync(binary, [
    "-title", missed ? "Reminder (missed)" : "Reminder",
    "-message", reminder.text,
    "-sound", "default",
  ]); // S2: arg array, no shell; reminder text is data only

  if (reminder.recurrence === null) {
    try { bootout(id); } catch { /* agent may already be gone */ }
    try { rmSync(plistPathFor(id), { force: true }); } catch { /* ignore */ }
    await removeReminder(id);
  }
}
