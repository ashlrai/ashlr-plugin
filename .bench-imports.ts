const specs = process.argv.slice(2);
for (const s of specs) {
  const t0 = performance.now();
  try {
    await import(s);
    console.log(`${(performance.now() - t0).toFixed(1)}ms  ${s}`);
  } catch (e) { console.log(`ERR ${s}: ${(e as Error).message?.split("\n")[0]}`); }
}
