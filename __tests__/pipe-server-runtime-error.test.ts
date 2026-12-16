import { expect, test } from "bun:test";
import {
  __restoreRegistryForTests,
  __snapshotRegistryForTests,
  getTool,
} from "../servers/_tool-base";
import { registerPipeHandlerIfEnabled } from "../servers/pipe-server-handlers";

test("a thrown expression reports an error and the next expression succeeds", async () => {
  const prevEnable = process.env.ASHLR_PIPE_ENABLE;
  const registrySnapshot = __snapshotRegistryForTests();
  process.env.ASHLR_PIPE_ENABLE = "1";
  try {
    registerPipeHandlerIfEnabled();
    const tool = getTool("ashlr__pipe");
    if (!tool) throw new Error("pipe handler was not registered");
    const ctx = { sessionId: "pipe-runtime-error", env: {} };
    const failed = await tool.handler({ expr: 'throw new Error("fixture failure");' }, ctx);
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toContain("fixture failure");
    const next = await tool.handler({ expr: "return 42;" }, ctx);
    expect(next.isError).not.toBe(true);
    expect(next.content).toEqual([{ type: "text", text: "42" }]);
  } finally {
    __restoreRegistryForTests(registrySnapshot);
    if (prevEnable === undefined) delete process.env.ASHLR_PIPE_ENABLE;
    else process.env.ASHLR_PIPE_ENABLE = prevEnable;
  }
});
