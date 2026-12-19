import { describe, test, expect } from "bun:test";
import { spawn, spawnSync } from "child_process";
import { readFileSync } from "fs";
import { pidAlive, processGroupAlive, procHidesPids } from "../servers/_pid-alive";

describe("pidAlive", () => {
  test("own process is alive", () => {
    expect(pidAlive(process.pid)).toBe(true);
  });

  test("invalid pids are not alive", () => {
    expect(pidAlive(0)).toBe(false);
    expect(pidAlive(-1)).toBe(false);
    expect(pidAlive(Number.NaN)).toBe(false);
  });

  test.skipIf(process.platform !== "linux")("an exited but unreaped child (zombie) is not alive", async () => {
    // child_process.spawn reaps on exit, so make a zombie one level down: a
    // shell whose own child exits while the shell stays blocked in `sleep`
    // without waiting on it. The child sleeps briefly so it exits only after
    // the shell has exec'd: a child that exits first can be reaped by the
    // shell itself, leaving no zombie to inspect.
    const sh = spawn("sh", ["-c", "sleep 0.5 & echo $!; exec sleep 5"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const zombiePid = await new Promise<number>((resolve) => {
        sh.stdout!.once("data", (d) => resolve(parseInt(String(d).trim(), 10)));
      });
      // `exec sleep` replaces the shell, so nothing reaps the child: wait for
      // the kernel to report it as a zombie.
      let state = "";
      for (let i = 0; i < 80 && state !== "Z"; i++) {
        await new Promise((r) => setTimeout(r, 25));
        const stat = readFileSync(`/proc/${zombiePid}/stat`, "utf8");
        state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
      }
      expect(state).toBe("Z");
      expect(() => process.kill(zombiePid, 0)).not.toThrow();
      expect(pidAlive(zombiePid)).toBe(false);
    } finally {
      sh.kill("SIGKILL");
    }
  });
});

function procState(pid: number): string {
  const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
}

function hasSetsid(): boolean {
  try {
    return spawnSync("setsid", ["true"]).status === 0;
  } catch {
    return false;
  }
}

function hasPython3(): boolean {
  try {
    return spawnSync("python3", ["-c", "import ctypes"]).status === 0;
  } catch {
    return false;
  }
}

// The main thread calls pthread_exit while a worker thread keeps sleeping:
// the kernel then reports the thread-group leader as Z although the process
// is still running.
const ZOMBIE_LEADER_SCRIPT = [
  "import ctypes, os, threading, time",
  "threading.Thread(target=lambda: time.sleep(10)).start()",
  "print(os.getpid(), flush=True)",
  "ctypes.CDLL(None).pthread_exit(None)",
].join("; ");

describe("processGroupAlive", () => {
  test("invalid process group ids are not alive", () => {
    expect(processGroupAlive(0)).toBe(false);
    expect(processGroupAlive(-1)).toBe(false);
    expect(processGroupAlive(Number.NaN)).toBe(false);
  });

  test.skipIf(process.platform === "win32")("a running detached group is alive", async () => {
    const child = spawn("sleep", ["5"], { detached: true, stdio: "ignore" });
    try {
      await new Promise((resolve) => child.once("spawn", resolve));
      expect(processGroupAlive(child.pid!)).toBe(true);
    } finally {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    }
  });

  test.skipIf(process.platform === "win32")("a group that has exited and been reaped is not alive", async () => {
    const child = spawn("true", [], { detached: true, stdio: "ignore" });
    await new Promise((resolve) => child.once("exit", resolve));
    expect(processGroupAlive(child.pid!)).toBe(false);
  });

  test.skipIf(process.platform !== "linux" || !hasSetsid())("a group whose only member is an unreaped zombie is not alive", async () => {
    // setsid puts the background child in a process group of its own. It
    // sleeps briefly so it exits after the shell has exec'd into `sleep`,
    // which never waits on it: the group is left holding one zombie.
    const sh = spawn("sh", ["-c", "setsid sleep 0.5 & echo $!; exec sleep 5"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const pgid = await new Promise<number>((resolve) => {
        sh.stdout!.once("data", (d) => resolve(parseInt(String(d).trim(), 10)));
      });
      let state = "";
      for (let i = 0; i < 80 && state !== "Z"; i++) {
        await new Promise((r) => setTimeout(r, 25));
        state = procState(pgid);
      }
      expect(state).toBe("Z");
      // The kernel still reports the group, which is what fooled a
      // kill(-pgid, 0) check into treating the session as running.
      expect(() => process.kill(-pgid, 0)).not.toThrow();
      // Under a hidepid /proc mount the scan cannot rule out a hidden live
      // member, so the group is conservatively kept alive.
      expect(processGroupAlive(pgid)).toBe(procHidesPids());
    } finally {
      sh.kill("SIGKILL");
    }
  });

  test.skipIf(process.platform !== "linux" || !hasPython3())("a group whose leader is a zombie but whose worker thread runs is alive", async () => {
    const child = spawn("python3", ["-c", ZOMBIE_LEADER_SCRIPT], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
    try {
      const pid = await new Promise<number>((resolve) => {
        child.stdout!.once("data", (d) => resolve(parseInt(String(d).trim(), 10)));
      });
      let state = "";
      for (let i = 0; i < 80 && state !== "Z"; i++) {
        await new Promise((r) => setTimeout(r, 25));
        state = procState(pid);
      }
      expect(state).toBe("Z");
      expect(pidAlive(pid)).toBe(true);
      expect(processGroupAlive(pid)).toBe(true);
    } finally {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { /* already gone */ }
    }
  });
});
