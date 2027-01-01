// ZING-50 self-test: a configured CDP target that is unreachable must FAIL the
// matrix test, while missing/invalid configuration is the only case allowed to
// skip without connecting; empty/out-of-range scenario or combo selections
// must exit non-zero before the skip gate. Uses TEST-NET-3 documentation
// addresses (203.0.113.0/24) so no production/dev address or credential enters
// the repository; the child process runs only the matrix file and inherits no
// live CDP settings.
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const allowed = "http://203.0.113.10:8505";
const unreachableEnv = {
  ZINGLIB_CDP_URL: "http://203.0.113.20:9222",
  ZINGLIB_CDP_BASE: "http://203.0.113.10:8505",
  ZINGLIB_CDP_USER: "configured-user",
  ZINGLIB_CDP_PASSWORD: "configured-pass",
  ZINGLIB_CDP_ALLOWED_ORIGIN: allowed,
  ZINGLIB_CDP_SHOTS: "/var/tmp/zing50-selftest-shots",
};
function runMatrix(extraEnv = {}, stripCdp = false) {
  const env = { ...process.env, ...extraEnv };
  // The outer node:test runner marks its children with NODE_TEST_CONTEXT; a
  // nested runner that inherits it skips all files, masking the real failure.
  delete env.NODE_TEST_CONTEXT;
  if (stripCdp) {
    for (const key of Object.keys(env)) if (key.startsWith("ZINGLIB_CDP_")) delete env[key];
  }
  const run = spawnSync(process.execPath, ["--test", "test_cdp_hinge_matrix.mjs"], {
    cwd: here,
    env,
    encoding: "utf8",
    timeout: 15000,
  });
  return { run, output: `${run.stdout || ""}${run.stderr || ""}` };
}

test("a configured unreachable CDP target fails instead of skipping", () => {
  const { run, output } = runMatrix(unreachableEnv);
  assert.equal(run.signal, null, "child test did not time out");
  assert.notEqual(run.status, 0, "configured unreachable CDP must not pass");
  assert.match(output, /unreachable|configured but|fail/i, "child reports a configured-unreachable failure");
});

test("unknown MATRIX_ONLY scenario exits non-zero instead of an empty pass", () => {
  const { run, output } = runMatrix({ MATRIX_ONLY: "unknown" }, true);
  assert.equal(run.signal, null, "child test did not time out");
  assert.notEqual(run.status, 0, "MATRIX_ONLY=unknown must fail");
  assert.match(output, /MATRIX_ONLY selects no valid scenarios/i);
});

test("out-of-range MATRIX_COMBO_ONLY exits non-zero instead of 0 checks", () => {
  const { run, output } = runMatrix({ MATRIX_ONLY: "matrix-1101-27", MATRIX_COMBO_ONLY: "99" }, true);
  assert.equal(run.signal, null, "child test did not time out");
  assert.notEqual(run.status, 0, "MATRIX_COMBO_ONLY=99 must fail");
  assert.match(output, /MATRIX_COMBO_ONLY=99 is invalid/i);
});

test("zero MATRIX_COMBOS exits non-zero (no empty combo selection)", () => {
  const { run, output } = runMatrix({ MATRIX_ONLY: "matrix-1101-27", MATRIX_COMBOS: "0" }, true);
  assert.equal(run.signal, null, "child test did not time out");
  assert.notEqual(run.status, 0, "MATRIX_COMBOS=0 must fail");
  assert.match(output, /MATRIX_COMBOS=0 selects no combos/i);
});
