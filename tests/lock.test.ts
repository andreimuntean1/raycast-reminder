import { describe, it, expect, afterEach } from "vitest";
import { rmSync, existsSync } from "node:fs";
import { LOCK_PATH } from "../src/lib/paths";
import { withLock } from "../src/lib/lock";

afterEach(() => { try { rmSync(LOCK_PATH, { recursive: true, force: true }); } catch {} });

describe("withLock", () => {
  it("serializes concurrent critical sections", async () => {
    const order: string[] = [];
    const slow = withLock(async () => { order.push("a-start"); await new Promise(r => setTimeout(r, 40)); order.push("a-end"); });
    const fast = withLock(async () => { order.push("b-start"); order.push("b-end"); });
    await Promise.all([slow, fast]);
    // b must not start until a has ended
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  it("releases the lock even when fn throws", async () => {
    await expect(withLock(() => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(existsSync(LOCK_PATH)).toBe(false);
  });
});
