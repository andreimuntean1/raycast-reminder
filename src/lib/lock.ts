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
