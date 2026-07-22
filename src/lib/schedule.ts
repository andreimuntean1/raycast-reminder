import { randomUUID } from "node:crypto";
import { writeFileSync, mkdirSync, rmSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import { plistPathFor, labelFor, STORE_PATH } from "./paths";
import { mutateStore, readStore, removeReminder } from "./store";
import { withLock } from "./lock";
import { buildPlist, calendarForOneTime, calendarForRecurrence } from "./plist";
import { bootstrap as realBootstrap, bootout as realBootout } from "./launchctl";
import { buildFireDeepLink } from "./deeplink";
import { resolveTerminalNotifier } from "./notifier";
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
    // reconcile runs inside the same Raycast process as everything else — it
    // is never spawned by launchd, so it can call terminal-notifier directly.
    execFileSync(resolveTerminalNotifier(), ["-title", "Reminder (missed)", "-message", text, "-sound", "default"]);
  },
  checkNotifier: () => { resolveTerminalNotifier(); }, // throws a friendly error if missing
};

function merge(deps?: Partial<Deps>): Deps {
  return { ...realDeps, ...(deps ?? {}) };
}

export function programArgsFor(id: string): string[] {
  return ["/usr/bin/open", buildFireDeepLink(id)];
}

export async function createReminder(parsed: ParseResult, depsIn?: Partial<Deps>): Promise<Reminder> {
  const deps = merge(depsIn);
  deps.checkNotifier(); // fail fast in the extension, not silently at fire time
  const id = randomUUID();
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
    programArgs: programArgsFor(id),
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
