import { expect, test } from "bun:test";
import { redactSecrets } from "../servers/_crash-dump.ts";
import { fleetAuthor, redactCredValues } from "../scripts/fleet-author.ts";

// The S8786-flagged pattern, kept verbatim to prove the rewrite matches identically.
const OLD_CRED = /((["']?[\w-]*(?:token|secret|password|api[_-]?key)["']?)\s*[:=]\s*)("(?:[^"\n]*)"|'[^'\n]*'|[^\s,;]+)/gi;
const redact = redactCredValues;

const keys = ["", "'", '"', "x", "ab", "token", "secret", "password", "api_key", "apikey", "api-key",
  "my_token", "x-token", "token_", "tokenx", "xtoken", "secretly", "tokenize", "API_KEY", "Secret",
  "token'", "\"token", "x'token", "x'token'", "'token'", "a'b'token", "token''",
  "étoken", "-token", "_token", "!token", "a_b", "0k", "P4SSW0RD", "pass", "sec", "key", "token-secret", "notoken"];
const separators = ["=", ":", " =", " :", "= ", ": ", " = ", "  =  ", "'=", "\"=", "' =", "\" =", "", " \t=\t"];
const values = ["v", "abc", "a b", "a,b", "a;b", "'quoted'", "\"dq\"", "''", "\"\"", "'a b'", "=v", ":v",
  ";", ",", "!x", "v=w", "x'y", ""];
const contexts = ["", "prefix ", "INFO ", "ERR x=1 ", " mid", ";tail", ",end", "'q' ", " \"d\" "];

test("credential redaction produces identical output to the flagged pattern", () => {
  const corpus: string[] = [];
  for (const key of keys) for (const separator of separators) for (const value of values) {
    corpus.push(key + separator + value);
    for (const context of contexts) corpus.push(context + key + separator + value);
  }
  for (const line of corpus) {
    expect(redact(line)).toBe(line.replace(OLD_CRED, "$1[REDACTED]"));
  }
});

test("credential redaction still fires through fleetAuthor on the real path", () => {
  const report = fleetAuthor("", 'ERROR OPENAI_API_KEY=fixture-value GITHUB_TOKEN="fixture value"', Buffer.alloc(0));
  expect(report.last_codex_error).toBe('ERROR OPENAI_API_KEY=[REDACTED] GITHUB_TOKEN=[REDACTED]');
  expect(fleetAuthor("", "ERROR token=fixture-credential", Buffer.alloc(0)).last_codex_error)
    .toBe("ERROR token=[REDACTED]");
});

test("production redact chain matches the flagged pattern on sampled lines", () => {
  // Reference: the old pattern inside the same surrounding chain.
  const reference = (line: string) => redactSecrets(line)
    .replace(OLD_CRED, "$1[REDACTED]")
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, "[REDACTED]")
    .replace(/[A-Za-z0-9_+\/-]{32,}={0,2}/g, "[REDACTED]").slice(0, 1000);
  let n = 0;
  for (const key of keys) for (const separator of separators) for (const value of values) {
    if (++n % 89) continue;
    const line = `ERROR ${key}${separator}${value}`;
    expect(fleetAuthor("", line, Buffer.alloc(0)).last_codex_error).toBe(reference(line));
  }
});

// CPU time, not wall clock: a preempted timeslice must not trip the budget
// (same reasoning as the router cold-start bound — wall flakes under load,
// the process's own CPU does not).
const cpuMs = () => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

test("a long hostile credential line redacts in well under 50ms", () => {
  for (const hostile of ["x".repeat(200_000), "x".repeat(200_000) + "=v",
    "token".repeat(30_000), "abc ".repeat(50_000) + "=v", "'".repeat(100_000) + "token=v"]) {
    const start = cpuMs();
    redact(`ERROR ${hostile}`);
    expect(cpuMs() - start).toBeLessThan(50);
  }
  const start = cpuMs();
  fleetAuthor("", `ERROR ${"x".repeat(200_000)}token=v`, Buffer.alloc(0));
  expect(cpuMs() - start).toBeLessThan(50);
});
