import { expect, test } from "bun:test";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

// `ashlr-plugin tools` reads the generated catalog instead of importing every
// handler. This keeps the cheap path and the eager registry from drifting.
test("tools --json lists exactly what the eagerly imported handlers register", async () => {
  const proc = Bun.spawn(["bun", join(root, "scripts", "cli.ts"), "tools", "--json"], {
    cwd: root, stdout: "pipe", stderr: "pipe", env: { ...process.env, ASHLR_PIPE_ENABLE: "" },
  });
  const out = JSON.parse(await new Response(proc.stdout).text()) as { tools: Array<{ name: string; description: string }> };
  await proc.exited;

  await import("../servers/_router-handlers");
  const { listTools } = await import("../servers/_tool-base");
  const eager = listTools().map((t) => [t.name, t.description]).sort(([a], [b]) => a!.localeCompare(b!));
  expect(out.tools.map((t) => [t.name, t.description])).toEqual(eager);
});
