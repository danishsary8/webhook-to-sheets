import type { FormConfig } from "./config.js";
import { ApiError } from "./errors.js";

export type CellValue = string | number | boolean;

/** Google Sheets refuses cells longer than this. */
export const MAX_CELL_LENGTH = 50_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toCell(value: unknown): CellValue {
  if (value === null || value === undefined) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => String(toCell(item))).join(", ");
  return JSON.stringify(value);
}

function checkLength(name: string, value: CellValue): void {
  if (typeof value === "string" && value.length > MAX_CELL_LENGTH) {
    throw new ApiError(400, "VALIDATION_ERROR", `Field "${name}" is longer than ${MAX_CELL_LENGTH} characters`);
  }
}

/** The header row for a form's sheet: timestamp, then the fields, then extra. */
export function headerRow(form: FormConfig): string[] {
  return ["timestamp", ...form.fields, "extra"];
}

/**
 * Turns a request body into one sheet row:
 * [ISO timestamp, ...form.fields in order, extra (JSON of unknown fields, or "")].
 */
export function buildRow(form: FormConfig, body: unknown, now: Date): CellValue[] {
  if (!isPlainObject(body)) {
    throw new ApiError(400, "VALIDATION_ERROR", "Request body must be an object of field names and values");
  }

  const known = new Set(form.fields);
  const values = form.fields.map((field) => {
    const cell = Object.hasOwn(body, field) ? toCell(body[field]) : "";
    checkLength(field, cell);
    return cell;
  });

  for (const field of form.required) {
    const index = form.fields.indexOf(field);
    if (String(values[index] ?? "").trim() === "") {
      throw new ApiError(400, "VALIDATION_ERROR", `Field "${field}" is required`);
    }
  }

  const unknownEntries = Object.entries(body).filter(([key]) => !known.has(key));
  const extra = unknownEntries.length > 0 ? JSON.stringify(Object.fromEntries(unknownEntries)) : "";
  checkLength("extra", extra);

  return [now.toISOString(), ...values, extra];
}
