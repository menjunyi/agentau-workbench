import fs from "node:fs";
import path from "node:path";
const mandatoryOmissions = [
  ".git",
  ".agentau",
  ".npm-cache",
  "node_modules",
];
function contained(root, target) {
  const base = fs.realpathSync(root),
    resolved = path.resolve(root, target || ".");
  if (resolved !== base && !resolved.startsWith(base + path.sep))
    throw Error("Search path is outside the selected scope");
  const real = fs.realpathSync(resolved);
  if (real !== base && !real.startsWith(base + path.sep))
    throw Error("Search symlink leaves the selected scope");
  return real;
}
function inventory(root, start, options = {}) {
  const names = options.omitDirectoryNames || [];
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(name) || name === '.' || name === '..')) throw Error('Invalid configured discovery omissions');
  const omitted = new Set([...mandatoryOmissions, ...names]);
  const files = [],
    skipped = { links: 0, large: 0, depth: 0, fileLimit: 0, binary: 0 };
  function walk(dir, depth) {
    if (depth > 12) {
      skipped.depth++;
      return;
    }
    for (const item of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      if (files.length >= 1000) {
        skipped.fileLimit++;
        return;
      }
      if (item.isSymbolicLink()) {
        skipped.links++;
        continue;
      }
      if (item.isDirectory()) {
        if (!omitted.has(item.name)) walk(path.join(dir, item.name), depth + 1);
      } else if (item.isFile()) files.push(path.join(dir, item.name));
    }
  }
  const first = contained(root, start);
  if (fs.statSync(first).isDirectory()) walk(first, 0);
  else files.push(first);
  return { files, skipped };
}
export function searchFiles(root, args = {}, options = {}) {
  const { files, skipped } = inventory(root, args.path || ".", options),
    needle = String(args.name_contains || ""),
    limit = Math.max(1, Math.min(args.max_results || 100, 200));
  const found = files.filter((file) =>
    path.relative(root, file).includes(needle),
  );
  return {
    scopeRoot: root,
    matches: found
      .slice(0, limit)
      .map((file) => ({ path: file, relativePath: path.relative(root, file) })),
    totalMatches: found.length,
    truncated: found.length > limit || skipped.fileLimit > 0,
    skipped,
  };
}
export function searchText(root, args = {}, options = {}) {
  if (typeof args.query !== "string" || !args.query || args.query.length > 500)
    throw Error("query must be a literal string of 1–500 characters");
  const { files, skipped } = inventory(root, args.path || ".", options),
    limit = Math.max(1, Math.min(args.max_results || 50, 150)),
    context = Math.max(0, Math.min(args.context_lines ?? 1, 3));
  const needle =
    args.case_sensitive === false ? args.query.toLowerCase() : args.query;
  const matches = [];
  let bytes = 0,
    scannedFiles = 0,
    truncated = false;
  outer: for (const file of files) {
    const stat = fs.statSync(file);
    if (stat.size > 2000000) {
      skipped.large++;
      continue;
    }
    if (bytes + stat.size > 8000000) {
      truncated = true;
      break;
    }
    const buffer = fs.readFileSync(file);
    bytes += buffer.length;
    if (buffer.includes(0)) {
      skipped.binary++;
      continue;
    }
    scannedFiles++;
    const lines = buffer.toString("utf8").split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i],
        haystack = args.case_sensitive === false ? line.toLowerCase() : line;
      if (!haystack.includes(needle)) continue;
      if (matches.length >= limit) {
        truncated = true;
        break outer;
      }
      const start = Math.max(0, i - context),
        end = Math.min(lines.length, i + context + 1);
      matches.push({
        path: file,
        relativePath: path.relative(root, file),
        line: i + 1,
        text: line.slice(0, 4000),
        context: lines
          .slice(start, end)
          .map((text, j) => ({
            line: start + j + 1,
            text: text.slice(0, 4000),
          })),
        lineTruncated: line.length > 4000,
      });
    }
  }
  return {
    scopeRoot: root,
    query: args.query,
    matches,
    scannedFiles,
    scannedBytes: bytes,
    truncated: truncated || skipped.fileLimit > 0,
    skipped,
  };
}
