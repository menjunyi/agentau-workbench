import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { renderConfig, requireStopped } from "../scripts/vm-maintenance.mjs";

import { profileFixture } from "./fixtures/profile-fixture.mjs";
import { renderProvisionScript } from "../project-provision.mjs";
const scoped = await profileFixture();
const script = fs.readFileSync(new URL("../scripts/vm-provision.sh", import.meta.url), "utf8");
const helper = fs.readFileSync(new URL("../scripts/provision-paths.py", import.meta.url), "utf8");
const rendered = renderProvisionScript(scoped.raw, script, helper);
const instance = scoped.project.driver.instance;
const yaml = fs.readFileSync(new URL("../scripts/vm-agentau.yaml", import.meta.url), "utf8");

await test("maintenance renders one self-contained script and refuses an active or unrelated VM", () => {
  const result = renderConfig(yaml, rendered);
  assert.match(result, /script: \|\n      #!\/bin\/bash/);
  assert.doesNotMatch(result, /file: vm-provision/);
  assert.equal(result.split("#!/bin/bash").length, 3); // provision and its root rollback program
  assert.throws(() => requireStopped({ name: instance, status: "Running", dir: "/fixture/vm" }, "/fixture/vm", instance), /must already be Stopped/);
  assert.throws(() => requireStopped({ name: "postiz", status: "Stopped", dir: "/fixture/vm" }, "/fixture/vm", instance), /must already be Stopped/);
  assert.throws(() => requireStopped({ name: instance, status: "Stopped", dir: "/wrong/vm" }, "/fixture/vm", instance), /Unexpected VM/);
  requireStopped({ name: instance, status: "Stopped", dir: "/fixture/vm" }, "/fixture/vm", instance);
});

function provisionFixture(failInstall, failWatchdog = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentau-provision-review-"));
  const absolute = ["/var/lib/agentau-maintenance", "/usr/local/sbin/agentau-maintenance-restore", "/etc/agentau-isolation-ready", "/etc/nftables.conf", "/etc/sudoers.d", "/home/agentau/password", "/run/systemd/resolve/resolv.conf", "/etc/resolv.conf", "/var/lib/agentau"];
  const bin = path.join(root, "bin"), log = path.join(root, "commands.jsonl");
  fs.mkdirSync(bin);
  for (const name of ["etc/sudoers.d", "usr/local/sbin", "run/systemd/resolve", "home/agentau"])
    fs.mkdirSync(path.join(root, name), { recursive: true });
  fs.writeFileSync(path.join(root, "run/systemd/resolve/resolv.conf"), "nameserver 192.0.2.1\n");
  fs.symlinkSync("/fixture-original-stub", path.join(root, "etc/resolv.conf"));
  let fixtureScript = rendered;
  fixtureScript = fixtureScript.replace("set -Eeuo pipefail", "set -Eeuo pipefail\ntrusted_project_paths(){ '" + path.join(bin,"trusted-phase") + "' \"$@\"; }");
  // Replace each absolute path only once, including inside the generated rollback.
  fixtureScript = fixtureScript.replace(/\/(?:var\/lib\/agentau-maintenance|usr\/local\/sbin\/agentau-maintenance-restore|etc\/agentau-isolation-ready|etc\/nftables\.conf|etc\/sudoers\.d|home\/agentau\/password|run\/systemd\/resolve\/resolv\.conf|etc\/resolv\.conf|var\/lib\/agentau)(?=[\s/.;"']|$)/g, (value) => root + value);
  for (const entry of absolute) assert(!fixtureScript.includes(" " + entry + "\n"));
  fixtureScript = fixtureScript.replaceAll("export PATH=/usr/sbin:/usr/bin:/sbin:/bin", "export PATH=" + bin + ":/usr/bin:/bin");
  const fixtureFile = path.join(root, "provision.sh");
  fs.writeFileSync(fixtureFile, fixtureScript);
  const mock = `#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const name=path.basename(process.argv[1]),a=process.argv.slice(2);
fs.appendFileSync(process.env.AUDIT_COMMAND_LOG,JSON.stringify({name,args:a})+'\\n');
if(name==='trusted-phase'){
const phase=a[0];
if(phase==='preflight'){if(a.length!==1)throw Error('Unexpected preflight arguments');console.log(JSON.stringify({phase:'preflight'}));}
else if(phase==='prepare'){if(a[1]!=='--receipt-json'||JSON.parse(a[2]).phase!=='preflight')throw Error('Missing preflight receipt');console.log(JSON.stringify({phase:'prepared'}));}
else if(phase==='commit'){if(a[1]!=='--receipt-json'||JSON.parse(a[2]).phase!=='prepared')throw Error('Missing prepare receipt');console.log(JSON.stringify({phase:'committed'}));}
else throw Error('Unexpected trusted phase');
}
else if(name==='id'){console.log(a.includes('agentau')?'501':'0');}
else if(name==='cp'){const [s,d]=a.slice(-2);if(fs.lstatSync(s).isSymbolicLink())fs.symlinkSync(fs.readlinkSync(s),d);else fs.copyFileSync(s,d);}
else if(name==='mv'){fs.renameSync(a[a.length-2],a[a.length-1]);}
else if(name==='dpkg-query'){if(a.some(x=>x.includes('Version')))console.log('fixture-package\\t1.0');}
else if(name==='fc-match')console.log('NotoSansCJK-Regular.ttc');
else if(name==='apt-get'&&a.includes('install')&&process.env.AUDIT_FAIL_INSTALL==='1')process.exitCode=42;
else if(name==='systemd-run'&&process.env.AUDIT_FAIL_WATCHDOG==='1')process.exitCode=2;
else if(name==='timeout'){const index=a.indexOf('apt-get');const r=spawnSync(path.join(path.dirname(process.argv[1]),'apt-get'),a.slice(index+1),{env:process.env,stdio:'inherit'});process.exitCode=r.status;}
`;
  for (const command of ["trusted-phase", "id", "ip", "cp", "mv", "passwd", "gpasswd", "nft", "systemctl", "systemd-run", "timeout", "apt-get", "dpkg-query", "node", "npm", "rsync", "python3", "ffmpeg", "ffprobe", "pdftotext", "pdftoppm", "zip", "unzip", "fc-match"])
    fs.writeFileSync(path.join(bin, command), mock, { mode: 0o700 });
  const execution = spawnSync("/bin/bash", [fixtureFile], {
    encoding: "utf8", timeout: 30000,
    env: { HOME:scoped.home, PATH:"/usr/bin:/bin", LANG:"en_US.UTF-8", ...(process.env.NODE_OPTIONS?{NODE_OPTIONS:process.env.NODE_OPTIONS}:{}), AUDIT_COMMAND_LOG: log, AUDIT_FAIL_INSTALL: failInstall ? "1" : "0", AUDIT_FAIL_WATCHDOG: failWatchdog ? "1" : "0" },
  });
  const commands = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse) : [];
  return { root, commands, execution, close: () => fs.rmSync(root, { recursive: true, force: true }) };
}

await test("mocked failed package installation restores the resolver and final firewall without a readiness marker", () => {
  const f = provisionFixture(true);
  try {
    assert.equal(f.execution.status, 42, f.execution.stderr);
    assert.equal(fs.readlinkSync(path.join(f.root, "etc/resolv.conf")), "/fixture-original-stub");
    assert.equal(fs.existsSync(path.join(f.root, "etc/agentau-isolation-ready")), false);
    const opened = f.commands.findIndex((x) => x.name === "nft" && x.args[0] === "add");
    const watchdog = f.commands.findIndex((x) => x.name === "systemd-run");
    assert(watchdog >= 0 && watchdog < opened, "watchdog must precede any temporary allowance");
    assert(f.commands.slice(opened + 1).some((x) => x.name === "nft" && x.args[0] === "-f"));
    assert(f.commands.filter((x) => x.name === "apt-get").every((x) => x.args.includes("APT::Sandbox::User=root")));
    assert(f.commands.some((x) => x.name === "ip" && x.args.includes("not") && x.args.includes("0-0") && x.args.includes("prohibit")));
  } finally { f.close(); }
});

await test("mocked successful provisioning restores restrictions before creating read-only readiness and manifest files", () => {
  const f = provisionFixture(false);
  try {
    assert.equal(f.execution.status, 0, f.execution.stderr);
    assert.equal(fs.readlinkSync(path.join(f.root, "etc/resolv.conf")), "/fixture-original-stub");
    assert.equal(fs.statSync(path.join(f.root, "etc/agentau-isolation-ready")).mode & 0o777, 0o444);
    assert.equal(fs.statSync(path.join(f.root, "var/lib/agentau/local-tools.tsv")).mode & 0o777, 0o444);
    const rules = fs.readFileSync(path.join(f.root, "etc/nftables.conf"), "utf8");
    assert.match(rules, /meta skuid 0 tcp dport @maintenance_tcp accept/);
    assert.match(rules, /flags timeout/);
    assert(rules.indexOf("tcp dport { 53, 80, 443 } drop") < rules.indexOf("ct state established,related accept"));
    assert.equal(fs.existsSync(path.join(f.root, "home/agentau/password")), false);
  } finally { f.close(); }
});

await test("a failed independent rollback timer prevents any temporary firewall opening", () => {
  const f = provisionFixture(false, true);
  try {
    assert.equal(f.execution.status, 2, f.execution.stderr);
    assert.equal(f.commands.some((x) => x.name === "nft" && x.args[0] === "add"), false);
    assert.equal(fs.existsSync(path.join(f.root, "etc/agentau-isolation-ready")), false);
    assert.equal(fs.readlinkSync(path.join(f.root, "etc/resolv.conf")), "/fixture-original-stub");
  } finally { f.close(); }
});

scoped.close();
