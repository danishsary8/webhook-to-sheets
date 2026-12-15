import type { CellValue } from "../src/row.js";
import type { SheetWriter } from "../src/sheets.js";

/** A SheetWriter that remembers rows in memory instead of calling Google. */
export class FakeWriter implements SheetWriter {
  rows: { spreadsheetId: string; sheetName: string; row: CellValue[] }[] = [];
  headers: { spreadsheetId: string; sheetName: string; headers: string[] }[] = [];
  failWith?: Error;

  async appendRow(spreadsheetId: string, sheetName: string, row: CellValue[]) {
    if (this.failWith) throw this.failWith;
    this.rows.push({ spreadsheetId, sheetName, row });
    return { updatedRange: `'${sheetName}'!A${this.rows.length + 1}:E${this.rows.length + 1}` };
  }

  async setHeaders(spreadsheetId: string, sheetName: string, headers: string[]) {
    if (this.failWith) throw this.failWith;
    this.headers.push({ spreadsheetId, sheetName, headers });
  }
}
