import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { completionReceipt, jobLog, POLICY_FILES, releaseEnvironment, REQUIRED_JOBS, runGate,
  sourceInventory, validateJobs, validateLatest, validatePolicy, validateRun,
  workflowJobInventory } from '../scripts/release-ci-gate.mjs';

const C = 'a'.repeat(40), P = 'b'.repeat(40), MAIN = 'c'.repeat(40);
const TAG = 'v1.38.3', RUN = 101, ATTEMPT = 2;
const env = { GITHUB_REPOSITORY: 'ashlrai/ashlr-plugin', GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: 'ashlrai/ashlr-plugin/.github/workflows/release.yml@refs/heads/main',
  GITHUB_SHA: P, RELEASE_TAG: TAG, RELEASE_CI_RUN_ID: String(RUN), RELEASE_CI_ATTEMPT: String(ATTEMPT), RELEASE_CI_SOURCE: C };
const digest = value => createHash('sha256').update(value).digest('hex');
const policyBytes = 'synthetic reviewed policy bytes\n';
const hashes = Object.fromEntries(POLICY_FILES.map(path => [path, digest(policyBytes)]));
const inventory = { files: 1, inventorySha256: digest('__tests__/only.test.ts\n') };
function run() { return { id: RUN, run_attempt: ATTEMPT, repository: { id: 1211085901 },
  head_repository: { id: 1211085901, full_name: 'ashlrai/ashlr-plugin' }, workflow_id: 261059117,
  path: '.github/workflows/ci.yml', event: 'workflow_dispatch', head_sha: C, head_branch: TAG, display_title: 'ci/full',
  status: 'completed', conclusion: 'success' }; }
const CI_TEXT = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
const OS_PLATFORM = { 'linux checks': 'linux', 'checks (macos-latest)': 'darwin', 'checks (windows-latest)': 'win32' };
function jobs(workflowText = CI_TEXT) {
  const expected = workflowJobInventory(workflowText);
  return { total_count: expected.length, jobs: expected.map((row, i) => ({ id: 201 + i, run_id: RUN,
    run_attempt: ATTEMPT, name: row.name, status: 'completed', conclusion: row.conclusion,
    steps: [{ name: 'Unit tests', status: 'completed', conclusion: 'success' },
      ...(row.name === 'fast checks' ? [{ name: 'Full qualification scope', status: 'completed', conclusion: 'success' }] : [])] })) };
}
function receipt(platform) { return { schema: 'ashlr.root-test-completion.v1', ...inventory, platform,
  tests: 2, assertions: 2, skipped: 0, failures: 0, errors: 0, bunVersion: '1.4.4', reportSha256: 'd'.repeat(64) }; }
const logged = data => `2026-11-06T00:00:00.000Z ROOT_TEST_COMPLETION ${JSON.stringify(data)}\n`;
function policyEvidence() { return {
  repo: { id: 1211085901, full_name: 'ashlrai/ashlr-plugin', default_branch: 'main' },
  branch: { protected: true, commit: { sha: MAIN } },
  ciWorkflow: { id: 261059117, path: '.github/workflows/ci.yml', state: 'active' },
  releaseWorkflow: { id: 262637531, path: '.github/workflows/release.yml', state: 'active' },
  rules: [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'CI Gate', integration_id: 15368 }] } }],
  ancestry: { [C]: { status: 'ahead', merge_base_commit: { sha: C } }, [P]: { status: 'ahead', merge_base_commit: { sha: P } } },
  files: Object.fromEntries(POLICY_FILES.map(path => [path, [hashes[path], hashes[path], hashes[path]]])),
  manifests: [1, 2, 3].map(() => ({ version: '1.38.3', scripts: { test: 'bun run scripts/run-root-tests.ts' } })),
}; }
const input = { tag: TAG, source: C, policySha: P };

test('live protected policy allows app/docs main advances but rejects revoked or forged policy', () => {
  expect(() => validatePolicy(input, policyEvidence(), hashes)).not.toThrow();
  const changes = [e => { e.branch.protected = false; }, e => { e.rules = []; },
    e => { e.ciWorkflow.state = 'disabled_manually'; }, e => { e.releaseWorkflow.id++; },
    e => { e.repo.id++; }, e => { e.ancestry[C].status = 'diverged'; },
    e => { e.ancestry[P].merge_base_commit.sha = C; },
    e => { e.files['scripts/root-test-completion.ts'][2] = 'f'.repeat(64); },
    e => { e.files['servers/_hash.ts'] = [digest(policyBytes), digest(policyBytes), 'f'.repeat(64)]; },
    e => { e.manifests[0].scripts.test = 'echo false-success'; },
    e => { e.manifests[0].version = '1.38.2'; }];
  for (const change of changes) { const e = policyEvidence(); change(e); expect(() => validatePolicy(input, e, hashes)).toThrow(); }
});

test('exact manual workflow, canonical repository, tag, source and current attempt are all required', () => {
  expect(() => validateRun(run(), C, TAG, RUN, ATTEMPT, true)).not.toThrow();
  for (const patch of [{ event: 'push' }, { head_branch: 'main' }, { head_sha: P }, { workflow_id: 1 },
    { path: '.github/workflows/other.yml' }, { display_title: 'ci/windows-diagnostics' },
    { display_title: 'ci/unknown' }, { display_title: undefined }, { run_attempt: 3 }, { id: 102 },
    { head_repository: { id: 1, full_name: 'fork/ashlr-plugin' } },
    { status: 'in_progress', conclusion: null }, { conclusion: 'failure' }, { conclusion: 'skipped' }]) {
    expect(() => validateRun({ ...run(), ...patch }, C, TAG, RUN, ATTEMPT, true)).toThrow();
  }
});

test('full dispatch inventory is the expanded ci.yml job set on one attempt', () => {
  const doc = jobs();
  expect(validateJobs(doc, RUN, ATTEMPT)).toHaveLength(15);
  const byName = name => doc.jobs.find(job => job.name === name);
  expect(byName('benchmark').conclusion).toBe('skipped');
  for (const name of ['fast checks', 'Secret-shape scan', 'linux checks', 'checks (macos-latest)', 'checks (windows-latest)',
    'integration-windows', 'CI Gate', 'Daily fixup queue', 'install smoke (linux)', 'install smoke (macos)',
    'install smoke (windows)', 'Gate (linux)', 'Gate (windows)', 'Gate (macos)']) {
    expect(byName(name).conclusion).toBe('success');
  }
  const mutate = change => { const next = jobs(); change(next); expect(() => validateJobs(next, RUN, ATTEMPT)).toThrow(); };
  mutate(j => { j.jobs.pop(); j.total_count--; });
  mutate(j => { j.jobs[0] = j.jobs[1]; });
  mutate(j => { by(j, 'linux checks').conclusion = 'skipped'; });
  mutate(j => { by(j, 'checks (windows-latest)').run_attempt++; });
  mutate(j => { by(j, 'integration-windows').conclusion = 'failure'; });
  mutate(j => { by(j, 'benchmark').conclusion = 'success'; });
  mutate(j => { by(j, 'install smoke (linux)').conclusion = 'skipped'; });
  mutate(j => { by(j, 'linux checks').steps[0].conclusion = 'skipped'; });
  mutate(j => { by(j, 'fast checks').steps.pop(); });
  mutate(j => { by(j, 'fast checks').steps[1].conclusion = 'skipped'; });
  mutate(j => { j.jobs.push({ ...j.jobs[0], id: 999, name: 'extra job' }); j.total_count++; });
  function by(doc, name) { return doc.jobs.find(job => job.name === name); }
});

test('parent receipts bind the source inventory and OS; nested failure output is harmless', () => {
  const log = '(fail) deliberate nested fixture\n0 pass\n1 fail\n' + logged(receipt('win32'));
  expect(completionReceipt(log, inventory, 'win32')).toEqual(receipt('win32'));
  for (const patch of [{ inventorySha256: 'f'.repeat(64) }, { files: 2 }, { platform: 'linux' },
    { failures: 1 }, { errors: 1 }, { tests: 0 }, { tests: 2, skipped: 2 }, { assertions: 0 }, { privateBody: 'must not be stored' }]) {
    expect(() => completionReceipt(logged({ ...receipt('win32'), ...patch }), inventory, 'win32')).toThrow();
  }
  expect(() => completionReceipt('old false-green job with no completion receipt', inventory, 'win32')).toThrow();
  expect(() => completionReceipt(logged(receipt('win32')).repeat(2), inventory, 'win32')).toThrow();
  expect(() => completionReceipt('ROOT_TEST_COMPLETION not-json\n', inventory, 'win32')).toThrow();
});

test('source tree inventory is complete, regular, distinct and deterministic', () => {
  const tree = { truncated: false, tree: [{ path: '__tests__/only.test.ts', type: 'blob', mode: '100644' }] };
  expect(sourceInventory(tree)).toEqual(inventory);
  expect(() => sourceInventory({ ...tree, truncated: true })).toThrow();
  expect(() => sourceInventory({ ...tree, tree: [...tree.tree, ...tree.tree] })).toThrow();
  expect(() => sourceInventory({ ...tree, tree: [{ ...tree.tree[0], mode: '120000' }] })).toThrow();
});

test('older qualified candidates cannot replace newer public stable releases', () => {
  expect(() => validateLatest(TAG, null)).not.toThrow();
  expect(() => validateLatest(TAG, { draft: false, prerelease: false, tag_name: 'v1.38.1' })).not.toThrow();
  expect(() => validateLatest(TAG, { draft: false, prerelease: false, tag_name: TAG })).not.toThrow();
  expect(() => validateLatest(TAG, { draft: false, prerelease: false, tag_name: 'v1.38.4' })).toThrow();
});

function harness(options = {}) {
  let time = 0, dispatched = 0, listed = 0, read = 0, branchReads = 0;
  let available = options.available ?? true;
  const evidence = policyEvidence();
  const api = async (path, request) => {
    if (path === `git/ref/tags/${TAG}`) return { object: { type: 'commit', sha: C } };
    if (path === '') return evidence.repo;
    if (path === 'branches/main') { branchReads++; return evidence.branch; }
    if (path === 'actions/workflows/ci.yml') return evidence.ciWorkflow;
    if (path === 'actions/workflows/release.yml') return evidence.releaseWorkflow;
    if (path === 'rules/branches/main') return evidence.rules;
    if (path.startsWith('compare/')) return evidence.ancestry[path.slice(8, 48)];
    if (path.startsWith('contents/package.json?')) return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(evidence.manifests[0])).toString('base64') };
    if (path.startsWith('contents/')) {
      const file = path.slice(9).split('?')[0];
      const changed = options.revoke && branchReads > 1 && file === 'scripts/root-test-completion.ts';
      return { type: 'file', path: file, encoding: 'base64', size: 32, content: Buffer.from(changed ? 'revoked policy' : policyBytes).toString('base64') };
    }
    if (path === 'releases/latest') return { draft: false, prerelease: false, tag_name: 'v1.38.1' };
    if (path.startsWith('actions/workflows/ci.yml/runs?')) { listed++; return { total_count: available ? (options.newerDiagnostic ? 2 : 1) : (options.diagnosticOnly ? 1 : 0), workflow_runs: available ? [...(options.newerDiagnostic ? [{ ...run(), id: RUN + 1, display_title: 'ci/windows-diagnostics' }] : []), run()] : (options.diagnosticOnly ? [{ ...run(), id: RUN + 1, display_title: 'ci/windows-diagnostics' }] : []) }; }
    if (path === 'actions/workflows/ci.yml/dispatches') {
      dispatched++; expect(request).toEqual({ method: 'POST', body: { ref: TAG, inputs: { validation_scope: 'full' } } });
      available = !options.neverVisible;
      if (options.uncertain) throw new Error('synthetic lost response');
      return undefined;
    }
    if (path === `actions/runs/${RUN}`) {
      read++; const value = run();
      if (options.rerun && read > 1) value.run_attempt++;
      if (options.pending) { value.status = 'in_progress'; value.conclusion = null; }
      return value;
    }
    if (path === `actions/runs/${RUN}/attempts/${ATTEMPT}/jobs?per_page=100`) return jobs();
    if (path === `git/trees/${C}?recursive=1`) return { truncated: false, tree: [{ path: '__tests__/only.test.ts', type: 'blob', mode: '100644' }] };
    throw new Error(`Unexpected synthetic API path: ${path}`);
  };
  const logs = async id => logged(receipt(OS_PLATFORM[jobs().jobs.find(job => job.id === id)?.name]));
  return { deps: { api, logs, hashes, now: () => time, sleep: async ms => { time += ms; } },
    counts: () => ({ dispatched, listed, read, time }) };
}

test('receive existing exact-tag full proof and recheck without dispatching duplicate CI', async () => {
  const h = harness(); const result = await runGate('qualify', env, h.deps);
  expect(result).toMatchObject({ source: C, tag: TAG, runId: RUN, attempt: ATTEMPT, inventory });
  expect(h.counts().dispatched).toBe(0);
  expect(Object.keys(result.receipts)).toHaveLength(3);
});
test('one uncertain dispatch is reconciled read-only, never resent', async () => {
  const h = harness({ available: false, uncertain: true });
  expect((await runGate('qualify', env, h.deps)).runId).toBe(RUN);
  expect(h.counts().dispatched).toBe(1); expect(h.counts().listed).toBeGreaterThan(1);
  const missing = harness({ available: false, uncertain: true, neverVisible: true });
  await expect(runGate('qualify', env, missing.deps)).rejects.toThrow('no-resend');
  expect(missing.counts().dispatched).toBe(1);
});
test('a pending full run is reused and bounded, without dispatch after deadline', async () => {
  const h = harness({ pending: true });
  await expect(runGate('qualify', env, h.deps)).rejects.toThrow('deadline');
  expect(h.counts().dispatched).toBe(0);
});
test('pre-write verification rejects rerun races and live policy revocation', async () => {
  for (const options of [{ rerun: true }, { revoke: true }]) {
    const h = harness(options);
    await expect(runGate('verify', env, h.deps)).rejects.toThrow();
    expect(h.counts().dispatched).toBe(0);
  }
  const h = harness(); expect((await runGate('verify', env, h.deps)).runId).toBe(RUN);
});
test('only canonical push/manual invocation can qualify, with no qualifier OIDC', () => {
  expect(releaseEnvironment(env, 'qualify').tag).toBe(TAG);
  for (const patch of [{ GITHUB_REF: 'refs/heads/fork' }, { GITHUB_REPOSITORY: 'fork/ashlr-plugin' },
    { GITHUB_EVENT_NAME: 'pull_request' }, { ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'FAKE_UNUSABLE_TEST_VALUE' }]) {
    expect(() => releaseEnvironment({ ...env, ...patch }, 'qualify')).toThrow();
  }
});

const savedFetch = globalThis.fetch, savedToken = process.env.GH_TOKEN;
afterEach(() => { globalThis.fetch = savedFetch; if (savedToken === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = savedToken; });
test('signed log redirects are credential-free and unexpected hosts are refused', async () => {
  process.env.GH_TOKEN = 'FAKE_UNUSABLE_TEST_VALUE'; const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (calls.length === 1) return new Response(null, { status: 302, headers: { location: 'https://fixture.blob.core.windows.net/log?sig=FAKE' } });
    return new Response('safe fixture log');
  };
  expect(await jobLog(42)).toBe('safe fixture log');
  expect(calls[0].options.headers.Authorization).toBe('Bearer FAKE_UNUSABLE_TEST_VALUE');
  expect(calls[1].options.headers).toBeUndefined(); expect(calls[1].options.redirect).toBe('error');
  calls.length = 0;
  globalThis.fetch = async () => { calls.push(1); return new Response(null, { status: 302, headers: { location: 'https://attacker.invalid/log' } }); };
  await expect(jobLog(42)).rejects.toThrow('untrusted-job-log-host'); expect(calls).toHaveLength(1);
});

test('workflow roles preserve full qualification and fresh checks before every external write', () => {
  const workflow = Bun.YAML.parse(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
  expect(workflow.concurrency).toEqual({ group: 'plugin-release', 'cancel-in-progress': false });
  expect(workflow.jobs.qualify.permissions).toEqual({ contents: 'read', actions: 'write' });
  expect(workflow.jobs.qualify.permissions['id-token']).toBeUndefined();
  expect(workflow.jobs.release.needs).toBe('qualify');
  expect(workflow.jobs['npm-publish'].needs).toEqual(['qualify', 'release']);
  expect(workflow.jobs.release.permissions.actions).toBe('read');
  expect(workflow.jobs['npm-publish'].permissions).toEqual({ contents: 'read', actions: 'read', 'id-token': 'write' });
  expect(workflow.jobs.release.env.GH_TOKEN).toBeUndefined();
  for (const job of [workflow.jobs.qualify, workflow.jobs.release]) {
    for (const step of job.steps.filter(step => step.uses?.startsWith('actions/setup-node@'))) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
  }
  const writes = [...workflow.jobs.release.steps, ...workflow.jobs['npm-publish'].steps].filter(step => /gh release (?:create|upload)|npm publish/.test(step.run ?? ''));
  expect(writes).toHaveLength(4);
  for (const step of writes) {
    expect(step.run.startsWith("set -euo pipefail\n")).toBe(true);
    expect(step.run).toMatch(/(?:^|\n)[ \t]*node scripts\/release-ci-gate\.mjs verify\n[ \t]*(?:gh release|npm publish)/);
  }
});


test('a newer successful diagnostic cannot poison full reuse or supply release proof', async () => {
  const h = harness({ newerDiagnostic: true });
  expect((await runGate('qualify', env, h.deps)).runId).toBe(RUN);
  expect(h.counts().dispatched).toBe(0);
});


test('closed diagnostics use only the existing Windows role and can never stand in for full CI', () => {
  const text = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const workflow = Bun.YAML.parse(text);
  const scope = workflow.on.workflow_dispatch.inputs.validation_scope;
  expect(scope).toMatchObject({ type: 'choice', required: true, default: 'full', options: ['full', 'windows-diagnostics'] });
  expect(workflow['run-name']).toContain('inputs.validation_scope');
  expect(Object.keys(workflow.jobs).sort()).toEqual(['benchmark', 'fast', 'fixup-queue', 'gate', 'gate-linux', 'gate-macos', 'gate-windows', 'install-smoke-linux', 'install-smoke-macos', 'install-smoke-windows', 'integration-windows', 'linux', 'other-os', 'secret-shape'].sort());
  expect(workflow.jobs['fixup-queue'].if).toContain("inputs.validation_scope == 'full'");
  const gate = workflow.jobs.gate.steps[0].run;
  function result(event, scope, selected, failed = []) {
    const needs = Object.fromEntries(['fast', 'secret-shape', 'linux', 'other-os', 'benchmark', 'integration-windows'].map(name =>
      [name, { result: failed.includes(name) ? 'failure' : ['fast', 'secret-shape', ...selected].includes(name) ? 'success' : 'skipped' }]));
    const script = gate.split("node <<'NODE'\n")[1].split('\nNODE')[0];
    return Bun.spawnSync([process.execPath, '-e', script], {
      env: { EVENT: event, SCOPE: scope, NEEDS: JSON.stringify(needs) }, stdout: 'pipe', stderr: 'pipe',
    });
  }
  for (const scope of ['', 'full']) {
    expect(result('workflow_dispatch', scope, ['linux', 'other-os', 'integration-windows']).exitCode).toBe(0);
  }
  expect(result('schedule', '', ['linux', 'other-os', 'integration-windows', 'benchmark']).exitCode).toBe(0);
  for (const event of ['pull_request', 'merge_group', 'push']) {
    expect(result(event, '', []).exitCode).toBe(0);
  }
  const selected = ['linux', 'other-os', 'integration-windows', 'benchmark'];
  for (const job of ['fast', 'secret-shape', ...selected]) {
    expect(result('schedule', '', selected, [job]).exitCode).not.toBe(0);
  }
  const diagnostic = result('workflow_dispatch', 'windows-diagnostics', ['integration-windows']);
  expect(diagnostic.exitCode).toBe(0);
  expect(workflow.jobs['integration-windows']['continue-on-error']).toBeUndefined();
  expect(result('workflow_dispatch', 'windows-diagnostics', ['integration-windows'], ['integration-windows']).exitCode).not.toBe(0);
  expect(diagnostic.stdout.toString()).toContain('releaseEligible=false');
  expect(result('workflow_dispatch', 'unknown', ['integration-windows']).exitCode).not.toBe(0);
  expect(result('workflow_dispatch', 'full', ['integration-windows']).exitCode).not.toBe(0);
  expect(result('workflow_dispatch', 'windows-diagnostics', ['linux', 'integration-windows']).exitCode).not.toBe(0);
  expect(workflow.jobs['integration-windows'].steps.find(step => step.run === 'bun scripts/windows-release-diagnostics.ts').if).toContain('windows-diagnostics');
});


test('a diagnostic-only history still dispatches full exactly once', async () => {
  const h = harness({ available: false, diagnosticOnly: true });
  expect((await runGate('qualify', env, h.deps)).runId).toBe(RUN);
  expect(h.counts().dispatched).toBe(1);
});

test('matrix expansion follows exclude then include, and a full dispatch selects by if', () => {
  const text = `jobs:
  build:
    name: build (\${{ matrix.os }}, \${{ matrix.node }})
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest]
        node: ["18", "20"]
        exclude:
          - os: macos-latest
            node: "18"
        include:
          - os: ubuntu-latest
            node: "22"
          - os: windows-latest
            node: "20"
  schedule-only:
    name: schedule only
    if: github.event_name == 'schedule'
  pull-only:
    name: pull only
    if: github.event_name == 'pull_request' || github.event_name == 'merge_group'
  always-run:
    name: always run
`;
  expect(workflowJobInventory(text).map(row => [row.name, row.conclusion])).toEqual([
    ['build (ubuntu-latest, 18)', 'success'],
    ['build (ubuntu-latest, 20)', 'success'],
    ['build (macos-latest, 20)', 'success'],
    ['build (ubuntu-latest, 22)', 'success'],
    ['build (windows-latest, 20)', 'success'],
    ['schedule only', 'skipped'],
    ['pull only', 'skipped'],
    ['always run', 'success'],
  ]);
  const includeOnly = `jobs:
  pair:
    name: pair (\${{ matrix.os }})
    strategy:
      matrix:
        include:
          - os: ubuntu-latest
          - os: windows-latest
`;
  expect(workflowJobInventory(includeOnly).map(row => row.name)).toEqual(['pair (ubuntu-latest)', 'pair (windows-latest)']);
  const addedBack = `jobs:
  os:
    name: os (\${{ matrix.os }})
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
        exclude:
          - os: windows-latest
        include:
          - os: windows-latest
`;
  expect(workflowJobInventory(addedBack).map(row => row.name)).toEqual(['os (ubuntu-latest)', 'os (windows-latest)']);
});

test('an if that does not reduce, or duplicate names, is refused', () => {
  expect(() => workflowJobInventory('jobs:\n  a:\n    name: A\n    if: vars.MISSING == \'x\'\n')).toThrow('ci-job-inventory-unresolved');
  expect(() => workflowJobInventory('jobs:\n  a:\n    name: Same\n  b:\n    name: Same\n')).toThrow('ci-job-inventory-unreadable');
  const blocked = `jobs:
  linux:
    name: linux checks
    outputs:
      code: \${{ steps.classify.outputs.code }}
    steps:
      - id: classify
        run: |
          if true; then echo "code=true" >> "$GITHUB_OUTPUT"; fi
  other:
    name: checks (macos-latest)
    needs: linux
    if: needs.linux.outputs.code == 'true'
`;
  expect(() => workflowJobInventory(blocked)).toThrow('ci-job-inventory-unresolved');
});

test('platform suites can start in parallel and are selected by event and scope', () => {
  const { jobs } = Bun.YAML.parse(CI_TEXT);
  for (const id of ['linux', 'other-os', 'integration-windows']) {
    expect(jobs[id].needs, id).toBeUndefined();
    expect(jobs.gate.needs).toContain(id);
  }
  const full = "github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && (inputs.validation_scope == '' || inputs.validation_scope == 'full'))";
  expect(jobs.linux.if).toBe(full);
  expect(jobs['other-os'].if).toBe(full);
  expect(jobs['integration-windows'].if).toBe(full.replace("== 'full'))", "== 'full' || inputs.validation_scope == 'windows-diagnostics'))"));
  expect(jobs['other-os'].strategy['fail-fast']).toBe(false);
});

test('the Linux dependency cache tracks the lockfile for each installed package', () => {
  const { jobs } = Bun.YAML.parse(CI_TEXT);
  const cache = jobs.linux.steps.find(step => step.name === 'Cache node_modules').with;
  const lockfiles = cache.path.trim().split('\n').map(path => path.replace(/node_modules$/, 'bun.lock'));
  for (const lockfile of lockfiles) {
    expect(cache.key).toContain(`'${lockfile}'`);
    expect(readFileSync(new URL(`../${lockfile}`, import.meta.url), 'utf8').length).toBeGreaterThan(0);
  }
  expect(cache.key).toContain('${{ runner.arch }}');
  const checks = ['bun run version:check', 'bun run typecheck'];
  for (const command of checks) {
    expect(jobs.fast.steps.filter(step => step.run === command)).toHaveLength(1);
    expect(jobs.linux.steps.filter(step => step.run === command)).toHaveLength(0);
  }
});

test('benchmark skip comes from its job condition', () => {
  const forced = CI_TEXT.replace(
    "  benchmark:\n    if: github.event_name == 'schedule'\n",
    "  benchmark:\n    if: github.event_name == 'workflow_dispatch'\n",
  );
  expect(workflowJobInventory(forced).find(row => row.name === 'benchmark').conclusion).toBe('success');
  expect(() => validateJobs(jobs(), RUN, ATTEMPT, forced)).toThrow('ci-job-incomplete-failed-or-mixed-attempt');
  const accepted = jobs(forced);
  expect(validateJobs(accepted, RUN, ATTEMPT, forced).find(job => job.name === 'benchmark').conclusion).toBe('success');
  expect(() => validateJobs(
    { total_count: 1, jobs: [{ id: 1, run_id: RUN, run_attempt: ATTEMPT, name: 'benchmark', status: 'completed', conclusion: 'skipped', steps: [] }] },
    RUN, ATTEMPT, "jobs:\n  benchmark:\n    if: github.event_name == 'schedule'\n",
  )).toThrow('ci-required-job-not-selected');
});

test('fixup, install smoke and per-OS gate jobs cannot be dropped or skipped', () => {
  const pinned = ['Daily fixup queue', 'install smoke (linux)', 'install smoke (macos)', 'install smoke (windows)',
    'Gate (linux)', 'Gate (windows)', 'Gate (macos)'];
  for (const name of pinned) expect(REQUIRED_JOBS).toContain(name);
  for (const name of pinned) {
    const dropped = CI_TEXT.replace(`    name: ${name}\n`, '    name: dropped required job\n');
    expect(dropped).not.toBe(CI_TEXT);
    expect(() => validateJobs(jobs(dropped), RUN, ATTEMPT, dropped)).toThrow('ci-required-job-not-selected');
  }
  const skipped = CI_TEXT.replace(
    '    name: Gate (linux)\n    if: always()\n',
    "    name: Gate (linux)\n    if: github.event_name == 'schedule'\n",
  );
  expect(skipped).not.toBe(CI_TEXT);
  expect(workflowJobInventory(skipped).find(row => row.name === 'Gate (linux)').conclusion).toBe('skipped');
  expect(() => validateJobs(jobs(skipped), RUN, ATTEMPT, skipped)).toThrow('ci-required-job-not-selected');
});

function outputWorkflow(body) {
  return `jobs:
  linux:
    name: linux checks
    outputs:
      code: \${{ steps.classify.outputs.code }}
    steps:
      - id: classify
        run: |
${body}
  other:
    name: checks (macos-latest)
    needs: linux
    if: needs.linux.outputs.code == 'true'
`;
}

test('a step output counts only when the run is set -euo pipefail and one bare echo', () => {
  const bare = outputWorkflow('          set -euo pipefail\n          echo "code=true" >> "$GITHUB_OUTPUT"');
  expect(workflowJobInventory(bare).find(row => row.name === 'checks (macos-latest)').conclusion).toBe('success');
  const andEcho = outputWorkflow('          true && echo "code=true" >> "$GITHUB_OUTPUT"');
  expect(() => workflowJobInventory(andEcho)).toThrow('ci-job-inventory-unresolved');
  const earlyExit = outputWorkflow('          set -euo pipefail\n          exit 0\n          echo "code=true" >> "$GITHUB_OUTPUT"');
  expect(() => workflowJobInventory(earlyExit)).toThrow('ci-job-inventory-unresolved');
});

test('string compares follow GitHub case-insensitive equality', () => {
  const text = `jobs:
  dispatch:
    name: dispatch job
    if: github.event_name == 'WORKFLOW_DISPATCH'
  other:
    name: not dispatch
    if: github.event_name != 'Workflow_Dispatch'
  types:
    name: exact types
    if: true == 'TRUE'
`;
  expect(workflowJobInventory(text).map(row => [row.name, row.conclusion])).toEqual([
    ['dispatch job', 'success'],
    ['not dispatch', 'skipped'],
    ['exact types', 'skipped'],
  ]);
});

test('ci/full run 47732772146 matches the derived inventory', () => {
  const historicalWorkflow = `${CI_TEXT}\n  os-fast-macos:\n    name: affected checks (macos-latest)\n    if: \${{ false }}\n  os-fast-windows:\n    name: affected checks (windows-latest)\n    if: \${{ false }}\n`;
  const observed = [
    ['fast checks', 'success'], ['Secret-shape scan', 'success'], ['linux checks', 'success'],
    ['install smoke (linux)', 'success'], ['benchmark', 'skipped'], ['install smoke (macos)', 'success'],
    ['install smoke (windows)', 'success'], ['affected checks (macos-latest)', 'skipped'],
    ['affected checks (windows-latest)', 'skipped'], ['checks (windows-latest)', 'success'],
    ['Gate (linux)', 'success'], ['integration-windows', 'success'], ['checks (macos-latest)', 'success'],
    ['Gate (windows)', 'success'], ['Gate (macos)', 'success'], ['CI Gate', 'success'],
    ['Daily fixup queue', 'success'],
  ];
  const expected = workflowJobInventory(historicalWorkflow).map(row => [row.name, row.conclusion]);
  expect([...observed].sort()).toEqual([...expected].sort());
  const doc = {
    total_count: observed.length,
    jobs: observed.map(([name, conclusion], index) => ({
      id: 146345724457 + index, run_id: 47732772146, run_attempt: 1, name, status: 'completed', conclusion,
      steps: [{ name: 'Unit tests', status: 'completed', conclusion: 'success' },
        ...(name === 'fast checks' ? [{ name: 'Full qualification scope', status: 'completed', conclusion: 'success' }] : [])],
    })),
  };
  expect(validateJobs(doc, 47732772146, 1, historicalWorkflow)).toHaveLength(17);
  expect(() => validateJobs(doc, 47732772146, 1, CI_TEXT)).toThrow('ci-job-inventory-drift');
});

test('native diagnostic acquisition is finite, fixed-input and has no full receipt or publication authority', () => {
  const source = readFileSync(new URL('../scripts/windows-release-diagnostics.ts', import.meta.url), 'utf8');
  expect(source).toContain('process.platform !== "win32"');
  expect(source).toContain('timeout: 5_000');
  expect(source).toContain('stdio: ["ignore", "pipe", "pipe"]');
  expect(source).toContain('8 * 60_000');
  expect(source).toContain('maxBuffer: 8 * 1024 * 1024');
  expect(source).toContain('if (result.status !== 0) failed = true');
  expect(source).not.toMatch(/process\.argv|ROOT_TEST_COMPLETION|GH_TOKEN|npm publish|gh release|--timeout/);
});
