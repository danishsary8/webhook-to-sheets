import { describe, expect, it } from "vitest";
import { SheetsError, createSheetWriterFromClient, loadCredentials, quoteSheetName } from "../src/sheets.js";

describe("quoteSheetName", () => {
  it("quotes a plain name", () => expect(quoteSheetName("Leads")).toBe("'Leads'"));
  it("quotes a name with spaces", () => expect(quoteSheetName("My Tab")).toBe("'My Tab'"));
  it("doubles single quotes", () => expect(quoteSheetName("Ali's")).toBe("'Ali''s'"));
});

describe("loadCredentials", () => {
  const key = { type: "service_account", client_email: "bot@x.iam.gserviceaccount.com" };

  it("parses raw JSON", () => {
    expect(loadCredentials({ GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify(key) })).toEqual(key);
  });

  it("parses base64 JSON", () => {
    const b64 = Buffer.from(JSON.stringify(key)).toString("base64");
    expect(loadCredentials({ GOOGLE_SERVICE_ACCOUNT_JSON: b64 })).toEqual(key);
  });

  it("returns undefined when unset", () => {
    expect(loadCredentials({})).toBeUndefined();
  });

  it("throws a readable error on garbage", () => {
    expect(() => loadCredentials({ GOOGLE_SERVICE_ACCOUNT_JSON: "not json at all!" })).toThrow(
      /GOOGLE_SERVICE_ACCOUNT_JSON/,
    );
  });
});

type Call = { method: string; params: Record<string, unknown>; options: unknown };

function fakeClient(result: () => Promise<{ data: unknown }>) {
  const calls: Call[] = [];
  const values = {
    append: (params: Record<string, unknown>, options: unknown) => {
      calls.push({ method: "append", params, options });
      return result();
    },
    update: (params: Record<string, unknown>, options: unknown) => {
      calls.push({ method: "update", params, options });
      return result();
    },
  };
  return { calls, client: { spreadsheets: { values } } };
}

function googleError(status: number) {
  return Object.assign(new Error("secret google details: private_key=abc"), { status });
}

describe("createSheetWriterFromClient", () => {
  it("appends with RAW, INSERT_ROWS, a quoted range and a 10s timeout", async () => {
    const { calls, client } = fakeClient(async () => ({ data: { updates: { updatedRange: "'Leads'!A2:E2" } } }));
    const writer = createSheetWriterFromClient(client);
    const result = await writer.appendRow("sheet-1", "My Tab", ["t", "Ali"]);
    expect(result).toEqual({ updatedRange: "'Leads'!A2:E2" });
    expect(calls[0]).toEqual({
      method: "append",
      params: {
        spreadsheetId: "sheet-1",
        range: "'My Tab'!A1",
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: { values: [["t", "Ali"]] },
      },
      options: { timeout: 10000 },
    });
  });

  it("writes headers to A1 with RAW", async () => {
    const { calls, client } = fakeClient(async () => ({ data: {} }));
    await createSheetWriterFromClient(client).setHeaders("sheet-1", "Leads", ["timestamp", "extra"]);
    expect(calls[0]!.params).toEqual({
      spreadsheetId: "sheet-1",
      range: "'Leads'!A1",
      valueInputOption: "RAW",
      requestBody: { values: [["timestamp", "extra"]] },
    });
  });

  it.each([403, 404])("maps Google %i to a SheetsError about sharing, without Google's details", async (status) => {
    const { client } = fakeClient(async () => {
      throw googleError(status);
    });
    const error = await createSheetWriterFromClient(client)
      .appendRow("s", "Leads", ["x"])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SheetsError);
    expect((error as SheetsError).status).toBe(status);
    expect((error as SheetsError).message).toMatch(/shared with the service account/);
    expect((error as SheetsError).message).not.toMatch(/private_key/);
  });

  it("maps other failures to a generic SheetsError", async () => {
    const { client } = fakeClient(async () => {
      throw googleError(500);
    });
    const error = await createSheetWriterFromClient(client)
      .appendRow("s", "Leads", ["x"])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SheetsError);
    expect((error as SheetsError).message).toBe("Google Sheets request failed. Try again in a moment.");
  });

  it("maps a network error with no status to a generic SheetsError", async () => {
    const { client } = fakeClient(async () => {
      throw new Error("ECONNRESET");
    });
    const error = await createSheetWriterFromClient(client)
      .setHeaders("s", "Leads", ["x"])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SheetsError);
    expect((error as SheetsError).status).toBeUndefined();
  });

  it("keeps Google's message as server-only detail, not in the public message", async () => {
    const { client } = fakeClient(async () => {
      throw Object.assign(new Error("Requested entity was not found."), {
        status: 404,
        response: { status: 404, data: { error: { status: "NOT_FOUND" } } },
      });
    });
    const error = (await createSheetWriterFromClient(client)
      .appendRow("s", "Leads", ["x"])
      .catch((e: unknown) => e)) as SheetsError;
    expect(error.detail).toContain("Requested entity was not found.");
    expect(error.message).not.toContain("Requested entity");
  });

  it("explains a 400 bad range as a missing tab, naming it", async () => {
    const { client } = fakeClient(async () => {
      throw googleError400("Unable to parse range: 'My Tab'!A1");
    });
    const error = (await createSheetWriterFromClient(client)
      .appendRow("s", "My Tab", ["x"])
      .catch((e: unknown) => e)) as SheetsError;
    expect(error.status).toBe(400);
    expect(error.message).toMatch(/tab "My Tab" exists/);
  });

  it("explains a 403 from a disabled Sheets API", async () => {
    const { client } = fakeClient(async () => {
      throw Object.assign(
        new Error("Google Sheets API has not been used in project 123 before or it is disabled."),
        { status: 403 },
      );
    });
    const error = (await createSheetWriterFromClient(client)
      .appendRow("s", "Leads", ["x"])
      .catch((e: unknown) => e)) as SheetsError;
    expect(error.message).toMatch(/Sheets API is not enabled/);
  });

  it("points at credentials when there is no HTTP status, keeping the cause as detail", async () => {
    const { client } = fakeClient(async () => {
      throw new Error("ENOENT: no such file or directory, open './service-account.json'");
    });
    const error = (await createSheetWriterFromClient(client)
      .appendRow("s", "Leads", ["x"])
      .catch((e: unknown) => e)) as SheetsError;
    expect(error.message).toMatch(/credentials/);
    expect(error.detail).toContain("ENOENT");
  });
});

function googleError400(message: string) {
  return Object.assign(new Error(message), { status: 400 });
}

