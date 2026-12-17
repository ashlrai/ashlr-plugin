const t0 = performance.now();
for (const s of ["@modelcontextprotocol/sdk/server/index.js","@modelcontextprotocol/sdk/server/stdio.js","@modelcontextprotocol/sdk/types.js"]) Bun.resolveSync(s, "/Users/masonwyatt/Projects/ashlrai/wt/RQ-LF-PERF-ASHLRPLU-1217000267");
console.log("resolveSync x3:", (performance.now()-t0).toFixed(1), "ms");
const t1 = performance.now();
const { readFileSync } = await import("fs");
JSON.parse(readFileSync("package.json","utf8"));
console.log("read+parse package.json:", (performance.now()-t1).toFixed(1), "ms");
const t2 = performance.now();
const { readdirSync } = await import("fs");
const es = readdirSync(".", { withFileTypes: true });
console.log("readdir withFileTypes:", (performance.now()-t2).toFixed(1), "ms for", es.length, "entries");
const t3 = performance.now();
const { statSync } = await import("fs");
let n=0; for (const e of es) { try { statSync(e.name); n++; } catch {} }
console.log("statSync x"+n+":", (performance.now()-t3).toFixed(1), "ms");
