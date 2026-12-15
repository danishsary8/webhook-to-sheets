import { pathToFileURL } from "node:url";
import { loadConfig, type AppConfig } from "../config.js";
import { headerRow } from "../row.js";
import { SheetsError, createGoogleSheetWriter, type SheetWriter } from "../sheets.js";

export interface HeadersDeps {
  config: AppConfig;
  writer: SheetWriter;
  log: (msg: string) => void;
}

/** Writes the header row (timestamp, fields..., extra) to a form's sheet. Returns the exit code. */
export async function runHeaders(formId: string | undefined, deps: HeadersDeps): Promise<number> {
  const known = [...deps.config.forms.keys()].join(", ");
  if (!formId) {
    deps.log(`Usage: npm run headers -- <formId>\nKnown forms: ${known}`);
    return 1;
  }
  const form = deps.config.forms.get(formId);
  if (!form) {
    deps.log(`Unknown form "${formId}". Known forms: ${known}`);
    return 1;
  }
  const headers = headerRow(form);
  try {
    await deps.writer.setHeaders(form.spreadsheetId, form.sheetName, headers);
  } catch (error) {
    const detail = error instanceof SheetsError && error.detail ? `\nGoogle said: ${error.detail}` : "";
    deps.log(`Could not write headers: ${(error as Error).message}${detail}`);
    return 1;
  }
  deps.log(`Wrote headers to sheet "${form.sheetName}": ${headers.join(" | ")}`);
  return 0;
}

async function main(): Promise<void> {
  try {
    const config = loadConfig();
    const writer = createGoogleSheetWriter();
    process.exitCode = await runHeaders(process.argv[2], { config, writer, log: console.log });
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
