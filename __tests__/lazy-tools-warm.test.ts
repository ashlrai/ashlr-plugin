/**
 * warmTools() pre-imports hot handler modules so the first tools/call after
 * the MCP handshake does not pay the lazy dynamic-import. Verify the warm is
 * real (the placeholder is replaced by the handler the module registers),
 * scoped to the named tools only, and that a bad specifier is swallowed —
 * the call path retries the import itself.
 */
import { describe, expect, test } from "bun:test";

import { getTool, __snapshotRegistryForTests, __restoreRegistryForTests } from "../servers/_tool-base";
import { registerLazyTools, warmTools } from "../servers/_lazy-tools";

async function waitFor(predicate: () => boolean, ms = 5_000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return false;
}

describe("warmTools", () => {
  test("replaces only the named tools' lazy handlers", async () => {
    const snap = __snapshotRegistryForTests();
    try {
      registerLazyTools();
      const lazyLs = getTool("ashlr__ls")!.handler;
      const lazyRead = getTool("ashlr__read")!.handler;
      warmTools(["ashlr__ls"]);
      expect(await waitFor(() => getTool("ashlr__ls")!.handler !== lazyLs)).toBe(true);
      // Not warmed: still the lazy placeholder.
      expect(getTool("ashlr__read")!.handler).toBe(lazyRead);
    } finally {
      __restoreRegistryForTests(snap);
    }
  });

  test("ignores unknown and gated tool names without throwing", async () => {
    const snap = __snapshotRegistryForTests();
    try {
      registerLazyTools();
      warmTools(["ashlr__nope", "ashlr__pipe"]); // pipe is env-gated off by default
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      __restoreRegistryForTests(snap);
    }
  });
});
