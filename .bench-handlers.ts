const handlers = [
  "read","ls","glob","grep","orient","edit","tree","bash","write","multi-edit",
  "search-replace-regex","notebook-edit","rename-file","diff","diff-semantic",
  "edit-structural","ask","savings","task","test","http","webfetch","sql","github","genome","logs","pipe","flush",
];
for (const h of handlers) {
  const f = `./servers/${h}-server-handlers.ts`;
  try {
    const t0 = performance.now();
    await import(f);
    console.log(`${(performance.now() - t0).toFixed(1).padStart(6)}ms  ${h}`);
  } catch (e) { console.log(`   ERR  ${h}: ${(e as Error).message.split("\n")[0].slice(0,80)}`); }
}
