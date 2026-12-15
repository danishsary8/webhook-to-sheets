import { describe, expect, it } from "vitest";
import { secretMatches } from "../src/auth.js";

const SECRET = "s".repeat(16);

describe("secretMatches", () => {
  it("true for equal", () => expect(secretMatches(SECRET, SECRET)).toBe(true));
  it("false for different", () => expect(secretMatches("t".repeat(16), SECRET)).toBe(false));
  it("false for different length", () => expect(secretMatches("s", SECRET)).toBe(false));
  it("false for undefined", () => expect(secretMatches(undefined, SECRET)).toBe(false));
  it("false for empty string", () => expect(secretMatches("", SECRET)).toBe(false));
  it('false for array ["a","b"]', () => expect(secretMatches(["a", "b"], SECRET)).toBe(false));
  it("false for an array holding the secret", () => expect(secretMatches([SECRET], SECRET)).toBe(false));
});
