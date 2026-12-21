#!/usr/bin/env bun
/**
 * Install the ONNX summarization model for ashlr's offline provider.
 *
 * Target model: Xenova/distilbart-cnn-6-6 (seq2seq text summarization, ~300MB)
 * Source:        https://huggingface.co/Xenova/distilbart-cnn-6-6
 * Model dir:     ~/.ashlr/models/distilbart/
 *
 * After running this script:
 *   - The ONNX provider activates automatically when ANTHROPIC_API_KEY is absent.
 *   - Or force it: ASHLR_LLM_PROVIDER=onnx
 *
 * Note: onnxruntime-node must be installed first (optional dependency):
 *   bun add onnxruntime-node
 * npm 11 also needs "allowScripts": { "onnxruntime-node": true } in package.json.
 * See docs/llm-providers.md.
 *
 * Disk space: ~300MB total (encoder ~200MB + decoder ~100MB + tokenizer files).
 * This is why the model is NOT bundled by default — run this script only if you
 * want offline summarization without an Anthropic API key.
 */

import { mkdir, writeFile } from "fs/promises";
import { existsSync, statSync } from "fs";
import { join } from "path";
import { home } from "../servers/_home.ts";
import { CliError, exitWithError, guardFlags, REINSTALL_FIX } from "./lib/cli-errors.ts";

const MODEL_DIR = join(home(), ".ashlr", "models", "distilbart");

// Hugging Face ONNX-exported files from the Xenova/transformers.js project.
const HF_BASE = "https://huggingface.co/Xenova/distilbart-cnn-6-6/resolve/main";
const MODEL_FILES = [
  { name: "config.json",                        path: "config.json",                          sizeMB: "<1" },
  { name: "tokenizer.json",                     path: "tokenizer.json",                       sizeMB: "1"  },
  { name: "tokenizer_config.json",              path: "tokenizer_config.json",                sizeMB: "<1" },
  { name: "onnx/encoder_model.onnx",            path: "onnx/encoder_model.onnx",              sizeMB: "195" },
  { name: "onnx/decoder_model_merged.onnx",     path: "onnx/decoder_model_merged.onnx",       sizeMB: "107" },
];

function fmtBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${bytes} B`;
}

async function downloadFile(url: string, dest: string): Promise<void> {
  const dir = join(dest, "..");
  await mkdir(dir, { recursive: true });
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(), 10 * 60 * 1000); // 10min per file
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
    const buf = await res.arrayBuffer();
    await writeFile(dest, new Uint8Array(buf));
  } finally {
    clearTimeout(timeout);
  }
}

async function main(): Promise<void> {
  console.log("ashlr ONNX model installer");
  console.log("Model: Xenova/distilbart-cnn-6-6 (seq2seq summarization)");
  console.log(`Model directory: ${MODEL_DIR}`);
  console.log("");

  // Check onnxruntime-node
  let onnxInstalled = false;
  try {
    require("onnxruntime-node");
    console.log("✓ onnxruntime-node: installed");
    onnxInstalled = true;
  } catch {
    console.log("⚠ onnxruntime-node: NOT installed");
    console.log("");
    console.log("The ONNX provider requires onnxruntime-node. It is not part of the default install.");
    console.log("Install it with:");
    console.log("  bun add onnxruntime-node");
    console.log("npm 11 skips its install script unless package.json contains:");
    console.log('  "allowScripts": { "onnxruntime-node": true }');
    console.log("See docs/llm-providers.md.");
    console.log("");
    console.log("Continuing to download the model files — you can install onnxruntime-node after.");
    console.log("");
  }

  await mkdir(join(MODEL_DIR, "onnx"), { recursive: true });

  console.log(`Downloading ${MODEL_FILES.length} files from Hugging Face (~300MB total)...`);
  console.log("This will take several minutes on a typical connection.");
  console.log("");

  let downloaded = 0;
  let skipped = 0;
  const failures: DownloadFailure[] = [];

  for (const file of MODEL_FILES) {
    const dest = join(MODEL_DIR, file.name);
    if (existsSync(dest)) {
      const size = statSync(dest).size;
      console.log(`  SKIP  ${file.name}  (${fmtBytes(size)}, already exists)`);
      skipped++;
      continue;
    }
    const url = `${HF_BASE}/${file.path}`;
    process.stdout.write(`  DL    ${file.name} (~${file.sizeMB} MB) ... `);
    try {
      await downloadFile(url, dest);
      const size = statSync(dest).size;
      console.log(`done (${fmtBytes(size)})`);
      downloaded++;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      console.log(`FAILED: ${reason}`);
      failures.push({ file: file.name, reason });
    }
  }

  console.log("");

  if (failures.length > 0) throw downloadFailureError(failures, MODEL_FILES.length);

  // Total size
  let totalBytes = 0;
  for (const file of MODEL_FILES) {
    const dest = join(MODEL_DIR, file.name);
    if (existsSync(dest)) totalBytes += statSync(dest).size;
  }

  console.log(`✓ Model installed: ${fmtBytes(totalBytes)} in ${MODEL_DIR}`);
  if (downloaded > 0) console.log(`  ${downloaded} file(s) downloaded, ${skipped} skipped`);
  console.log("");

  if (!onnxInstalled) {
    console.log("Next step: install onnxruntime-node to activate the ONNX provider:");
    console.log("  bun add onnxruntime-node");
    console.log('npm 11 also needs "allowScripts": { "onnxruntime-node": true } in package.json.');
    console.log("See docs/llm-providers.md.");
    console.log("");
  } else {
    console.log("ONNX provider is ready. It activates automatically when:");
    console.log("  - ANTHROPIC_API_KEY is not set");
    console.log("  - ASHLR_LLM_URL is not set");
    console.log("");
    console.log("Or force it: ASHLR_LLM_PROVIDER=onnx");
  }

  console.log("Verify the install: /ashlr-doctor (or: ashlr-plugin doctor)");
}

export interface DownloadFailure {
  file: string;
  reason: string;
}

/** Some model files did not download. Finished files stay; a rerun skips them. */
export function downloadFailureError(failures: readonly DownloadFailure[], total: number): CliError {
  const first = failures[0]!;
  const http = /^HTTP (\d{3})/.exec(first.reason)?.[1];
  const why = http === "404"
    ? `Hugging Face no longer serves ${first.file} at the expected URL (HTTP 404); this script needs an update`
    : `${first.file}: ${first.reason} (network down, proxy or firewall blocking huggingface.co, or a Hugging Face outage)`;
  return new CliError({
    what: `${failures.length} of ${total} model files failed to download`,
    why,
    fix: http === "404"
      ? REINSTALL_FIX
      : "check that https://huggingface.co opens from this machine, then rerun: bun run install-onnx-model   (finished files are skipped)",
  });
}

if (import.meta.main) {
  guardFlags("ashlr install-onnx-model", "install-onnx-model", process.argv.slice(2), {});
  // Network and disk errors print one actionable message; the stack only under --debug.
  main().catch(exitWithError("ashlr install-onnx-model", 1));
}
