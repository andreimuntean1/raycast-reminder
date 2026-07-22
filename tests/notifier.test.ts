import { describe, it, expect } from "vitest";
import { resolveTerminalNotifier } from "../src/lib/notifier";

describe("resolveTerminalNotifier", () => {
  it("returns the first candidate path that exists", () => {
    // Use a fake candidate list so the test doesn't depend on whether
    // terminal-notifier is actually installed on the machine running it.
    const fakeExisting = __filename; // any real file on disk
    expect(resolveTerminalNotifier([fakeExisting, "/does/not/exist"])).toBe(fakeExisting);
  });

  it("throws a friendly, actionable error when nothing is found", () => {
    const alwaysMiss = () => { throw new Error("not found"); };
    expect(() => resolveTerminalNotifier(["/definitely/not/here"], alwaysMiss))
      .toThrow(/brew install terminal-notifier/);
  });
});
