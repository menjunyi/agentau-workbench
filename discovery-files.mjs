import fs from 'node:fs';
import path from 'node:path';
import { readBoundedTextFile } from './line-edit-files.mjs';
import { searchFiles, searchText } from './search.mjs';

const plain = x => x && typeof x === 'object' && !Array.isArray(x) && Object.getPrototypeOf(x) === Object.prototype;
function exists(p) { try { fs.lstatSync(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } }
const fail = code => { const error = Error(code); error.discoveryCode = code; throw error; };
function within(root, file = '.') {
  if (typeof file !== 'string' || file.length > 4096 || file.includes('\0')) fail('outside_scope');
  const abs = path.resolve(root, file); let ancestor = abs;
  while (!exists(ancestor)) { const next = path.dirname(ancestor); if (next === ancestor) fail('outside_scope'); ancestor = next; }
  const real = fs.realpathSync(ancestor), base = fs.realpathSync(root);
  if (!(real === base || real.startsWith(base + path.sep)) || !(abs === base || abs.startsWith(base + path.sep))) fail('outside_scope');
  return abs;
}
export function runDiscoveryJob(config, job) {
  if (!plain(config) || !path.isAbsolute(config.sourceRoot) || !path.isAbsolute(config.workspace) || !plain(job) || typeof job.kind !== 'string') fail('invalid_request');
  const SKILLS = path.join(config.sourceRoot, 'skills'), WORKSPACE = config.workspace;
  function listSkills() {
    const found = []; let entries = 0;
    function walk(dir, prefix = '', trusted = false, depth = 0) {
      if (++entries > 4096 || depth > 12) fail('bound');
      if (!exists(dir)) return;
      try { if (!trusted) within(WORKSPACE, dir); else if (!fs.realpathSync(dir).startsWith(fs.realpathSync(SKILLS))) return; } catch (e) { if (e.discoveryCode === 'outside_scope') return; throw e; }
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (++entries > 4096) fail('bound');
        if (f.isSymbolicLink() || !f.isDirectory()) continue;
        const p = path.join(dir, f.name), file = path.join(p, 'SKILL.md');
        if (exists(file)) {
          try {
            if (!trusted) within(WORKSPACE, file); else if (!fs.realpathSync(file).startsWith(fs.realpathSync(SKILLS) + path.sep)) continue;
            const content = readBoundedTextFile(file).toString('utf8'), description = content.match(/^description:\s*(.+)$/m)?.[1] || '';
            found.push({ name: prefix + f.name, path: file, description });
            if (found.length > 256 || Buffer.byteLength(JSON.stringify(found)) > 1048576) fail('bound');
          } catch (e) { if (e.discoveryCode === 'bound') throw e; }
        } else if (prefix) walk(p, prefix + f.name + '/', trusted, depth + 1);
      }
    }
    walk(SKILLS, '', true); walk(path.join(WORKSPACE, '.agents/skills'), 'project/'); walk(path.join(WORKSPACE, '.claude/skills'), 'claude/'); return found;
  }
  if (job.kind === 'skills') return { items: listSkills() };
  if (job.kind === 'skill') {
    if (typeof job.name !== 'string' || !job.name || job.name.length > 512) fail('invalid_request');
    const matches = listSkills().filter(x => x.name === job.name); if (matches.length !== 1) fail('missing');
    return { skill: matches[0].name, content: readBoundedTextFile(matches[0].path).toString('utf8') };
  }
  if (['list_files', 'search_files', 'search_text'].includes(job.kind)) {
    const args = job.args ?? {}; if (!plain(args)) fail('invalid_request');
    const root = job.scope === 'requirements' ? config.referenceRoot : job.scope === 'workspace' ? WORKSPACE : null;
    if (!root) fail('outside_scope');
    if (job.kind === 'search_files') return searchFiles(root, args, config.discovery);
    if (job.kind === 'search_text') return searchText(root, args, config.discovery);
    const dir = within(root, args.path || '.');
    return fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200).map(e => ({ name: e.name, type: e.isSymbolicLink() ? 'symlink' : e.isDirectory() ? 'directory' : 'file' }));
  }
  if (job.kind === 'file') {
    const p = within(WORKSPACE, job.path || '.');
    if (fs.statSync(p).isDirectory()) { const entries = fs.readdirSync(p, { withFileTypes: true }).filter(e => !['.npm-cache', 'node_modules', '.git'].includes(e.name)); return { path: p, files: entries.slice(0, 1000).map(e => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' })), truncated: entries.length > 1000, directoryLimit: 1000 }; }
    const content = readBoundedTextFile(p).toString('utf8'); return { path: p, content: content.slice(0, 100000), truncated: content.length > 100000 };
  }
  fail('invalid_request');
}
