import { existsSync } from "fs";
import { dirname, join, resolve } from "path";

/**
 * Find the installed plugin's root: a valid `CLAUDE_PLUGIN_ROOT` wins, else the
 * nearest folder at or above `startDir` that holds `.claude-plugin/plugin.json`.
 */
export function resolvePluginRoot(startDir: string, env = process.env): string | null {
  if (env.CLAUDE_PLUGIN_ROOT && existsSync(join(env.CLAUDE_PLUGIN_ROOT, ".claude-plugin/plugin.json"))) {
    return env.CLAUDE_PLUGIN_ROOT;
  }
  let dir = resolve(startDir);
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(dir, ".claude-plugin/plugin.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
