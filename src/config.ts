import { readFileSync } from "node:fs";
import { z } from "zod";

export interface FormConfig {
  id: string;
  spreadsheetId: string;
  sheetName: string;
  secret: string;
  fields: string[];
  required: string[];
  redirectUrl?: string;
  allowedOrigins: string[];
}

export interface AppConfig {
  /** A Map (not a plain object) so ids like "__proto__" can never match by accident. */
  forms: Map<string, FormConfig>;
}

type Env = Record<string, string | undefined>;

const FORM_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const RESERVED_FIELDS = new Set(["timestamp", "extra"]);
const MIN_SECRET_LENGTH = 16;

const httpUrl = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), "must start with http:// or https://");

const origin = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && url.origin === value.replace(/\/$/, "");
    } catch {
      return false;
    }
  }, "must be an origin like https://example.com (no path)");

const formSchema = z
  .strictObject({
    spreadsheetId: z.string().min(1),
    sheetName: z.string().min(1),
    secret: z.string().optional(),
    secretEnv: z.string().min(1).optional(),
    fields: z.array(z.string().min(1)).min(1),
    required: z.array(z.string().min(1)).default([]),
    redirectUrl: httpUrl.optional(),
    allowedOrigins: z.array(origin).default([]),
  })
  .superRefine((form, ctx) => {
    if ((form.secret === undefined) === (form.secretEnv === undefined)) {
      ctx.addIssue({ code: "custom", message: 'set exactly one of "secret" or "secretEnv"' });
    }
    const seen = new Set<string>();
    for (const field of form.fields) {
      if (RESERVED_FIELDS.has(field)) {
        ctx.addIssue({ code: "custom", message: `field name "${field}" is reserved` });
      }
      if (seen.has(field)) {
        ctx.addIssue({ code: "custom", message: `duplicate field "${field}"` });
      }
      seen.add(field);
    }
    for (const field of form.required) {
      if (!seen.has(field)) {
        ctx.addIssue({ code: "custom", message: `required field "${field}" is not listed in "fields"` });
      }
    }
  });

const fileSchema = z.strictObject({
  forms: z.record(z.string(), z.unknown()),
});

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => (issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message))
    .join("; ");
}

/** Validates the forms config and resolves secrets. Throws an Error with a readable message. */
export function parseFormsConfig(raw: unknown, env: Env): AppConfig {
  const file = fileSchema.safeParse(raw);
  if (!file.success) {
    throw new Error(`Invalid forms config: ${describeIssues(file.error)}`);
  }

  const forms = new Map<string, FormConfig>();
  for (const [id, value] of Object.entries(file.data.forms)) {
    if (!FORM_ID.test(id)) {
      throw new Error(
        `Invalid forms config: form id "${id}" must be 1-64 letters, numbers, "-" or "_", starting with a letter or number`,
      );
    }
    const parsed = formSchema.safeParse(value);
    if (!parsed.success) {
      throw new Error(`Invalid forms config for form "${id}": ${describeIssues(parsed.error)}`);
    }
    const form = parsed.data;

    let secret = form.secret;
    if (form.secretEnv !== undefined) {
      secret = env[form.secretEnv];
      if (secret === undefined || secret === "") {
        throw new Error(`Form "${id}": environment variable ${form.secretEnv} is not set`);
      }
    }
    if (secret === undefined || secret.length < MIN_SECRET_LENGTH) {
      throw new Error(`Form "${id}": secret must be at least ${MIN_SECRET_LENGTH} characters`);
    }

    forms.set(id, {
      id,
      spreadsheetId: form.spreadsheetId,
      sheetName: form.sheetName,
      secret,
      fields: form.fields,
      required: form.required,
      allowedOrigins: form.allowedOrigins.map((o) => o.replace(/\/$/, "")),
      ...(form.redirectUrl !== undefined ? { redirectUrl: form.redirectUrl } : {}),
    });
  }

  if (forms.size === 0) {
    throw new Error('Invalid forms config: "forms" must contain at least one form');
  }
  return { forms };
}

/** Reads the config from FORMS_CONFIG (JSON text) or the file at FORMS_CONFIG_PATH (default ./forms.json). */
export function loadConfig(env: Env = process.env): AppConfig {
  let text: string;
  let source: string;
  if (env.FORMS_CONFIG) {
    text = env.FORMS_CONFIG;
    source = "FORMS_CONFIG";
  } else {
    source = env.FORMS_CONFIG_PATH || "./forms.json";
    try {
      text = readFileSync(source, "utf8");
    } catch {
      throw new Error(`Could not read forms config file "${source}". Copy forms.example.json to forms.json to start.`);
    }
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(`Forms config in ${source} is not valid JSON`);
  }
  return parseFormsConfig(raw, env);
}

/** Reads TRUST_PROXY: "false"/"0" → false, "true" → true, a number → hop count, anything else as-is. Default 1. */
export function parseTrustProxy(value: string | undefined): boolean | number | string {
  const v = value?.trim();
  if (!v) return 1;
  if (v === "false" || v === "0") return false;
  if (v === "true") return true;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}
