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
