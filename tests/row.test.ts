import { describe, expect, it } from "vitest";
import { ApiError } from "../src/errors.js";
import { buildRow, headerRow } from "../src/row.js";
import { makeForm } from "./helpers.js";

const now = new Date("2026-12-15T10:00:00Z");
const form = makeForm();

function expectValidationError(fn: () => unknown, text?: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(400);
    expect((error as ApiError).code).toBe("VALIDATION_ERROR");
    if (text) expect((error as ApiError).message).toContain(text);
    return;
  }
  throw new Error("expected buildRow to throw");
}

describe("buildRow", () => {
  it("orders fields and adds timestamp", () => {
    const row = buildRow(form, { message: "Hi", email: "a@x.com", name: "Ali" }, now);
    expect(row).toEqual(["2026-12-15T10:00:00.000Z", "Ali", "a@x.com", "Hi", ""]);
  });

  it("puts unknown fields in extra", () => {
    const row = buildRow(form, { email: "a@x.com", utm: "fb" }, now);
    expect(row.at(-1)).toBe('{"utm":"fb"}');
  });

  it("joins arrays", () => {
    const f = makeForm({ fields: ["email", "interests"] });
    const row = buildRow(f, { email: "a@x.com", interests: ["a", "b"] }, now);
    expect(row[2]).toBe("a, b");
  });

  it('keeps "+923001234567" and "=1+1" as exact strings', () => {
    const row = buildRow(form, { email: "a@x.com", name: "+923001234567", message: "=1+1" }, now);
    expect(row[1]).toBe("+923001234567");
    expect(row[3]).toBe("=1+1");
  });

  it("keeps numbers and booleans, turns null into empty and objects into JSON", () => {
    const f = makeForm({ fields: ["email", "age", "ok", "none", "meta"] });
    const row = buildRow(f, { email: "a@x.com", age: 30, ok: true, none: null, meta: { a: 1 } }, now);
    expect(row.slice(1, 6)).toEqual(["a@x.com", 30, true, "", '{"a":1}']);
  });

  it('missing field becomes ""', () => {
    const row = buildRow(form, { email: "a@x.com" }, now);
    expect(row).toEqual(["2026-12-15T10:00:00.000Z", "", "a@x.com", "", ""]);
  });

  it("rejects missing required", () => {
    expectValidationError(() => buildRow(form, { name: "Ali" }, now), "email");
  });

  it("rejects whitespace-only required", () => {
    expectValidationError(() => buildRow(form, { email: "   " }, now), "email");
  });

  it.each([[[]], [null], ["x"], [42]])("rejects non-object body %j", (body) => {
    expectValidationError(() => buildRow(form, body, now));
  });

  it("rejects value over 50000 chars", () => {
    expectValidationError(() => buildRow(form, { email: "a@x.com", message: "x".repeat(50001) }, now), "message");
  });

  it("accepts a value of exactly 50000 chars", () => {
    const row = buildRow(form, { email: "a@x.com", message: "x".repeat(50000) }, now);
    expect(String(row[3]).length).toBe(50000);
  });

  it("rejects an extra column over 50000 chars", () => {
    expectValidationError(() => buildRow(form, { email: "a@x.com", other: "x".repeat(50000) }, now), "extra");
  });

  it("handles a body key named __proto__ without crashing", () => {
    const body = JSON.parse('{"email":"a@x.com","__proto__":{"x":1}}');
    const row = buildRow(form, body, now);
    expect(row.at(-1)).toBe('{"__proto__":{"x":1}}');
  });
});

describe("headerRow", () => {
  it("lists timestamp, fields and extra", () => {
    expect(headerRow(form)).toEqual(["timestamp", "name", "email", "message", "extra"]);
  });
});
