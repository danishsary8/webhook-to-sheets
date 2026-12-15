# Webhook to Sheets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An HTTP API that turns each `POST /webhook/:formId` into one new row in a Google Sheet.

**Architecture:** Express 5 app built by a `createApp()` factory that receives config, a `SheetWriter` and a logger, so tests inject a fake writer. Pure modules (config parsing, row building, secret check) carry most logic and are unit-tested; the Google client is a thin wrapper.

**Tech Stack:** Node 22, TypeScript (strict, ESM, `module: nodenext`), Express 5, zod 3, pino, express-rate-limit, @googleapis/sheets, google-auth-library, vitest, supertest, tsx.

**Spec:** `docs/superpowers/specs/2026-12-15-webhook-to-sheets-design.md`

## Global Constraints

- Body limit 100 KB; rate limit 60 requests/min per IP; `app.set("trust proxy", 1)`.
- Cell value max 50,000 characters → 400 `VALIDATION_ERROR`.
- Error shape: `{ "ok": false, "error": { "code": string, "message": string } }`; codes exactly: `VALIDATION_ERROR` 400, `NOT_FOUND` 404 (unknown route), `UNAUTHORIZED` 401, `FORM_NOT_FOUND` 404, `PAYLOAD_TOO_LARGE` 413, `UNSUPPORTED_MEDIA_TYPE` 415, `RATE_LIMITED` 429, `SHEETS_ERROR` 502, `INTERNAL_ERROR` 500.
- Success JSON: `201 { "ok": true, "formId": string, "updatedRange": string }`; form-encoded + `redirectUrl` → `303` to `redirectUrl`.
- Row = `[ISO-8601 UTC timestamp, ...fields in config order, extra]`; `extra` is `""` when no unknown fields, else JSON of unknown fields.
- Sheets writes use `valueInputOption: "RAW"`, `insertDataOption: "INSERT_ROWS"`, 10 s timeout.
- Never log request bodies or secrets. Secrets compared via `timingSafeEqual` on SHA-256 digests.
- Secret accepted from header `X-Webhook-Secret` or query `key`; header wins if both.
- Config from `FORMS_CONFIG` (JSON string) else file at `FORMS_CONFIG_PATH` (default `./forms.json`). Credentials from `GOOGLE_SERVICE_ACCOUNT_JSON` (raw or base64) else `GOOGLE_APPLICATION_CREDENTIALS`. `PORT` default 8080.
- Reserved field names: `timestamp`, `extra`. Secret min length 16.

## Review Focus

- `formId` like `__proto__`, `constructor`, `toString` → 404, never a crash or a match (store forms in a `Map`).
- Required field sent as `""` or only spaces → 400 naming the field.
- Google rejects with 403/404 (sheet not shared with the service account, wrong spreadsheet id) → 502 whose message says to check sharing and spreadsheet id; no Google error body or credentials leaked.
- `?key=a&key=b` (array query value) or non-string header → 401, not a crash.
- POST with no `Content-Type` or `text/plain` → 415; malformed JSON → 400 (not 500).

---

### Task 1: Project scaffold, error type, config loader

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `forms.example.json`, `.env.example`
- Create: `src/errors.ts`, `src/config.ts`
- Test: `tests/config.test.ts`

**Interfaces:**
- Produces:
  - `type ErrorCode` (the 9 codes above); `class ApiError extends Error { constructor(status: number, code: ErrorCode, message: string) }`
  - `interface FormConfig { id: string; spreadsheetId: string; sheetName: string; secret: string; fields: string[]; required: string[]; redirectUrl?: string; allowedOrigins: string[] }`
  - `interface AppConfig { forms: Map<string, FormConfig> }`
  - `parseFormsConfig(raw: unknown, env: Record<string, string | undefined>): AppConfig` (throws `Error` with a readable message)
  - `loadConfig(env = process.env): AppConfig` (reads `FORMS_CONFIG` or the file, `JSON.parse`, then `parseFormsConfig`)

File format (`forms.example.json`): `{ "forms": { "<formId>": { spreadsheetId, sheetName, secret? | secretEnv?, fields, required?, redirectUrl?, allowedOrigins? } } }`. Exactly one of `secret`/`secretEnv`. zod `.strict()` objects. formId matches `/^[a-z0-9][a-z0-9_-]{0,63}$/i`. `required` defaults `[]` and every entry must be in `fields`; `allowedOrigins` defaults `[]`, entries are URL origins; `redirectUrl` must be an `http(s)` URL.

package.json scripts: `dev` = `tsx watch --env-file-if-exists=.env src/server.ts`, `build` = `tsc -p tsconfig.build.json`, `start` = `node dist/server.js`, `test` = `vitest run`, `typecheck` = `tsc --noEmit`, `headers` = `tsx --env-file-if-exists=.env src/cli/headers.ts`. `"type": "module"`, `"engines": { "node": ">=22" }`. `.gitignore`: `node_modules`, `dist`, `.env`, `forms.json`, `*.key.json`, `service-account*.json`.

- [ ] **Step 1: Install deps** — `npm i express zod pino express-rate-limit @googleapis/sheets google-auth-library` and `npm i -D typescript tsx vitest supertest @types/express @types/supertest @types/node`. Expected: no errors.
- [ ] **Step 2: Write failing tests** in `tests/config.test.ts`:
  - `parses a valid form and resolves secretEnv` → `forms.get("contact")!.secret === "s".repeat(16)` with env `CONTACT_SECRET`.
  - `rejects unknown keys`, `rejects duplicate fields`, `rejects reserved field name "timestamp" and "extra"`, `rejects required field not in fields`, `rejects secret shorter than 16`, `rejects both secret and secretEnv`, `rejects missing secretEnv variable`, `rejects bad formId "has space"` → each `toThrow()`.
  - `forms map does not match prototype keys` → `forms.get("__proto__") === undefined`.
- [ ] **Step 3: Run** `npx vitest run tests/config.test.ts` → FAIL (module not found).
- [ ] **Step 4: Implement** `src/errors.ts` and `src/config.ts` per Interfaces.
- [ ] **Step 5: Run** `npm test && npm run typecheck` → PASS.
- [ ] **Step 6: Commit** `git add -A && git commit -m "Scaffold project, error type and config loader"`

### Task 2: Row builder and secret check

**Files:**
- Create: `src/row.ts`, `src/auth.ts`
- Test: `tests/row.test.ts`, `tests/auth.test.ts`

**Interfaces:**
- Consumes: `FormConfig`, `ApiError`.
- Produces:
  - `type CellValue = string | number | boolean`
  - `buildRow(form: FormConfig, body: unknown, now: Date): CellValue[]` — throws `ApiError(400, "VALIDATION_ERROR", …)`
  - `headerRow(form: FormConfig): string[]` → `["timestamp", ...fields, "extra"]`
  - `secretMatches(provided: unknown, expected: string): boolean`

Value rules: string/number/boolean kept as is; `null`/`undefined` → `""`; arrays → items converted then joined with `", "`; objects → `JSON.stringify`. Body must be a plain object (not array/null/primitive). Required check uses `String(value).trim() === ""` as missing.

- [ ] **Step 1: Failing tests** (`tests/row.test.ts`, `now = new Date("2026-12-15T10:00:00Z")`, form fields `["name","email","message"]`, required `["email"]`):
  - `orders fields and adds timestamp` → `["2026-12-15T10:00:00.000Z","Ali","a@x.com","Hi",""]`
  - `puts unknown fields in extra` → last cell `'{"utm":"fb"}'`
  - `joins arrays` → `interests: ["a","b"]` gives `"a, b"`
  - `keeps "+923001234567" and "=1+1" as exact strings`
  - `missing field becomes ""`
  - `rejects missing required` and `rejects whitespace-only required` → throws ApiError status 400, message contains `"email"`
  - `rejects non-object body` for `[]`, `null`, `"x"` → 400
  - `rejects value over 50000 chars` → 400; exactly 50000 → ok
  - `headerRow` → `["timestamp","name","email","message","extra"]`
- [ ] **Step 2: Failing tests** (`tests/auth.test.ts`): `true for equal`, `false for different`, `false for different length`, `false for undefined`, `false for array ["a","b"]`.
- [ ] **Step 3: Run** `npx vitest run tests/row.test.ts tests/auth.test.ts` → FAIL.
- [ ] **Step 4: Implement** `src/row.ts`, `src/auth.ts` (`auth`: non-string → false; compare `sha256(provided)` vs `sha256(expected)` with `timingSafeEqual`).
- [ ] **Step 5: Run** `npm test && npm run typecheck` → PASS.
- [ ] **Step 6: Commit** `"Add row builder and constant-time secret check"`

### Task 3: Google Sheets writer

**Files:**
- Create: `src/sheets.ts`
- Test: `tests/sheets.test.ts`

**Interfaces:**
- Produces:
  - `interface SheetWriter { appendRow(spreadsheetId: string, sheetName: string, row: CellValue[]): Promise<{ updatedRange: string }>; setHeaders(spreadsheetId: string, sheetName: string, headers: string[]): Promise<void> }`
  - `class SheetsError extends Error { constructor(message: string, public readonly status?: number) }`
  - `quoteSheetName(name: string): string` → `'Leads'`, `'My Tab'`, `'Ali''s'`
  - `createGoogleSheetWriter(env = process.env): SheetWriter`
  - `loadCredentials(env): object | undefined` — parses `GOOGLE_SERVICE_ACCOUNT_JSON` as JSON, else base64-decodes then parses; `undefined` when unset (falls back to `GOOGLE_APPLICATION_CREDENTIALS` via `GoogleAuth`).

`appendRow` calls `spreadsheets.values.append` with range `${quoteSheetName(sheetName)}!A1`, RAW, INSERT_ROWS, `{ timeout: 10000 }`. `setHeaders` calls `values.update` on `!A1` RAW. Any Google failure → `SheetsError` with only the HTTP status kept; message for 403/404: `"Google Sheets refused the request. Check the spreadsheet id and that the sheet is shared with the service account email."`; otherwise `"Google Sheets request failed."`. Scope: `https://www.googleapis.com/auth/spreadsheets`.

- [ ] **Step 1: Failing tests:** `quoteSheetName` three cases above; `loadCredentials` parses raw JSON, parses base64 JSON, returns undefined when unset, throws a readable error on garbage.
- [ ] **Step 2: Run** `npx vitest run tests/sheets.test.ts` → FAIL.
- [ ] **Step 3: Implement** `src/sheets.ts`.
- [ ] **Step 4: Run** `npm test && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `"Add Google Sheets writer"`

### Task 4: HTTP app

**Files:**
- Create: `src/app.ts`, `src/logger.ts`
- Test: `tests/app.test.ts`, `tests/fakeWriter.ts`

**Interfaces:**
- Consumes: `AppConfig`, `SheetWriter`, `SheetsError`, `buildRow`, `secretMatches`, `ApiError`.
- Produces: `createApp(deps: { config: AppConfig; writer: SheetWriter; logger?: pino.Logger; now?: () => Date; rateLimitPerMinute?: number }): express.Express`; `createLogger(): pino.Logger` (level from `LOG_LEVEL`, default `info`; redact `req.headers["x-webhook-secret"]`, `req.query.key`, `req.headers.authorization`).
- `tests/fakeWriter.ts`: `class FakeWriter implements SheetWriter { rows: {spreadsheetId: string; sheetName: string; row: CellValue[]}[]; failWith?: SheetsError }`.

Request order on `POST /webhook/:formId`: CORS for the form (if origin in `allowedOrigins`: set `Access-Control-Allow-Origin` to it, `Vary: Origin`; `OPTIONS` preflight → 204 with `Access-Control-Allow-Methods: POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, X-Webhook-Secret`) → rate limit → form lookup (404) → secret (401) → content-type (415) → body parse (`express.json` / `express.urlencoded({ extended: false })`, both `limit: "100kb"`) → `buildRow` → `writer.appendRow` → response. One error handler maps: `ApiError` → its status; body-parser `entity.too.large` → 413; `entity.parse.failed` → 400; `SheetsError` → 502 with its message; anything else → 500 `"Something went wrong."`. Unknown routes → 404 with code `NOT_FOUND` (added to the code list and the spec). `GET /health` → `200 { "ok": true }`. Log one line per request: `formId`, `status`, `durationMs`.

- [ ] **Step 1: Failing tests** (`tests/app.test.ts`, fixed `now`, form `contact` with secret `"s".repeat(16)`, `rateLimitPerMinute: 1000` unless testing the limit):
  - `GET /health → 200 {ok:true}`
  - `JSON with header secret → 201`, body `{ok:true, formId:"contact", updatedRange}`, fake writer got the expected row
  - `form-encoded with ?key= → 201`; with `redirectUrl` set → 303 and `Location` equals it
  - `JSON with redirectUrl still → 201 JSON` (redirect is only for form-encoded)
  - `unknown form → 404 FORM_NOT_FOUND`; `/webhook/__proto__ → 404`
  - `no secret → 401`; `wrong secret → 401`; `?key=a&key=b → 401`
  - `text/plain → 415`; `no content-type → 415`
  - `malformed JSON → 400 VALIDATION_ERROR`; `missing required → 400`
  - `body over 100kb → 413 PAYLOAD_TOO_LARGE`
  - `writer fails with 403 → 502 SHEETS_ERROR` with sharing message
  - `writer throws plain Error → 500 INTERNAL_ERROR`, message `"Something went wrong."`
  - `rate limit: rateLimitPerMinute 2, third request → 429 RATE_LIMITED`
  - `CORS preflight from allowed origin → 204 with allow headers`; `from other origin → no Access-Control-Allow-Origin`
  - `unknown route → 404 NOT_FOUND`
  - every error response matches `{ok:false, error:{code, message}}`
- [ ] **Step 2: Run** `npx vitest run tests/app.test.ts` → FAIL.
- [ ] **Step 3: Implement** `src/logger.ts`, `src/app.ts`.
- [ ] **Step 4: Run** `npm test && npm run typecheck` → PASS.
- [ ] **Step 5: Commit** `"Add webhook HTTP app with validation, auth, CORS and rate limiting"`

### Task 5: Server entry point and headers command

**Files:**
- Create: `src/server.ts`, `src/cli/headers.ts`, `tsconfig.build.json`
- Test: `tests/headers.test.ts`

**Interfaces:**
- Consumes: `loadConfig`, `createGoogleSheetWriter`, `createApp`, `createLogger`, `headerRow`.
- Produces: `runHeaders(formId: string | undefined, deps: { config: AppConfig; writer: SheetWriter; log: (msg: string) => void }): Promise<number>` (exit code).

`server.ts`: load config (on error log the message and `process.exit(1)`), listen on `PORT` (default 8080), on `SIGTERM`/`SIGINT` call `server.close()` then exit 0, force-exit after 10 s. `headers.ts` main: `process.exitCode = await runHeaders(process.argv[2], …)`. `tsconfig.build.json` extends base, `include: ["src"]`, `outDir: "dist"`.

- [ ] **Step 1: Failing tests:** `runHeaders` with known form → returns 0 and writer `setHeaders` got `["timestamp",...fields,"extra"]`; with no formId → returns 1 and logs usage `npm run headers -- <formId>`; unknown formId → returns 1 and log lists known ids.
- [ ] **Step 2: Run** `npx vitest run tests/headers.test.ts` → FAIL.
- [ ] **Step 3: Implement** `src/cli/headers.ts` (export `runHeaders`; only run main when executed directly), `src/server.ts`, `tsconfig.build.json`.
- [ ] **Step 4: Verify** `npm test && npm run typecheck && npm run build` → PASS; then smoke test: `FORMS_CONFIG='{"forms":{"contact":{"spreadsheetId":"x","sheetName":"Leads","secret":"ssssssssssssssss","fields":["name"]}}}' PORT=8099 node dist/server.js &` then `curl -s localhost:8099/health` → `{"ok":true}`; `kill %1` exits cleanly. Bad config (`FORMS_CONFIG='{}'`) → process exits 1 with readable message.
- [ ] **Step 5: Commit** `"Add server entry point and headers command"`

### Task 6: Docker, CI, README

**Files:**
- Create: `Dockerfile`, `.dockerignore`, `.github/workflows/ci.yml`
- Modify: `README.md`

Dockerfile: `node:22-slim` build stage (`npm ci`, `npm run build`), runtime stage with `npm ci --omit=dev`, copy `dist`, `USER node`, `ENV PORT=8080`, `CMD ["node","dist/server.js"]`. CI: on push and pull_request, Node 22, `npm ci`, `npm run typecheck`, `npm test`, `npm run build`.

README sections (plain, step-by-step, beginner-friendly): what it does (with the example request/row), features, quick start (clone, `npm install`, copy `forms.example.json` → `forms.json`, `.env.example` → `.env`), Google setup (create project, enable Sheets API, create service account, download key, share the sheet with the service-account email as Editor, copy spreadsheet id from the URL), `npm run headers -- contact`, curl examples (JSON + header, form-encoded + `?key=`), an HTML `<form>` example with `redirectUrl`, a `fetch()` example with `allowedOrigins`, error table (all codes incl. `NOT_FOUND`), configuration reference (every env var and form option), security notes (key in public page is visible; rate limit is per instance; CSV export caution; never commit keys), deploy to Cloud Run (`gcloud run deploy --source .` with env vars), running tests, project structure, future ideas (HMAC signatures, retries queue, honeypot field).

- [ ] **Step 1: Write** the files.
- [ ] **Step 2: Verify** `npm ci && npm run typecheck && npm test && npm run build` → PASS. If Docker is available: `docker build -t webhook-to-sheets .` → success (skip and say so if not available).
- [ ] **Step 3: Commit** `"Add Dockerfile, CI workflow and README"`
