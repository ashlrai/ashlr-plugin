#!/usr/bin/env bun
/**
 * ashlr-genome MCP server.
 *
 * The active genome scribe loop — exposes three tools that let an agent
 * propose, consolidate, and inspect evolutionary updates to the project
 * genome stored under `.ashlrcode/genome/`.
 *
 *   ashlr__genome_propose     — queue a proposed update to a section
 *   ashlr__genome_consolidate — merge pending proposals into the genome
 *                                (optionally via an OpenAI-compatible LLM)
 *   ashlr__genome_status      — compact report of pending + recent mutations
 *
 * All heavy lifting (pending queue, mutation log, merge semantics) lives in
 * @ashlr/core-efficiency's `scribe.ts`. This server is a thin MCP adapter.
 */

import {
  consolidateProposals,
  genomeExists,
  loadManifest,
  loadMutations,
  loadPendingProposals,
  proposeUpdate,
} from "@ashlr/core-efficiency/genome";
import type {
  GenomeProposal,
  MutationRecord,
} from "@ashlr/core-efficiency/genome";
import type {
  LLMSummarizer,
  ProviderRequest,
  StreamEvent,
} from "@ashlr/core-efficiency";
import { safeKeyedFetch } from "./_gateway-target.ts";
import { exitWithError, formatCliError } from "../scripts/lib/cli-errors";

// ---------------------------------------------------------------------------
// LLM shim — OpenAI-compatible chat.completions streaming
// ---------------------------------------------------------------------------

/** Local LLM on loopback by IP literal; `localhost` by name is not accepted for a keyed call. */
export const DEFAULT_GENOME_LLM_URL = "http://127.0.0.1:1234/v1";

/**
 * Build a minimal LLMSummarizer that hits an OpenAI-compatible endpoint.
 *
 * The endpoint comes only from user config ($ASHLR_LLM_URL, else local LM
 * Studio at http://127.0.0.1:1234/v1), never from a tool argument, so the
 * model cannot choose where $ASHLR_LLM_KEY or genome content goes.
 * safeKeyedFetch() applies the gateway rules (https, or http only to
 * 127.0.0.1 / [::1]; no credentials in the URL; no redirects).
 */
export function buildLLMShim(): LLMSummarizer | undefined {
  const base = (process.env.ASHLR_LLM_URL ?? "").trim() || DEFAULT_GENOME_LLM_URL;
  const key = process.env.ASHLR_LLM_KEY ?? "";
  const model = process.env.ASHLR_LLM_MODEL ?? "local";

  const endpoint = base.replace(/\/+$/, "") + "/chat/completions";

  return {
    async *stream(req: ProviderRequest): AsyncGenerator<StreamEvent> {
      // Collapse the core-efficiency message shape into OpenAI format.
      const messages = [
        { role: "system", content: req.systemPrompt },
        ...req.messages.map((m) => ({
          role: m.role === "tool" ? "user" : m.role,
          content:
            typeof m.content === "string"
              ? m.content
              : m.content
                  .map((b) => (b.type === "text" ? b.text : ""))
                  .join(""),
        })),
      ];

      let res: Response;
      try {
        res = await safeKeyedFetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({
            model,
            messages,
            stream: true,
            max_tokens: req.maxTokens ?? 2048,
          }),
        });
      } catch (err) {
        // Network error — yield nothing so scribe falls through to sequential.
        yield { type: "message_end", stopReason: "end_turn" };
        return;
      }

      if (!res.ok || !res.body) {
        yield { type: "message_end", stopReason: "end_turn" };
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      // Cap per-frame payload at 1 MB — OpenAI chat.completion deltas are
      // kilobytes at most, so anything larger is a misbehaving upstream.
      // Reject rather than parse so we bound memory on hostile input.
      const MAX_SSE_FRAME_BYTES = 1024 * 1024;
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        // OpenAI SSE: "data: {...}\n\n"
        let idx: number;
        while ((idx = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") continue;
          if (payload.length > MAX_SSE_FRAME_BYTES) {
            // Drop the frame, don't throw — stream may still recover.
            continue;
          }
          try {
            const j = JSON.parse(payload);
            const delta = j?.choices?.[0]?.delta?.content;
            if (typeof delta === "string" && delta.length > 0) {
              yield { type: "text_delta", text: delta };
            }
          } catch {
            /* skip malformed frame */
          }
        }
      }
      yield { type: "message_end", stopReason: "end_turn" };
    },
  };
}

// ---------------------------------------------------------------------------
// Tool arg types
// ---------------------------------------------------------------------------

export interface ProposeArgs {
  section: string;
  content: string;
  operation?: "append" | "update" | "create";
  rationale: string;
  cwd?: string;
}

export interface ConsolidateArgs {
  model?: string;
  cwd?: string;
}

export interface StatusArgs {
  cwd?: string;
}

// ---------------------------------------------------------------------------
// Tool implementations
// ---------------------------------------------------------------------------

async function resolveCwd(explicit?: string): Promise<string> {
  return explicit ?? process.cwd();
}

async function currentGeneration(cwd: string): Promise<number> {
  const m = await loadManifest(cwd);
  return m?.generation?.number ?? 1;
}

export async function handlePropose(args: ProposeArgs): Promise<string> {
  const cwd = await resolveCwd(args.cwd);
  if (!genomeExists(cwd)) {
    return formatCliError({
      what: "no genome found at .ashlrcode/genome",
      why: "this project has not been initialized with an Ashlr genome yet",
      fix: `run /ashlr-genome-init, or from a terminal run: bun run scripts/genome-init.ts --dir "${cwd}"`,
    }, "ashlr__genome_propose").trimEnd();
  }
  if (typeof args.section !== "string" || args.section.length === 0) {
    return formatCliError({
      what: "'section' is required",
      why: "each proposal must target a section path relative to .ashlrcode/genome",
      fix: 'pass section, for example ashlr__genome_propose {"section": "knowledge/decisions.md", "content": "...", "rationale": "..."}',
    }, "ashlr__genome_propose").trimEnd();
  }
  if (typeof args.content !== "string" || args.content.length === 0) {
    return formatCliError({
      what: "'content' is required",
      why: "a genome proposal needs the markdown content to append, update, or create",
      fix: 'pass a non-empty content string, for example ashlr__genome_propose {"section": "knowledge/decisions.md", "content": "...", "rationale": "..."}',
    }, "ashlr__genome_propose").trimEnd();
  }
  if (typeof args.rationale !== "string" || args.rationale.length === 0) {
    return formatCliError({
      what: "'rationale' is required",
      why: "proposals record why a change was made so consolidation can resolve conflicts",
      fix: 'pass a 1-3 sentence rationale, for example ashlr__genome_propose {"section": "knowledge/decisions.md", "content": "...", "rationale": "why this matters"}',
    }, "ashlr__genome_propose").trimEnd();
  }
  const operation = args.operation ?? "append";
  if (!["append", "update", "create"].includes(operation)) {
    return formatCliError({
      what: `invalid operation '${operation}'`,
      why: 'ashlr__genome_propose only supports "append", "update", or "create"',
      fix: 'pass operation: "append", "update", or "create", or omit it to default to "append"',
    }, "ashlr__genome_propose").trimEnd();
  }
  const generation = await currentGeneration(cwd);
  const id = await proposeUpdate(cwd, {
    section: args.section,
    content: args.content,
    operation,
    rationale: args.rationale,
    agentId: "ashlr:code",
    generation,
  });
  return `proposal ${id} queued · section ${args.section} · op ${operation} · gen ${generation}`;
}

export async function handleConsolidate(args: ConsolidateArgs): Promise<string> {
  const cwd = await resolveCwd(args.cwd);
  if (!genomeExists(cwd)) {
    return formatCliError({
      what: "no genome found at .ashlrcode/genome",
      why: "there is no initialized genome or pending proposal queue in this folder",
      fix: `run /ashlr-genome-init, or from a terminal run: bun run scripts/genome-init.ts --dir "${cwd}"`,
    }, "ashlr__genome_consolidate").trimEnd();
  }
  const pending = await loadPendingProposals(cwd);
  if (pending.length === 0) {
    return "ashlr__genome_consolidate · no pending proposals";
  }
  // Only construct the LLM shim if caller explicitly requested one OR env is
  // configured. When args.model is the literal string "none", skip the shim
  // and fall through to sequential-apply. Any other `model` value only opts
  // in to LLM merging; it is never used as an endpoint.
  let router: LLMSummarizer | undefined;
  if (args.model === "none") {
    router = undefined;
  } else if (args.model || process.env.ASHLR_LLM_URL || process.env.ASHLR_LLM_KEY) {
    router = buildLLMShim();
  } else {
    // No configured endpoint — sequential-apply keeps this deterministic and
    // offline. Users opt into LLM merging by passing `model` or setting env.
    router = undefined;
  }
  const result = await consolidateProposals(cwd, router);
  return `consolidated · applied ${result.applied} · skipped ${result.skipped} · from ${pending.length} pending`;
}

export function renderStatus(
  pending: GenomeProposal[],
  mutations: MutationRecord[],
  currentGen: number,
): string {
  const genMutations = mutations.filter((m) => m.generation === currentGen);
  const lines: string[] = [];
  lines.push(
    `genome · ${pending.length} pending proposal${pending.length === 1 ? "" : "s"} · ${genMutations.length} mutation${genMutations.length === 1 ? "" : "s"} this gen`,
  );
  if (pending.length > 0) {
    lines.push("  pending:");
    for (const p of pending) {
      const snippet = (p.rationale ?? "").replace(/\s+/g, " ").slice(0, 80);
      lines.push(`    ${p.id}: ${p.section} · ${p.operation} · "${snippet}"`);
    }
  }
  if (mutations.length > 0) {
    lines.push("  recent mutations:");
    const recent = mutations.slice(-5);
    for (const m of recent) {
      const when = m.timestamp.slice(0, 16).replace("T", " ");
      lines.push(`    - ${when} · ${m.section} · by ${m.agentId}`);
    }
  }
  return lines.join("\n");
}

export async function handleStatus(args: StatusArgs): Promise<string> {
  const cwd = await resolveCwd(args.cwd);
  if (!genomeExists(cwd)) {
    return `ashlr__genome_status · no genome found at .ashlrcode/genome\n  fix: run /ashlr-genome-init (or: bun run scripts/genome-init.ts --dir "${cwd}")`;
  }
  const [pending, mutations, gen] = await Promise.all([
    loadPendingProposals(cwd),
    loadMutations(cwd),
    currentGeneration(cwd),
  ]);
  return renderStatus(pending, mutations, gen);
}

// ---------------------------------------------------------------------------
// Standalone entry: same registry and dispatch the router uses.
// ---------------------------------------------------------------------------

if (import.meta.main) {
  await import("./genome-server-handlers");
  const { runStandalone } = await import("./_tool-base");
  await runStandalone("ashlr-genome", "0.1.0").catch(exitWithError("ashlr-genome", 1));
}
