import { createHash, timingSafeEqual } from "node:crypto";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time secret check. Hashing first makes both sides the same length,
 * so the comparison time does not reveal the secret's length either.
 */
export function secretMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== "string" || provided === "") return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}
