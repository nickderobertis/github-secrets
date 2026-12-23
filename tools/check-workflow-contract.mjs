// The CI contract the rest of the repo (and branch protection) relies on, read
// from the committed workflow files:
//
//   1. Fixed status-check contexts. Each name below is reported by exactly one
//      job of a workflow that runs on every pull request (no branch or path
//      filter on its `pull_request` trigger); that job's `if:` is one of the
//      conditions known to keep it reporting on a pull request, and it `needs`
//      only other fixed-context jobs — so nothing can silently leave a context
//      unreported. A job whose transitive needs include one an `if:` can skip
//      (other than `always()`) tests each direct need's result itself: GitHub's
//      implicit success() also fails on a skipped ancestor, which skips the job
//      (a matrix unexpanded, so its contexts never report). notignored, by contrast, must stay out of that set: its own
//      workflow, needed by no fixed-context job.
//   2. ci.yml defaults the token to `contents: read`, and every ci.yml job
//      installs `just` at the version .tool-versions pins.
//   3. CI's install-path job packages the release archive with the SAME steps
//      release.yml uses, so the archive install.sh is proven against is the one
//      a release ships.
//   4. rust-toolchain.toml's `targets` are exactly release.yml's build matrix
//      targets, so the pinned toolchain always carries what a release builds.
//   5. The llmlint job installs the harness oneharness.toml lists first (its
//      primary), so CI authenticates the harness llmlint will actually try.
//   6. The live GitHub suite's sandbox repo is configuration: the ci.yml step
//      that runs `just test-live` maps the Actions secret
//      GH_SECRETS_E2E_SANDBOX_REPO into its env under the same name, takes every
//      env value from a secret, and no workflow anywhere sets that key to a
//      literal (env or a `KEY=` assignment in a script). That key name equals
//      the live suite's own SANDBOX_REPO_ENV, so the two cannot drift apart.
//   7. The pool-maintenance budget (it builds the workspace twice) runs only on
//      the release PR, after the gate: ci.yml:pool-maintenance-budget needs
//      `check`, chooses the tier with scripts/ci-gate-tier.mjs (which picks `all`
//      for the release PR alone, pinned by its own test), guards every later step
//      on that tier being `all`, and runs `just pool-maintenance-budget`; no other
//      step in any workflow runs that recipe or the `budgets-host` target.
//
// Usage: bun tools/check-workflow-contract.mjs [--root <dir>]
// Exit status: 0 (quiet) when the contract holds; 1 with each breach printed; 2
// on a usage error.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const FIXED_CONTEXTS = [
  "check (ubuntu-latest)",
  "check (macos-latest)",
  "check (windows-latest)",
  "build (ubuntu-latest)",
  "build (macos-latest)",
  "build (windows-latest)",
  "live-e2e",
  "live-e2e-bitwarden",
  "llmlint",
  "lint PR title",
];

// ci.yml's gate needs, passed: the explicit form of success() that ignores a
// skipped ancestor (see 1. above).
const CI_NEEDS_PASSED = "!cancelled() && needs.check.result == 'success' && needs.check-macos.result == 'success'";

// `if:` conditions under which a job still reports on a same-repo pull request.
// (The live jobs' condition predates this contract: a skipped job still reports.)
const PR_SAFE_CONDITIONS = new Set([
  undefined,
  "${{ always() }}",
  "github.event_name == 'pull_request'",
  "${{ github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository }}",
  `\${{ ${CI_NEEDS_PASSED} }}`,
  `\${{ ${CI_NEEDS_PASSED} && (github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository) }}`,
]);

const PIN_STEP = "just@${{ steps.pins.outputs.just }}";

const SANDBOX_REPO_KEY = "GH_SECRETS_E2E_SANDBOX_REPO";
// The live suite's consumer of that key, reconciled below.
const SANDBOX_REPO_RUST = "tests/live-github/tests/live_common/mod.rs";
const SANDBOX_REPO_RUST_CONST = /^pub const SANDBOX_REPO_ENV: &str = "([^"]*)";$/m;
const SANDBOX_REPO_SECRET = `\${{ secrets.${SANDBOX_REPO_KEY} }}`;
const SECRET_EXPR = /^\$\{\{\s*secrets\.[A-Za-z_][A-Za-z0-9_]*\s*\}\}$/;
// `just test-live` itself, not `just test-live-bitwarden`.
const RUNS_LIVE_GITHUB = /\bjust\s+test-live(?![\w-])/;
// The release-PR-only pool-maintenance budget, by recipe or by Nx target.
const RUNS_POOL_BUDGET = /\bjust\s+pool-maintenance-budget\b|\bbudgets-host\b/;
const TIER_RUN = "bun scripts/ci-gate-tier.mjs";
const RELEASE_TIER = "steps.tier.outputs.tier == 'all'";

/** The contexts a job reports: `name` or job id, expanded over an `os` matrix. */
function contextsOf(id, job) {
  const base = job.name ?? id;
  const include = job.strategy?.matrix?.include;
  const oses = job.strategy?.matrix?.os ?? (include?.some((i) => i.os !== undefined) ? include.map((i) => i.os) : undefined);
  if (!oses) return [base];
  if (job.name) return oses.map((os) => base.replace("${{ matrix.os }}", os));
  return oses.map((os) => `${id} (${os})`);
}

function triggersOnEveryPr(on) {
  if (on === "pull_request") return true;
  if (Array.isArray(on)) return on.includes("pull_request");
  if (!isObject(on) || !("pull_request" in on)) return false;
  if (on.pull_request !== null && !isObject(on.pull_request)) return false;
  const pr = on.pull_request ?? {};
  // A `types` list must still include the default activity types, or ordinary
  // pushes to a pull request would not run the workflow.
  const types = pr.types ?? ["opened", "synchronize", "reopened"];
  const defaultsKept = Array.isArray(types) && ["opened", "synchronize", "reopened"].every((t) => types.includes(t));
  return defaultsKept && !pr.branches && !pr["branches-ignore"] && !pr.paths && !pr["paths-ignore"];
}

/** The first transitive need of `id` an `if:` other than always() can skip, if any. */
function skippableAncestor(jobs, id) {
  const seen = new Set();
  const queue = [[jobs[id]?.needs ?? []].flat()].flat();
  while (queue.length) {
    const need = queue.shift();
    if (seen.has(need)) continue;
    seen.add(need);
    const job = jobs[need];
    if (!isObject(job)) continue;
    if (job.if !== undefined && job.if !== "${{ always() }}") return need;
    queue.push(...[job.needs ?? []].flat());
  }
  return undefined;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Parse every workflow, refusing shapes the checks below cannot reason about. */
function loadWorkflows(dir, errors) {
  const workflows = {};
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))) {
    let wf;
    try {
      wf = Bun.YAML.parse(readFileSync(join(dir, f), "utf8"));
    } catch (err) {
      errors.push(`${f} is not valid YAML: ${err.message}`);
      continue;
    }
    if (!isObject(wf) || !isObject(wf.jobs)) {
      errors.push(`${f} has no jobs mapping.`);
      continue;
    }
    for (const [id, job] of Object.entries(wf.jobs)) {
      const strategyOk = !isObject(job) || job.strategy === undefined || isObject(job.strategy);
      const matrix = isObject(job) && isObject(job.strategy) ? job.strategy.matrix : undefined;
      const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
      if (
        isObject(job) &&
        (!strategyOk ||
          (job.name !== undefined && typeof job.name !== "string") ||
          (matrix !== undefined && !isObject(matrix)) ||
          (matrix?.os !== undefined && !strings(matrix.os)) ||
          (matrix?.include !== undefined &&
            !(Array.isArray(matrix.include) && matrix.include.every((i) => isObject(i) && (i.os === undefined || typeof i.os === "string")))) ||
          (matrix?.os === undefined && Array.isArray(matrix?.include) && matrix.include.some((i) => typeof i.os !== "string") && matrix.include.some((i) => typeof i.os === "string")) ||
          (job.needs !== undefined && typeof job.needs !== "string" && !strings(job.needs)))
      ) {
        errors.push(`${f}:${id} has a name, needs, strategy or strategy.matrix (os / include) of an unexpected shape.`);
        wf.jobs[id] = {};
        continue;
      }
      if (!isObject(job) || (job.steps !== undefined && !Array.isArray(job.steps))) {
        errors.push(`${f}:${id} must be a mapping whose steps (if any) are a list.`);
        wf.jobs[id] = {};
      } else if ((job.steps ?? []).some((step) => !isObject(step))) {
        errors.push(`${f}:${id} has a step that is not a mapping.`);
        job.steps = job.steps.filter(isObject);
      }
    }
    workflows[f] = wf;
  }
  return workflows;
}

export function checkContract(root) {
  const errors = [];
  const workflows = loadWorkflows(join(root, ".github/workflows"), errors);
  const reporters = new Map(); // context -> [file, jobId]

  for (const [file, wf] of Object.entries(workflows)) {
    const onPr = triggersOnEveryPr(wf.on);
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      for (const ctx of contextsOf(id, job)) {
        if (!FIXED_CONTEXTS.includes(ctx)) continue;
        if (reporters.has(ctx)) errors.push(`context '${ctx}' is reported by two jobs (${reporters.get(ctx).join(":")} and ${file}:${id}).`);
        reporters.set(ctx, [file, id]);
        if (!onPr) errors.push(`${file}:${id} reports '${ctx}' but ${file} does not run on every pull request.`);
        if (!PR_SAFE_CONDITIONS.has(job.if)) errors.push(`${file}:${id} reports '${ctx}' under an unrecognised condition: if: ${job.if}`);
      }
    }
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      const reportsFixed = contextsOf(id, job).some((c) => FIXED_CONTEXTS.includes(c));
      if (!reportsFixed) continue;
      for (const need of [job.needs ?? []].flat()) {
        const needed = wf.jobs[need];
        const neededFixed = needed && contextsOf(need, needed).some((c) => FIXED_CONTEXTS.includes(c));
        // Mac carriers: Linux jobs whose real outcome command fails on any failed,
        // cancelled or missing prerequisite. build also waits on check.
        const usesCheck = id === "build-macos";
        const last = Array.isArray(job.steps) ? job.steps.at(-1) : undefined;
        const env = last && typeof last.env === "object" && last.env !== null ? last.env : undefined;
        const carrier = ["check-macos", "build-macos"].includes(id) &&
          job.if === "${{ always() }}" &&
          JSON.stringify(job.needs) === JSON.stringify(usesCheck ? ["policy", "macos", "check"] : ["policy", "macos"]) &&
          env !== undefined && last.run === "node .github/macos-result.mjs" &&
          env?.POLICY_RESULT === "${{ needs.policy.result }}" &&
          env?.MACOS_RESULT === "${{ needs.macos.result }}" &&
          (usesCheck ? env?.CHECK_RESULT === "${{ needs.check.result }}" : !("CHECK_RESULT" in env)) &&
          env?.MACOS_REQUIRED === "${{ needs.policy.outputs.macosRequired }}";
        if (!neededFixed && !carrier) errors.push(`${file}:${id} reports a fixed context but needs '${need}', which reports none.`);
      }
      const skippable = skippableAncestor(wf.jobs, id);
      const direct = [job.needs ?? []].flat();
      const testsNeeds = typeof job.if === "string" && job.if.includes("!cancelled()") &&
        direct.every((n) => job.if.includes(`needs.${n}.result == 'success'`));
      if (skippable && !testsNeeds && job.if !== "${{ always() }}") {
        errors.push(`${file}:${id} reports a fixed context but relies on the implicit success() while '${skippable}', among its transitive needs, can be skipped, which skips it too; add \`!cancelled() && needs.<need>.result == 'success'\` for each direct need to its if:.`);
      }
    }
  }
  for (const ctx of FIXED_CONTEXTS) {
    if (!reporters.has(ctx)) errors.push(`no job reports the fixed context '${ctx}'.`);
  }

  // notignored: present, on pull_request, its own workflow, needed by nobody fixed.
  const notignored = workflows["notignored.yml"];
  if (!notignored) errors.push("notignored.yml is missing.");
  else {
    const usesAction = Object.values(notignored.jobs ?? {}).some((j) =>
      (j.steps ?? []).some((s) => String(s.uses ?? "").startsWith("nickderobertis/notignored@")),
    );
    if (!usesAction || !triggersOnEveryPr(notignored.on)) errors.push("notignored.yml must run nickderobertis/notignored on pull_request.");
    for (const [id, job] of Object.entries(notignored.jobs ?? {})) {
      for (const ctx of contextsOf(id, job)) {
        if (FIXED_CONTEXTS.includes(ctx)) errors.push(`notignored.yml:${id} reports the fixed context '${ctx}'.`);
      }
    }
  }

  // ci.yml: least privilege, and `just` at the pinned version in every job.
  const ci = workflows["ci.yml"];
  if (ci?.permissions?.contents !== "read" || Object.keys(ci.permissions).length !== 1) {
    errors.push("ci.yml must set top-level `permissions: contents: read` (and nothing wider).");
  }
  const pinsJust = (where, job) => {
    const steps = job.steps ?? [];
    const pins = steps.find((s) => s.id === "pins");
    const reads = pins && String(pins.run).includes(".tool-versions") && String(pins.run).includes('"just"');
    const installs = steps.some((s) => s.with?.tool === PIN_STEP);
    if (!reads || !installs) errors.push(`${where} must install just at the .tool-versions pin (a 'pins' step + tool: ${PIN_STEP}).`);
  };
  for (const [id, job] of Object.entries(ci?.jobs ?? {})) {
    // The Mac carriers run only the repository's Node result command; no just.
    if (["check-macos", "build-macos"].includes(id)) {
      if (!(job.steps ?? []).some((s) => s.run === "node .github/macos-result.mjs")) errors.push(`ci.yml:${id} must invoke the production Mac result command.`);
      continue;
    }
    // A called workflow's jobs carry the pin themselves.
    if (job.uses) {
      const callee = workflows[String(job.uses).replace(/^\.\/\.github\/workflows\//, "")];
      if (!callee) errors.push(`ci.yml:${id} calls ${job.uses}, which is not a workflow in this repository.`);
      for (const [calleeId, calleeJob] of Object.entries(callee?.jobs ?? {})) pinsJust(`${job.uses}:${calleeId}`, calleeJob);
      continue;
    }
    pinsJust(`ci.yml:${id}`, job);
  }

  // The Mac lane's install path is ci.yml:install's, step for step: the install
  // job executes these commands on Linux and Windows every PR, and Linux cannot
  // run the Darwin binary, so identity is what proves the Mac copy.
  for (const name of ["Version this commit would ship as", "Build", "Install through scripts/install.sh", "Run the installed binary"]) {
    const a = (ci?.jobs?.install?.steps ?? []).find((s) => s.name === name);
    const b = (workflows["macos.yml"]?.jobs?.macos?.steps ?? []).find((s) => s.name === name);
    if (!a || !b || JSON.stringify(a) !== JSON.stringify(b)) errors.push(`'${name}' differs between ci.yml:install and macos.yml:macos; keep them identical.`);
  }

  // Packaging lockstep between the install-path job and the release build.
  const releaseBuild = workflows["release.yml"]?.jobs?.build?.steps ?? [];
  const installJob = ci?.jobs?.install?.steps ?? [];
  const macInstall = workflows["macos.yml"]?.jobs?.macos?.steps ?? [];
  for (const name of ["Package (unix)", "Package (windows)"]) {
    const a = releaseBuild.find((s) => s.name === name);
    const b = installJob.find((s) => s.name === name);
    const mac = macInstall.find(s => s.name === name);
    if (!mac || (a && (a.run !== mac.run || a.shell !== mac.shell || a.if !== mac.if))) errors.push(`'${name}' differs between release.yml:build and macos.yml:macos; keep them identical.`);
    if (!a || !b) errors.push(`'${name}' must exist in both release.yml:build and ci.yml:install.`);
    else if (a.run !== b.run || a.shell !== b.shell || a.if !== b.if) {
      errors.push(`'${name}' differs between release.yml:build and ci.yml:install; keep them identical.`);
    }
  }
  // The pinned toolchain carries exactly the targets a release builds.
  let toolchainTargets = [];
  try {
    toolchainTargets = Bun.TOML.parse(readFileSync(join(root, "rust-toolchain.toml"), "utf8")).toolchain?.targets ?? [];
  } catch (err) {
    errors.push(`rust-toolchain.toml is not readable TOML: ${err.message}`);
  }
  const releaseTargets = (workflows["release.yml"]?.jobs?.build?.strategy?.matrix?.include ?? []).map((i) => i.target);
  if (!releaseTargets.length || !releaseTargets.every((t) => typeof t === "string")) {
    errors.push("release.yml's build job must list a string `target` in every matrix include entry.");
  }
  if (!Array.isArray(toolchainTargets) || !toolchainTargets.every((t) => typeof t === "string")) {
    errors.push("rust-toolchain.toml's [toolchain] targets must be a list of strings.");
    toolchainTargets = [];
  }
  const sorted = (xs) => [...xs].sort().join(", ");
  if (sorted(toolchainTargets) !== sorted(releaseTargets)) {
    errors.push(
      `rust-toolchain.toml targets [${sorted(toolchainTargets)}] differ from release.yml's build matrix [${sorted(releaseTargets)}]; keep them equal.`,
    );
  }
  // The live GitHub suite reads its sandbox repo from the Actions secret.
  let rustKey;
  try {
    rustKey = readFileSync(join(root, SANDBOX_REPO_RUST), "utf8").match(SANDBOX_REPO_RUST_CONST)?.[1];
  } catch (err) {
    errors.push(`${SANDBOX_REPO_RUST} is not readable: ${err.message}`);
  }
  if (rustKey !== undefined && rustKey !== SANDBOX_REPO_KEY) {
    errors.push(`${SANDBOX_REPO_RUST} reads SANDBOX_REPO_ENV ${JSON.stringify(rustKey)}, but the workflows map ${SANDBOX_REPO_KEY}; keep them equal.`);
  } else if (rustKey === undefined && existsSync(join(root, SANDBOX_REPO_RUST))) {
    errors.push(`${SANDBOX_REPO_RUST} no longer declares \`pub const SANDBOX_REPO_ENV: &str = "...";\`; update this check with it.`);
  }
  const liveSteps = Object.entries(ci?.jobs ?? {}).flatMap(([id, job]) =>
    (job.steps ?? []).filter((st) => RUNS_LIVE_GITHUB.test(String(st.run ?? ""))).map((st) => [id, st]),
  );
  if (!liveSteps.length) errors.push("ci.yml has no step running `just test-live`.");
  for (const [id, st] of liveSteps) {
    const env = st.env && typeof st.env === "object" && !Array.isArray(st.env) ? st.env : {};
    if (env[SANDBOX_REPO_KEY] !== SANDBOX_REPO_SECRET) {
      errors.push(`ci.yml:${id} step running \`just test-live\` must set env ${SANDBOX_REPO_KEY}: ${SANDBOX_REPO_SECRET}.`);
    }
    for (const [k, v] of Object.entries(env)) {
      if (!SECRET_EXPR.test(String(v))) errors.push(`ci.yml:${id} step running \`just test-live\` hard-codes env ${k}; map it from a secret.`);
    }
  }
  for (const [file, wf] of Object.entries(workflows)) {
    const envs = [["(workflow)", wf.env]];
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      envs.push([id, job.env]);
      for (const st of job.steps ?? []) {
        envs.push([id, st.env]);
        if (new RegExp(`\\b${SANDBOX_REPO_KEY}=`).test(String(st.run ?? ""))) {
          errors.push(`${file}:${id} assigns ${SANDBOX_REPO_KEY} in a script; it may only come from the secret.`);
        }
      }
    }
    for (const [id, env] of envs) {
      if (env === undefined) continue;
      if (env === null || typeof env !== "object" || Array.isArray(env)) {
        errors.push(`${file}:${id} has an \`env\` that is not a mapping.`);
        continue;
      }
      if (SANDBOX_REPO_KEY in env && env[SANDBOX_REPO_KEY] !== SANDBOX_REPO_SECRET) {
        errors.push(`${file}:${id} sets ${SANDBOX_REPO_KEY} to something other than ${SANDBOX_REPO_SECRET}.`);
      }
    }
  }
  // The pool-maintenance budget: release PR only, after the gate.
  const budgetJob = ci?.jobs?.["pool-maintenance-budget"];
  if (!budgetJob) errors.push("ci.yml has no pool-maintenance-budget job.");
  else {
    const steps = budgetJob.steps ?? [];
    const tierAt = steps.findIndex((st) => st.id === "tier" && st.run === TIER_RUN);
    if (![budgetJob.needs ?? []].flat().includes("check")) errors.push("ci.yml:pool-maintenance-budget must need `check`, so the budget runs after the gate.");
    if (tierAt < 0) errors.push(`ci.yml:pool-maintenance-budget must choose the tier with a step \`id: tier\`, \`run: ${TIER_RUN}\`.`);
    else {
      for (const st of steps.slice(tierAt + 1)) {
        // Its report upload also runs after a failed budget, still on the release tier alone.
        const upload = String(st.uses ?? "").startsWith("actions/upload-artifact@") && st.if === `\${{ always() && ${RELEASE_TIER} }}`;
        if (st.if !== RELEASE_TIER && !upload) errors.push(`ci.yml:pool-maintenance-budget step '${st.name ?? st.uses ?? st.run}' must be guarded by \`if: ${RELEASE_TIER}\`.`);
      }
      if (!steps.slice(tierAt + 1).some((st) => RUNS_POOL_BUDGET.test(String(st.run ?? "")))) {
        errors.push("ci.yml:pool-maintenance-budget must run `just pool-maintenance-budget` after choosing the tier.");
      }
    }
  }
  for (const [file, wf] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(wf.jobs ?? {})) {
      if (file === "ci.yml" && id === "pool-maintenance-budget") continue;
      if ((job.steps ?? []).some((st) => RUNS_POOL_BUDGET.test(String(st.run ?? "")))) {
        errors.push(`${file}:${id} runs the pool-maintenance budget; only ci.yml:pool-maintenance-budget may, on the release PR.`);
      }
    }
  }

  // The llmlint job installs oneharness.toml's primary harness.
  const HARNESS_PACKAGES = { codex: "@openai/codex", "claude-code": "@anthropic-ai/claude-code" };
  let primary;
  try {
    primary = Bun.TOML.parse(readFileSync(join(root, "oneharness.toml"), "utf8")).harnesses?.[0];
  } catch (err) {
    errors.push(`oneharness.toml is not readable TOML: ${err.message}`);
  }
  const pkg = HARNESS_PACKAGES[primary];
  if (!pkg) {
    errors.push(`oneharness.toml's primary harness ${JSON.stringify(primary)} has no known CI install; extend HARNESS_PACKAGES here and the llmlint job together.`);
  } else if (!(ci?.jobs?.llmlint?.steps ?? []).some((s) => String(s.run ?? "").includes(`npm install -g ${pkg}`))) {
    errors.push(`ci.yml:llmlint must install oneharness.toml's primary harness (${primary}: npm install -g ${pkg}).`);
  }
  return errors;
}

/** `[--root <existing dir>]`, nothing else; the default is the repository. */
function parseRoot(argv, fallback) {
  if (argv.length === 0) return fallback;
  if (argv.length === 2 && argv[0] === "--root" && existsSync(argv[1]) && statSync(argv[1]).isDirectory()) {
    return resolve(argv[1]);
  }
  console.error(`usage: bun ${process.argv[1]} [--root <existing directory>] (got: ${argv.join(" ") || "nothing"})`);
  process.exit(2);
}

if (import.meta.main) {
  const root = parseRoot(process.argv.slice(2), resolve(join(import.meta.dir, "..")));
  const errors = checkContract(root);
  if (errors.length) {
    for (const e of errors) console.error(`workflow-contract: ${e}`);
    process.exit(1);
  }
}
