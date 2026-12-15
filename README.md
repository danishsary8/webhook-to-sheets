# webhook-to-sheets

A small, production-style API that turns webhook requests into **new rows in a Google Sheet**.

Point a website form, a payment tool, or any app at a URL, and every submission shows up in your sheet:

```http
POST /webhook/contact
X-Webhook-Secret: <your secret>
Content-Type: application/json

{ "name": "Ali", "email": "ali@example.com", "message": "Hi!" }
```

```json
201 Created
{ "ok": true, "formId": "contact", "updatedRange": "Leads!A2:F2" }
```

| timestamp                | name | email           | phone | message | extra |
|--------------------------|------|-----------------|-------|---------|-------|
| 2026-12-15T10:00:00.000Z | Ali  | ali@example.com |       | Hi!     |       |

Built with **Node.js 22, TypeScript, Express 5, Zod and the official Google Sheets API client**.

---

## Features

- **Many forms, one server.** Each form has its own sheet, tab, secret and column order.
- **Accepts JSON and plain HTML forms** (`application/x-www-form-urlencoded`). A normal `<form>` works with no JavaScript.
- **Secret per form** via the `X-Webhook-Secret` header or a `?key=` query parameter, checked in constant time.
- **Validation** with clear error messages: required fields, body shape, 100 KB body limit, 50,000-character cell limit.
- **Nothing is lost:** fields you did not list go into an `extra` column as JSON.
- **Safe values:** text is stored exactly as sent. `=HYPERLINK(...)` is never run as a formula, and phone numbers like `+923001234567` keep their `+` and leading zeros.
- **Thank-you redirect** for HTML forms, and **CORS** for browser `fetch()` calls, both per form.
- **Rate limiting** (60 requests per minute per IP).
- **JSON logs** that never contain submitted data or secrets.
- **Startup checks:** the server refuses to start with a broken config and tells you why.
- **Tested:** about 90 automated tests, runnable with no Google account. CI on GitHub Actions.
- **Ready to deploy:** Dockerfile and step-by-step Google Cloud Run guide.

---

## Quick start (local)

You need **Node.js 22.9 or newer** (`node -v`).

```bash
git clone https://github.com/<your-username>/webhook-to-sheets.git
```

```bash
cd webhook-to-sheets
```

```bash
npm install
```

```bash
cp forms.example.json forms.json
```

```bash
cp .env.example .env
```

Now do the **Google setup** below, fill in `forms.json` and `.env`, then:

```bash
npm run headers -- contact
```

```bash
npm run dev
```

The server runs on `http://localhost:8080`. Check it:

```bash
curl http://localhost:8080/health
```

You should see `{"ok":true}`.

---

## Google setup (one time, about 10 minutes)

The API writes to Google Sheets as a **service account**: a robot Google account that only has access to the sheets you share with it. No passwords, no login screen.

1. **Create a Google Cloud project.** Go to <https://console.cloud.google.com/>, click the project picker at the top, then **New project**. Any name works.
2. **Turn on the Sheets API.** In the search bar type **Google Sheets API**, open it and click **Enable**.
3. **Create the service account.** Go to **IAM & Admin → Service Accounts → Create service account**. Give it a name like `sheets-writer`. Skip the optional role steps and click **Done**.
4. **Download its key.** Click the new service account, open the **Keys** tab, then **Add key → Create new key → JSON**. A `.json` file downloads.
5. **Put the key in the project.** Move the file into the project folder and rename it `service-account.json`. It is already in `.gitignore`, so it will not be committed. **Never commit this file or share it.**
6. **Share your sheet with the robot.** Open the key file and copy the `client_email` value (it looks like `sheets-writer@your-project.iam.gserviceaccount.com`). In your Google Sheet click **Share**, paste that email, choose **Editor**, and send.
7. **Copy the spreadsheet id.** It is the long part of the sheet's URL:
   `https://docs.google.com/spreadsheets/d/`**`1AbC...xyz`**`/edit`
8. **Make sure the tab exists.** The tab name at the bottom of the sheet (for example `Leads`) must match `sheetName` in `forms.json`.

---

## Configure your forms

`forms.json` (copied from `forms.example.json`):

```json
{
  "forms": {
    "contact": {
      "spreadsheetId": "1AbC...xyz",
      "sheetName": "Leads",
      "secretEnv": "CONTACT_SECRET",
      "fields": ["name", "email", "phone", "message"],
      "required": ["email"],
      "redirectUrl": "https://example.com/thank-you",
      "allowedOrigins": ["https://example.com"]
    }
  }
}
```

| Option           | Required | What it does |
|------------------|----------|--------------|
| form id (`contact`) | yes   | Used in the URL: `/webhook/contact`. Letters, numbers, `-`, `_`, max 64. |
| `spreadsheetId`  | yes      | The id from the sheet's URL. |
| `sheetName`      | yes      | The tab to write to. Spaces are fine. |
| `secretEnv`      | one of these two | Name of the environment variable that holds the secret (recommended). |
| `secret`         | one of these two | The secret itself, written in the file (fine for quick tests only). |
| `fields`         | yes      | Column order after the timestamp. `timestamp` and `extra` are reserved names. |
| `required`       | no       | Fields that must be present and not blank. Each must also be in `fields`. |
| `redirectUrl`    | no       | For HTML forms: after a successful submit the visitor is sent here (303 redirect). |
| `allowedOrigins` | no       | Websites allowed to call this form from browser JavaScript (CORS). Origins only, like `https://example.com`. |

Make a strong secret (at least 16 characters):

```bash
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Put it in `.env` as `CONTACT_SECRET=...`.

### Environment variables

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `8080` | Port to listen on. |
| `FORMS_CONFIG_PATH` | `./forms.json` | Path to the forms config file. |
| `FORMS_CONFIG` | (none) | The whole forms config as JSON text. Wins over the file. Handy on hosting platforms. |
| `GOOGLE_APPLICATION_CREDENTIALS` | (none) | Path to the service-account key file. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | (none) | The key file's contents (raw JSON or base64). Wins over the path. |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `DEMO_FORM_ID` | (none) | Turns on the public demo page at `/demo` for this form id (see "Live demo page"). |
| `DEMO_SHEET_URL` | (none) | View-only link to the demo sheet, shown on the demo page. |
| `TRUST_PROXY` | `1` | How many proxies sit in front of the app. `1` is right for Cloud Run, Render, Railway and most hosts. Use `false` if clients connect **directly** (for example a bare VPS), otherwise they could fake their IP and dodge the rate limit. |
| *your secret variables* | | One per form that uses `secretEnv`. |

### Write the header row

```bash
npm run headers -- contact
```

This writes `timestamp | name | email | phone | message | extra` into row 1 of the form's tab.

---

## Sending data

### From a server or tool (curl, Zapier, Make, n8n, payment webhooks)

Send the secret in a header. This is the safest way.

```bash
curl -X POST http://localhost:8080/webhook/contact \
  -H "Content-Type: application/json" \
  -H "X-Webhook-Secret: $CONTACT_SECRET" \
  -d '{"name":"Ali","email":"ali@example.com","phone":"+923001234567","message":"Hi!"}'
```

### From a plain HTML form (no JavaScript)

An HTML form cannot set headers, so put the secret in the URL as `?key=`. Set `redirectUrl` so visitors land on your thank-you page instead of seeing JSON.

```html
<form method="POST" action="https://YOUR-SERVER/webhook/contact?key=YOUR_SECRET">
  <label>Name <input name="name" /></label>
  <label>Email <input name="email" type="email" required /></label>
  <label>Phone <input name="phone" /></label>
  <label>Message <textarea name="message"></textarea></label>
  <label><input type="checkbox" name="interests" value="web" /> Web</label>
  <label><input type="checkbox" name="interests" value="apps" /> Apps</label>
  <button type="submit">Send</button>
</form>
```

Ticked checkboxes with the same name are saved together in one cell, like `web, apps` (add `interests` to `fields` to give them their own column).

### From browser JavaScript (`fetch`)

Add your website to `allowedOrigins`, then:

```js
await fetch("https://YOUR-SERVER/webhook/contact", {
  method: "POST",
  headers: { "Content-Type": "application/json", "X-Webhook-Secret": "YOUR_SECRET" },
  body: JSON.stringify({ name: "Ali", email: "ali@example.com" }),
});
```

> **Important:** a secret inside a public web page (HTML or JavaScript) can be seen by anyone who views the page source. There it only stops casual spam and bots; it is not real protection. Use a separate secret per website, and change it if you see junk rows. For real protection, call the API from your own server.

---

## Responses and errors

Success: `201 { "ok": true, "formId": "...", "updatedRange": "..." }`, or a `303` redirect for HTML forms with `redirectUrl`.

Every error has the same shape:

```json
{ "ok": false, "error": { "code": "VALIDATION_ERROR", "message": "Field \"email\" is required" } }
```

| Status | `code` | When |
|--------|--------|------|
| 400 | `VALIDATION_ERROR` | Missing or blank required field, body is not an object, invalid JSON, a value over 50,000 characters |
| 401 | `UNAUTHORIZED` | Secret missing or wrong |
| 404 | `FORM_NOT_FOUND` | No form with that id |
| 404 | `NOT_FOUND` | Unknown route |
| 413 | `PAYLOAD_TOO_LARGE` | Body over 100 KB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Body is not JSON or form-encoded |
| 429 | `RATE_LIMITED` | More than 60 requests a minute from one IP |
| 502 | `SHEETS_ERROR` | Google Sheets refused or failed (often: sheet not shared with the service account, or wrong spreadsheet id) |
| 500 | `INTERNAL_ERROR` | Anything unexpected |

### When you get `SHEETS_ERROR` (502)

The message tells you what to check, and the server log (or the `npm run headers` output) adds Google's own explanation:

| Message says | Fix |
|--------------|-----|
| ...shared with the service account email | Share the sheet with the `client_email` from your key file as **Editor**, and check the spreadsheet id. |
| ...Sheets API is not enabled | Enable **Google Sheets API** in the Cloud Console for your project. |
| ...check that the tab "X" exists | Rename the tab or fix `sheetName` in `forms.json` (it must match exactly). |
| ...check the service account credentials | `GOOGLE_APPLICATION_CREDENTIALS` points to a missing or broken file, or `GOOGLE_SERVICE_ACCOUNT_JSON` is wrong. |

`GET /health` returns `200 { "ok": true }` (it does not call Google, so it is cheap for uptime monitors).

---

## Live demo page

Set `DEMO_FORM_ID` to a form id and the app serves a small, mobile-friendly page at `/demo` (and `/` redirects to it). It shows a form with one input per field, sends it with `fetch()`, and tells the visitor when the row is saved. Set `DEMO_SHEET_URL` to a **view-only** link of the demo sheet so visitors can watch their row appear.

Rules for the demo:

- Use a **separate form and a separate sheet** just for the demo. The demo page puts that form's secret in the page, so treat it as public.
- Share the demo sheet as **Anyone with the link → Viewer**, and also with the service account as **Editor**.
- The page warns visitors not to type real personal details, because the demo sheet is public.

## Deploy for free on Render (no card needed)

Render's free plan needs no card. The catch: a free service **sleeps after 15 minutes** without visits, and the next visit takes about a minute to wake it. Open the link yourself a minute before you show it to someone.

1. Push this repo to GitHub and sign in to <https://render.com> with GitHub.
2. Click **New → Blueprint**, pick this repo, and Render reads `render.yaml`. When asked for `DEMO_SHEET_URL`, paste your demo sheet's view-only link. Render creates `DEMO_SECRET` for you.
3. Open the new service, go to **Environment → Secret Files**, and add two files:
   - `service-account.json`: paste the whole content of your key file.
   - `forms.json`: your forms config. For the demo:

     ```json
     {
       "forms": {
         "demo": {
           "spreadsheetId": "YOUR_DEMO_SPREADSHEET_ID",
           "sheetName": "Demo",
           "secretEnv": "DEMO_SECRET",
           "fields": ["name", "email", "phone", "message"],
           "required": ["name"]
         }
       }
     }
     ```

4. Click **Manual Deploy → Deploy latest commit**. When it says **Live**, open `https://<your-service>.onrender.com/demo`.

Don't point an uptime pinger at a free service: the free hours are shared by all services in your Render workspace, and keeping one awake 24/7 uses almost all of them.

## Deploy for free on Google Cloud Run

Cloud Run runs the Docker image and scales to zero when idle. Its free tier covers small projects (check current limits on Google's pricing page; a billing account is required even for the free tier).

1. Install the [gcloud CLI](https://cloud.google.com/sdk/docs/install), then log in and pick your project:

   ```bash
   gcloud auth login
   ```

   ```bash
   gcloud config set project YOUR_PROJECT_ID
   ```

2. Deploy from the project folder. Cloud Run builds the Dockerfile for you:

   ```bash
   gcloud run deploy webhook-to-sheets --source . --region asia-south1 --allow-unauthenticated \
     --service-account sheets-writer@YOUR_PROJECT_ID.iam.gserviceaccount.com \
     --set-env-vars "^@^CONTACT_SECRET=YOUR_SECRET@FORMS_CONFIG=$(tr -d '\n' < forms.json)"
   ```

   - `--allow-unauthenticated` lets the public reach the URL; your per-form secrets still protect each form.
   - `--service-account` makes the app run **as** your service account, so you do not need to upload the key file at all.
   - The `^@^` part tells gcloud to separate variables with `@` instead of commas, because the JSON contains commas. (So your config must not contain `@`.)
   - Pick the region closest to you (`asia-south1` is Mumbai).

3. gcloud prints your URL, like `https://webhook-to-sheets-xxxx.a.run.app`. Test it:

   ```bash
   curl https://webhook-to-sheets-xxxx.a.run.app/health
   ```

For real secrets, consider [Secret Manager](https://cloud.google.com/run/docs/configuring/services/secrets) instead of plain environment variables.

---

## Security notes

- Never commit `.env`, `forms.json` with inline secrets, or any key file. They are in `.gitignore`.
- Secrets are compared in constant time, and this app never writes secrets or submitted data to its logs. **But** a `?key=` secret is part of the URL, and hosting platforms (Cloud Run included) record full request URLs in their own request logs. Anyone with access to those logs can see it. Prefer the `X-Webhook-Secret` header whenever the sender can set headers.
- The rate limit is kept in memory **per server instance**. With several Cloud Run instances, the real limit is 60 × instances. Fine for small clients; use a shared store (like Redis) for big ones.
- Values are written with Google's `RAW` mode, so nothing is run as a formula inside Google Sheets. If you **export to CSV and open it in Excel**, Excel may still treat cells starting with `=`, `+`, `-` or `@` as formulas. Be careful with exports from public forms.

---

## Running the tests

```bash
npm test
```

```bash
npm run typecheck
```

The tests replace Google Sheets with an in-memory fake, so they need no account or internet. GitHub Actions runs them, plus a build and a Docker build, on every push.

---

## Project structure

```
src/
  server.ts       Starts the server, loads config, handles shutdown
  app.ts          Express app: routes, CORS, rate limit, auth, error handling
  config.ts       Loads and validates forms.json (Zod)
  row.ts          Turns a request body into a sheet row
  auth.ts         Constant-time secret check
  sheets.ts       Google Sheets writer (behind a small interface)
  logger.ts       JSON logger with secret redaction
  errors.ts       Error codes and the ApiError type
  cli/headers.ts  `npm run headers -- <formId>`
tests/            Unit and HTTP tests (Vitest + Supertest)
docs/             Design and implementation plan
```

---

## Ideas for next versions

- HMAC signature check (like Stripe and GitHub webhooks) as a stronger option than a shared secret.
- A retry queue so rows are not lost when Google is briefly down.
- A hidden "honeypot" field to catch spam bots on public forms.
- Email or Telegram notification for each new row.

## License

MIT
