import { sheets } from "@googleapis/sheets";
import { GoogleAuth } from "google-auth-library";
import type { CellValue } from "./row.js";

type Env = Record<string, string | undefined>;

/** Where rows go. The app only talks to this interface, so tests can use a fake. */
export interface SheetWriter {
  appendRow(spreadsheetId: string, sheetName: string, row: CellValue[]): Promise<{ updatedRange: string }>;
  setHeaders(spreadsheetId: string, sheetName: string, headers: string[]): Promise<void>;
}

/** A Google Sheets failure. Only the HTTP status is kept; Google's own message never reaches callers. */
export class SheetsError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "SheetsError";
  }
}

const REQUEST_TIMEOUT_MS = 10_000;
const SCOPES = ["https://www.googleapis.com/auth/spreadsheets"];

/** Sheet (tab) names must be quoted in A1 ranges; a ' inside the name is doubled. */
export function quoteSheetName(name: string): string {
  return `'${name.replaceAll("'", "''")}'`;
}

/** Reads a service-account key from GOOGLE_SERVICE_ACCOUNT_JSON (raw JSON or base64). */
export function loadCredentials(env: Env): Record<string, unknown> | undefined {
  const value = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!value) return undefined;
  const text = value.startsWith("{") ? value : Buffer.from(value, "base64").toString("utf8");
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to the readable error below
  }
  throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON (or base64-encoded JSON)");
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const e = error as { status?: unknown; code?: unknown; response?: { status?: unknown } };
  for (const candidate of [e.status, e.response?.status, e.code]) {
    if (typeof candidate === "number") return candidate;
  }
  return undefined;
}

function toSheetsError(error: unknown): SheetsError {
  const status = statusOf(error);
  if (status === 403 || status === 404) {
    return new SheetsError(
      "Google Sheets refused the request. Check the spreadsheet id and that the sheet is shared with the service account email.",
      status,
    );
  }
  return new SheetsError("Google Sheets request failed.", status);
}

/** The small part of the Google Sheets client this app uses. */
export interface SheetsValuesClient {
  spreadsheets: {
    values: {
      append(params: Record<string, unknown>, options: unknown): Promise<{ data: unknown }>;
      update(params: Record<string, unknown>, options: unknown): Promise<{ data: unknown }>;
    };
  };
}

/** Builds a SheetWriter on top of a Sheets client (real or fake). */
export function createSheetWriterFromClient(client: SheetsValuesClient): SheetWriter {
  const options = { timeout: REQUEST_TIMEOUT_MS };
  return {
    async appendRow(spreadsheetId, sheetName, row) {
      try {
        const response = await client.spreadsheets.values.append(
          {
            spreadsheetId,
            range: `${quoteSheetName(sheetName)}!A1`,
            valueInputOption: "RAW",
            insertDataOption: "INSERT_ROWS",
            requestBody: { values: [row] },
          },
          options,
        );
        const data = response.data as { updates?: { updatedRange?: string } } | undefined;
        return { updatedRange: data?.updates?.updatedRange ?? "" };
      } catch (error) {
        throw toSheetsError(error);
      }
    },
    async setHeaders(spreadsheetId, sheetName, headers) {
      try {
        await client.spreadsheets.values.update(
          {
            spreadsheetId,
            range: `${quoteSheetName(sheetName)}!A1`,
            valueInputOption: "RAW",
            requestBody: { values: [headers] },
          },
          options,
        );
      } catch (error) {
        throw toSheetsError(error);
      }
    },
  };
}

/**
 * The real writer. Credentials come from GOOGLE_SERVICE_ACCOUNT_JSON, or else
 * Google's standard lookup (GOOGLE_APPLICATION_CREDENTIALS, or the Cloud Run identity).
 */
export function createGoogleSheetWriter(env: Env = process.env): SheetWriter {
  const credentials = loadCredentials(env);
  const auth = new GoogleAuth({ scopes: SCOPES, ...(credentials ? { credentials } : {}) });
  const client = sheets({ version: "v4", auth });
  return createSheetWriterFromClient(client as unknown as SheetsValuesClient);
}
