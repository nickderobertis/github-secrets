# AGENTS — github-workflows (macOS routing and its proofs)

The Nx project `github-workflows` (tag `type:tooling`): the macOS routing
commands the workflows run, the offline proofs over the real workflow graph,
and the Mac scheduling budgets. Its locked npm dependencies (`yaml`,
`@actions/expressions`, `@onebudgetspec/sdk`) live in `.github/package.json`
and are installed by `just setup-workflows`; nothing in the product uses them.

- `macos-policy.mjs classify` is the one release-only authority, shared by
  ci.yml's `policy` job and `scripts/ci-gate-tier.mjs`. Release-only means a
  same-repository head under `release-please--branches--<release branch>` and
  a fork-point diff that only bumps the repository's own (path, not registry)
  package versions plus `CHANGELOG.md`, compared semantically. Author and
  title carry no authority. Anything unreadable, forked or mixed — and any
  unrecognised event name — requires the Mac lane; known non-PR events never
  do. Widen it only by semantic comparison, never by path or name lists.
  Because the tier router imports it and a `scripts -> github-workflows` edge
  would be a cycle, `test` also runs `scripts/tests/ci-gate-tier.test.mjs`
  (that file only); `tests/selection.test.mjs` pins the wiring via Nx.
- The Mac lane is `workflows/macos.yml`, called by ci.yml and by the
  default-off `macos-diagnostic.yml`. The Linux carriers `check (macos-latest)`
  and `build (macos-latest)` keep the protected names and run
  `macos-result.mjs`, which passes only when the lane passed or the classifier
  authorized its omission (and, for build, the check legs passed).
- `workflow-graph.mjs` resolves the actual workflows — triggers, matrices,
  `if:` via `@actions/expressions`, reusable calls — and refuses any shape it
  does not model rather than counting it as zero Mac work. When a workflow
  gains a feature it refuses, extend the model and its tests, don't special-case.
- `test` records `.telemetry/macos-policy.json` (uncached; keyed to a digest of
  the source tree); `budgets` reads only that file through `macos-budget.mjs`
  and the onebudgetspec CLI, so thresholds live solely in `budgets.yaml`.
  `budgets` is a gate-wide target name: `just check` fans out over it with
  the others, so any project may register budgets under it.
- Budget results: every measuring command saves its report with
  `onebudgetspec check --save-results budget-reports/<project>.json` and its
  job uploads `budget-reports/` as `budget-check-results-<job>` under
  `if: always()` (Linux leg only for `check`). The collect-only
  `budget-results` job gathers them — in `ci.yml` on pull requests, and alone
  in `budget-results.yml` on master pushes, whose concurrency group is the
  commit so no later push cancels it. `budget-results.json` lists every
  budgets file and budget with its target, report and job (or `notMeasured`
  and why); `budget-results.mjs` holds it against the tree, run by
  `tests/policy.test.mjs` (with planted cases). It reads files across the
  tree but takes no edge on their projects, so a budgets file added elsewhere
  is caught by the release PR's full sweep at the latest; add its entry then.
