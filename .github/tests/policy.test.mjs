import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { releaseBranchPrefix } from '../macos-policy.mjs';
import { root } from '../workflow-graph.mjs';
import { history, payload, classify } from './helpers.mjs';
import { load, problems } from '../budget-results.mjs';
test('classifier drives real git diffs, fails closed, and ignores author/title authority', () => {
  const h = history();
  try {
    assert.equal(classify(h, payload(h, 'version')).isReleaseOnly, true);
    for (const kind of ['source', 'dependency']) assert.equal(classify(h, payload(h, kind)).macosRequired, true);
    assert.equal(classify(h, payload(h, 'version', true)).macosRequired, true);
    const forged = payload(h, 'version', false, false); forged.pull_request.user.login = 'github-actions[bot]';
    assert.equal(classify(h, forged).macosRequired, true);
    assert.equal(classify(h, '{broken').macosRequired, true);
    assert.equal(classify(h, payload(h, 'version'), 'pull_request', 'unreadable-ref').macosRequired, true);
    assert.equal(classify(h, '{broken', 'push').macosRequired, false);
    h.git('checkout', '-q', '-B', 'lock-edit', h.base);
    writeFileSync(join(h.cwd, 'Cargo.lock'), 'version = 4\n[[package]]\nname = "gh-secrets"\nversion = "1.1.0"\n[[package]]\nname = "serde"\nversion = "1.0.0"\nsource = "registry"\n');
    h.heads.version = h.commit(); assert.equal(classify(h, payload(h, 'version')).isReleaseOnly, true);
    writeFileSync(join(h.cwd, 'Cargo.lock'), 'version = 4\n[[package]]\nname = "serde"\nversion = "2.0.0"\nsource = "registry"\n');
    h.heads.version = h.commit(); assert.equal(classify(h, payload(h, 'version')).macosRequired, true);
  } finally { h.cleanup(); }
});
test('real carrier command accepts only success or classifier-authorized omission', () => {
  for (const required of ['true', 'false', '', 'garbage']) for (const mac of ['success', 'failure', 'cancelled', 'skipped', '']) for (const prerequisite of ['success', 'failure', 'cancelled', 'skipped', '']) {
    const r = spawnSync(process.execPath, [join(root, '.github/macos-result.mjs')], { encoding: 'utf8', env: { ...process.env, POLICY_RESULT: prerequisite, CHECK_RESULT: 'success', MACOS_REQUIRED: required, MACOS_RESULT: mac } });
    const accepted = prerequisite === 'success' && ((required === 'true' && mac === 'success') || (required === 'false' && mac === 'skipped'));
    assert.equal(r.status === 0, accepted, `${required}/${mac}/${prerequisite}`);
    if (accepted && required === 'false') assert.match(r.stdout, /no Mac assertions ran/);
  }
  for (const check of ['failure', 'cancelled', 'skipped', '']) {
   const r = spawnSync(process.execPath, [join(root, '.github/macos-result.mjs')], { encoding: 'utf8', env: { ...process.env, POLICY_RESULT: 'success', CHECK_RESULT: check, MACOS_REQUIRED: 'true', MACOS_RESULT: 'success' } });
   assert.notEqual(r.status, 0); assert.match(r.stderr, new RegExp(`check=${check || 'missing'}`));
  }
  const env = { ...process.env, POLICY_RESULT: 'success', MACOS_REQUIRED: 'true', MACOS_RESULT: 'success' }; delete env.CHECK_RESULT;
  assert.equal(spawnSync(process.execPath, [join(root, '.github/macos-result.mjs')], { env }).status, 0);
});

test('route subprocess validates classifier output and routes on it alone', () => {
 const h = history();
 try {
  for (const [event, p, expected] of [
   ['pull_request', payload(h, 'source'), true],
   ['pull_request', payload(h, 'version'), false],
   ['push', {}, false],
   ['workflow_dispatch', { inputs: { macos_diagnostic: true } }, false],
  ]) {
   const policy = join(h.cwd, '.git/policy.json'), output = join(h.cwd, '.git/output');
   writeFileSync(policy, JSON.stringify(classify(h, p, event))); writeFileSync(output, '');
   // An automatic caller's opt-in variable carries no authority here.
   const r = spawnSync(process.execPath, [join(root, '.github/macos-route.mjs'), policy], { env: { ...process.env, GITHUB_EVENT_NAME: event, DIAGNOSTIC: 'true', GITHUB_OUTPUT: output } });
   assert.equal(r.status, 0); assert.equal(readFileSync(output, 'utf8'), `macosRequired=${expected}\n`);
  }
  const policy = join(h.cwd, '.git/policy.json'); writeFileSync(policy, '{"macosRequired":"false"}');
  assert.notEqual(spawnSync(process.execPath, [join(root, '.github/macos-route.mjs'), policy]).status, 0);
  writeFileSync(policy, JSON.stringify(classify(h, payload(h, 'source'))));
  for (const output of [undefined, '', join(h.cwd, '.git/missing-dir/output')]) {
   const env = { ...process.env, GITHUB_EVENT_NAME: 'pull_request' }; if (output === undefined) delete env.GITHUB_OUTPUT; else env.GITHUB_OUTPUT = output;
   const r = spawnSync(process.execPath, [join(root, '.github/macos-route.mjs'), policy], { env, encoding: 'utf8' });
   assert.notEqual(r.status, 0); assert.match(r.stderr, /GITHUB_OUTPUT must name/);
  }
 } finally { h.cleanup(); }
});
test('semantic classifier rejects empty, deleted, renamed, malformed and mixed contracts', () => {
 const h = history();
 try {
  h.heads.version = h.base; assert.equal(classify(h, payload(h, 'version')).macosRequired, true);
  const cases = [
   () => h.git('rm', 'Cargo.toml'),
   () => h.git('mv', 'Cargo.toml', 'Renamed.toml'),
   () => writeFileSync(join(h.cwd, 'Cargo.toml'), '[package]\nname="other"\nversion="1.1.0"\n'),
   () => writeFileSync(join(h.cwd, 'Cargo.toml'), '[package]\nname="gh-secrets"\nversion=123\n'),
   () => writeFileSync(join(h.cwd, 'Cargo.toml'), '[package]\nname="gh-secrets"\n'),
   ...['1.2.3-01', '1.2.3-.', '1.2.3+a..b'].map(v => () => writeFileSync(join(h.cwd, 'Cargo.toml'), `[package]\nname="gh-secrets"\nversion="${v}"\n`)),
   () => writeFileSync(join(h.cwd, 'Cargo.toml'), 'broken [toml'),
   () => { writeFileSync(join(h.cwd, 'Cargo.toml'), '[package]\nname="gh-secrets"\nversion="1.1.0"\nedition="2021"\n[dependencies]\nserde="1"\n'); writeFileSync(join(h.cwd, 'source.rs'), 'changed source'); },
  ];
  for (let i = 0; i < cases.length; i++) {
   h.git('checkout', '-q', '-B', `invalid-${i}`, h.base); cases[i](); h.heads.version = h.commit();
   assert.equal(classify(h, payload(h, 'version')).macosRequired, true, `case ${i}`);
  }
  const r = spawnSync(process.execPath, [join(root, '.github/macos-policy.mjs'), 'classify', '--bogus', 'value']);
  assert.notEqual(r.status, 0);
 } finally { h.cleanup(); }
});


test('unsupported release configuration is explicitly refused', () => {
 const h = history();
 try {
  mkdirSync(join(h.cwd, '.github/workflows'), { recursive: true });
  writeFileSync(join(h.cwd, 'release-please-config.json'), '{"packages":{".":{"release-type":"rust"}}}');
  for (const branches of ['master', [], ['master', 'other'], [123]]) {
   writeFileSync(join(h.cwd, '.github/workflows/release.yml'), JSON.stringify({ on: { push: { branches } } }));
   assert.throws(() => releaseBranchPrefix(h.cwd + '/'), /unsupported release configuration/);
  }
 } finally { h.cleanup(); }
});


test('member manifests and release metadata round-trip only version changes', () => {
 const h = history();
 try {
  h.git('checkout', '-q', '-B', 'member-base', h.base);
  mkdirSync(join(h.cwd, 'member')); writeFileSync(join(h.cwd, 'member/Cargo.toml'), '[package]\nname="member"\nversion="1.0.0"\nedition="2021"\n');
  h.base = h.commit();
  writeFileSync(join(h.cwd, 'member/Cargo.toml'), '[package]\nname="member"\nversion="1.1.0"\nedition="2021"\n');
  h.heads.version = h.commit(); assert.equal(classify(h, payload(h, 'version')).isReleaseOnly, true);
  for (const metadata of ['{broken', '{".":123}', '{".":"1.1.0","extra":"1.1.0"}', '{".":"1.2.3-01"}']) {
   h.git('checkout', '-q', '-B', 'metadata', h.base); writeFileSync(join(h.cwd, '.release-please-manifest.json'), metadata); h.heads.version = h.commit();
   assert.equal(classify(h, payload(h, 'version')).macosRequired, true);
  }
 } finally { h.cleanup(); }
});

test('unrecognized event names require Mac and name the event; known non-PR events stay Mac-free', () => {
 const h = history();
 try {
  for (const event of ['merge_group', 'pull_request_target']) {
   const decision = classify(h, payload(h, 'version'), event);
   assert.equal(decision.macosRequired, true);
   assert.match(decision.reason, new RegExp(`unrecognized event "${event}"`));
  }
  for (const event of ['push', 'release', 'workflow_run', 'repository_dispatch', 'schedule', 'workflow_dispatch']) {
   const decision = classify(h, payload(h, 'version'), event);
   assert.equal(decision.macosRequired, false, event);
   assert.match(decision.reason, new RegExp(`non-PR event ${event}`));
  }
 } finally { h.cleanup(); }
});
test('release-only is decided by a same-repository head under the release prefix and the diff alone', () => {
 const h = history();
 try {
  const withRef = (ref, fork = false) => { const p = payload(h, 'version', fork); p.pull_request.head.ref = ref; return p; };
  assert.equal(classify(h, withRef('release-please--branches--master')).isReleaseOnly, true);
  assert.equal(classify(h, withRef('release-please--branches--master--components--other')).isReleaseOnly, true);
  for (const ref of ['release-please--branches--masterx', 'feature/release-please--branches--master', 'release-please--branches--main']) {
   const decision = classify(h, withRef(ref));
   assert.equal(decision.macosRequired, true, ref); assert.match(decision.reason, /not under release-please--branches--master/);
  }
  const fork = classify(h, withRef('release-please--branches--master--components--gh-secrets', true));
  assert.equal(fork.macosRequired, true); assert.match(fork.reason, /not a same-repository head/);
  // A bot author and release title on a feature branch carry no authority.
  const bot = payload(h, 'version', false, false); bot.pull_request.user.login = 'release-please[bot]';
  assert.equal(classify(h, bot).macosRequired, true);
  // The base advancing after the release branch was cut does not leak into its diff.
  h.git('checkout', '-q', '-B', 'advanced', h.base); writeFileSync(join(h.cwd, 'later.rs'), 'fn later() {}');
  const advanced = h.commit(); const p = payload(h, 'version'); p.pull_request.base.sha = advanced;
  const file = join(h.cwd, '.git/event.json'); writeFileSync(file, JSON.stringify(p));
  const r = spawnSync(process.execPath, [join(root, '.github/macos-policy.mjs'), 'classify', '--event', file, '--base', advanced, '--head', h.heads.version], { cwd: h.cwd, encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'pull_request' } });
  assert.equal(JSON.parse(r.stdout).isReleaseOnly, true);
 } finally { h.cleanup(); }
});
test('a registry dependency sharing the local package name is a dependency change, not a release bump', () => {
 const h = history();
 try {
  const lock = (local, registry) => `version = 4\n[[package]]\nname = "gh-secrets"\nversion = "${local}"\n[[package]]\nname = "gh-secrets"\nversion = "${registry}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`;
  h.git('checkout', '-q', '-B', 'same-name-base', h.base); writeFileSync(join(h.cwd, 'Cargo.lock'), lock('1.0.0', '0.9.0')); h.base = h.commit();
  writeFileSync(join(h.cwd, 'Cargo.lock'), lock('1.0.0', '0.9.1')); h.heads.version = h.commit();
  const decision = classify(h, payload(h, 'version'));
  assert.equal(decision.macosRequired, true); assert.match(decision.reason, /Cargo.lock changes more than its own version/);
  h.git('checkout', '-q', '-B', 'same-name-local', h.base); writeFileSync(join(h.cwd, 'Cargo.lock'), lock('1.1.0', '0.9.0')); h.heads.version = h.commit();
  assert.equal(classify(h, payload(h, 'version')).isReleaseOnly, true);
 } finally { h.cleanup(); }
});
test('non-string or malformed repository identities never authorize omission', () => {
 const h = history();
 try {
  for (const name of [1, true, ['a/b'], { full_name: 'x' }, '', 'no-slash']) {
   const p = payload(h, 'version'); p.pull_request.head.repo.full_name = name; p.pull_request.base.repo.full_name = name;
   const decision = classify(h, p);
   assert.equal(decision.macosRequired, true, JSON.stringify(name)); assert.match(decision.reason, /not a same-repository head/);
  }
 } finally { h.cleanup(); }
});
test('changelog-only and valid prerelease/build-metadata release diffs are release-only', () => {
 const h = history();
 try {
  h.git('checkout', '-q', '-B', 'changelog-only', h.base); writeFileSync(join(h.cwd, 'CHANGELOG.md'), '# Changelog\nNotes only\n'); h.heads.version = h.commit();
  assert.equal(classify(h, payload(h, 'version')).isReleaseOnly, true);
  for (const v of ['1.1.0-rc.1', '1.1.0-alpha.0+build.5', '2.0.0+20261013']) {
   h.git('checkout', '-q', '-B', `pre-${v}`, h.base);
   writeFileSync(join(h.cwd, 'Cargo.toml'), `[package]\nname = "gh-secrets"\nversion = "${v}"\nedition = "2021"\n[dependencies]\nserde = "1"\n`);
   writeFileSync(join(h.cwd, '.release-please-manifest.json'), JSON.stringify({ '.': v }));
   h.heads.version = h.commit();
   assert.equal(classify(h, payload(h, 'version')).isReleaseOnly, true, v);
  }
 } finally { h.cleanup(); }
});

test('every budgets file and budget is listed with the command, report and upload that save it, and budget-results collects them all', () => {
 const real = load();
 assert.deepEqual(problems(real), []);
 const ci = 'ci.yml', push = 'budget-results.yml';
 const step = (wf, job, name) => wf.jobs[job].steps.find(s => s.name === name);
 const planted = [
  ['a budgets file missing from the list', r => { r.budgetsFiles['src/budgets.yaml'] = { budgets: [{ id: 'new' }] }; }, /budgets file src\/budgets.yaml is not in/],
  ['a budget missing from the list', r => { r.budgetsFiles['.github/budgets.yaml'].budgets.push({ id: 'github-secrets-new' }); }, /budget github-secrets-new is not in the list/],
  ['a listed file that is gone', r => { delete r.budgetsFiles['pool-maintenance/budgets.yaml']; }, /lists pool-maintenance\/budgets.yaml, which is not a budgets file/],
  ['an unmeasured file with no reason', r => { r.list.budgetsFiles['.github/budgets.yaml'] = { budgets: r.list.budgetsFiles['.github/budgets.yaml'].budgets, notMeasured: '' }; }, /notMeasured must say why/],
  ['a command that no longer saves its report', r => { const t = r.projects['pool-maintenance'].targets['budgets-host'].options; t.command = t.command.replace(/ --save-results \S+/, ''); }, /budgets-host no longer runs .*--save-results/],
  ['a cached target whose outputs miss its report', r => { r.projects['github-workflows'].targets.budgets.cache = true; }, /Nx caches github-workflows:budgets but its outputs do not name/],
  ['a cached target that names its report', r => { r.projects['github-workflows'].targets.budgets.cache = true; r.projects['github-workflows'].targets.budgets.outputs = ['{workspaceRoot}/budget-reports/github-workflows.json']; }, null],
  ['a recipe that no longer runs the target', r => { r.justfile = r.justfile.replace('bash scripts/nx run pool-maintenance:budgets-host', 'true'); }, /`just pool-maintenance-budget` does not run pool-maintenance:budgets-host/],
  ['a job that no longer runs the command', r => { step(r.workflows[ci], 'pool-maintenance-budget', 'Pool maintenance budget').run = 'true'; }, /has no step running `just pool-maintenance-budget`/],
  ['a missing upload', r => { const j = r.workflows[ci].jobs.check; j.steps = j.steps.filter(s => s.name !== 'Upload budget reports'); }, /ci.yml:check does not upload budget-reports\/github-workflows.json as budget-check-results-check/],
  ['an upload skipped after a failure', r => { delete step(r.workflows[ci], 'pool-maintenance-budget', 'Upload budget reports').if; }, /budget-check-results-pool-maintenance-budget upload is skipped after a failure/],
  ['an upload only after a failure', r => { step(r.workflows[ci], 'check', 'Upload budget reports').if = "${{ failure() && matrix.os == 'ubuntu-latest' }}"; }, /budget-check-results-check upload is skipped after a success/],
  ['an upload from every system', r => { step(r.workflows[ci], 'check', 'Upload budget reports').if = '${{ always() }}'; }, /upload also runs on \{"os":"windows-latest"\}/],
  ['an upload condition the model cannot resolve', r => { step(r.workflows[ci], 'check', 'Upload budget reports').if = "${{ always() && steps.tier.outputs.tier == 'all' }}"; }, /if: cannot be resolved/],
  ['a collector that waits only on success', r => { r.workflows[ci].jobs['budget-results'].if = "${{ github.event_name == 'pull_request' }}"; }, /skipped on pull_request when a job it needs fails/],
  ['a collector that does not need a measuring job', r => { r.workflows[ci].jobs['budget-results'].needs = ['check']; }, /does not need pool-maintenance-budget/],
  ['a collector with a wider permission', r => { r.workflows[ci].jobs['budget-results'].permissions.contents = 'write'; }, /must hold exactly the permissions/],
  ['a collector that measures', r => { step(r.workflows[ci], 'budget-results', 'Collect budget results').with['collect-only'] = false; }, /ci.yml:budget-results is not collect-only/],
  ['a collector that runs a budget command', r => { r.workflows[push].jobs['budget-results'].steps.push({ run: 'just pool-maintenance-budget' }); }, /runs a budget command/],
  ['a collector that misses an upload', r => { step(r.workflows[ci], 'budget-results', 'Collect budget results').with['saved-results-artifacts'] = 'budget-check-results-check'; }, /does not read the upload budget-check-results-pool-maintenance-budget/],
  ['collectors naming different refs of the action', r => { step(r.workflows[push], 'budget-results', 'Collect budget results').uses = 'nickderobertis/onebudgetspec-github-action@v0.5.0'; }, /name different refs of nickderobertis\/onebudgetspec-github-action \(.*budget-results\.yml: v0\.5\.0/],
  ['a required check waiting on the collector', r => { r.workflows[ci].jobs.build.needs.push('budget-results'); }, /ci.yml:build needs budget-results/],
  ['pushes sharing a workflow concurrency group', r => { r.workflows[push].concurrency.group = 'budget-results-${{ github.ref }}'; }, /two pushes share the workflow concurrency group/],
  ['pushes sharing a job concurrency group', r => { r.workflows[push].jobs['budget-results'].concurrency = 'budget-report'; }, /two pushes share the job concurrency group/],
  ['a push group that cancels', r => { r.workflows[push].concurrency['cancel-in-progress'] = true; }, /workflow concurrency group cancels in progress/],
  ['a push collector that needs another job', r => { r.workflows[push].jobs.other = { 'runs-on': 'ubuntu-latest', steps: [] }; r.workflows[push].jobs['budget-results'].needs = ['other']; }, /needs other on push/],
  ['no push collector at all', r => { delete r.workflows[push]; }, /no workflow runs budget-results on every push to master/],
  ['a push collector inside the cancelling ci.yml', r => { delete r.workflows[push]; r.workflows[ci].jobs['budget-results'].if = '${{ always() }}'; }, /ci.yml: two pushes share the workflow concurrency group/],
 ];
 for (const [name, plant, expected] of planted) {
  const repo = structuredClone(real); plant(repo);
  const found = problems(repo);
  if (expected === null) assert.deepEqual(found, [], name);
  else assert.ok(found.some(p => expected.test(p)), `${name}: ${JSON.stringify(found)}`);
 }
});
