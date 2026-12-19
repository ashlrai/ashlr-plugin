#!/usr/bin/env bun
/**
 * _inline-group.ts — runs several `decide(payload)` hooks in one bun process.
 *
 * scripts/hook-bootstrap.mjs starts this once per event with the files of
 * every selected `--inline` hook as arguments. Each of those hooks would
 * otherwise start its own bun (~30ms of CPU apiece) only to read the same
 * stdin payload and print a line of JSON.
 *
 * Contract: stdin is the hook payload; stdout is one JSON line per hook that
 * returned something. A hook that fails to load or throws is recorded and
 * skipped — the others still answer. Never throws, always exits 0.
 *
 * A hook may record its own timing row (recordHookTiming); the rows of the
 * whole group are flushed once, after the answers are printed, as one ledger
 * write instead of one per hook process.
 */

import { basename } from "path";
import { pathToFileURL } from "url";
import { noteHookError } from "./_hook-errors";
import { flushHookTimings, installHookTimeout, readStdin } from "./pretooluse-common";

installHookTimeout("inline-group");

let payload: unknown = {};
try {
  const raw = await readStdin();
  if (raw) payload = JSON.parse(raw);
} catch {
  // Unparseable payload: every hook sees {} and passes through.
}

const lines = await Promise.all(
  process.argv.slice(2).map(async (file) => {
    try {
      const hook = (await import(pathToFileURL(file).href)) as { decide: (p: unknown) => unknown };
      return JSON.stringify(await hook.decide(payload)) ?? "";
    } catch (e) {
      noteHookError(basename(file).replace(/\.[cm]?[jt]s$/, ""), "decide", e);
      return "";
    }
  }),
);
process.stdout.write(lines.filter(Boolean).join("\n"));
await flushHookTimings();
