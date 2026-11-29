import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

if (process.argv.length !== 2) throw Error("The standard test command accepts no arguments");

const root = fileURLToPath(new URL("../", import.meta.url));
const preload = new URL("../tests/fixtures/no-network.mjs", import.meta.url).href;
const files = [
  "tests/recovery-review.test.mjs",
  "tests/runtime-integration-review.test.mjs",
  "tests/active-security-review.test.mjs",
  "tests/ui-draft-review.test.mjs",
  "tests/search-review.test.mjs",
  "tests/bootstrap-startup-review.test.mjs",
  "tests/permissions-recovery-review.test.mjs",
  "tests/vm-maintenance-review.test.mjs",
  "tests/service-install-review.test.mjs",
  "tests/maintenance-gate-review.test.mjs",
  "tests/deployment-stage-review.test.mjs",
  "tests/completion-stream-review.test.mjs",
  "tests/session-title-review.test.mjs",
  "tests/primary-streaming-review.test.mjs",
  "tests/skill-picker-review.test.mjs",
  "tests/primary-required-review.test.mjs",
  "tests/reasoning-choice-review.test.mjs",
  "tests/browser-provider-review.test.mjs",
  "tests/browser-analysis-framing.test.mjs",
  "tests/browser-analysis-framing-v2.test.mjs",
  "tests/browser-runtime-review.test.mjs",
  "tests/browser-ui-review.test.mjs",
  "tests/primary-progress-review.test.mjs",
  "tests/typed-stream-length-review.test.mjs",
  "tests/source-update-test-packaging-review.test.mjs",
  "tests/edit-saved-metadata-review.test.mjs",
  "tests/project-notes-review.test.mjs",
  "tests/project-notes-ui-review.test.mjs",
  "tests/foreground-program-review.test.mjs",
  "tests/shell-capability-review.test.mjs",
  "tests/shell-ui-review.test.mjs",
  "tests/browser-controls-review.test.mjs",
  "tests/browser-previews-review.test.mjs",
  "tests/composer-layout-review.test.mjs",
  "tests/select-all-dispatch-review.test.mjs",
  "tests/discovery-stall-review.test.mjs",
  "tests/session-startup-review.test.mjs",
  "tests/desktop-observation-errors.test.mjs",
  "tests/desktop-text-contract.test.mjs",
  "tests/desktop-verification.test.mjs",
  "tests/empty-completion-retry.test.mjs",
  "tests/image-analysis-contract.test.mjs",
];
// Portable installation tests create local listeners and sockets, so they run without the no-network preload, as in CI.
const portableFiles = [
  "tests/setup.test.mjs",
  "tests/host-platform.test.mjs",
  "tests/optional-desktop.test.mjs",
  "tests/portable-desktop.test.mjs",
];
const temporary = fs.mkdtempSync(path.join(
  fs.realpathSync(process.platform === "darwin" ? "/private/tmp" : os.tmpdir()),
  "agentau-tests-",
));
fs.chmodSync(temporary, 0o700);
const home = path.join(temporary, "home");
fs.mkdirSync(home, { mode: 0o700 });

function finish(result) {
  if (result.error) {
    console.error("The standard test process could not complete");
    return 1;
  }
  if (result.signal) {
    console.error("The standard test process ended with signal " + result.signal);
    return 1;
  }
  return result.status ?? 1;
}
try {
  const result = spawnSync(process.execPath, ["--test", ...files], {
    cwd: root,
    env: {
      HOME: home,
      TMPDIR: temporary,
      PATH: path.dirname(process.execPath) + ":/usr/bin:/bin",
      LANG: "en_US.UTF-8",
      PYTHONDONTWRITEBYTECODE: "1",
      NODE_OPTIONS: "--import=" + preload,
    },
    stdio: "inherit",
    timeout: 240000,
  });
  const portable = spawnSync(process.execPath, ["--test", ...portableFiles], {
    cwd: root,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    stdio: "inherit",
    timeout: 240000,
  });
  process.exitCode = finish(result) || finish(portable);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
