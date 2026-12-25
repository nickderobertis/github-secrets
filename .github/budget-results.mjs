// The committed list of where CI saves each budget's result (budget-results.json),
// held against the repository itself: its budgets files, workflows, Nx targets and
// justfile. problems() returns one sentence per mismatch; an empty list is a pass.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { truthy } from '@actions/expressions/result';
import { root as repoRoot, workflows as loadWorkflows, evaluate, interpolate, matrixRows } from './workflow-graph.mjs';

// Directories whose budgets files are never production budgets (the action's own rule).
const NOT_PRODUCTION = new Set(['fixture', 'fixtures', '__fixtures__', 'testdata', 'conformance']);
export const COLLECTOR = 'budget-results';
const ACTION = 'nickderobertis/onebudgetspec-github-action@';
const UPLOAD = 'actions/upload-artifact@';
const PERMISSIONS = { contents: 'read', actions: 'read', 'pull-requests': 'write' };
const RESULTS = ['success', 'failure', 'cancelled', 'skipped'];
const BASE = 'master';
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (text, phrase) => new RegExp(`(^|\\s)${escape(phrase)}(\\s|$)`, 'm').test(String(text ?? ''));
const object = v => v && typeof v === 'object' && !Array.isArray(v);

export function load(root = repoRoot) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
    .split('\0').filter(f => f && existsSync(join(root, f)));
  const read = f => readFileSync(join(root, f), 'utf8');
  // Every file is proven to have the shape read below before it is used; anything else is refused by name.
  const shaped = (f, value, ok, expected) => { if (!ok(value)) throw new Error(`${f}: expected ${expected}`); return value; };
  const budgetsFiles = Object.fromEntries(files.filter(f => basename(f) === 'budgets.yaml' && !f.split('/').some(s => NOT_PRODUCTION.has(s))).sort()
    .map(f => [f, shaped(f, parse(read(f)), v => object(v) && Array.isArray(v.budgets) && v.budgets.every(b => object(b) && typeof b.id === 'string' && b.id), 'a budgets mapping whose every budget has a string id')]));
  const projects = Object.fromEntries(files.filter(f => basename(f) === 'project.json')
    .map(f => shaped(f, JSON.parse(read(f)), v => object(v) && typeof v.name === 'string' && v.name && (v.targets === undefined || object(v.targets)), 'a project with a string name and a targets mapping'))
    .map(p => [p.name, p]));
  const list = shaped('.github/budget-results.json', JSON.parse(read('.github/budget-results.json')), v => object(v) && object(v.budgetsFiles) && Object.values(v.budgetsFiles).every(object), 'a budgetsFiles mapping of entries');
  const nx = shaped('nx.json', JSON.parse(read('nx.json')), v => object(v) && (v.targetDefaults === undefined || object(v.targetDefaults)), 'an Nx configuration whose targetDefaults is a mapping');
  return { list, budgetsFiles, projects, nx, justfile: read('justfile'), workflows: loadWorkflows(join(root, '.github/workflows')) };
}

function recipe(justfile, name) {
  const lines = justfile.split('\n');
  const start = lines.findIndex(l => new RegExp(`^@?${escape(name)}(\\s[^:]*)?:(?!=)`).test(l));
  if (start < 0) return undefined;
  const body = [];
  for (const line of lines.slice(start + 1)) { if (/^\s+\S/.test(line)) body.push(line); else break; }
  return body.join('\n');
}

function commands(target) {
  const o = target?.options ?? {};
  return [o.command, ...(o.commands ?? []).map(c => (typeof c === 'string' ? c : c?.command))].filter(c => typeof c === 'string');
}

// Evaluate an `if:` as Actions would; an expression this model cannot resolve is a problem, never true.
function condition(expression, context) {
  // As Actions does, an `if:` naming no status function implies success() too.
  const text = String(expression ?? 'success()').replace(/^\s*\$\{\{\s*|\s*\}\}\s*$/g, '');
  const status = /\b(always|success|failure|cancelled)\(/.test(text) ? text : `success() && (${text})`;
  try { return truthy(evaluate(status, context)); } catch (err) { return err; }
}

function context(event, extra = {}) {
  return { github: { event_name: event, event: {}, workflow: 'workflow', ref: `refs/heads/${BASE}`, sha: 'a'.repeat(40), repository: 'nickderobertis/github-secrets' }, matrix: {}, needs: {}, ...extra };
}

function measured(path, entry, repo, out) {
  for (const key of ['target', 'report', 'workflow', 'job', 'run']) if (typeof entry[key] !== 'string' || !entry[key]) { out.push(`${path}: the list names no ${key}; give the command that measures it, its report and its job, or notMeasured with the reason`); return; }
  const [project, name] = entry.target.split(':');
  const target = repo.projects[project]?.targets?.[name];
  if (!target) { out.push(`${path}: Nx target ${entry.target} does not exist`); return; }
  const saves = commands(target).some(c => /\bonebudgetspec\b/.test(c) && word(c, 'check') && word(c, path) && word(c, `--save-results ${entry.report}`));
  if (!saves) out.push(`${path}: ${entry.target} no longer runs \`onebudgetspec check ${path} --save-results ${entry.report}\`, so its report is not saved`);
  const cached = target.cache ?? repo.nx.targetDefaults?.[name]?.cache ?? false;
  const outputs = (target.outputs ?? []).map(o => String(o).replace(/^\{workspaceRoot\}\//, '').replace(/\/$/, ''));
  if (cached && !outputs.some(o => o === entry.report || entry.report.startsWith(`${o}/`))) out.push(`${path}: Nx caches ${entry.target} but its outputs do not name ${entry.report}, so a cached run would not restore the report`);

  const job = repo.workflows[entry.workflow]?.jobs?.[entry.job];
  if (!job) { out.push(`${path}: job ${entry.workflow}:${entry.job} does not exist`); return; }
  const steps = job.steps ?? [];
  const runs = steps.findIndex(s => word(s.run, entry.run));
  if (runs < 0) out.push(`${path}: ${entry.workflow}:${entry.job} has no step running \`${entry.run}\``);
  const [tool, recipeName] = entry.run.split(/\s+/);
  const body = tool === 'just' ? recipe(repo.justfile, recipeName) : undefined;
  const targets = [...(body ?? '').matchAll(/-t((?:\s+[\w-]+)+)/g)].flatMap(m => m[1].trim().split(/\s+/));
  if (body === undefined || !(body.includes(entry.target) || targets.includes(name))) out.push(`${path}: \`${entry.run}\` does not run ${entry.target}`);

  const artifact = `budget-check-results-${entry.job}`;
  const uploads = steps.map((s, i) => [s, i]).filter(([s]) => String(s.uses ?? '').startsWith(UPLOAD) && s.with?.name === artifact);
  const covers = s => String(s.with?.path ?? '').split('\n').map(p => p.trim().replace(/\/$/, '')).some(p => p && (p === entry.report || entry.report.startsWith(`${p}/`)));
  const [upload, at] = uploads.find(([s]) => covers(s)) ?? [];
  if (!upload) { out.push(`${path}: ${entry.workflow}:${entry.job} does not upload ${entry.report} as ${artifact}`); return; }
  if (at < runs) out.push(`${path}: ${entry.workflow}:${entry.job} uploads ${artifact} before \`${entry.run}\` saves it`);
  const rows = matrixRows(job.strategy?.matrix);
  const chosen = row => Object.entries(entry.matrix ?? {}).every(([k, v]) => row[k] === v);
  if (rows.filter(chosen).length !== 1) out.push(`${path}: exactly one leg of ${entry.workflow}:${entry.job} must match ${JSON.stringify(entry.matrix ?? {})}, the one system whose report is uploaded`);
  for (const row of rows) for (const status of ['success', 'failure']) {
    const runsHere = condition(upload.if, context('pull_request', { matrix: row, needs: { previous: { result: status } }, steps: Object.fromEntries(Object.entries(entry.stepOutputs ?? {}).map(([id, outputs]) => [id, { outputs }])) }));
    if (runsHere instanceof Error) { out.push(`${path}: the ${artifact} upload's if: cannot be resolved (${runsHere.message})`); return; }
    if (chosen(row) && !runsHere) out.push(`${path}: the ${artifact} upload is skipped after ${status === 'failure' ? 'a failure' : 'a success'}${Object.keys(row).length ? ` on ${JSON.stringify(row)}` : ''}; give it if: always()`);
    if (!chosen(row) && runsHere) out.push(`${path}: the ${artifact} upload also runs on ${JSON.stringify(row)}; only one system's report is uploaded`);
  }
}

function groups(concurrency, ctx) {
  if (concurrency === undefined) return undefined;
  const c = typeof concurrency === 'string' ? { group: concurrency } : concurrency;
  return { group: interpolate(c.group, ctx, true), cancels: c['cancel-in-progress'] === true || c['cancel-in-progress'] === 'true' };
}

function collector(repo, entries, out) {
  const all = Object.values(entries).filter(e => object(e) && e.notMeasured === undefined && typeof e.job === 'string' && typeof e.run === 'string');
  const seen = { pull_request: false, push: false };
  const refs = new Map();
  for (const [file, wf] of Object.entries(repo.workflows)) {
    for (const [id, job] of Object.entries(wf.jobs)) if ([job.needs ?? []].flat().includes(COLLECTOR)) out.push(`${file}:${id} needs ${COLLECTOR}; nothing may wait for the collect-only job`);
    const job = wf.jobs[COLLECTOR];
    const on = typeof wf.on === 'string' || Array.isArray(wf.on) ? Object.fromEntries([wf.on].flat().map(e => [e, null])) : wf.on;
    const local = all.filter(e => e.workflow === file);
    if (!job) { if (local.length) out.push(`${file} measures budgets but has no ${COLLECTOR} job collecting them`); continue; }
    if (!object(job.permissions) || JSON.stringify(Object.entries(job.permissions).sort()) !== JSON.stringify(Object.entries(PERMISSIONS).sort())) out.push(`${file}:${COLLECTOR} must hold exactly the permissions ${JSON.stringify(PERMISSIONS)}`);
    const steps = job.steps ?? [];
    const action = steps.find(s => String(s.uses ?? '').startsWith(ACTION));
    if (!action) out.push(`${file}:${COLLECTOR} does not run ${ACTION}`);
    else {
      refs.set(file, action.uses.slice(ACTION.length));
      if (![true, 'true'].includes(action.with?.['collect-only'])) out.push(`${file}:${COLLECTOR} is not collect-only`);
      const pattern = String(action.with?.['saved-results-artifacts'] ?? '');
      const reads = new RegExp(`^(${pattern.split(/[\n,]/).map(p => p.trim()).filter(Boolean).map(p => escape(p).replaceAll('\\*', '.*')).join('|') || '(?!)'})$`);
      for (const e of all) if (!reads.test(`budget-check-results-${e.job}`)) out.push(`${file}:${COLLECTOR} does not read the upload budget-check-results-${e.job}`);
    }
    for (const s of steps) if (/\bonebudgetspec\b/.test(String(s.run ?? '')) || all.some(e => word(s.run, e.run))) out.push(`${file}:${COLLECTOR} runs a budget command (${String(s.run).trim()}); it only collects`);
    for (const event of ['pull_request', 'push']) {
      if (!object(on) || !(event in on)) continue;
      const filters = on[event] ?? {};
      if (event === 'push' && !(filters.branches ?? []).includes(BASE)) continue;
      const needs = [job.needs ?? []].flat();
      const combos = needs.reduce((acc, n) => acc.flatMap(c => RESULTS.map(r => ({ ...c, [n]: { result: r } }))), [{}]);
      const verdicts = combos.map(n => condition(job.if, context(event, { needs: n })));
      if (verdicts.some(v => v instanceof Error)) { out.push(`${file}:${COLLECTOR}'s if: cannot be resolved (${verdicts.find(v => v instanceof Error).message})`); continue; }
      if (!verdicts.some(Boolean)) continue;
      if (!verdicts.every(Boolean)) out.push(`${file}:${COLLECTOR} is skipped on ${event} when a job it needs fails, is cancelled or is skipped; give it if: always()`);
      if (event === 'pull_request') {
        seen.pull_request = true;
        if (filters.branches || filters['branches-ignore'] || filters.paths || filters['paths-ignore']) out.push(`${file} filters pull requests, so ${COLLECTOR} does not run on every one`);
        for (const e of local) if (!needs.includes(e.job)) out.push(`${file}:${COLLECTOR} does not need ${e.job}, so it can collect before that job uploads`);
        continue;
      }
      seen.push = true;
      if (needs.length) out.push(`${file}:${COLLECTOR} needs ${needs.join(', ')} on push; a push takes the merged pull request's figures and needs no other job`);
      for (const [where, c] of [['workflow', wf.concurrency], ['job', job.concurrency]]) {
        const sha = s => context('push', { github: { ...context('push').github, sha: s.repeat(40) } });
        const [a, b] = [groups(c, sha('a')), groups(c, sha('b'))];
        if (!a) out.push(`${file}: a push's ${COLLECTOR} has no ${where} concurrency group of its own commit`);
        else if (a.group === b.group) out.push(`${file}: two pushes share the ${where} concurrency group "${a.group}", so a later push can cancel or replace ${COLLECTOR}`);
        else if (a.cancels) out.push(`${file}: the ${where} concurrency group cancels in progress`);
      }
    }
  }
  if (new Set(refs.values()).size > 1) out.push(`the ${COLLECTOR} jobs name different refs of ${ACTION.slice(0, -1)} (${[...refs].map(([f, ref]) => `${f}: ${ref}`).join(', ')}); name the same one in each`);
  if (!seen.pull_request) out.push(`no workflow runs ${COLLECTOR} on every pull request`);
  if (!seen.push) out.push(`no workflow runs ${COLLECTOR} on every push to ${BASE}`);
}

export function problems(repo = load()) {
  const out = [];
  const entries = object(repo.list?.budgetsFiles) ? repo.list.budgetsFiles : {};
  for (const path of Object.keys(repo.budgetsFiles)) if (!(path in entries)) out.push(`budgets file ${path} is not in .github/budget-results.json`);
  const reports = new Map();
  for (const [path, entry] of Object.entries(entries)) {
    if (!(path in repo.budgetsFiles)) { out.push(`.github/budget-results.json lists ${path}, which is not a budgets file here`); continue; }
    const ids = (repo.budgetsFiles[path]?.budgets ?? []).map(b => b.id);
    const listed = Array.isArray(entry.budgets) ? entry.budgets : [];
    for (const id of ids) if (!listed.includes(id)) out.push(`${path}: budget ${id} is not in the list`);
    for (const id of listed) if (!ids.includes(id)) out.push(`${path}: the list names budget ${id}, which the file does not hold`);
    if (entry.notMeasured !== undefined) {
      if (typeof entry.notMeasured !== 'string' || !entry.notMeasured.trim()) out.push(`${path}: notMeasured must say why this CI does not measure it`);
      continue;
    }
    if (reports.has(entry.report)) out.push(`${path}: saves ${entry.report}, as ${reports.get(entry.report)} does`);
    reports.set(entry.report, path);
    measured(path, entry, repo, out);
  }
  collector(repo, entries, out);
  return out;
}
