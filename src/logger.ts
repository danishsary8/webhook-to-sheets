import { pino, type Logger } from "pino";

/** JSON logger. Secret-carrying fields are redacted in case they are ever logged by mistake. */
export function createLogger(): Logger {
  return pino({
    level: process.env.LOG_LEVEL || "info",
    redact: {
      paths: ['req.headers["x-webhook-secret"]', "req.headers.authorization", "req.query.key"],
      censor: "[redacted]",
    },
  });
}
