import { describe, expect, it } from "vitest";
import { runHeaders } from "../src/cli/headers.js";
import type { AppConfig } from "../src/config.js";
import { SheetsError } from "../src/sheets.js";
import { FakeWriter } from "./fakeWriter.js";
import { makeForm } from "./helpers.js";

function setup() {
  const writer = new FakeWriter();
  const config: AppConfig = {
    forms: new Map([
      ["contact", makeForm()],
      ["orders", makeForm({ id: "orders", sheetName: "Orders" })],
    ]),
  };
  const logs: string[] = [];
  return { writer, config, logs, log: (msg: string) => logs.push(msg) };
}

describe("runHeaders", () => {
  it("writes timestamp, fields and extra for a known form", async () => {
    const { writer, config, logs, log } = setup();
    expect(await runHeaders("contact", { config, writer, log })).toBe(0);
    expect(writer.headers).toEqual([
      { spreadsheetId: "sheet-123", sheetName: "Leads", headers: ["timestamp", "name", "email", "message", "extra"] },
    ]);
    expect(logs.join("\n")).toContain("Leads");
  });

  it("prints usage when no form id is given", async () => {
    const { writer, config, logs, log } = setup();
    expect(await runHeaders(undefined, { config, writer, log })).toBe(1);
    expect(logs.join("\n")).toContain("npm run headers -- <formId>");
  });

  it("lists known ids for an unknown form", async () => {
    const { writer, config, logs, log } = setup();
    expect(await runHeaders("nope", { config, writer, log })).toBe(1);
    expect(logs.join("\n")).toContain("contact, orders");
  });

  it("returns 1 with the Google message when writing fails", async () => {
    const { writer, config, logs, log } = setup();
    writer.failWith = new SheetsError("Google Sheets refused the request.", 403, "The caller does not have permission");
    expect(await runHeaders("contact", { config, writer, log })).toBe(1);
    expect(logs.join("\n")).toContain("Google Sheets refused the request.");
    expect(logs.join("\n")).toContain("The caller does not have permission");
  });
});
