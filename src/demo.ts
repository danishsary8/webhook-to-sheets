import type { FormConfig } from "./config.js";

type Env = Record<string, string | undefined>;

export interface DemoSettings {
  /** The form the demo page writes to. Use a separate form and sheet from real clients. */
  formId: string;
  /** Optional public (view-only) link to the demo sheet, shown on the page. */
  sheetUrl?: string;
}

/** Reads DEMO_FORM_ID and DEMO_SHEET_URL. Returns undefined when the demo is off. */
export function parseDemoSettings(env: Env): DemoSettings | undefined {
  const formId = env.DEMO_FORM_ID?.trim();
  if (!formId) return undefined;
  const sheetUrl = env.DEMO_SHEET_URL?.trim();
  if (!sheetUrl) return { formId };
  if (!/^https:\/\//i.test(sheetUrl)) {
    throw new Error("DEMO_SHEET_URL must start with https://");
  }
  return { formId, sheetUrl };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function labelFor(field: string): string {
  const words = field.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function inputFor(field: string, required: boolean): string {
  const id = `field-${escapeHtml(field)}`;
  const name = escapeHtml(field);
  const req = required ? " required" : "";
  const lower = field.toLowerCase();
  if (lower === "message" || lower === "notes" || lower === "comment") {
    return `<textarea id="${id}" name="${name}" rows="4"${req}></textarea>`;
  }
  const type = lower.includes("email") ? "email" : lower.includes("phone") ? "tel" : "text";
  return `<input id="${id}" name="${name}" type="${type}" autocomplete="off"${req} />`;
}

/** The demo page: a form for every field of the demo form, posting with fetch() via /demo.js. */
export function renderDemoPage(form: FormConfig, settings: DemoSettings): string {
  const fields = form.fields
    .map((field) => {
      const required = form.required.includes(field);
      const label = escapeHtml(labelFor(field));
      const mark = required ? ' <span class="req" aria-hidden="true">*</span>' : "";
      return `      <div class="field">
        <label for="field-${escapeHtml(field)}">${label}${mark}</label>
        ${inputFor(field, required)}
      </div>`;
    })
    .join("\n");

  const sheetLink = settings.sheetUrl
    ? `<p><a class="sheet-link" href="${escapeHtml(settings.sheetUrl)}" target="_blank" rel="noopener noreferrer">Open the demo Google Sheet</a> to watch your row appear.</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Webhook to Google Sheets: live demo</title>
  <style>
    :root { color-scheme: light dark; --accent: #188038; --error: #c5221f; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: Canvas; color: CanvasText; }
    main { max-width: 560px; margin: 0 auto; padding: 32px 20px 48px; }
    h1 { font-size: 1.6rem; line-height: 1.25; margin: 0 0 8px; }
    .lead { margin: 0 0 16px; opacity: 0.85; }
    .notice { border-left: 4px solid #f9ab00; padding: 8px 12px; margin: 0 0 24px; background: color-mix(in srgb, #f9ab00 12%, transparent); }
    .field { margin-bottom: 16px; }
    label { display: block; font-weight: 600; margin-bottom: 6px; }
    .req { color: var(--error); }
    input, textarea { width: 100%; font: inherit; padding: 10px 12px; border: 1px solid color-mix(in srgb, CanvasText 35%, transparent); border-radius: 8px; background: Canvas; color: CanvasText; }
    input:focus-visible, textarea:focus-visible, button:focus-visible, a:focus-visible { outline: 3px solid color-mix(in srgb, var(--accent) 70%, transparent); outline-offset: 2px; }
    button { min-height: 44px; padding: 10px 20px; font: inherit; font-weight: 600; color: #fff; background: var(--accent); border: 0; border-radius: 8px; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: progress; }
    .status { min-height: 1.5em; margin-top: 16px; }
    .status.ok { color: var(--accent); font-weight: 600; }
    .status.error { color: var(--error); font-weight: 600; }
    a { color: var(--accent); }
    footer { margin-top: 40px; font-size: 0.875rem; opacity: 0.75; }
  </style>
</head>
<body>
  <main>
    <h1>Website form → Google Sheets</h1>
    <p class="lead">Fill in this form. Your answer is saved as a new row in a Google Sheet in about a second.</p>
    ${sheetLink}
    <p class="notice"><strong>This is a public demo.</strong> Anyone can see the demo sheet, so please don't enter real personal details.</p>
    <form id="demo-form" data-endpoint="/webhook/${escapeHtml(form.id)}" data-key="${escapeHtml(form.secret)}" novalidate>
${fields}
      <button type="submit">Send to Google Sheets</button>
      <p id="status" class="status" role="status" aria-live="polite"></p>
    </form>
    <footer>Built with Node.js, TypeScript, Express and the Google Sheets API.</footer>
  </main>
  <script src="/demo.js" defer></script>
</body>
</html>
`;
}

/** Browser script for the demo page. Uses textContent only, so server messages can never inject HTML. */
export const DEMO_SCRIPT = `"use strict";
(function () {
  var form = document.getElementById("demo-form");
  var status = document.getElementById("status");
  if (!form || !status) return;
  var button = form.querySelector("button");

  function show(text, kind) {
    status.textContent = text;
    status.className = "status" + (kind ? " " + kind : "");
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    button.disabled = true;
    show("Sending…");
    try {
      var data = Object.fromEntries(new FormData(form));
      var res = await fetch(form.dataset.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Secret": form.dataset.key },
        body: JSON.stringify(data),
      });
      var body = await res.json().catch(function () { return null; });
      if (res.ok) {
        show("Saved! Your row was added to the Google Sheet.", "ok");
        form.reset();
      } else {
        show("Not saved: " + ((body && body.error && body.error.message) || "error " + res.status), "error");
      }
    } catch (error) {
      show("Could not reach the server. Check your connection and try again.", "error");
    } finally {
      button.disabled = false;
    }
  });
})();
`;

export const DEMO_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");
