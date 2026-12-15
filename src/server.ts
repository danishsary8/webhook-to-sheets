import { createApp } from "./app.js";
import { loadConfig, parseTrustProxy } from "./config.js";
import { parseDemoSettings } from "./demo.js";
import { createLogger } from "./logger.js";
import { createGoogleSheetWriter } from "./sheets.js";

const SHUTDOWN_TIMEOUT_MS = 10_000;
const logger = createLogger();

let app;
try {
  const config = loadConfig();
  const demo = parseDemoSettings(process.env);
  app = createApp({
    config,
    writer: createGoogleSheetWriter(),
    logger,
    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
    ...(demo ? { demo } : {}),
  });
  logger.info({ forms: [...config.forms.keys()] }, "config loaded");
} catch (error) {
  logger.fatal((error as Error).message);
  process.exit(1);
}

const port = Number(process.env.PORT) || 8080;
const server = app.listen(port, () => {
  logger.info({ port }, "server listening");
});

// Cloud Run sends SIGTERM before stopping a container: finish open requests, then exit.
function shutdown(signal: string): void {
  logger.info({ signal }, "shutting down");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), SHUTDOWN_TIMEOUT_MS).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
