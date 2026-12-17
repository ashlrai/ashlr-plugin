/**
 * Public contract of servers/_pricing.ts as users see it: every "$ saved"
 * figure (status line, /ashlr-savings, dashboard, weekly digest) goes through
 * these functions, so a model id must land on its own price.
 *
 * Regression: only CLAUDE_CODE_MODEL had its "claude-" prefix stripped, and
 * nothing turned the "-4-7" version form into "-4.7". Real ids such as
 * "claude-opus-4-7", "claude-haiku-4-5-20251001" or a bare "opus" fell
 * through to the Sonnet default, so Opus users saw a fraction of their
 * savings and ASHLR_PRICING_MODEL only worked with hand-written short keys.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  DEFAULT_PRICING_MODEL,
  PRICING_TABLE,
  costFor,
  costForLLM,
  costForSummarizer,
  getInputPriceForModel,
  pricing,
  pricingModel,
  resolvePricingKey,
} from "../servers/_pricing";

const ENV_KEYS = [
  "ASHLR_PRICING_MODEL",
  "CLAUDE_CODE_MODEL",
  "ASHLR_LLM_PROVIDER",
  "ASHLR_LLM_URL",
  "ANTHROPIC_API_KEY",
] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const DEFAULT_IN = PRICING_TABLE[DEFAULT_PRICING_MODEL]!.inUsd;

describe("model ids resolve to their own price", () => {
  test.each([
    ["claude-sonnet-4-6", 2.5],
    ["claude-sonnet-4-5", 3.0],
    ["claude-opus-4-7", 18.0],
    ["claude-opus-4-7[1m]", 18.0],
    ["claude-opus-4-20250514", 15.0],
    ["claude-haiku-4-5-20251001", 0.8],
    ["  OPUS-4.7  ", 18.0],
    ["claude-sonnet-4.5", 3.0],
  ])("%s → $%d/MTok input", (id, inUsd) => {
    expect(pricing(id).inUsd).toBeCloseTo(inUsd, 6);
    expect(costFor(1_000_000, id)).toBeCloseTo(inUsd, 6);
  });

  test("a bare family name or an unlisted version stays in its family", () => {
    expect(resolvePricingKey("opus")).toBe("opus-4.7");
    expect(resolvePricingKey("claude-opus-4-9")).toBe("opus-4.7");
    expect(resolvePricingKey("haiku")).toBe("haiku-4.5");
    expect(resolvePricingKey("sonnet")).toBe("sonnet-4.6");
    expect(pricing("opus").inUsd).toBeGreaterThan(pricing("sonnet").inUsd);
  });

  test("names that are no Claude model resolve to nothing", () => {
    expect(resolvePricingKey("gpt-5")).toBeNull();
    expect(resolvePricingKey("does-not-exist")).toBeNull();
    expect(resolvePricingKey("")).toBeNull();
  });
});

describe("model selection precedence", () => {
  test("argument, then ASHLR_PRICING_MODEL, then CLAUDE_CODE_MODEL, then the default", () => {
    expect(pricingModel()).toBe(DEFAULT_PRICING_MODEL);

    process.env.CLAUDE_CODE_MODEL = "claude-haiku-4-5";
    expect(pricingModel()).toBe("haiku-4.5");

    process.env.ASHLR_PRICING_MODEL = "claude-opus-4-7";
    expect(pricingModel()).toBe("opus-4.7");
    expect(costFor(1_000_000)).toBeCloseTo(18.0, 6);

    expect(pricingModel("sonnet-4.5")).toBe("sonnet-4.5");
  });

  test("blank values are skipped rather than treated as a model", () => {
    process.env.ASHLR_PRICING_MODEL = "   ";
    process.env.CLAUDE_CODE_MODEL = "claude-opus-4-7";
    expect(pricingModel("  ")).toBe("opus-4.7");
  });
});

describe("unknown models never break rendering", () => {
  test("falls back to the default price and warns once per name", () => {
    const writes: string[] = [];
    const spy = spyOn(process.stderr, "write").mockImplementation(((chunk: string | Uint8Array) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stderr.write);
    try {
      const name = `mystery-model-${Date.now()}`;
      expect(pricing(name).inUsd).toBe(DEFAULT_IN);
      expect(pricing(name).inUsd).toBe(DEFAULT_IN);
      const mine = writes.filter((w) => w.includes(name));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toContain(`defaulting to ${DEFAULT_PRICING_MODEL}`);
    } finally {
      spy.mockRestore();
    }
  });

  test("costFor clamps negative and non-finite token counts to $0", () => {
    for (const bad of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(costFor(bad)).toBe(0);
      expect(costForSummarizer(bad)).toBe(0);
    }
  });
});

describe("costForLLM (what a summarization call cost the user)", () => {
  test("Anthropic key and hosted proxy bill Haiku input and output rates", () => {
    expect(costForLLM("anthropic", 1_000_000, 0)).toBeCloseTo(0.8, 6);
    expect(costForLLM("cloud", 0, 1_000_000)).toBeCloseTo(4.0, 6);
    expect(costForLLM("anthropic", 500_000, 250_000)).toBeCloseTo(0.4 + 1.0, 6);
  });

  test("local, ONNX and disabled providers cost nothing", () => {
    for (const p of ["onnx", "local", "none"] as const) {
      expect(costForLLM(p, 1_000_000, 1_000_000)).toBe(0);
    }
  });

  test("bad token counts count as zero instead of producing NaN", () => {
    expect(costForLLM("anthropic", Number.NaN, -5)).toBe(0);
    expect(costForLLM("anthropic", 1_000_000, Number.NaN)).toBeCloseTo(0.8, 6);
  });
});

describe("summarizer pricing accepts the same ids", () => {
  test("getInputPriceForModel resolves full ids", () => {
    expect(getInputPriceForModel("claude-haiku-4-5-20251001")).toBeCloseTo(0.8, 6);
    expect(getInputPriceForModel("claude-opus-4-7")).toBeCloseTo(18.0, 6);
    expect(getInputPriceForModel("unknown-thing")).toBe(DEFAULT_IN);
  });

  test("an ASHLR_PRICING_MODEL pin written as a full id is honored", () => {
    process.env.ASHLR_PRICING_MODEL = "claude-opus-4-7";
    expect(costForSummarizer(1_000_000)).toBeCloseTo(18.0, 6);
  });
});
