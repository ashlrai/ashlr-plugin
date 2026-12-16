/**
 * The one stdin reader for hook scripts. Claude Code and Codex hand every
 * hook its JSON payload on stdin, so this runs once per tool call per hook.
 *
 * Under Bun, `Bun.stdin.text()` reads it directly. Touching `process.stdin`
 * instead makes Bun load its whole node:stream compatibility layer first,
 * about 20 ms of CPU per hook process (more than many hooks spend on their
 * real work). Outside Bun the node stream is the only option.
 *
 * No imports on purpose: hooks that only need stdin stay as light as this.
 */
export async function readStdinText(): Promise<string> {
  if (typeof Bun !== "undefined") return Bun.stdin.text();
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}
