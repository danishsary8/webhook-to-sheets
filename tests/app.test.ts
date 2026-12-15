import { Writable } from "node:stream";
import { pino } from "pino";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { AppConfig, FormConfig } from "../src/config.js";
import { SheetsError } from "../src/sheets.js";
import { FakeWriter } from "./fakeWriter.js";
import { SECRET, makeForm } from "./helpers.js";

const now = () => new Date("2026-12-15T10:00:00Z");
const silent = pino({ level: "silent" });

function setup(forms: FormConfig[] = [makeForm()], rateLimitPerMinute = 1000) {
  const writer = new FakeWriter();
  const config: AppConfig = { forms: new Map(forms.map((f) => [f.id, f])) };
  const app = createApp({ config, writer, logger: silent, now, rateLimitPerMinute });
  return { app, writer };
}

function expectError(res: request.Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({ ok: false, error: { code, message: expect.any(String) } });
  expect(res.body.error.message.length).toBeGreaterThan(0);
}

const valid = { name: "Ali", email: "ali@example.com", message: "Hi" };

describe("GET /health", () => {
  it("returns ok", async () => {
    const res = await request(setup().app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe("POST /webhook/:formId success", () => {
  it("JSON with header secret → 201 and writes the row", async () => {
    const { app, writer } = setup();
    const res = await request(app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send(valid);
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ ok: true, formId: "contact", updatedRange: "'Leads'!A2:E2" });
    expect(writer.rows).toEqual([
      {
        spreadsheetId: "sheet-123",
        sheetName: "Leads",
        row: ["2026-12-15T10:00:00.000Z", "Ali", "ali@example.com", "Hi", ""],
      },
    ]);
  });

  it("form-encoded with ?key= → 201", async () => {
    const { app, writer } = setup();
    const res = await request(app)
      .post(`/webhook/contact?key=${SECRET}`)
      .type("form")
      .send("name=Ali&email=ali%40example.com&message=Hi");
    expect(res.status).toBe(201);
    expect(writer.rows[0]!.row).toEqual(["2026-12-15T10:00:00.000Z", "Ali", "ali@example.com", "Hi", ""]);
  });

  it("form-encoded repeated keys are joined", async () => {
    const { app, writer } = setup([makeForm({ fields: ["email", "interests"] })]);
    await request(app)
      .post(`/webhook/contact?key=${SECRET}`)
      .type("form")
      .send("email=a%40x.com&interests=a&interests=b")
      .expect(201);
    expect(writer.rows[0]!.row[2]).toBe("a, b");
  });

  it("form-encoded with redirectUrl → 303 to it", async () => {
    const { app, writer } = setup([makeForm({ redirectUrl: "https://example.com/thanks" })]);
    const res = await request(app)
      .post(`/webhook/contact?key=${SECRET}`)
      .type("form")
      .send("email=ali%40example.com");
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe("https://example.com/thanks");
    expect(writer.rows).toHaveLength(1);
  });

  it("JSON with redirectUrl still → 201 JSON", async () => {
    const { app } = setup([makeForm({ redirectUrl: "https://example.com/thanks" })]);
    const res = await request(app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send(valid);
    expect(res.status).toBe(201);
    expect(res.body.ok).toBe(true);
  });

  it("header secret wins over a wrong ?key=", async () => {
    const { app } = setup();
    await request(app).post("/webhook/contact?key=wrong").set("X-Webhook-Secret", SECRET).send(valid).expect(201);
  });

  it("accepts JSON with a charset", async () => {
    const { app } = setup();
    await request(app)
      .post("/webhook/contact")
      .set("X-Webhook-Secret", SECRET)
      .set("Content-Type", "application/json; charset=utf-8")
      .send(JSON.stringify(valid))
      .expect(201);
  });
});

describe("POST /webhook/:formId errors", () => {
  it("unknown form → 404 FORM_NOT_FOUND", async () => {
    const res = await request(setup().app).post("/webhook/nope").set("X-Webhook-Secret", SECRET).send(valid);
    expectError(res, 404, "FORM_NOT_FOUND");
  });

  it.each(["__proto__", "constructor", "toString"])("/webhook/%s → 404", async (id) => {
    const res = await request(setup().app).post(`/webhook/${id}`).set("X-Webhook-Secret", SECRET).send(valid);
    expectError(res, 404, "FORM_NOT_FOUND");
  });

  it("no secret → 401", async () => {
    const { app, writer } = setup();
    expectError(await request(app).post("/webhook/contact").send(valid), 401, "UNAUTHORIZED");
    expect(writer.rows).toHaveLength(0);
  });

  it("wrong secret → 401", async () => {
    const res = await request(setup().app).post("/webhook/contact").set("X-Webhook-Secret", "wrong").send(valid);
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("?key=a&key=b → 401", async () => {
    const res = await request(setup().app).post("/webhook/contact?key=a&key=b").send(valid);
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("?key=<secret>&key=<secret> → 401", async () => {
    const res = await request(setup().app).post(`/webhook/contact?key=${SECRET}&key=${SECRET}`).send(valid);
    expectError(res, 401, "UNAUTHORIZED");
  });

  it("text/plain → 415", async () => {
    const res = await request(setup().app)
      .post("/webhook/contact")
      .set("X-Webhook-Secret", SECRET)
      .set("Content-Type", "text/plain")
      .send("hello");
    expectError(res, 415, "UNSUPPORTED_MEDIA_TYPE");
  });

  it("no content-type → 415", async () => {
    const res = await request(setup().app).post("/webhook/contact").set("X-Webhook-Secret", SECRET);
    expectError(res, 415, "UNSUPPORTED_MEDIA_TYPE");
  });

  it("malformed JSON → 400 VALIDATION_ERROR", async () => {
    const res = await request(setup().app)
      .post("/webhook/contact")
      .set("X-Webhook-Secret", SECRET)
      .set("Content-Type", "application/json")
      .send('{"email": ');
    expectError(res, 400, "VALIDATION_ERROR");
  });

  it("JSON array body → 400", async () => {
    const res = await request(setup().app)
      .post("/webhook/contact")
      .set("X-Webhook-Secret", SECRET)
      .set("Content-Type", "application/json")
      .send("[1,2]");
    expectError(res, 400, "VALIDATION_ERROR");
  });

  it("missing required → 400", async () => {
    const res = await request(setup().app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send({ name: "Ali" });
    expectError(res, 400, "VALIDATION_ERROR");
    expect(res.body.error.message).toContain("email");
  });

  it("body over 100kb → 413 PAYLOAD_TOO_LARGE", async () => {
    const res = await request(setup().app)
      .post("/webhook/contact")
      .set("X-Webhook-Secret", SECRET)
      .send({ email: "a@x.com", message: "x".repeat(110 * 1024) });
    expectError(res, 413, "PAYLOAD_TOO_LARGE");
  });

  it("writer fails with 403 → 502 SHEETS_ERROR with sharing message", async () => {
    const { app, writer } = setup();
    writer.failWith = new SheetsError(
      "Google Sheets refused the request. Check the spreadsheet id and that the sheet is shared with the service account email.",
      403,
    );
    const res = await request(app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send(valid);
    expectError(res, 502, "SHEETS_ERROR");
    expect(res.body.error.message).toMatch(/shared with the service account/);
  });

  it('writer throws plain Error → 500 "Something went wrong."', async () => {
    const { app, writer } = setup();
    writer.failWith = new Error("boom: internal detail");
    const res = await request(app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send(valid);
    expectError(res, 500, "INTERNAL_ERROR");
    expect(res.body.error.message).toBe("Something went wrong.");
  });

  it("with trustProxy false, a spoofed X-Forwarded-For does not get a fresh rate limit", async () => {
    const writer = new FakeWriter();
    const config: AppConfig = { forms: new Map([["contact", makeForm()]]) };
    const app = createApp({ config, writer, logger: silent, now, rateLimitPerMinute: 1, trustProxy: false });
    const send = (ip: string) =>
      request(app).post("/webhook/contact").set("X-Forwarded-For", ip).set("X-Webhook-Secret", SECRET).send(valid);
    await send("1.1.1.1").expect(201);
    expectError(await send("2.2.2.2"), 429, "RATE_LIMITED");
  });

  it("logs Google's detail for a 502 so the operator can fix it", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const writer = new FakeWriter();
    writer.failWith = new SheetsError("Google Sheets request failed.", 400, "Unable to parse range: Leads!A1");
    const config: AppConfig = { forms: new Map([["contact", makeForm()]]) };
    const app = createApp({ config, writer, logger: pino({ level: "info" }, stream), now });
    const res = await request(app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send(valid);
    expect(res.status).toBe(502);
    expect(res.body.error.message).not.toContain("Unable to parse range");
    expect(lines.join("\n")).toContain("Unable to parse range");
  });

  it("rate limit: third request in a minute → 429 RATE_LIMITED", async () => {
    const { app } = setup([makeForm()], 2);
    const send = () => request(app).post("/webhook/contact").set("X-Webhook-Secret", SECRET).send(valid);
    await send().expect(201);
    await send().expect(201);
    expectError(await send(), 429, "RATE_LIMITED");
  });

  it("unknown route → 404 NOT_FOUND", async () => {
    expectError(await request(setup().app).get("/nothing-here"), 404, "NOT_FOUND");
  });

  it("GET on a webhook URL → 404 NOT_FOUND", async () => {
    expectError(await request(setup().app).get("/webhook/contact"), 404, "NOT_FOUND");
  });
});

describe("CORS", () => {
  const corsForm = makeForm({ allowedOrigins: ["https://shop.example.com"] });

  it("preflight from allowed origin → 204 with allow headers", async () => {
    const res = await request(setup([corsForm]).app)
      .options("/webhook/contact")
      .set("Origin", "https://shop.example.com")
      .set("Access-Control-Request-Method", "POST");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("https://shop.example.com");
    expect(res.headers["access-control-allow-methods"]).toBe("POST, OPTIONS");
    expect(res.headers["access-control-allow-headers"]).toBe("Content-Type, X-Webhook-Secret");
    expect(res.headers.vary).toMatch(/Origin/);
  });

  it("preflight from other origin → no Access-Control-Allow-Origin", async () => {
    const res = await request(setup([corsForm]).app)
      .options("/webhook/contact")
      .set("Origin", "https://evil.example.com")
      .set("Access-Control-Request-Method", "POST");
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("POST from allowed origin gets the CORS header", async () => {
    const res = await request(setup([corsForm]).app)
      .post("/webhook/contact")
      .set("Origin", "https://shop.example.com")
      .set("X-Webhook-Secret", SECRET)
      .send(valid);
    expect(res.status).toBe(201);
    expect(res.headers["access-control-allow-origin"]).toBe("https://shop.example.com");
  });

  it("form without allowedOrigins sends no CORS header", async () => {
    const res = await request(setup().app)
      .post("/webhook/contact")
      .set("Origin", "https://shop.example.com")
      .set("X-Webhook-Secret", SECRET)
      .send(valid);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("logging", () => {
  it("logs form id and status but never the secret or submitted data", async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, done) {
        lines.push(String(chunk));
        done();
      },
    });
    const writer = new FakeWriter();
    const config: AppConfig = { forms: new Map([["contact", makeForm()]]) };
    const app = createApp({ config, writer, logger: pino({ level: "info" }, stream), now });
    await request(app)
      .post(`/webhook/contact?key=${SECRET}`)
      .set("X-Webhook-Secret", SECRET)
      .send({ ...valid, email: "private@example.com" })
      .expect(201);
    const output = lines.join("\n");
    expect(output).toContain('"formId":"contact"');
    expect(output).toContain('"status":201');
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain("private@example.com");
  });
});
