import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

import { profileFixture } from "./fixtures/profile-fixture.mjs";
const fixture = await profileFixture();
process.env.AGENTAUS_API_KEY = "AUDIT_FAKE_KEY_NO_NETWORK";
const original = childProcess.execFileSync;
let processLookup = () => { throw Error("fixture: no permission process"); };
let calls = [];
childProcess.execFileSync = (program, args) => {
  calls.push(program);
  assert(["/usr/bin/pgrep", "/bin/ps"].includes(program), "permission recovery must never launch an application");
  return processLookup(program, args);
};
syncBuiltinESMExports();
const actualConfig = await fixture.import("config.mjs");
const { STATE, CORE_NATIVE_APP } = actualConfig;
// Recover native receipts on every test host using a synthetic capability only
// in this temporary module copy. The real config keeps its platform guard.
const permissionFile = path.join(fixture.engine, "permissions.mjs");
const permissionSource = fs.readFileSync(permissionFile, "utf8");
assert.equal(permissionSource.split('from "./config.mjs"').length, 2);
fs.writeFileSync(path.join(fixture.engine, "fixture-native-permission-config.mjs"), `
export { STATE, CORE_NATIVE_APP, atomic } from './config.mjs';
export const DESKTOP_MODE = 'macos-native';
export const DESKTOP_AVAILABLE = true;
export const DESKTOP_UNAVAILABLE_REASON = 'Synthetic permission-recovery capability';
`);
fs.writeFileSync(permissionFile, permissionSource.replace('from "./config.mjs"', 'from "./fixture-native-permission-config.mjs"'));
const { registerPermissionOutput, permissionWindowState, finishPermissionOutput } = await fixture.import("permissions.mjs");
const binary = path.join(CORE_NATIVE_APP, "Contents/MacOS/agentau-computer");
const receipt = { screenRecording: false, accessibility: false, requestedScreen: false, requestedAccessibility: false };
const output = () => path.join(STATE, "computer-" + crypto.randomUUID() + ".json");
function reset() {
  calls = [];
  processLookup = () => { throw Error("fixture: no permission process"); };
  fs.rmSync(path.join(STATE, "permission-window.json"), { force: true });
}

try {
  await test("the synthetic permission capability leaves the real native platform guard intact", () => {
    assert.equal(actualConfig.DESKTOP_MODE, "macos-native");
    assert.equal(actualConfig.DESKTOP_AVAILABLE, process.platform === "darwin");
    assert.equal(actualConfig.CORE_INSTALLATION.signatureVerified, true);
    assert.equal(actualConfig.CORE_INSTALLATION.applicationPath, CORE_NATIVE_APP);
    assert.equal(calls.length, 0);
  });

  await test("closed permission receipts survive output cleanup without launching a helper", () => {
    reset();
    const file = output();
    registerPermissionOutput(file, "fixture-session");
    fs.writeFileSync(file, JSON.stringify(receipt));
    const first = permissionWindowState();
    assert.equal(first.open, false);
    assert.deepEqual(first.receipt, receipt);
    fs.unlinkSync(file);
    assert.deepEqual(permissionWindowState().receipt, receipt);
    assert.equal(calls.includes("/usr/bin/open"), false);
  });

  await test("an existing permission helper is discovered and recovered after controller restart", () => {
    reset();
    const file = output();
    processLookup = (program, args) => program.endsWith("pgrep") ? "4312\n" : args.at(-1) === "command=" ? binary + " permissions --output " + file + "\n" : "Sat Nov 28 05:00:00 2026\n";
    const state = permissionWindowState();
    assert.equal(state.open, true);
    assert.equal(state.pid, 4312);
    assert.equal(state.output, file);
    assert.equal(state.receipt, undefined);
    processLookup = () => { throw Error("fixture: helper closed"); };
    fs.writeFileSync(file, JSON.stringify(receipt));
    assert.deepEqual(permissionWindowState().receipt, receipt);
    assert.equal(permissionWindowState().open, false);
  });

  await test("a new helper output cannot inherit an old receipt", () => {
    reset();
    const first = output(), second = output();
    finishPermissionOutput(first, receipt);
    processLookup = (program, args) => program.endsWith("pgrep") ? "4313\n" : args.at(-1) === "command=" ? binary + " permissions --output " + second + "\n" : "Sat Nov 28 05:01:00 2026\n";
    const state = permissionWindowState();
    assert.equal(state.open, true);
    assert.equal(state.output, second);
    assert.equal(state.receipt, undefined);
  });

  await test("unrelated process matches and out-of-state receipt paths are rejected", () => {
    reset();
    processLookup = (program) => program.endsWith("pgrep") ? "1234\n" : "/usr/bin/unrelated-process\n";
    assert.equal(permissionWindowState().open, false);
    assert.throws(() => registerPermissionOutput(path.join(fixture.root, "outside.json"), "fixture"), /Unexpected/);
  });
} finally {
  childProcess.execFileSync = original;
  syncBuiltinESMExports();
  fixture.close();
}
