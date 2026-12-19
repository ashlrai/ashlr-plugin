/** Per-OS gate: every needed job must be success or skipped. */
const needs = JSON.parse(process.env.NEEDS ?? "{}");
const bad = [];
for (const [job, info] of Object.entries(needs)) {
  const result = info && typeof info === "object" ? info.result : undefined;
  if (result !== "success" && result !== "skipped") bad.push(`${job}=${result}`);
}
if (bad.length) {
  console.error(`OS gate failed: ${bad.join(", ")}\n  why: a job this platform gate needs did not succeed or skip\n  fix: open the failed job in the run, fix it, then re-run failed jobs (gh run rerun --failed)`);
  process.exit(1);
}
console.log(`OS gate passed ${Object.entries(needs).map(([job, info]) => `${job}=${info.result}`).join(" ")}`);
