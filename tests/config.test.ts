import { describe, expect, it } from "vitest";
import { parseFormsConfig, parseTrustProxy } from "../src/config.js";

const SECRET = "s".repeat(16);

function form(overrides: Record<string, unknown> = {}) {
  return {
    spreadsheetId: "sheet-123",
    sheetName: "Leads",
    secretEnv: "CONTACT_SECRET",
    fields: ["name", "email"],
    required: ["email"],
    ...overrides,
  };
}

function parse(f: Record<string, unknown>, env: Record<string, string> = { CONTACT_SECRET: SECRET }, id = "contact") {
  return parseFormsConfig({ forms: { [id]: f } }, env);
}

describe("parseFormsConfig", () => {
  it("parses a valid form and resolves secretEnv", () => {
    const config = parse(form());
    const contact = config.forms.get("contact")!;
    expect(contact.secret).toBe(SECRET);
    expect(contact.id).toBe("contact");
    expect(contact.fields).toEqual(["name", "email"]);
    expect(contact.required).toEqual(["email"]);
    expect(contact.allowedOrigins).toEqual([]);
  });

  it("accepts an inline secret", () => {
    const { secretEnv: _drop, ...rest } = form();
    const config = parse({ ...rest, secret: SECRET }, {});
    expect(config.forms.get("contact")!.secret).toBe(SECRET);
  });

  it("rejects unknown keys", () => {
    expect(() => parse(form({ colour: "red" }))).toThrow();
  });

  it("rejects duplicate fields", () => {
    expect(() => parse(form({ fields: ["name", "name"], required: [] }))).toThrow(/duplicate/i);
  });

  it.each(["timestamp", "extra"])('rejects reserved field name "%s"', (name) => {
    expect(() => parse(form({ fields: ["name", name], required: [] }))).toThrow(/reserved/i);
  });

  it("rejects required field not in fields", () => {
    expect(() => parse(form({ required: ["phone"] }))).toThrow(/phone/);
  });

  it("rejects secret shorter than 16", () => {
    expect(() => parse(form(), { CONTACT_SECRET: "short" })).toThrow(/16/);
  });

  it("rejects both secret and secretEnv", () => {
    expect(() => parse(form({ secret: SECRET }))).toThrow();
  });

  it("rejects neither secret nor secretEnv", () => {
    const { secretEnv: _drop, ...rest } = form();
    expect(() => parse(rest, {})).toThrow();
  });

  it("rejects missing secretEnv variable", () => {
    expect(() => parse(form(), {})).toThrow(/CONTACT_SECRET/);
  });

  it('rejects bad formId "has space"', () => {
    expect(() => parse(form(), { CONTACT_SECRET: SECRET }, "has space")).toThrow();
  });

  it("rejects a non-http redirectUrl", () => {
    expect(() => parse(form({ redirectUrl: "javascript:alert(1)" }))).toThrow();
  });

  it("rejects an allowedOrigins entry that is not a bare origin", () => {
    expect(() => parse(form({ allowedOrigins: ["https://example.com/path"] }))).toThrow();
  });

  it("forms map does not match prototype keys", () => {
    const config = parse(form());
    expect(config.forms.get("__proto__")).toBeUndefined();
    expect(config.forms.get("constructor")).toBeUndefined();
  });

  it("rejects a config with no forms object", () => {
    expect(() => parseFormsConfig({}, {})).toThrow();
  });
});

describe("parseTrustProxy", () => {
  it("defaults to 1 (one proxy, like Cloud Run)", () => expect(parseTrustProxy(undefined)).toBe(1));
  it.each([["false", false], ["0", false], ["true", true], ["2", 2], ["loopback", "loopback"]])(
    "%s → %s",
    (input, expected) => expect(parseTrustProxy(input)).toBe(expected),
  );
});
