import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../../servers/_hash.ts";

// Normalize checkout line endings so Windows and Unix agree on shipped text.
export const fileDigest = (path: string): string =>
  sha256Hex(readFileSync(path, "utf8").replaceAll("\r\n", "\n"));

export function buildInstallManifest(root: string) {
  const paths = [...new Bun.Glob("{skills,commands,hooks}/**/*").scanSync({ cwd: root, onlyFiles: true })]
    // Bun.Glob yields backslash separators on Windows; the manifest uses POSIX keys.
    .map(path => path.replaceAll("\\", "/")).sort();
  return { schemaVersion: 1, files: Object.fromEntries(paths.map(path => [path, fileDigest(join(root, path))])) };
}
