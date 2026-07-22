import { describe, it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlist } from "../src/lib/plist";

describe("plutil lint", () => {
  it("emits a plist macOS accepts, even with hostile text", () => {
    const xml = buildPlist({
      label: "dev.andreimuntean.raycastreminder.11111111-1111-4111-8111-111111111111",
      programArgs: ["/x/Reminder", "--", "</string><key>Evil</key><string>1"],
      calendar: { Hour: 8, Minute: 0 },
    });
    const p = join(tmpdir(), `rr-lint-${process.pid}.plist`);
    writeFileSync(p, xml, "utf8");
    try {
      const out = execFileSync("plutil", ["-lint", p], { encoding: "utf8" });
      expect(out).toContain("OK");
    } finally {
      rmSync(p, { force: true });
    }
  });
});
