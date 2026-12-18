/**
 * _pid-alive.ts — "is this PID still a running process?"
 *
 * `process.kill(pid, 0)` succeeds for a zombie: a process that has exited but
 * whose parent has not reaped it. Containers whose PID 1 is not an init that
 * reaps orphans (common for agent sandboxes) keep every orphaned exit as a
 * zombie, so a kill-only check reports long-dead background jobs and lock
 * owners as alive forever. On Linux, read the state letter from
 * /proc/<pid>/stat and treat Z (zombie) and X (dead) as gone.
 */

import { readdirSync, readFileSync } from "fs";

/**
 * True when `pid` names a live, non-zombie process. EPERM (the process exists
 * but belongs to another user) counts as alive.
 */
export function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return !isLinuxZombie(pid);
}

/**
 * True when process group `pgid` has at least one live, non-zombie member.
 * `process.kill(-pgid, 0)` succeeds while any member is still in the process
 * table, zombies included, so in a container whose PID 1 never reaps a group
 * of exited processes looks alive forever. On Linux, confirm a running member
 * through /proc. EPERM (members owned by another user) counts as alive.
 */
export function processGroupAlive(pgid: number): boolean {
  if (process.platform === "win32" || !Number.isSafeInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(-pgid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return !linuxGroupOnlyZombies(pgid);
}

/** State letter and process group of `pid` from /proc, or null if unreadable. */
function linuxStat(pid: number | string): { state: string; pgrp: number } | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // Format: "pid (comm) S ppid pgrp ...". comm may contain spaces or
    // parentheses, so the fields start after the last ")".
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0] ?? "", pgrp: Number(fields[2]) };
  } catch {
    return null;
  }
}

function isDeadState(state: string): boolean {
  return state === "Z" || state === "X";
}

function isLinuxZombie(pid: number): boolean {
  if (process.platform !== "linux") return false;
  const stat = linuxStat(pid);
  // /proc unreadable (hidepid, exotic mounts): fall back to the kill result.
  return stat !== null && isDeadState(stat.state);
}

function linuxGroupOnlyZombies(pgid: number): boolean {
  if (process.platform !== "linux") return false;
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return false;
  }
  let sawMember = false;
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = linuxStat(entry);
    if (!stat || stat.pgrp !== pgid) continue;
    if (!isDeadState(stat.state)) return false;
    sawMember = true;
  }
  // No member visible (hidepid, or every member exited between the kill and
  // the scan): only report "only zombies" when we actually saw one, so an
  // unreadable /proc falls back to the kill result.
  return sawMember;
}
