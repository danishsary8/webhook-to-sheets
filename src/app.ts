import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Logger } from "pino";
import { secretMatches } from "./auth.js";
import type { AppConfig, FormConfig } from "./config.js";
import { ApiError, type ErrorCode } from "./errors.js";
import { DEMO_CSP, DEMO_SCRIPT, renderDemoPage, type DemoSettings } from "./demo.js";
import { createLogger } from "./logger.js";
import { buildRow } from "./row.js";
import { SheetsError, type SheetWriter } from "./sheets.js";

export interface AppDeps {
  config: AppConfig;
  writer: SheetWriter;
  logger?: Logger;
  now?: () => Date;
  rateLimitPerMinute?: number;
  /** Express "trust proxy" setting. Default 1: one proxy in front (Cloud Run, Render, Railway). */
  trustProxy?: boolean | number | string;
  /** Turns on the public demo page at /demo. */
  demo?: DemoSettings;
}

const BODY_LIMIT = "100kb";
const JSON_TYPE = "application/json";
const FORM_TYPE = "application/x-www-form-urlencoded";

function sendError(res: Response, status: number, code: ErrorCode, message: string): void {
  res.status(status).json({ ok: false, error: { code, message } });
}

/** Finds the form for :formId and keeps it on res.locals for later steps. */
function findForm(config: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const form = config.forms.get(String(req.params.formId));
    if (!form) return next(new ApiError(404, "FORM_NOT_FOUND", "No form with this id"));
    res.locals.form = form;
    res.locals.formId = form.id;
    next();
  };
}

/** Adds CORS headers only for origins the form allows. Answers preflight requests. */
function cors(req: Request, res: Response, next: NextFunction): void {
  const form = res.locals.form as FormConfig;
  const origin = req.get("Origin");
  if (form.allowedOrigins.length > 0) res.vary("Origin");
  if (origin && form.allowedOrigins.includes(origin)) {
    res.set("Access-Control-Allow-Origin", origin);
  }
  if (req.method === "OPTIONS") {
    if (origin && form.allowedOrigins.includes(origin)) {
      res.set({
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, X-Webhook-Secret",
        "Access-Control-Max-Age": "600",
      });
    }
    res.status(204).end();
    return;
  }
  next();
}

/** Secret from the X-Webhook-Secret header, or else from ?key=. */
function requireSecret(req: Request, res: Response, next: NextFunction): void {
  const form = res.locals.form as FormConfig;
  const header = req.get("X-Webhook-Secret");
  const provided: unknown = header !== undefined ? header : req.query.key;
  if (!secretMatches(provided, form.secret)) {
    return next(new ApiError(401, "UNAUTHORIZED", "Missing or wrong secret"));
  }
  next();
}

function requireSupportedType(req: Request, _res: Response, next: NextFunction): void {
  if (!req.is([JSON_TYPE, FORM_TYPE])) {
    return next(
      new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", `Send the body as ${JSON_TYPE} or ${FORM_TYPE}`),
    );
  }
  next();
}

/** Maps every thrown error to the API's JSON error shape. */
function errorHandler(logger: Logger) {
  return (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
    if (error instanceof ApiError) {
      return sendError(res, error.status, error.code, error.message);
    }
    if (error instanceof SheetsError) {
      logger.warn(
        { formId: res.locals.formId, googleStatus: error.status, detail: error.detail },
        "google sheets request failed",
      );
      return sendError(res, 502, "SHEETS_ERROR", error.message);
    }
    const type = (error as { type?: unknown } | null)?.type;
    if (type === "entity.too.large") {
      return sendError(res, 413, "PAYLOAD_TOO_LARGE", `Body is larger than ${BODY_LIMIT}`);
    }
    if (type === "entity.parse.failed") {
      return sendError(res, 400, "VALIDATION_ERROR", "Body is not valid JSON");
    }
    if (type === "encoding.unsupported" || type === "charset.unsupported") {
      return sendError(res, 415, "UNSUPPORTED_MEDIA_TYPE", "Unsupported body encoding or charset");
    }
    logger.error({ err: error, formId: res.locals.formId }, "unexpected error");
    sendError(res, 500, "INTERNAL_ERROR", "Something went wrong.");
  };
}

/** Builds the Express app. Everything it needs is passed in, so tests can swap the Google writer for a fake. */
export function createApp(deps: AppDeps): express.Express {
  const logger = deps.logger ?? createLogger();
  const demoForm = deps.demo ? deps.config.forms.get(deps.demo.formId) : undefined;
  if (deps.demo && !demoForm) {
    throw new Error(`DEMO_FORM_ID "${deps.demo.formId}" is not a form in the forms config`);
  }
  const now = deps.now ?? (() => new Date());
  const app = express();

  // Cloud Run (and most hosts) sit behind one proxy; trust it so req.ip is the real client.
  // Running with no proxy in front? Use false, or clients could fake X-Forwarded-For.
  app.set("trust proxy", deps.trustProxy ?? 1);
  app.disable("x-powered-by");

  // One log line per request. Only safe fields: never the body, query string or headers.
  app.use((req, res, next) => {
    const start = performance.now();
    res.on("finish", () => {
      logger.info(
        {
          method: req.method,
          path: req.path,
          formId: res.locals.formId,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - start),
        },
        "request",
      );
    });
    next();
  });

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const limiter = rateLimit({
    windowMs: 60_000,
    limit: deps.rateLimitPerMinute ?? 60,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => sendError(res, 429, "RATE_LIMITED", "Too many requests, try again in a minute"),
  });

  const parsers = [
    express.json({ limit: BODY_LIMIT, type: JSON_TYPE }),
    express.urlencoded({ limit: BODY_LIMIT, extended: false, type: FORM_TYPE }),
  ];

  app.options("/webhook/:formId", findForm(deps.config), cors);

  app.post(
    "/webhook/:formId",
    findForm(deps.config),
    cors,
    limiter,
    requireSecret,
    requireSupportedType,
    ...parsers,
    async (req: Request, res: Response) => {
      const form = res.locals.form as FormConfig;
      const row = buildRow(form, req.body, now());
      const { updatedRange } = await deps.writer.appendRow(form.spreadsheetId, form.sheetName, row);
      if (form.redirectUrl && req.is(FORM_TYPE)) {
        res.redirect(303, form.redirectUrl);
        return;
      }
      res.status(201).json({ ok: true, formId: form.id, updatedRange });
    },
  );

  if (deps.demo && demoForm) {
    const page = renderDemoPage(demoForm, deps.demo);
    app.get("/", (_req, res) => res.redirect(302, "/demo"));
    app.get("/demo", (_req, res) => {
      res.set({ "Content-Security-Policy": DEMO_CSP, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
      res.type("html").send(page);
    });
    app.get("/demo.js", (_req, res) => {
      res.set({ "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=300" });
      res.type("application/javascript").send(DEMO_SCRIPT);
    });
  }

  app.use((_req, res) => sendError(res, 404, "NOT_FOUND", "Route not found"));
  app.use(errorHandler(logger));
  return app;
}
