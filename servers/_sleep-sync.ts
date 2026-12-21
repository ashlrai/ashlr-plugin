/** Block the current thread for `ms` milliseconds. For short lock-poll waits in sync code paths only. */
export function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
