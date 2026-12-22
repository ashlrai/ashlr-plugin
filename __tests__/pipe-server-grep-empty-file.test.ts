import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { timingBudgetMs } from "../scripts/timing-budget";

test("ctx.grep returns no matches when searching a zero-byte file", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "ashlr-pipe-empty-file-")));
  const client = new Client({ name: "pipe-grep-empty-file", version: "1" });

  try {
    const emptyFile = join(home, "empty.txt");
    await writeFile(emptyFile, "");
    // A sibling matches both patterns, so an accidentally broadened search fails.
    await writeFile(join(home, "sibling.txt"), "needle\n\n");

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["run", join(import.meta.dir, "../servers/_router.ts")],
      cwd: home,
      env: {
        PATH: process.env.PATH ?? "",
        HOME: home,
        ASHLR_ALLOW_PROJECT_PATHS: home,
        ASHLR_PIPE_ENABLE: "1",
        ASHLR_GENOME_RETRIEVAL: "off",
        ASHLR_TELEMETRY: "off",
        ASHLR_CONTEXT_DB_DISABLE: "1",
        ASHLR_SESSION_LOG: "0",
        ASHLR_STATS_SYNC: "1",
      },
      stderr: "pipe",
    });
    await client.connect(transport);

    for (const pattern of ["needle", "^$"]) {
      const args = { pattern, cwd: emptyFile, bypassSummary: true };
      const direct = await client.callTool({ name: "ashlr__grep", arguments: args });
      expect(direct.isError).not.toBe(true);
      expect(direct.content).toEqual([{ type: "text", text: "[no matches]" }]);

      const piped = await client.callTool({
        name: "ashlr__pipe",
        arguments: { expr: `return await ctx.grep(${JSON.stringify(args)});` },
      });
      expect(piped.isError).not.toBe(true);
      expect(piped.content).toEqual([{ type: "text", text: JSON.stringify("[no matches]") }]);
    }
  } finally {
    await client.close();
    await rm(home, { recursive: true, force: true });
  }
}, timingBudgetMs(10_000));
