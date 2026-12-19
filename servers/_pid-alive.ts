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

type LinuxStat = { state: string; pgrp: number };

/**
 * State letter and process group from a /proc stat file. "gone" means the
 * entry vanished (the process exited between listing and reading); null means
 * it exists but cannot be read (hidepid, another user), so nothing is known.
 */
function readStat(path: string): LinuxStat | "gone" | null {
  try {
    const stat = readFileSync(path, "utf8");
    // Format: "pid (comm) S ppid pgrp ...". comm may contain spaces or
    // parentheses, so the fields start after the last ")".
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: fields[0] ?? "", pgrp: Number(fields[2]) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ESRCH" ? "gone" : null;
  }
}

function linuxStat(pid: number | string): LinuxStat | null {
  const stat = readStat(`/proc/${pid}/stat`);
  return stat === "gone" ? null : stat;
}

function isDeadState(state: string): boolean {
  return state === "Z" || state === "X";
}

/**
 * True only when every thread of `pid` has exited. A thread-group leader that
 * calls pthread_exit reports Z while its other threads keep running, so a
 * zombie leader alone does not mean the process is done. Unreadable task
 * lists count as still running.
 */
function allTasksDead(pid: number | string): boolean {
  let tids: string[];
  try {
    tids = readdirSync(`/proc/${pid}/task`);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ESRCH";
  }
  for (const tid of tids) {
    const stat = readStat(`/proc/${pid}/task/${tid}/stat`);
    if (stat === "gone") continue;
    if (stat === null || !isDeadState(stat.state)) return false;
  }
  return true;
}

function isLinuxZombie(pid: number): boolean {
  if (process.platform !== "linux") return false;
  const stat = linuxStat(pid);
  // /proc unreadable (hidepid, exotic mounts): fall back to the kill result.
  return stat !== null && isDeadState(stat.state) && allTasksDead(pid);
}

/**
 * True when /proc is mounted with hidepid, which hides or locks other users'
 * processes. A scan then cannot rule out a hidden live member of the group.
 */
export function procHidesPids(): boolean {
  try {
    for (const line of readFileSync("/proc/self/mountinfo", "utf8").split("\n")) {
      const [mount, superblock] = line.split(" - ");
      if (mount?.split(" ")[4] !== "/proc") continue;
      const fields = superblock?.split(" ") ?? [];
      if (fields[0] !== "proc") continue;
      const hidepid = (fields[2] ?? "").split(",").find((opt) => opt.startsWith("hidepid="));
      if (hidepid && !["hidepid=0", "hidepid=off"].includes(hidepid)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * One pass over /proc: the sorted pids of `pgid`'s members if every one has
 * fully exited, or null if any member may still run or could not be read.
 */
function scanZombieOnlyMembers(pgid: number): string[] | null {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return null;
  }
  const members: string[] = [];
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    const stat = readStat(`/proc/${entry}/stat`);
    if (stat === "gone") continue;
    // An entry we cannot read may be a live member of this group.
    if (stat === null) return null;
    if (stat.pgrp !== pgid) continue;
    if (!isDeadState(stat.state) || !allTasksDead(entry)) return null;
    members.push(entry);
  }
  return members.sort((a, b) => Number(a) - Number(b));
}

function linuxGroupOnlyZombies(pgid: number): boolean {
  if (process.platform !== "linux") return false;
  // Any doubt keeps the group alive: the kill result already said a member
  // exists, and treating a running group as dead lets ashlr__bash_stop skip
  // SIGKILL and drop the session while the command keeps running.
  if (procHidesPids()) return false;
  // Listing /proc and reading each entry is not atomic: a member can fork a
  // child after the listing and exit before it is read. Scan twice and trust
  // "only zombies" only when both passes saw the same, non-empty set. A
  // stable zombie-only group passes both; a group that changed is kept.
  const first = scanZombieOnlyMembers(pgid);
  if (!first || first.length === 0) return false;
  const second = scanZombieOnlyMembers(pgid);
  return second !== null && second.join(",") === first.join(",");
}
