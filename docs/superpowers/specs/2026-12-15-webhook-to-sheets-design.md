# Webhook to Google Sheets: design

## Why

A portfolio project for a student who wants to become an API developer and
earn first money from small automation gigs. It must (1) be a real, working
service a client could use, and (2) show good API practice an interviewer or
client can read: validation, auth, error handling, tests, clear docs.

## What it does

A client points a form, website or app at a URL. Every request becomes one
new row in a Google Sheet.

```
POST /webhook/:formId        header: X-Webhook-Secret: <secret>
{ "name": "Ali", "email": "ali@example.com", "message": "Hi" }

-> 201 { "ok": true, "formId": "contact", "updatedRange": "Leads!A2:E2" }
```

Row written: `timestamp | name | email | message | extra`

## Goals

- `POST /webhook/:formId` accepts JSON and `application/x-www-form-urlencoded`.
- Each form is configured once: target spreadsheet, tab name, secret,
  column order (`fields`), and which fields are required.
- First column is always an ISO timestamp. Fields not in `fields` are kept
  as JSON in a final `extra` column, so no data is lost.
- `GET /health` for uptime checks.
- Clear JSON errors with stable codes (see below).
- Automated tests that run without a real Google account.
- README with step-by-step setup, Google service-account guide, curl
  examples, and free deploy to Google Cloud Run.

## Non-goals (for v1)

- No web dashboard or user sign-up; forms are set in a config file.
- No database; the sheet is the storage.
- No HMAC signature verification (shared secret header only; noted as a
  future improvement).
- No retries/queue when Google is down (returns 502 so the sender can retry).

## Anti-goals

- Never leak secrets or Google credentials in logs, errors or the repo.
- Never let one sender spam a sheet without a secret.
- Never let submitted text run as a spreadsheet formula.

## Error responses

| Status | code               | When                                       |
|--------|--------------------|--------------------------------------------|
| 400    | `VALIDATION_ERROR` | Missing required field, bad body shape     |
| 401    | `UNAUTHORIZED`     | Secret missing or wrong                    |
| 404    | `FORM_NOT_FOUND`   | Unknown `formId`                           |
| 413    | `PAYLOAD_TOO_LARGE`| Body over 100 KB                           |
| 415    | `UNSUPPORTED_MEDIA_TYPE` | Not JSON or form-encoded             |
| 429    | `RATE_LIMITED`     | Over 60 requests/min per IP                |
| 502    | `SHEETS_ERROR`     | Google Sheets call failed                  |
| 500    | `INTERNAL_ERROR`   | Anything unexpected                        |

Shape: `{ "ok": false, "error": { "code": "...", "message": "..." } }`.
Unknown-form and wrong-secret take the same time path as far as practical;
secrets are compared with `crypto.timingSafeEqual`.

## Approaches considered

1. **Node.js + TypeScript + Express, Google service account (chosen).**
   Most common stack in API job posts; official Google client library;
   types catch mistakes. Runs anywhere (local, Docker, Cloud Run).
2. **Cloudflare Worker.** Free and always on, but Google auth needs manual
   JWT signing with Web Crypto: more code that is not the point of the
   project, and less transferable to typical jobs.
3. **Google Apps Script web app.** Simplest, but not a real API codebase:
   weak for a portfolio, no tests, no custom errors.

The user picked approach 1.

## Technical decisions (builder's calls, stated)

- Node 22, TypeScript strict, ES modules, Express 5.
- `@googleapis/sheets` (small official client) + `google-auth-library`.
- `zod` to validate config and request bodies.
- `pino` for JSON logs; secrets and auth headers redacted.
- `express-rate-limit` for the 60/min limit.
- Writing uses `values.append` with `valueInputOption: "RAW"` so text like
  `=HYPERLINK(...)` is stored as plain text, not evaluated, and phone
  numbers like `+923001234567` or `0300...` keep their exact text (no
  number/date guessing). No `'` prefixing, because with RAW it would show
  up literally in cells (e.g. on every `+92` phone number). The README
  notes that CSV exports opened in Excel should be treated with care.
- Config: `forms.json` (path from `FORMS_CONFIG_PATH`, default
  `./forms.json`), or the whole JSON in `FORMS_CONFIG` env var for hosting.
  Each secret may be given as `"secretEnv": "CONTACT_SECRET"` so real
  secrets live in env vars, not in the file. `forms.example.json` committed;
  `forms.json` git-ignored.
- Google credentials: standard `GOOGLE_APPLICATION_CREDENTIALS` file path,
  or `GOOGLE_SERVICE_ACCOUNT_JSON` env var (raw or base64 JSON).
- Sheet writing sits behind a small `SheetWriter` interface so tests use a
  fake writer; the real one is a thin wrapper around the Google client.
- Tests: `vitest` + `supertest`. CI: GitHub Actions runs typecheck + tests.
- `Dockerfile` (multi-stage, non-root) for Cloud Run.
- Work happens on branch `feature/initial-version`, then merged to `main`.

## Left to the builder

File layout, exact log messages, README wording, test case list.
