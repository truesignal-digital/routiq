import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { base32, matchTotp, newTotpSecret, openSecret, otpauthUri, sealSecret, totpCode, totpStep } from "./totp.js";

/** RFC 6238 appendix B, SHA-1. The RFC prints eight digits; an app shows the last six. */
const RFC_SECRET = Buffer.from("12345678901234567890");

describe("authenticator codes", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("matches the published code at second %i", (seconds, code) => {
    expect(totpCode(RFC_SECRET, totpStep(new Date(seconds * 1000)))).toBe(code);
  });

  it("writes a secret the way authenticator apps read it", () => {
    // RFC 4648 section 10, padding dropped.
    expect(["f", "fo", "foo", "foob", "fooba", "foobar"].map((text) => base32(Buffer.from(text)))).toEqual([
      "MY",
      "MZXQ",
      "MZXW6",
      "MZXW6YQ",
      "MZXW6YTB",
      "MZXW6YTBOI",
    ]);
    expect(otpauthUri("linus", RFC_SECRET)).toBe(
      "otpauth://totp/ROUTIQ%20Platform:linus?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=ROUTIQ%20Platform",
    );
  });

  it("accepts a phone one step off and no further", () => {
    const at = new Date("2026-12-25T10:00:10Z");
    const now = totpStep(at);
    const steps = [-2, -1, 0, 1, 2].map((drift) => matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now + drift), at, null));
    expect(steps).toEqual([null, now - 1, now, now + 1, null]);
  });

  it("refuses the last accepted code and any older one", () => {
    const at = new Date("2026-12-25T10:00:10Z");
    const now = totpStep(at);
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now), at, now)).toBeNull();
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now - 1), at, now)).toBeNull();
    expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, now + 1), at, now)).toBe(now + 1);
  });
});

describe("a stored authenticator secret", () => {
  const key = randomBytes(32);
  const operatorId = randomUUID();

  it("opens with its key and account only", () => {
    const secret = newTotpSecret();
    const stored = sealSecret(key, operatorId, secret);
    expect(stored).not.toContain(base32(secret));
    expect(openSecret(key, operatorId, stored)).toEqual(secret);
    expect(() => openSecret(randomBytes(32), operatorId, stored)).toThrow();
    expect(() => openSecret(key, randomUUID(), stored)).toThrow();
  });
});
