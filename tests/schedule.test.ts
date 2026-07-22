import { describe, it, expect, afterEach } from "vitest";
import { rmSync } from "node:fs";
import { SUPPORT_DIR } from "../src/lib/paths";
import { readStore, mutateStore } from "../src/lib/store";
import { buildFireDeepLink } from "../src/lib/deeplink";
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

describe("programArgsFor", () => {
  it("opens the fire-reminder deep link for the given id — no recurrence/text needed (S1/S2)", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(programArgsFor(id)).toEqual(["/usr/bin/open", buildFireDeepLink(id)]);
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
