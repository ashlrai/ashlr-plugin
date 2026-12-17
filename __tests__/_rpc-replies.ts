/**
 * Read JSON-RPC replies from a spawned MCP server until `count` have arrived,
 * then stop the server. Waiting for the process to exit on its own costs the
 * 2-second stdin-EOF grace in `runStandalone` on every call.
 * Pass `letExit` when the test reads what the server writes on shutdown
 * (the debounced stats flush); the server then exits on its own.
 * Replies come back in arrival order, which need not be request order: match
 * on `id` when a test sends more than one tool call.
 */
import type { Subprocess } from "bun";

export async function readReplies(
  proc: Subprocess<"pipe", "pipe", "pipe">,
  count: number,
  letExit = false,
): Promise<any[]> {
  const replies: any[] = [];
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of proc.stdout) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) replies.push(JSON.parse(line));
    }
    if (!letExit && replies.length >= count) break;
  }
  if (!letExit) proc.kill();
  await proc.exited;
  return replies;
}
