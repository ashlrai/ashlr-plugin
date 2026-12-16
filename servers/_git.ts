import { spawnSync } from "child_process";

/** True when `abs` sits inside a git work tree. Never throws: a missing or
 *  slow git binary reads as "not a repo" so the fs-walk fallback runs. */
export function isGitRepo(abs: string): boolean {
  try {
    const res = spawnSync("git", ["-C", abs, "rev-parse", "--is-inside-work-tree"], {
      encoding: "utf-8",
      timeout: 2000,
    });
    return res.status === 0 && (res.stdout || "").trim() === "true";
  } catch {
    return false;
  }
}
