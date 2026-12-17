/** Reuse the canonical full CI workflow; never treat a fast push gate as full CI. */
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = 'ashlrai/ashlr-plugin';
export const REPOSITORY_ID = 1211085901;
export const CI_WORKFLOW_ID = 261059117;
const RELEASE_WORKFLOW_ID = 262637531;
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const POLICY_FILES = ['.github/workflows/release.yml', '.github/workflows/ci.yml',
  'scripts/release-ci-gate.mjs', 'scripts/run-root-tests.ts', 'scripts/root-test-completion.ts', 'servers/_hash.ts'];
export const REQUIRED_JOBS = ['fast checks', 'Secret-shape scan', 'linux checks',
  'checks (macos-latest)', 'checks (windows-latest)', 'integration-windows', 'CI Gate',
  'Daily fixup queue', 'install smoke (linux)', 'install smoke (macos)', 'install smoke (windows)',
  'Gate (linux)', 'Gate (windows)', 'Gate (macos)'];
const OS_JOBS = { 'linux checks': 'linux', 'checks (macos-latest)': 'darwin', 'checks (windows-latest)': 'win32' };
const UNKNOWN = Symbol('unknown');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function require(value, reason) { if (!value) throw new Error(reason); }
function unreadable() { throw new Error('ci-job-inventory-unreadable'); }
function integer(value) { require(Number.isSafeInteger(value) && value > 0, 'invalid-evidence-integer'); return value; }
function version(tag) {
  require(typeof tag === 'string' && tag.length <= 128 && /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag), 'invalid-release-tag');
  return tag.slice(1);
}
function list(doc, key) {
  require(Number.isSafeInteger(doc.total_count) && doc.total_count <= 100 && Array.isArray(doc[key]) &&
    doc[key].length === doc.total_count, 'incomplete-evidence-inventory');
  return doc[key];
}
export function releaseEnvironment(env, mode) {
  version(env.RELEASE_TAG);
  require(env.GITHUB_REPOSITORY === REPO && SHA.test(env.GITHUB_SHA ?? ''), 'release-environment-mismatch');
  const ref = env.GITHUB_EVENT_NAME === 'push' ? `refs/tags/${env.RELEASE_TAG}` : 'refs/heads/main';
  require(['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) && env.GITHUB_REF === ref &&
    env.GITHUB_WORKFLOW_REF === `${REPO}/.github/workflows/release.yml@${ref}`, 'untrusted-release-invocation');
  if (mode === 'qualify') require(!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN && !env.ACTIONS_ID_TOKEN_REQUEST_URL, 'qualifier-must-have-no-oidc');
  return { tag: env.RELEASE_TAG, policySha: env.GITHUB_SHA };
}
export function matchesRun(run, source, tag) {
  return run?.repository?.id === REPOSITORY_ID && run.head_repository?.id === REPOSITORY_ID &&
    run.head_repository?.full_name === REPO && run.workflow_id === CI_WORKFLOW_ID &&
    run.path === '.github/workflows/ci.yml' && run.event === 'workflow_dispatch' &&
    run.head_sha === source && run.head_branch === tag && run.display_title === 'ci/full';
}
export function validateRun(run, source, tag, id, attempt, completed = false) {
  integer(id); integer(attempt);
  require(matchesRun(run, source, tag) && run.id === id && run.run_attempt === attempt, 'ci-run-or-attempt-binding-changed');
  if (completed) require(run.status === 'completed' && run.conclusion === 'success', 'canonical-full-ci-not-successful');
  else if (run.status === 'completed') require(run.conclusion === 'success', 'canonical-full-ci-failed');
}
export function sourceInventory(tree) {
  require(tree.truncated === false && Array.isArray(tree.tree), 'truncated-source-tree');
  const files = tree.tree.filter(row => row.path?.startsWith('__tests__/') && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(row.path));
  require(files.length > 0 && files.every(row => row.type === 'blob' && ['100644', '100755'].includes(row.mode)), 'invalid-source-test-inventory');
  const names = files.map(row => row.path).sort((a, b) => Number(a > b) - Number(a < b));
  require(new Set(names).size === names.length, 'duplicate-source-test-file');
  return { files: names.length, inventorySha256: hash(names.join('\n') + '\n') };
}
export function completionReceipt(log, inventory, platform) {
  require(Buffer.byteLength(log) <= 32 * 1024 * 1024, 'job-log-too-large');
  const rows = log.split(/\r?\n/).map(line => line.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z /, ''))
    .filter(line => line.startsWith('ROOT_TEST_COMPLETION '));
  require(rows.length === 1, 'missing-or-duplicate-parent-completion-receipt');
  let receipt;
  try { receipt = JSON.parse(rows[0].slice('ROOT_TEST_COMPLETION '.length)); }
  catch { throw new Error('invalid-parent-completion-json'); }
  require(receipt.schema === 'ashlr.root-test-completion.v1' && receipt.platform === platform &&
    receipt.files === inventory.files && receipt.inventorySha256 === inventory.inventorySha256 &&
    receipt.failures === 0 && receipt.errors === 0 && HASH.test(receipt.reportSha256 ?? '') &&
    typeof receipt.bunVersion === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(receipt.bunVersion), 'parent-completion-binding-mismatch');
  for (const key of ['tests', 'assertions', 'skipped']) require(Number.isSafeInteger(receipt[key]) && receipt[key] >= 0 && receipt[key] < 1e10, 'invalid-completion-count');
  require(receipt.tests >= receipt.files && receipt.tests > receipt.skipped && receipt.assertions > 0, 'empty-or-incomplete-root-tests');
  const keys = ['schema', 'files', 'tests', 'assertions', 'skipped', 'platform', 'bunVersion', 'inventorySha256', 'failures', 'errors', 'reportSha256'];
  require(Object.keys(receipt).length === keys.length && keys.every(key => Object.hasOwn(receipt, key)), 'unexpected-completion-fields');
  return Object.fromEntries(keys.map(key => [key, receipt[key]]));
}
function stripComment(value) {
  let quote = '';
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      out += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; out += ch; continue; }
    if (ch === '#' && (i === 0 || value[i - 1] === ' ')) break;
    out += ch;
  }
  return out.trim();
}
function unquote(value) {
  if (value.length < 2) return value;
  const quote = value[0];
  if ((quote !== '"' && quote !== "'") || value.at(-1) !== quote) return value;
  const body = value.slice(1, -1);
  return quote === "'" ? body.replaceAll("''", "'") : body;
}
function unwrap(value) {
  const wrapped = /^\$\{\{\s*([\s\S]*)\s*\}\}$/.exec(value.trim());
  return wrapped ? wrapped[1].trim() : value.trim();
}
function scalar(value) {
  const cleaned = stripComment(value).trim();
  if (!cleaned || cleaned.includes('${{') || (!cleaned.startsWith('"') && !cleaned.startsWith("'") && /:\s/.test(cleaned))) unreadable();
  return unquote(cleaned);
}
function splitCommas(value) {
  const parts = [];
  let quote = '';
  let current = '';
  for (const ch of value) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; current += ch; continue; }
    if (ch === ',') { parts.push(current.trim()); current = ''; continue; }
    current += ch;
  }
  if (quote || !current.trim()) unreadable();
  parts.push(current.trim());
  return parts;
}
function parseFlow(value) {
  const body = value.trim();
  if (!body.startsWith('[') || !body.endsWith(']') || body.includes('${{')) unreadable();
  const inner = body.slice(1, -1).trim();
  return inner ? splitCommas(inner).map(scalar) : [];
}
function parseBlockSequence(lines, start) {
  const values = [];
  let i = start + 1;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s+#/.test(line)) continue;
    const item = /^ {10}- (.+)$/.exec(line);
    if (!item) break;
    values.push(scalar(item[1]));
  }
  if (!values.length) unreadable();
  return { values, next: i };
}
function parseMapList(lines, start) {
  const items = [];
  let current = null;
  let i = start + 1;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s+#/.test(line)) continue;
    const item = /^ {10}- ([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (item) { current = { [item[1]]: scalar(item[2]) }; items.push(current); continue; }
    const more = /^ {12}([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (more && current) { current[more[1]] = scalar(more[2]); continue; }
    break;
  }
  if (!items.length) unreadable();
  return { items, next: i };
}
function parseMatrix(body) {
  const header = body.findIndex(line => /^ {6}matrix:\s*(.*)$/.test(line));
  if (header < 0) return null;
  if (!/^ {6}matrix:\s*$/.test(body[header])) unreadable();
  const spec = { axes: [], include: [], exclude: [] };
  let i = header + 1;
  while (i < body.length) {
    const line = body[i];
    if (line.trim() === '' || /^\s+#/.test(line)) { i += 1; continue; }
    const key = /^ {8}([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!key) break;
    if (key[1] === 'include' || key[1] === 'exclude') {
      if (key[2].trim() !== '') unreadable();
      const parsed = parseMapList(body, i);
      spec[key[1]] = parsed.items;
      i = parsed.next;
      continue;
    }
    const value = stripComment(key[2]).trim();
    if (value.startsWith('[')) spec[key[1]] = parseFlow(value);
    else if (value === '') {
      const parsed = parseBlockSequence(body, i);
      spec[key[1]] = parsed.values;
      i = parsed.next;
      spec.axes.push(key[1]);
      continue;
    } else unreadable();
    spec.axes.push(key[1]);
    i += 1;
  }
  if (!spec.axes.length && !spec.include.length) unreadable();
  return spec;
}
function cartesian(axes, spec) {
  if (!axes.length) return [];
  let combos = [{}];
  for (const axis of axes) {
    const next = [];
    for (const combo of combos) for (const value of spec[axis]) next.push({ ...combo, [axis]: value });
    combos = next;
  }
  return combos;
}
// GitHub builds the product, applies exclude, then include. include can add a
// combination exclude removed, and it merges only into the original product.
function expandMatrix(spec) {
  if (!spec) return [null];
  const base = cartesian(spec.axes, spec).filter(combo => !spec.exclude.some(drop =>
    Object.entries(drop).every(([key, value]) => combo[key] === value)));
  const added = [];
  for (const extra of spec.include) {
    const targets = base.filter(combo => !Object.entries(extra).some(([key, value]) => spec.axes.includes(key) && combo[key] !== value));
    if (!targets.length) added.push({ ...extra });
    else for (const target of targets) Object.assign(target, extra);
  }
  const combos = [...base, ...added];
  if (!combos.length || combos.length > 256) unreadable();
  return combos;
}
function sliceBlock(lines, index) {
  const body = [];
  for (let i = index + 1; i < lines.length; i++) {
    if (/^ {4}[A-Za-z0-9_-]+:/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body;
}
function readNeeds(lines, index, rest) {
  const value = stripComment(rest).trim();
  if (value.startsWith('[')) return parseFlow(value);
  if (value) return [scalar(value)];
  const needs = [];
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s+#/.test(line)) continue;
    const item = /^ {6}- (.+)$/.exec(line);
    if (!item) break;
    needs.push(scalar(item[1]));
  }
  return needs;
}
function readOutputs(lines, index) {
  const outputs = {};
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^\s+#/.test(line)) continue;
    const match = /^ {6}([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) break;
    outputs[match[1]] = stripComment(match[2]).trim();
  }
  return outputs;
}
function jobIf(rest) {
  const value = unwrap(stripComment(rest).trim());
  if (!value || value.startsWith('|') || value.startsWith('>')) unreadable();
  return value;
}
function fillJob(job) {
  for (let i = 0; i < job.lines.length; i++) {
    const line = job.lines[i];
    if (line.trim() === '' || /^\s+#/.test(line)) continue;
    const top = /^ {4}([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!top) {
      if (/^ {4}\S/.test(line)) unreadable();
      continue;
    }
    if (top[1] === 'name') job.name = stripComment(top[2]).trim();
    else if (top[1] === 'if') job.ifText = jobIf(top[2]);
    else if (top[1] === 'needs') job.needs = readNeeds(job.lines, i, top[2]);
    else if (top[1] === 'continue-on-error') {
      const value = scalar(top[2]);
      if (value !== 'true' && value !== 'false') unreadable();
      job.continueOnError = value === 'true';
    } else if (top[1] === 'outputs') job.outputs = readOutputs(job.lines, i);
    else if (top[1] === 'strategy') job.matrix = parseMatrix(sliceBlock(job.lines, i));
  }
  job.combos = expandMatrix(job.matrix);
}
function parseWorkflowJobs(text) {
  const lines = text.split(/\r?\n/);
  const starts = lines.flatMap((line, index) => line === 'jobs:' ? [index] : []);
  if (starts.length !== 1) unreadable();
  const jobs = [];
  let current = null;
  for (let i = starts[0] + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || /^ {2}#/.test(line)) continue;
    if (/^\S/.test(line)) break;
    const header = /^ {2}([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(line);
    if (header) {
      if (jobs.some(job => job.id === header[1])) unreadable();
      current = { id: header[1], name: '', ifText: null, needs: [], continueOnError: false, outputs: {}, matrix: null, lines: [] };
      jobs.push(current);
      continue;
    }
    if (!current || !/^ {4}/.test(line)) unreadable();
    current.lines.push(line);
  }
  if (!jobs.length) unreadable();
  for (const job of jobs) {
    fillJob(job);
    if (job.needs.some(id => !jobs.some(other => other.id === id))) unreadable();
  }
  return jobs;
}
function stepBlocks(lines) {
  const blocks = [];
  let block = null;
  for (const line of lines) {
    if (/^ {6}- /.test(line)) { block = [line]; blocks.push(block); }
    else if (block && (line.trim() === '' || /^ {8}/.test(line))) block.push(line);
    else if (/^ {4}[A-Za-z0-9_-]+:/.test(line)) block = null;
  }
  return blocks;
}
function stepOutput(lines, stepId, key) {
  const found = stepBlocks(lines).filter(block => block.some(line => new RegExp(`^ {6}- id: ${stepId}\\s*(?:#.*)?$|^ {8}id: ${stepId}\\s*(?:#.*)?$`).test(line)));
  if (found.length !== 1 || found[0].some(line => /^ {8}if:/.test(line))) return UNKNOWN;
  const runHeader = found[0].findIndex(line => /^ {6}- run: /.test(line) || /^ {8}run: /.test(line));
  if (runHeader < 0) return UNKNOWN;
  const inline = /run: (.*)$/.exec(found[0][runHeader])[1].trim();
  let run = inline;
  if (inline === '|' || inline === '|-' || inline === '>' || inline === '>-') {
    run = found[0].slice(runHeader + 1).filter(line => /^ {10}/.test(line) || line.trim() === '').map(line => line.startsWith('          ') ? line.slice(10) : '').join('\n');
  }
  if (/\bif\b/.test(run)) return UNKNOWN;
  const statements = run.split('\n').map(line => line.trim()).filter(line => line !== '');
  if (statements.length !== 2 || statements[0] !== 'set -euo pipefail') return UNKNOWN;
  const echo = /^echo\s+"([A-Za-z0-9_-]+)=([^"\n]*)"\s*>>\s*"\$GITHUB_OUTPUT"$/.exec(statements[1]);
  if (!echo || echo[1] !== key || /[\\$`()]/.test(echo[2])) return UNKNOWN;
  return echo[2];
}
function literalOutput(job, key) {
  const raw = job.outputs[key];
  if (raw === undefined) return UNKNOWN;
  const expression = unwrap(raw);
  const ref = /^steps\.([A-Za-z0-9_-]+)\.outputs\.([A-Za-z0-9_-]+)$/.exec(expression);
  if (ref) return stepOutput(job.lines, ref[1], ref[2]);
  if (expression.includes('${{') || expression.includes('}}')) return UNKNOWN;
  return unquote(expression);
}
function needsResult(id, ctx) {
  const selected = ctx.selection.get(id);
  if (!ctx.jobs.has(id) || selected === undefined || selected === 'mixed') return UNKNOWN;
  if (selected === false) return 'skipped';
  if (ctx.jobs.get(id).continueOnError) return UNKNOWN;
  return 'success';
}
function needsOutput(id, key, ctx) {
  const selected = ctx.selection.get(id);
  if (!ctx.jobs.has(id) || selected === undefined || selected === 'mixed') return UNKNOWN;
  if (selected === false) return '';
  return literalOutput(ctx.jobs.get(id), key);
}
function lookup(path, ctx) {
  if (path[0] === 'github' && path[1] === 'event_name' && path.length === 2) return ctx.event;
  if (path[0] === 'inputs' && path[1] === 'validation_scope' && path.length === 2) return ctx.scope;
  if (path[0] === 'matrix' && path.length === 2) return ctx.matrix && Object.hasOwn(ctx.matrix, path[1]) ? ctx.matrix[path[1]] : UNKNOWN;
  if (path[0] === 'needs' && path.length === 3 && path[2] === 'result') return needsResult(path[1], ctx);
  if (path[0] === 'needs' && path.length === 4 && path[2] === 'outputs') return needsOutput(path[1], path[3], ctx);
  return UNKNOWN;
}
function foldAnd(left, right) {
  if (left === false || right === false) return false;
  if (left === true && right === true) return true;
  if (left === true) return right;
  if (right === true) return left;
  return UNKNOWN;
}
function foldOr(left, right) {
  if (left === true || right === true) return true;
  if (left === false && right === false) return false;
  if (left === false) return right;
  if (right === false) return left;
  return UNKNOWN;
}
function jobSuccess(job, ctx) {
  let unknown = false;
  for (const id of job.needs) {
    const result = needsResult(id, ctx);
    if (result === 'skipped') return false;
    if (result === UNKNOWN) unknown = true;
  }
  return unknown ? UNKNOWN : true;
}
function jobFailure(job, ctx) {
  let unknown = false;
  for (const id of job.needs) {
    const result = needsResult(id, ctx);
    if (result === UNKNOWN) unknown = true;
  }
  return unknown ? UNKNOWN : false;
}
function tokenize(expr) {
  const tokens = [];
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch === ' ' || ch === '\t' || ch === '\n') continue;
    if (ch === '(' || ch === ')' || ch === '.') { tokens.push(ch); continue; }
    const two = expr.slice(i, i + 2);
    if (two === '!=' || two === '==' || two === '&&' || two === '||') { tokens.push(two); i += 1; continue; }
    if (ch === '!') { tokens.push('!'); continue; }
    if (ch === "'" || ch === '"') {
      let body = '';
      const quote = ch;
      i += 1;
      while (i < expr.length) {
        if (expr[i] === quote) {
          if (quote === "'" && expr[i + 1] === "'") { body += "'"; i += 2; continue; }
          break;
        }
        body += expr[i];
        i += 1;
      }
      if (expr[i] !== quote) unreadable();
      tokens.push({ s: body });
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let id = ch;
      while (/[A-Za-z0-9_-]/.test(expr[i + 1] ?? '')) id += expr[++i];
      tokens.push(id);
      continue;
    }
    unreadable();
  }
  return tokens;
}
function evaluateExpr(expr, ctx) {
  const tokens = tokenize(expr);
  let i = 0;
  const peek = () => tokens[i];
  function parseOr() {
    let left = parseAnd();
    while (peek() === '||') { i += 1; left = foldOr(left, parseAnd()); }
    return left;
  }
  function parseAnd() {
    let left = parseEq();
    while (peek() === '&&') { i += 1; left = foldAnd(left, parseEq()); }
    return left;
  }
  function parseEq() {
    const left = parseUnary();
    if (peek() !== '==' && peek() !== '!=') return left;
    const op = tokens[i++];
    return compare(left, parseUnary(), op === '!=');
  }
  function parseUnary() {
    if (peek() === '!') { i += 1; const value = parseUnary(); return value === true ? false : value === false ? true : UNKNOWN; }
    return parsePrimary();
  }
  function parsePrimary() {
    const token = peek();
    if (token === '(') { i += 1; const value = parseOr(); if (tokens[i++] !== ')') unreadable(); return value; }
    if (token && typeof token === 'object') { i += 1; return token.s; }
    if (token === 'true' || token === 'false') { i += 1; return token === 'true'; }
    if (typeof token !== 'string') unreadable();
    i += 1;
    if (peek() === '(') {
      i += 1;
      if (tokens[i++] !== ')') unreadable();
      if (token === 'always') return true;
      if (token === 'cancelled') return false;
      if (token === 'success') return jobSuccess(ctx.job, ctx);
      if (token === 'failure') return jobFailure(ctx.job, ctx);
      return UNKNOWN;
    }
    const path = [token];
    while (peek() === '.') {
      i += 1;
      if (typeof peek() !== 'string') unreadable();
      path.push(tokens[i++]);
    }
    return lookup(path, ctx);
  }
  const value = parseOr();
  if (i !== tokens.length) unreadable();
  return value;
}
function compare(left, right, negate) {
  if (left === UNKNOWN || right === UNKNOWN) return UNKNOWN;
  const same = typeof left === 'string' && typeof right === 'string'
    ? left.toLowerCase() === right.toLowerCase()
    : typeof left === typeof right && left === right;
  return negate ? !same : same;
}
function classify(jobs, scope) {
  const byId = new Map(jobs.map(job => [job.id, job]));
  const selection = new Map();
  const ctx = { event: 'workflow_dispatch', scope, jobs: byId, selection, matrix: null, job: null };
  const pending = new Set(jobs.map(job => job.id));
  for (let round = 0; round <= jobs.length && pending.size; round++) {
    let progress = false;
    for (const id of [...pending]) {
      const job = byId.get(id);
      ctx.job = job;
      const chosen = [];
      for (const combo of job.combos) {
        ctx.matrix = combo;
        const value = job.ifText === null ? jobSuccess(job, ctx) : evaluateExpr(job.ifText, ctx);
        if (value === UNKNOWN) { chosen.length = 0; break; }
        if (typeof value !== 'boolean') unreadable();
        chosen.push(value);
      }
      if (chosen.length !== job.combos.length) continue;
      selection.set(id, chosen.every(Boolean) ? true : chosen.every(value => !value) ? false : 'mixed');
      job.cellSelected = chosen;
      pending.delete(id);
      progress = true;
    }
    if (!progress) throw new Error('ci-job-inventory-unresolved');
  }
  if (pending.size) throw new Error('ci-job-inventory-unresolved');
}
function jobName(job, combo, ctx) {
  if (!job.name) return combo ? `${job.id} (${Object.values(combo).join(', ')})` : job.id;
  if (!job.name.includes('${{')) return job.name;
  return job.name.replace(/\$\{\{\s*([^{}]+?)\s*\}\}/g, (_match, expr) => {
    ctx.matrix = combo;
    ctx.job = job;
    const value = evaluateExpr(expr.trim(), ctx);
    if (value === UNKNOWN || typeof value === 'object') unreadable();
    return String(value);
  });
}
function rowsFor(jobs, scope) {
  classify(jobs, scope);
  const selection = new Map(jobs.map(job => {
    const all = job.cellSelected.every(Boolean);
    const none = job.cellSelected.every(value => !value);
    return [job.id, all ? true : none ? false : 'mixed'];
  }));
  const ctx = { event: 'workflow_dispatch', scope, jobs: new Map(jobs.map(job => [job.id, job])), selection, matrix: null, job: null };
  const rows = [];
  for (const job of jobs) {
    if (job.cellSelected.some(Boolean) && job.continueOnError) throw new Error('ci-job-inventory-unresolved');
    job.combos.forEach((combo, index) => rows.push({ name: jobName(job, combo, ctx), conclusion: job.cellSelected[index] ? 'success' : 'skipped' }));
  }
  if (new Set(rows.map(row => row.name)).size !== rows.length) unreadable();
  return rows;
}
// Manual full CI is the expanded job list from ci.yml. validation_scope full
// and the empty scope both display as ci/full, so they must select the same jobs.
export function workflowJobInventory(text) {
  const full = rowsFor(parseWorkflowJobs(text), 'full');
  const empty = rowsFor(parseWorkflowJobs(text), '');
  if (full.length !== empty.length || full.some((row, index) => row.name !== empty[index].name || row.conclusion !== empty[index].conclusion)) {
    throw new Error('ci-full-scope-inventory-ambiguous');
  }
  return full;
}
export function validateJobs(doc, runId, attempt, workflowText = readFileSync(resolve(ROOT, '.github/workflows/ci.yml'), 'utf8')) {
  const jobs = list(doc, 'jobs');
  const expected = workflowJobInventory(workflowText);
  require(jobs.length === expected.length && new Set(jobs.map(job => job.id)).size === jobs.length, 'ci-job-inventory-drift');
  for (const name of REQUIRED_JOBS) require(expected.some(row => row.name === name && row.conclusion === 'success'), 'ci-required-job-not-selected');
  for (const row of expected) {
    const found = jobs.filter(job => job.name === row.name);
    require(found.length === 1, 'ci-job-missing-or-duplicated');
    const job = found[0]; integer(job.id);
    require(job.run_id === runId && job.run_attempt === attempt && job.status === 'completed' &&
      job.conclusion === row.conclusion, 'ci-job-incomplete-failed-or-mixed-attempt');
    if (row.name === 'fast checks') {
      const scope = job.steps?.filter(step => step.name === 'Full qualification scope');
      require(scope?.length === 1 && scope[0].status === 'completed' && scope[0].conclusion === 'success', 'full-scope-step-did-not-succeed');
    }
    if (row.name in OS_JOBS) {
      const unit = job.steps?.filter(step => step.name === 'Unit tests');
      require(unit?.length === 1 && unit[0].status === 'completed' && unit[0].conclusion === 'success', 'root-unit-step-did-not-succeed');
    }
  }
  return jobs;
}
export function validatePolicy(input, evidence, localHashes) {
  const { branch, repo, ciWorkflow, releaseWorkflow, ancestry, rules, files, manifests } = evidence;
  require(repo.id === REPOSITORY_ID && repo.full_name === REPO && repo.default_branch === 'main' &&
    branch.protected === true && SHA.test(branch.commit?.sha ?? ''), 'canonical-main-protection-missing');
  require(ciWorkflow.id === CI_WORKFLOW_ID && ciWorkflow.path === '.github/workflows/ci.yml' && ciWorkflow.state === 'active' &&
    releaseWorkflow.id === RELEASE_WORKFLOW_ID && releaseWorkflow.path === '.github/workflows/release.yml' && releaseWorkflow.state === 'active', 'canonical-workflow-changed-or-disabled');
  require(rules.some(rule => rule.type === 'required_status_checks' && rule.parameters?.required_status_checks?.some(check =>
    check.context === 'CI Gate' && check.integration_id === 15368)), 'canonical-ci-protection-revoked');
  for (const commit of [input.source, input.policySha]) {
    require(SHA.test(commit) && ['ahead', 'identical'].includes(ancestry[commit]?.status) &&
      ancestry[commit].merge_base_commit?.sha === commit, 'candidate-or-policy-left-protected-history');
  }
  for (const path of POLICY_FILES) {
    require(HASH.test(localHashes[path] ?? '') && files[path]?.length === 3 &&
      files[path].every(digest => digest === localHashes[path]), 'release-policy-closure-changed');
  }
  require(manifests.length === 3 && manifests.every(manifest => manifest.scripts?.test === 'bun run scripts/run-root-tests.ts') &&
    manifests[0].version === version(input.tag), 'canonical-test-wrapper-or-version-mismatch');
}
export function validateLatest(tag, latest) {
  if (latest === null) return;
  require(latest.draft === false && latest.prerelease === false, 'invalid-latest-stable');
  const candidate = version(tag).split('.').map(BigInt), published = version(latest.tag_name).split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (candidate[i] > published[i]) return;
    require(candidate[i] >= published[i], 'newer-public-release-already-exists');
  }
}

// The same bounded API + manual credential-free redirect pattern used by the
// reviewed Lexicon recovery. Credentials never reach a signed log URL.
async function bounded(response, limit) {
  require(Number(response.headers.get('content-length') ?? 0) <= limit && response.body, 'bounded-response-unavailable');
  const reader = response.body.getReader(), chunks = []; let bytes = 0;
  try { for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength;
    require(bytes <= limit, 'bounded-response-exceeded'); chunks.push(next.value); } }
  finally { try { await reader.cancel(); } finally { reader.releaseLock(); } }
  return Buffer.concat(chunks, bytes);
}
async function request(path, { method = 'GET', body, redirect = 'error' } = {}) {
  try {
    return await fetch(`https://api.github.com/repos/${REPO}${path ? `/${path}` : ''}`, { method, redirect,
      headers: { Authorization: `Bearer ${process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? ''}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  } catch { throw new Error('github-evidence-unavailable'); }
}
async function json(path, options) {
  const response = await request(path, options);
  if (path === 'releases/latest' && response.status === 404) return null;
  require(response.status === (options?.method === 'POST' ? 204 : 200), 'github-evidence-unavailable');
  if (response.status === 204) return undefined;
  try { return JSON.parse((await bounded(response, 8 * 1024 * 1024)).toString('utf8')); }
  catch { throw new Error('github-json-evidence-unavailable'); }
}
export async function jobLog(id) {
  integer(id);
  const response = await request(`actions/jobs/${id}/logs`, { redirect: 'manual' });
  require(response.status === 302, 'job-log-redirect-unavailable');
  const url = new URL(response.headers.get('location'));
  require(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    (url.hostname.endsWith('.blob.core.windows.net') || url.hostname.endsWith('.actions.githubusercontent.com')), 'untrusted-job-log-host');
  const download = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  require(download.status === 200, 'job-log-unavailable');
  return (await bounded(download, 32 * 1024 * 1024)).toString('utf8');
}
async function resolveTag(tag, api) {
  let object = (await api(`git/ref/tags/${tag}`)).object;
  for (let depth = 0; object?.type === 'tag' && depth < 3; depth++) object = (await api(`git/tags/${object.sha}`)).object;
  require(object?.type === 'commit' && SHA.test(object.sha), 'invalid-tag-source'); return object.sha;
}
async function policy(input, api, hashes) {
  const [branch, repo, ciWorkflow, releaseWorkflow, rules] = await Promise.all([
    api('branches/main'), api(''), api('actions/workflows/ci.yml'), api('actions/workflows/release.yml'), api('rules/branches/main'),
  ]);
  const commits = [input.source, input.policySha, branch.commit.sha];
  const ancestry = Object.fromEntries(await Promise.all([...new Set(commits.slice(0, 2))].map(async sha => [sha, await api(`compare/${sha}...${branch.commit.sha}`)])));
  const files = Object.fromEntries(await Promise.all(POLICY_FILES.map(async path => [path, await Promise.all(commits.map(async sha => {
    const file = await api(`contents/${path}?ref=${sha}`);
    require(file.type === 'file' && file.path === path && file.encoding === 'base64' && file.size <= 1024 * 1024, 'invalid-policy-file');
    return hash(Buffer.from(file.content, 'base64'));
  }))])));
  const manifests = await Promise.all(commits.map(async sha => {
    const file = await api(`contents/package.json?ref=${sha}`); require(file.type === 'file' && file.encoding === 'base64', 'package-manifest-unavailable');
    try { return JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')); }
    catch { throw new Error('package-manifest-invalid-json'); }
  }));
  validatePolicy(input, { branch, repo, ciWorkflow, releaseWorkflow, rules, ancestry, files, manifests }, hashes);
  validateLatest(input.tag, await api('releases/latest'));
}
export async function runGate(mode, env, deps = {}) {
  require(['qualify', 'verify'].includes(mode), 'invalid-qualification-mode');
  const input = releaseEnvironment(env, mode), api = deps.api ?? json, logs = deps.logs ?? jobLog;
  const now = deps.now ?? Date.now, sleep = deps.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const hashes = deps.hashes ?? Object.fromEntries(POLICY_FILES.map(path => [path, hash(readFileSync(resolve(ROOT, path)))]));
  input.source = await resolveTag(input.tag, api);
  await policy(input, api, hashes);
  let runId, attempt;
  if (mode === 'verify') {
    runId = Number(env.RELEASE_CI_RUN_ID); attempt = Number(env.RELEASE_CI_ATTEMPT);
    require(env.RELEASE_CI_SOURCE === input.source, 'qualified-tag-source-moved');
  } else {
    const eligible = async () => list(await api(`actions/workflows/ci.yml/runs?event=workflow_dispatch&head_sha=${input.source}&per_page=100`), 'workflow_runs')
      .filter(run => matchesRun(run, input.source, input.tag)).sort((a, b) => b.id - a.id);
    let found = (await eligible())[0];
    if (!found) {
      // Exactly one dispatch attempt. A lost response is reconciled by reads;
      // it is never retried or converted into another expensive CI run.
      try { await api('actions/workflows/ci.yml/dispatches', { method: 'POST', body: { ref: input.tag, inputs: { validation_scope: 'full' } } }); }
      catch { /* uncertain dispatch: poll only */ }
      const deadline = now() + 120_000;
      while (!found && now() < deadline) { await sleep(5_000); found = (await eligible())[0]; }
      require(found, 'canonical-ci-dispatch-unresolved-no-resend');
    }
    runId = integer(found.id); attempt = integer(found.run_attempt);
    const deadline = now() + 45 * 60_000;
    for (;;) {
      const run = await api(`actions/runs/${runId}`); validateRun(run, input.source, input.tag, runId, attempt);
      if (run.status === 'completed') break;
      require(now() < deadline, 'canonical-full-ci-deadline'); await sleep(15_000);
    }
  }
  integer(runId); integer(attempt);
  const run = await api(`actions/runs/${runId}`); validateRun(run, input.source, input.tag, runId, attempt, true);
  const jobs = validateJobs(await api(`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`), runId, attempt);
  const inventory = sourceInventory(await api(`git/trees/${input.source}?recursive=1`));
  const receipts = Object.fromEntries(await Promise.all(Object.entries(OS_JOBS).map(async ([name, platform]) => {
    const job = jobs.find(job => job.name === name);
    return [name, completionReceipt(await logs(job.id), inventory, platform)];
  })));
  // Fresh live checks stay outside the frozen source/run/attempt tuple. Main
  // may advance through app/docs work, but policy revocation/reruns stop writes.
  await policy(input, api, hashes);
  require(await resolveTag(input.tag, api) === input.source, 'tag-source-changed');
  validateRun(await api(`actions/runs/${runId}`), input.source, input.tag, runId, attempt, true);
  return { schema: 'ashlr.release-full-ci.v1', tag: input.tag, source: input.source, runId, attempt, inventory, receipts };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await runGate(process.argv[2], process.env);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
      `ci_run_id=${result.runId}\nci_attempt=${result.attempt}\nsource_sha=${result.source}\n`);
    console.log(`Qualified canonical full CI ${result.runId} attempt ${result.attempt} for ${result.tag} (${result.source})`);
  } catch (error) {
    console.error(`Release qualification refused: ${error instanceof Error ? error.message : 'unavailable evidence'}`);
    process.exitCode = 1;
  }
}
