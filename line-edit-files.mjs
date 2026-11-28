import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { lineSnapshot, planLineReplacement } from "./line-edit.mjs";
const MAX_BYTES = 2 * 1024 * 1024;
function failure(code, message) { const error = new Error(message); error.code = code; return error; }
const same = (a, b) => ["dev", "ino", "size", "mtimeNs", "ctimeNs"].every((key) => a[key] === b[key]);
const inode = (a, b) => a.dev === b.dev && a.ino === b.ino;
function readHandle(io, fd) {
  const before = io.fstatSync(fd, { bigint: true });
  if (!before.isFile() || before.size > BigInt(MAX_BYTES) || before.nlink !== 1n) throw failure("INVALID_EDIT_SOURCE", "Use a single-link regular UTF-8 project file up to 2 MiB");
  const content = Buffer.alloc(Number(before.size)); let offset = 0;
  while (offset < content.length) { const count = io.readSync(fd, content, offset, content.length - offset, offset); if (!count) throw failure("STALE_SOURCE", "The file changed while reading; read it again before editing"); offset += count; }
  const after = io.fstatSync(fd, { bigint: true });
  if (!same(before, after)) throw failure("STALE_SOURCE", "The file changed while reading; read it again before editing");
  lineSnapshot(content);
  return { content, stat: after };
}
export function readBoundedTextFile(file, { io = fs } = {}) {
  let fd;
  try {
    fd = io.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    return readHandle(io, fd).content;
  } catch (error) {
    if (error?.code === "STALE_SOURCE") throw failure("STALE_SOURCE", "The text file changed while reading; request a fresh snapshot");
    throw failure("INVALID_READ_SOURCE", "Read only a single-link regular UTF-8 text file up to 2 MiB; links, special files and unreadable sources are unavailable");
  } finally {
    if (fd !== undefined) try { io.closeSync(fd); } catch {}
  }
}
export function createLineEditor(workspace, { io = fs } = {}) {
  if (typeof workspace !== "string" || !path.isAbsolute(workspace)) throw failure("INVALID_EDIT_ROOT", "A fixed absolute project root is required");
  if (workspace !== path.normalize(workspace)) throw failure("INVALID_EDIT_ROOT", "The configured project root must be normalized before creating the editor");
  // Validate the original configured spelling before resolving it. Otherwise a
  // symlink in that spelling would silently authorize a different root.
  const chain = [];
  let component = path.parse(workspace).root;
  for (const part of ["", ...workspace.slice(component.length).split(path.sep).filter(Boolean)]) {
    if (part) component = path.join(component, part);
    const st = io.lstatSync(component, { bigint: true });
    if (st.isSymbolicLink() || !st.isDirectory()) throw failure("INVALID_EDIT_ROOT", "Every component of the fixed project root must be a real directory");
    chain.push({ path: component, dev: st.dev, ino: st.ino });
  }
  const root = io.realpathSync(workspace);
  if (root !== workspace) throw failure("INVALID_EDIT_ROOT", "The configured project root must already be canonical");
  function verifyRootChain() {
    for (const original of chain) {
      const st = io.lstatSync(original.path, { bigint: true });
      if (st.isSymbolicLink() || !st.isDirectory() || !inode(st, original)) throw failure("EDIT_ROOT_CHANGED", "A configured project ancestor changed; the edit was refused");
    }
    if (io.realpathSync(workspace) !== root) throw failure("EDIT_ROOT_CHANGED", "The configured project root changed");
  }
  function scoped(file, finalKind = "file") {
    if (typeof file !== "string" || !file || file.includes("\0")) throw failure("OUTSIDE_EDIT_SCOPE", "Use an existing file inside the configured project");
    const target = path.resolve(root, file);
    if (!target.startsWith(root + path.sep)) throw failure("OUTSIDE_EDIT_SCOPE", "Line edits are limited to the configured project");
    const parts = path.relative(root, target).split(path.sep); let current = root;
    verifyRootChain();
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      const st = io.lstatSync(current, { bigint: true });
      if (st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : finalKind === "directory" ? !st.isDirectory() : !st.isFile())) throw failure("UNSAFE_EDIT_PATH", "Line edits reject symlinks and non-regular paths");
    }
    return target;
  }
  return function replaceLines(args) {
    let sourceFD, temporaryFD, temporary, scratch, scratchStat, temporaryStat, committed = false, commitAttempted = false, scratchCreated = false, result;
    let pendingError;
    try {
      const target = scoped(args?.path);
      sourceFD = io.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const snapshot = readHandle(io, sourceFD);
      if (!(snapshot.stat.mode & 0o200n)) throw failure("READ_ONLY_EDIT_SOURCE", "The original file is not owner-writable");
      const plan = planLineReplacement(snapshot.content, args);
      if (plan.no_change) return { path: target, saved: false, no_change: true, sha256: plan.sha256, rangeSHA256: plan.rangeSHA256 };
      scratch = path.join(path.dirname(target), ".agentau-edit-" + crypto.randomUUID());
      io.mkdirSync(scratch, { mode: 0o700 });
      scratchCreated = true;
      scratchStat = io.lstatSync(scratch, { bigint: true });
      scoped(scratch, "directory");
      if ((scratchStat.mode & 0o077n) !== 0n || !scratchStat.isDirectory()) throw failure("UNSAFE_EDIT_TEMPORARY", "The private edit directory could not be secured");
      temporary = path.join(scratch, "replacement");
      temporaryFD = io.openSync(temporary, fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      temporaryStat = io.fstatSync(temporaryFD, { bigint: true });
      let offset = 0;
      while (offset < plan.output.length) { const count = io.writeSync(temporaryFD, plan.output, offset, plan.output.length - offset, offset); if (!count) throw failure("EDIT_WRITE_FAILED", "The private replacement could not be written"); offset += count; }
      io.fsyncSync(temporaryFD);
      const written = readHandle(io, temporaryFD);
      if (!written.content.equals(plan.output)) throw failure("EDIT_WRITE_FAILED", "Private replacement readback did not match the intended bytes");
      scoped(target); scoped(scratch, "directory"); scoped(temporary);
      if (!inode(io.lstatSync(scratch, { bigint: true }), scratchStat) || !inode(io.lstatSync(temporary, { bigint: true }), temporaryStat)) throw failure("UNSAFE_EDIT_TEMPORARY", "The private replacement identity changed");
      const now = readHandle(io, sourceFD), targetNow = io.lstatSync(target, { bigint: true });
      if (!same(snapshot.stat, now.stat) || !inode(targetNow, snapshot.stat) || !now.content.equals(snapshot.content)) throw failure("STALE_SOURCE", "The file changed before commit; its newer version was preserved");
      // Preserve permissions inside a private 0700 directory; there is no public temporary file.
      io.fchmodSync(temporaryFD, Number(snapshot.stat.mode & 0o777n));
      commitAttempted = true;
      io.renameSync(temporary, target);
      committed = true;
      result = { path: target, saved: true, no_change: false, previousSHA256: plan.original.sha256, sha256: plan.sha256, bytes: plan.bytes, start_line: plan.start_line, end_line: plan.end_line, removedLines: plan.removedLines, insertedLines: plan.insertedLines, rangeSHA256: plan.rangeSHA256, verification: "replacement_bytes_read_back_before_atomic_rename" };
    } catch (error) {
      pendingError = commitAttempted
        ? failure("EDIT_COMMIT_UNCERTAIN", "The atomic edit commit could not be confirmed; inspect the current file and SHA before retrying. Do not automatically replay the edit")
        : failure(["OUTSIDE_EDIT_SCOPE", "INVALID_EDIT_ROOT", "INVALID_EDIT_SOURCE", "STALE_SOURCE", "EXPECTED_SHA_REQUIRED", "INVALID_RANGE", "INVALID_REPLACEMENT", "DUPLICATE_FILE_BOM", "INVALID_NEWLINE_STYLE", "MIXED_SELECTED_NEWLINES", "RANGE_MISMATCH", "REPLACEMENT_TOO_LARGE", "OUTPUT_TOO_LARGE", "INVALID_SOURCE", "READ_ONLY_EDIT_SOURCE", "UNSAFE_EDIT_PATH", "EDIT_ROOT_CHANGED", "UNSAFE_EDIT_TEMPORARY", "EDIT_WRITE_FAILED"].includes(error?.code) ? error.code : "EDIT_IO_FAILED", "The version-guarded edit stopped before atomic commit; read the source/version and resolve the error before retrying");
    } finally {
      for (const fd of [temporaryFD, sourceFD]) if (fd !== undefined) try { io.closeSync(fd); } catch {}
      let cleanupPending = scratchCreated && !scratchStat;
      if (scratch && scratchStat) {
        try {
          scoped(scratch, "directory");
          if (!inode(io.lstatSync(scratch, { bigint: true }), scratchStat)) throw Error();
          if (!committed && temporary && io.existsSync(temporary)) {
            const current = io.lstatSync(temporary, { bigint: true });
            if (!temporaryStat || current.isSymbolicLink() || !inode(current, temporaryStat)) throw Error();
            io.unlinkSync(temporary);
          }
          io.rmdirSync(scratch);
        } catch { cleanupPending = true; }
      }
      if (cleanupPending) {
        if (pendingError) pendingError.cleanupPending = true;
        if (result) result.cleanupPending = true;
      }
    }
    if (pendingError) throw pendingError;
    return result;
  };
}
