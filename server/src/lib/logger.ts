/**
 * logger.ts — structured pino logger + Hono request logging middleware.
 *
 * - JSON in production, pretty-printed in development.
 * - Redacts PII fields from all log output.
 * - Exports `logger` (base) and `httpLogger` (Hono middleware).
 */

import pino from "pino";
import type { Context, Next } from "hono";
import { randomUUID } from "crypto";

const isDev = (process.env["NODE_ENV"] ?? "development") === "development";

const REDACTED_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.body.text",
  "req.body.systemPrompt",
  "req.body.email",
  "body.text",
  "body.systemPrompt",
  "body.email",
  "email",
  "authorization",
  "cookie",
];

export const logger = pino({
  level: process.env["LOG_LEVEL"] ?? (isDev ? "debug" : "info"),
  redact: { paths: REDACTED_PATHS, censor: "[REDACTED]" },
  ...(isDev
    ? {
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "SYS:standard", ignore: "pid,hostname" },
        },
      }
    : {}),
});

/**
 * Hono middleware: assigns x-request-id and logs request metadata via pino.
 */
export async function httpLogger(c: Context, next: Next): Promise<void> {
  const requestId =
    (c.req.header("x-request-id") as string | undefined) ?? randomUUID();
  c.header("x-request-id", requestId);

  const start = Date.now();

  await next();

  const latencyMs = Date.now() - start;
  const user = c.get("user" as never) as { id?: string } | undefined;

  logger.info({
    requestId,
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    status: c.res.status,
    latencyMs,
    user_id: user?.id,
  });
}
