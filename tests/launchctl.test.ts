import { describe, it, expect } from "vitest";
import { bootstrap, bootout, guiDomain } from "../src/lib/launchctl";

describe("launchctl wrappers", () => {
  it("bootstrap calls launchctl with gui domain + plist path, no shell", () => {
    const calls: Array<[string, string[]]> = [];
    bootstrap("/Users/me/Library/LaunchAgents/foo.plist", (f, a) => { calls.push([f, a]); }, 501);
    expect(calls).toEqual([["launchctl", ["bootstrap", "gui/501", "/Users/me/Library/LaunchAgents/foo.plist"]]]);
  });

  it("bootout derives the label from a UUID id", () => {
    const calls: Array<[string, string[]]> = [];
    const id = "11111111-1111-4111-8111-111111111111";
    bootout(id, (f, a) => { calls.push([f, a]); }, 501);
    expect(calls).toEqual([["launchctl", ["bootout", `gui/501/dev.andreimuntean.raycastreminder.${id}`]]]);
  });

  it("bootout rejects a non-UUID id", () => {
    expect(() => bootout("../evil", () => {}, 501)).toThrow();
  });

  it("guiDomain uses the current uid by default", () => {
    expect(guiDomain(501)).toBe("gui/501");
  });
});
