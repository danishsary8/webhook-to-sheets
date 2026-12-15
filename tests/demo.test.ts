import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AppConfig, FormConfig } from "../src/config.js";
import { parseDemoSettings } from "../src/demo.js";
import { FakeWriter } from "./fakeWriter.js";
import { SECRET, makeForm } from "./helpers.js";

const silent = pino({ level: "silent" });
const demoForm = makeForm({ id: "demo", fields: ["name", "email", "message"], required: ["name"] });

function setup(demo?: { formId: string; sheetUrl?: string }, forms: FormConfig[] = [demoForm]) {
  const config: AppConfig = { forms: new Map(forms.map((f) => [f.id, f])) };
  return createApp({ config, writer: new FakeWriter(), logger: silent, ...(demo ? { demo } : {}) });
}

describe("GET /demo", () => {
  it("is 404 NOT_FOUND when the demo is not turned on", async () => {
    const res = await request(setup()).get("/demo");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  it("serves an HTML page with a labelled input for every field", async () => {
    const res = await request(setup({ formId: "demo" })).get("/demo");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    for (const field of ["name", "email", "message"]) {
      expect(res.text).toContain(`for="field-${field}"`);
      expect(res.text).toContain(`id="field-${field}"`);
    }
    expect(res.text).toMatch(/<textarea[^>]*id="field-message"/);
    expect(res.text).toMatch(/<input[^>]*id="field-name"[^>]*required/);
  });

  it("tells the page where to post and with which demo key", async () => {
    const res = await request(setup({ formId: "demo" })).get("/demo");
    expect(res.text).toContain('data-endpoint="/webhook/demo"');
    expect(res.text).toContain(`data-key="${SECRET}"`);
  });

  it("links to the demo sheet when a sheet URL is set", async () => {
    const url = "https://docs.google.com/spreadsheets/d/abc/edit";
    const res = await request(setup({ formId: "demo", sheetUrl: url })).get("/demo");
    expect(res.text).toContain(`href="${url}"`);
  });

  it("warns visitors that the demo sheet is public", async () => {
    const res = await request(setup({ formId: "demo" })).get("/demo");
    expect(res.text).toMatch(/public/i);
  });

  it("escapes field names in the HTML", async () => {
    const odd = makeForm({ id: "demo", fields: ['a"<b>'], required: [] });
    const res = await request(setup({ formId: "demo" }, [odd])).get("/demo");
    expect(res.text).not.toContain('a"<b>');
    expect(res.text).toContain("a&quot;&lt;b&gt;");
  });

  it("sends a Content-Security-Policy that allows only its own script", async () => {
    const res = await request(setup({ formId: "demo" })).get("/demo");
    expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  });

  it("serves the page script at /demo.js", async () => {
    const res = await request(setup({ formId: "demo" })).get("/demo.js");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/javascript/);
    expect(res.text).toContain("X-Webhook-Secret");
  });

  it("redirects / to /demo when the demo is on", async () => {
    const res = await request(setup({ formId: "demo" })).get("/");
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe("/demo");
  });

  it("refuses to start when the demo form id does not exist", () => {
    expect(() => setup({ formId: "missing" })).toThrow(/missing/);
  });
});

describe("parseDemoSettings", () => {
  it("is undefined when DEMO_FORM_ID is not set", () => {
    expect(parseDemoSettings({})).toBeUndefined();
  });

  it("reads the form id and sheet URL", () => {
    expect(
      parseDemoSettings({ DEMO_FORM_ID: "demo", DEMO_SHEET_URL: "https://docs.google.com/spreadsheets/d/x/edit" }),
    ).toEqual({ formId: "demo", sheetUrl: "https://docs.google.com/spreadsheets/d/x/edit" });
  });

  it("rejects a sheet URL that is not https", () => {
    expect(() => parseDemoSettings({ DEMO_FORM_ID: "demo", DEMO_SHEET_URL: "javascript:alert(1)" })).toThrow(
      /DEMO_SHEET_URL/,
    );
  });
});
