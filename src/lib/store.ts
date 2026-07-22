import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { SUPPORT_DIR, STORE_PATH } from "./paths";
import type { Store } from "./types";
import { withLock } from "./lock";

// Always a fresh object with its own array — never share a mutable default,
// or a mutate on a missing store would corrupt it process-wide.
const emptyStore = (): Store => ({ version: 1, reminders: [] });

export function readStore(): Store {
  try {
    const raw = readFileSync(STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Store;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.reminders)) return emptyStore();
    return parsed;
  } catch {
    return emptyStore(); // missing or corrupt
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
