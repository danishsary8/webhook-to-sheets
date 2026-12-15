import type { FormConfig } from "../src/config.js";

export const SECRET = "s".repeat(16);

export function makeForm(overrides: Partial<FormConfig> = {}): FormConfig {
  return {
    id: "contact",
    spreadsheetId: "sheet-123",
    sheetName: "Leads",
    secret: SECRET,
    fields: ["name", "email", "message"],
    required: ["email"],
    allowedOrigins: [],
    ...overrides,
  };
}
