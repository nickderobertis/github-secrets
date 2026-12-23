// scripts/bench.sh with stand-ins for cargo, the release binary and hyperfine.
// The hyperfine stand-in keeps the rule of the real one (2.0 on) that broke the
// benchmarks: shell syntax is refused unless a shell is chosen explicitly.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO, run, scratch } from "./helpers.mjs";

const isWindows = process.platform === "win32";
let cleanups = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

const HYPERFINE = `#!/usr/bin/env bash
shell=none names=() commands=() json= markdown=
while [ $# -gt 0 ]; do
  case "$1" in
    --shell=*) shell="\${1#*=}"; shift ;;
    --warmup | --runs | --prepare) shift 2 ;;
    --export-json) json="$2"; shift 2 ;;
    --export-markdown) markdown="$2"; shift 2 ;;
    -n) names+=("$2"); shift 2 ;;
    *) commands+=("$1"); shift ;;
  esac
done
for i in "\${!commands[@]}"; do
  if [ "$shell" = none ] && [[ "\${commands[$i]}" == *['>&']* ]]; then
    echo "Error: Command '\${commands[$i]}' contains unquoted shell syntax" >&2; exit 1
  fi
  sh -c "\${commands[$i]}" > /dev/null || { echo "Error: '\${names[$i]}' failed" >&2; exit 1; }
  echo "\${names[$i]}" >> "$markdown"
done
echo '{}' > "$json"
`;

/** Run bench.sh in a scratch repo whose release binary logs each call, or fails on `failOn`. */
function bench({ failOn = "" } = {}) {
  const s = scratch();
  cleanups.push(s.cleanup);
  const executable = (path, body) => {
    writeFileSync(path, body);
    chmodSync(path, 0o755);
  };
  for (const dir of ["scripts", "bin", "target/release"]) mkdirSync(join(s.dir, dir), { recursive: true });
  copyFileSync(join(REPO, "scripts/bench.sh"), join(s.dir, "scripts/bench.sh"));
  executable(join(s.dir, "bin/cargo"), "#!/bin/sh\n");
  executable(join(s.dir, "bin/hyperfine"), HYPERFINE);
  const calls = join(s.dir, "calls.log");
  executable(join(s.dir, "target/release/gh-secrets"), `#!/bin/sh\necho "$1 \${PWD##*/}" >> "${calls}"\n[ "$1" != "${failOn}" ]\n`);
  const r = run("bash", [join(s.dir, "scripts/bench.sh"), "--dry-run"], {
    env: { ...process.env, PATH: `${join(s.dir, "bin")}:${process.env.PATH}`, BENCH_OUT: join(s.dir, "out") },
  });
  return { r, calls, out: join(s.dir, "out") };
}

test.skipIf(isWindows)("every command runs under a hyperfine that needs an explicit shell", () => {
  const { r, calls, out } = bench();
  expect(r.stderr).toBe("");
  expect(r.code).toBe(0);
  expect(readFileSync(join(out, "results.md"), "utf8").trim().split("\n")).toEqual(["version", "help", "list", "check", "sync", "source:list", "store:list", "init"]);
  expect(existsSync(join(out, "results.json"))).toBe(true);
  // `init` is measured in its own empty directory, which takes the shell's `cd`.
  expect(readFileSync(calls, "utf8")).toContain("init initdir\n");
});

test.skipIf(isWindows)("a benchmarked command that fails, fails the script", () => {
  const { r, out } = bench({ failOn: "check" });
  expect(r.code).toBe(1);
  expect(r.stderr).toContain("'check' failed");
  expect(existsSync(join(out, "results.json"))).toBe(false);
});
