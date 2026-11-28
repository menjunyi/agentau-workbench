import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

if (process.platform !== 'darwin') throw Error('The computer helper currently requires macOS');
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--output-app' || !path.isAbsolute(args[1]) || !args[1].endsWith('.app'))) throw Error('Use an absolute --output-app staging path or the core default');
// This is the core app identity. A project STATE must not select another copy.
const app = args.length ? path.normalize(args[1]) : path.join(ROOT, '.runtime/AgentAU Computer.app');
const contents = path.join(app, 'Contents');
fs.mkdirSync(path.dirname(app), { recursive: true, mode: 0o700 });
fs.mkdirSync(path.join(contents, 'MacOS'), { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(contents, 'Info.plist'),
  '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.junyi.agentau-computer</string><key>CFBundleName</key><string>AgentAU Computer</string><key>CFBundleDisplayName</key><string>AgentAU Computer</string><key>CFBundleExecutable</key><string>agentau-computer</string><key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/><key>NSScreenCaptureUsageDescription</key><string>AgentAU Computer needs screen recording access to inspect the screen for computer tasks you enable.</string><key>NSAppleEventsUsageDescription</key><string>AgentAU uses computer controls only when you enable them for a session.</string></dict></plist>');
const build = fs.mkdtempSync(path.join(path.dirname(app), '.agentau-computer-build-'));
try {
  fs.copyFileSync(path.join(ROOT, 'computer.swift'), path.join(build, 'main.swift'));
  const support = ['CaptureSupport.swift', 'AXSupport.swift', 'NativeInputSupport.swift', 'NativeAuthorizationSupport.swift'];
  for (const name of support) fs.copyFileSync(path.join(ROOT, name), path.join(build, name));
  execFileSync('/usr/bin/swiftc', [path.join(build, 'main.swift'), ...support.map(name => path.join(build, name)),
    '-module-cache-path', path.join(build, 'module-cache'), '-o', path.join(contents, 'MacOS/agentau-computer')], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--identifier', 'com.junyi.agentau-computer', app], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
} finally { fs.rmSync(build, { recursive: true, force: true }); }
console.log('Built and signed the core computer app. No app launch, registration or permission request was performed.');
