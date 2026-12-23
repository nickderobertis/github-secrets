// The workflow contract checker against the real workflows, and against copies
// of them with one realistic regression each.
import { afterEach, expect, test } from "bun:test";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkContract } from "../check-workflow-contract.mjs";
import { REPO, scratch } from "../../scripts/tests/helpers.mjs";

const SANDBOX_RUST = "tests/live-github/tests/live_common/mod.rs";
// The checker reads workflows and tooling sources only; copying the workflow
// tooling's installed packages and telemetry per case blew Windows' 5s timeout.
const COPY_GITHUB = { recursive: true, filter: (src) => !/[\\/]\.github[\\/](node_modules|\.telemetry)([\\/]|$)/.test(src) };

const NEEDS_PASSED = "!cancelled() && needs.check.result == 'success' && needs.check-macos.result == 'success'";
const SAME_REPO = "github.event_name == 'push' || github.event.pull_request.head.repo.full_name == github.repository";
const LIVE_SUPPRESSION = "    # llmlint: ignore[live_tier_compiles_and_requires_credential, external_service_suite_stays_out_of_the_affected_tier] standing AGENTS.md deviation (live tiers stay in the PR workflow); this edge adds only the Mac carrier.\n";

let cleanups = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

function mutated(file, from, to) {
  const s = scratch();
  cleanups.push(s.cleanup);
  cpSync(join(REPO, ".github"), join(s.dir, ".github"), COPY_GITHUB);
  cpSync(join(REPO, "rust-toolchain.toml"), join(s.dir, "rust-toolchain.toml"));
  cpSync(join(REPO, "oneharness.toml"), join(s.dir, "oneharness.toml"));
  cpSync(join(REPO, SANDBOX_RUST), join(s.dir, SANDBOX_RUST));
  const path = join(s.dir, file.includes("/") ? file : join(".github/workflows", file));
  const text = readFileSync(path, "utf8");
  expect(text).toContain(from);
  writeFileSync(path, text.replace(from, to));
  return checkContract(s.dir);
}

test("the committed workflows satisfy the contract", () => {
  expect(checkContract(REPO)).toEqual([]);
});

test("a path filter on ci.yml's pull_request trigger is caught", () => {
  const errors = mutated("ci.yml", "  pull_request:\n", "  pull_request:\n    paths: ['src/**']\n");
  expect(errors.join("\n")).toContain("does not run on every pull request");
});

test("a fixed-context job gaining a needs edge on a non-fixed job is caught", () => {
  const errors = mutated("ci.yml", "  build:\n    needs: [check, check-macos]\n", "  build:\n    needs: [check, check-macos, install]\n");
  expect(errors.join("\n")).toContain("needs 'install', which reports none");
});

test("a new condition on a fixed-context job is caught", () => {
  const errors = mutated("ci.yml", `    if: \${{ ${NEEDS_PASSED} }}\n`, "    if: github.event_name == 'push'\n");
  expect(errors.join("\n")).toContain("unrecognised condition");
});

// GitHub's implicit success() fails on any skipped ancestor, and `macos` is skipped
// whenever the policy needs no Mac (every release-only PR): build then never expands
// its matrix, so its required contexts never report.
test("build relying on the implicit success() past the skippable Mac lane is caught", () => {
  const errors = mutated("ci.yml", `    if: \${{ ${NEEDS_PASSED} }}\n`, "");
  expect(errors.join("\n")).toContain("ci.yml:build reports a fixed context but relies on the implicit success() while 'macos', among its transitive needs, can be skipped");
});

test("a live job keeping only its same-repo guard is caught", () => {
  const errors = mutated("ci.yml", `  live-e2e:\n${LIVE_SUPPRESSION}    needs: [check, check-macos]\n    # As build's: test the direct needs, so a skipped \`macos\` cannot skip this.\n    if: \${{ ${NEEDS_PASSED} && (${SAME_REPO}) }}\n`, `  live-e2e:\n${LIVE_SUPPRESSION}    needs: [check, check-macos]\n    if: \${{ ${SAME_REPO} }}\n`);
  expect(errors.join("\n")).toContain("ci.yml:live-e2e reports a fixed context but relies on the implicit success()");
});

test("a condition that tests only some direct needs is caught", () => {
  const errors = mutated("ci.yml", `    if: \${{ ${NEEDS_PASSED} }}\n`, "    if: ${{ !cancelled() && needs.check.result == 'success' }}\n");
  expect(errors.join("\n")).toContain("ci.yml:build reports a fixed context but relies on the implicit success()");
});

test("renaming a fixed-context job is caught", () => {
  const errors = mutated("ci.yml", "  llmlint:\n", "  llm-judge:\n");
  expect(errors.join("\n")).toContain("no job reports the fixed context 'llmlint'");
});

test("packaging drift between CI's install job and the release is caught", () => {
  const errors = mutated("ci.yml", 'cp README.md LICENSE "$dist/"', 'cp README.md "$dist/"');
  expect(errors.join("\n")).toContain("'Package (unix)' differs");
});

test("a ci.yml job without the pinned just is caught", () => {
  const errors = mutated("ci.yml", "  msrv:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n\n      - name: Read tool pins (.tool-versions)\n        id: pins\n", "  msrv:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n\n      - name: Read tool pins (.tool-versions)\n        id: not-pins\n");
  expect(errors.join("\n")).toContain("ci.yml:msrv must install just at the .tool-versions pin");
});

test("a release target missing from rust-toolchain.toml is caught", () => {
  const s = scratch();
  cleanups.push(s.cleanup);
  cpSync(join(REPO, ".github"), join(s.dir, ".github"), COPY_GITHUB);
  const toolchain = readFileSync(join(REPO, "rust-toolchain.toml"), "utf8");
  expect(toolchain).toContain('    "aarch64-apple-darwin",\n');
  writeFileSync(join(s.dir, "rust-toolchain.toml"), toolchain.replace('    "aarch64-apple-darwin",\n', ""));
  cpSync(join(REPO, "oneharness.toml"), join(s.dir, "oneharness.toml"));
  cpSync(join(REPO, SANDBOX_RUST), join(s.dir, SANDBOX_RUST));
  expect(checkContract(s.dir).join("\n")).toContain("differ from release.yml's build matrix");
});

test("a workflow whose jobs are not a mapping is refused rather than skipped", () => {
  const errors = mutated("notignored.yml", "jobs:\n  suppressions:", "jobs: []\nnot_jobs:\n  suppressions:");
  expect(errors.join("\n")).toContain("notignored.yml has no jobs mapping");
});

test("a matrix of an unexpected shape is reported, not crashed on", () => {
  const errors = mutated("ci.yml", "        os: [ubuntu-latest, windows-latest]\n    defaults:\n      run:\n        shell: bash\n    steps:\n      # Full history", "        os: ubuntu-latest\n    defaults:\n      run:\n        shell: bash\n    steps:\n      # Full history");
  expect(errors.join("\n")).toContain("ci.yml:check has a name, needs, strategy or strategy.matrix (os / include) of an unexpected shape");
});

test("a pull_request types list that drops synchronize is caught", () => {
  const errors = mutated("pr-lint.yml", "types: [opened, edited, reopened, synchronize]", "types: [opened, edited]");
  expect(errors.join("\n")).toContain("pr-lint.yml does not run on every pull request");
});

test("the llmlint job installing a harness other than oneharness.toml's primary is caught", () => {
  const errors = mutated("ci.yml", "npm install -g @openai/codex", "npm install -g @anthropic-ai/claude-code");
  expect(errors.join("\n")).toContain("ci.yml:llmlint must install oneharness.toml's primary harness (codex: npm install -g @openai/codex)");
});

test("an include list where only some entries name an os is reported", () => {
  const errors = mutated("ci.yml", "          - os: windows-latest\n            target: x86_64-pc-windows-msvc", "          - target: x86_64-pc-windows-msvc");
  expect(errors.join("\n")).toContain("ci.yml:install has a name, needs, strategy or strategy.matrix (os / include) of an unexpected shape");
});

const SANDBOX_ENV = "          GH_SECRETS_E2E_SANDBOX_REPO: ${{ secrets.GH_SECRETS_E2E_SANDBOX_REPO }}\n";

test("the live GitHub step losing its sandbox-repo secret mapping is caught", () => {
  const errors = mutated("ci.yml", SANDBOX_ENV, "");
  expect(errors.join("\n")).toContain("must set env GH_SECRETS_E2E_SANDBOX_REPO: ${{ secrets.GH_SECRETS_E2E_SANDBOX_REPO }}");
});

test("mapping the sandbox repo from a differently named secret is caught", () => {
  const errors = mutated("ci.yml", SANDBOX_ENV, "          GH_SECRETS_E2E_SANDBOX_REPO: ${{ secrets.SANDBOX }}\n");
  expect(errors.join("\n")).toContain("must set env GH_SECRETS_E2E_SANDBOX_REPO");
});

test("a hard-coded sandbox repo on the live GitHub step is caught", () => {
  const errors = mutated("ci.yml", SANDBOX_ENV, "          GH_SECRETS_E2E_SANDBOX_REPO: hiddenco/quietharbor\n");
  expect(errors.join("\n")).toContain("hard-codes env GH_SECRETS_E2E_SANDBOX_REPO");
});

test("a sandbox repo assigned in the live step's script is caught", () => {
  const errors = mutated("ci.yml", "          just test-live\n", "          GH_SECRETS_E2E_SANDBOX_REPO=hiddenco/quietharbor just test-live\n");
  expect(errors.join("\n")).toContain("assigns GH_SECRETS_E2E_SANDBOX_REPO in a script");
});

test("a sandbox repo set as a literal in job env is caught", () => {
  const errors = mutated("ci.yml", "  live-e2e:\n    # llmlint:", "  live-e2e:\n    env:\n      GH_SECRETS_E2E_SANDBOX_REPO: hiddenco/quietharbor\n    # llmlint:");
  expect(errors.join("\n")).toContain("live-e2e sets GH_SECRETS_E2E_SANDBOX_REPO to something other than");
});

test("a literal value for any env on the live GitHub step is caught", () => {
  const errors = mutated("ci.yml", "          GH_TOKEN: ${{ secrets.GH_E2E_TOKEN }}\n", "          GH_TOKEN: ghp_literal\n");
  expect(errors.join("\n")).toContain("hard-codes env GH_TOKEN");
});

test("a job env that is not a mapping is reported, not crashed on", () => {
  const errors = mutated("ci.yml", "  live-e2e:\n    # llmlint:", "  live-e2e:\n    env: [GH_SECRETS_E2E_SANDBOX_REPO]\n    # llmlint:");
  expect(errors.join("\n")).toContain("live-e2e has an `env` that is not a mapping");
});

test("the live suite renaming its sandbox key away from the workflows' is caught", () => {
  const errors = mutated(SANDBOX_RUST, '"GH_SECRETS_E2E_SANDBOX_REPO"', '"GH_SECRETS_SANDBOX"');
  expect(errors.join("\n")).toContain('reads SANDBOX_REPO_ENV "GH_SECRETS_SANDBOX", but the workflows map GH_SECRETS_E2E_SANDBOX_REPO');
});

test("the live suite's sandbox key declaration changing shape is caught", () => {
  const errors = mutated(SANDBOX_RUST, "pub const SANDBOX_REPO_ENV: &str =", "pub static SANDBOX_REPO_ENV: &str =");
  expect(errors.join("\n")).toContain("no longer declares `pub const SANDBOX_REPO_ENV");
});

test("a missing live suite sandbox-key source is reported as unreadable", () => {
  const s = scratch();
  cleanups.push(s.cleanup);
  cpSync(join(REPO, ".github"), join(s.dir, ".github"), COPY_GITHUB);
  cpSync(join(REPO, "rust-toolchain.toml"), join(s.dir, "rust-toolchain.toml"));
  cpSync(join(REPO, "oneharness.toml"), join(s.dir, "oneharness.toml"));
  cpSync(join(REPO, SANDBOX_RUST), join(s.dir, SANDBOX_RUST));
  rmSync(join(s.dir, SANDBOX_RUST));
  expect(checkContract(s.dir).join("\n")).toContain(`${SANDBOX_RUST} is not readable`);
});

test("ci.yml losing its live GitHub run is caught", () => {
  const errors = mutated("ci.yml", "          just test-live\n", "          echo live run removed\n");
  expect(errors.join("\n")).toContain("ci.yml has no step running `just test-live`.");
});

test("a sandbox repo assigned in another workflow's script is caught", () => {
  const errors = mutated("release.yml", "        run: rustup toolchain install\n", "        run: GH_SECRETS_E2E_SANDBOX_REPO=hiddenco/quietharbor rustup toolchain install\n");
  expect(errors.join("\n")).toContain("release.yml:build assigns GH_SECRETS_E2E_SANDBOX_REPO in a script");
});

test("a sandbox repo set as a literal in workflow-level env is caught", () => {
  const errors = mutated("release.yml", "env:\n  CARGO_TERM_COLOR: always\n", "env:\n  CARGO_TERM_COLOR: always\n  GH_SECRETS_E2E_SANDBOX_REPO: hiddenco/quietharbor\n");
  expect(errors.join("\n")).toContain("release.yml:(workflow) sets GH_SECRETS_E2E_SANDBOX_REPO to something other than");
});

test("a sandbox repo set as a literal on a step outside the live job is caught", () => {
  const errors = mutated("notignored.yml", "      - uses: actions/checkout@v4\n        with:\n", "      - uses: actions/checkout@v4\n        env:\n          GH_SECRETS_E2E_SANDBOX_REPO: hiddenco/quietharbor\n        with:\n");
  expect(errors.join("\n")).toContain("notignored.yml:suppressions sets GH_SECRETS_E2E_SANDBOX_REPO to something other than");
});

test("the Mac lane's packaging drifting from the release build is caught", () => {
  const errors = mutated("macos.yml", 'tar czf "${dist}.tar.gz" "$dist"', 'tar cjf "${dist}.tar.gz" "$dist"');
  expect(errors.join("\n")).toContain("'Package (unix)' differs between release.yml:build and macos.yml:macos");
});

test("a called Mac lane without the pinned just is caught", () => {
  const errors = mutated("macos.yml", "        id: pins\n", "        id: not-pins\n");
  expect(errors.join("\n")).toContain("./.github/workflows/macos.yml:macos must install just at the .tool-versions pin");
});

test("the Mac lane's install-and-run commands drifting from the install job are caught", () => {
  const errors = mutated("macos.yml", '[ "$out" = "gh-secrets ${VERSION#v}" ]', 'true');
  expect(errors.join("\n")).toContain("'Run the installed binary' differs between ci.yml:install and macos.yml:macos");
});

test("a Mac carrier without steps is reported, not crashed on", () => {
  const errors = mutated("ci.yml", "    needs: [policy, macos]\n    steps:\n", "    needs: [policy, macos]\n    steps: []\n    old-steps:\n");
  expect(errors.join("\n")).toContain("ci.yml:check-macos reports a fixed context but needs 'policy', which reports none.");
  expect(errors.join("\n")).toContain("ci.yml:check-macos must invoke the production Mac result command.");
});

test("the pool-maintenance budget job losing its gate dependency is caught", () => {
  const errors = mutated("ci.yml", "  pool-maintenance-budget:\n    needs: check\n", "  pool-maintenance-budget:\n    needs: policy\n");
  expect(errors.join("\n")).toContain("ci.yml:pool-maintenance-budget must need `check`");
});

test("the pool-maintenance budget running outside the release-PR tier is caught", () => {
  const errors = mutated("ci.yml", "      - name: Pool maintenance budget\n        if: steps.tier.outputs.tier == 'all'\n", "      - name: Pool maintenance budget\n");
  expect(errors.join("\n")).toContain("step 'Pool maintenance budget' must be guarded by `if: steps.tier.outputs.tier == 'all'`");
});

test("the pool-maintenance budget's report upload outside the release-PR tier is caught", () => {
  const errors = mutated("ci.yml", "        if: ${{ always() && steps.tier.outputs.tier == 'all' }}\n", "        if: ${{ always() }}\n");
  expect(errors.join("\n")).toContain("step 'Upload budget reports' must be guarded by `if: steps.tier.outputs.tier == 'all'`");
});

test("the pool-maintenance budget job no longer running the budget is caught", () => {
  const errors = mutated("ci.yml", "        run: just pool-maintenance-budget\n", "        run: echo skipped\n");
  expect(errors.join("\n")).toContain("must run `just pool-maintenance-budget` after choosing the tier");
});

test("another job running the pool-maintenance budget is caught", () => {
  const errors = mutated("ci.yml", "          just test-live\n", "          just test-live\n          just pool-maintenance-budget\n");
  expect(errors.join("\n")).toContain("ci.yml:live-e2e runs the pool-maintenance budget");
});
