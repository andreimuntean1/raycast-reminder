import { describe, it, expect } from "vitest";
import { buildFireDeepLink } from "../src/lib/deeplink";

const ID = "11111111-1111-4111-8111-111111111111";

describe("buildFireDeepLink", () => {
  it("builds a raycast-x deep link carrying only the id", () => {
    const url = buildFireDeepLink(ID);
    expect(url.startsWith("raycast-x://extensions/andreimuntean/raycast-reminder/fire-reminder?arguments=")).toBe(true);
    const encoded = url.split("arguments=")[1];
    expect(JSON.parse(decodeURIComponent(encoded))).toEqual({ id: ID });
  });

  it("includes a missed flag when requested", () => {
    const url = buildFireDeepLink(ID, { missed: true });
    const encoded = url.split("arguments=")[1];
    expect(JSON.parse(decodeURIComponent(encoded))).toEqual({ id: ID, missed: "1" });
  });

  it("never embeds raw reminder text — only a UUID id (S1/S2)", () => {
    const url = buildFireDeepLink(ID);
    expect(url).not.toContain(" "); // a URL built from only fixed strings + a UUID has no spaces
  });
});
