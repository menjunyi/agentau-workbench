#!/usr/bin/env python3
"""Validate fixed project directories and publish their root-owned VM marker."""
import argparse
import hashlib
import json
import os
import re
import stat
import uuid

GUEST_UID = 501
DRIVER = 'lima-landlock-single-project-v1'
MARKER = '/etc/agentau-project-binding.json'
MAX_MARKER = 16384
MAX_RECEIPT = 262144
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


class ProvisionPathError(RuntimeError):
    pass


def reject(message):
    raise ProvisionPathError(message)


def strict_json(text):
    def pairs(items):
        value = {}
        for key, item in items:
            if key in value:
                reject('Duplicate JSON field')
            value[key] = item
        return value
    try:
        return json.loads(text, object_pairs_hook=pairs,
                          parse_constant=lambda _: reject('Non-finite JSON value'))
    except (ValueError, TypeError, UnicodeError):
        reject('Invalid JSON contract')


def absolute(value):
    if (not isinstance(value, str) or not value.startswith('/') or value == '/'
            or len(value.encode('utf8')) > 4096 or os.path.normpath(value) != value
            or any(ord(char) < 32 for char in value)
            or len(value.split('/')) > 128):
        reject('Invalid provision directory')
    return value


def contains(root, child):
    return root == child or child.startswith(root + '/')


def identity(value):
    return {'device': str(value.st_dev), 'inode': str(value.st_ino)}


def same_identity(a, b):
    return (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)


def stable(a, b):
    return (a.st_dev, a.st_ino, a.st_size, a.st_mtime_ns, a.st_ctime_ns) == (
        b.st_dev, b.st_ino, b.st_size, b.st_mtime_ns, b.st_ctime_ns)


class PinnedDirectories:
    def __init__(self, root='/'):
        self.nodes = {}
        fd = os.open(root, DIRECTORY_FLAGS)
        value = os.fstat(fd)
        self.nodes['/'] = {'fd': fd, 'stat': value, 'parent': None, 'name': None}
        self.created = set()

    def close(self):
        for node in reversed(list(self.nodes.values())):
            os.close(node['fd'])
        self.nodes.clear()

    def check(self):
        for name, node in self.nodes.items():
            value = os.fstat(node['fd'])
            if not stat.S_ISDIR(value.st_mode) or not same_identity(node['stat'], value):
                reject('A pinned directory changed')
            if node['parent'] is not None:
                try:
                    current = os.stat(node['name'], dir_fd=node['parent'], follow_symlinks=False)
                except OSError:
                    reject('A directory ancestor disappeared')
                if not stat.S_ISDIR(current.st_mode) or not same_identity(value, current):
                    reject('A directory ancestor changed')

    def walk(self, target, create=False, fchmod=os.fchmod):
        if target == '/':
            self.check()
            return self.nodes['/'], []
        parts = target.strip('/').split('/')
        current = '/'
        for index, item in enumerate(parts):
            parent = self.nodes[current]
            current = current.rstrip('/') + '/' + item
            self.check()
            if current in self.nodes:
                continue
            try:
                value = os.stat(item, dir_fd=parent['fd'], follow_symlinks=False)
            except FileNotFoundError:
                if not create:
                    rest = parts[index:]
                    missing, prefix = [], current.rsplit('/', 1)[0]
                    for part in rest:
                        prefix += '/' + part
                        missing.append(prefix)
                    return None, missing
                self.check()
                try:
                    os.mkdir(item, 0o700, dir_fd=parent['fd'])
                except FileExistsError:
                    reject('A missing directory was replaced before creation')
                value = os.stat(item, dir_fd=parent['fd'], follow_symlinks=False)
                self.created.add(current)
            if not stat.S_ISDIR(value.st_mode):
                reject('A provision path is a symlink or special file')
            fd = os.open(item, DIRECTORY_FLAGS, dir_fd=parent['fd'])
            opened = os.fstat(fd)
            if not same_identity(value, opened) or not stat.S_ISDIR(opened.st_mode):
                os.close(fd)
                reject('A directory changed while opening')
            self.nodes[current] = {'fd': fd, 'stat': opened, 'parent': parent['fd'], 'name': item}
            self.check()
            if current in self.created:
                self.check()
                fchmod(fd, 0o755)
                self.check()
        return self.nodes[current], []

    def snapshot(self):
        self.check()
        return [{'path': name, **identity(os.fstat(node['fd']))}
                for name, node in sorted(self.nodes.items())]


class ProvisionPaths:
    # Private injections support temporary fixtures only; the CLI fixes root,
    # marker, UID and privilege checks to the driver contract.
    def __init__(self, workspace, runtime_data, control_root, expected_marker_json,
                 *, _root='/', _require_root=None, _marker_uid=0,
                 _fchown=os.fchown, _fchmod=os.fchmod):
        check_root = _require_root or (lambda: os.geteuid() == 0)
        if check_root() is not True:
            reject('Root provisioning is required')
        self.paths = [absolute(workspace), absolute(runtime_data), absolute(control_root)]
        if not contains('/home/agentau/.local/share', runtime_data) or runtime_data == '/home/agentau/.local/share':
            reject('Runtime data must use the fixed guest data root')
        if not contains('/home/agentau/.agentau-harness-control', control_root):
            reject('Control data must use the fixed guest control root')
        if any(contains(a, b) or contains(b, a) for i, a in enumerate(self.paths) for b in self.paths[i + 1:]):
            reject('Provision directories must be disjoint')
        if not isinstance(expected_marker_json, str) or not 2 <= len(expected_marker_json.encode('utf8')) + 1 <= MAX_MARKER:
            reject('The marker contract exceeds its bound')
        marker = strict_json(expected_marker_json)
        keys = {'version', 'driverVersion', 'bindingSHA256', 'driverContractSHA256', 'instance',
                'workspace', 'guestUID', 'guestHome', 'origin'}
        if (not isinstance(marker, dict) or set(marker) != keys or type(marker['version']) is not int
                or marker['version'] != 1 or marker['driverVersion'] != DRIVER
                or type(marker['guestUID']) is not int or marker['guestUID'] != GUEST_UID
                or marker['guestHome'] != '/home/agentau' or marker['workspace'] != workspace
                or marker['origin'] not in {'new_profile', 'legacy_adoption'}
                or not isinstance(marker['instance'], str)
                or not re.fullmatch('[a-z0-9][a-z0-9-]{0,63}', marker['instance'])
                or any(not isinstance(marker[k], str) or not re.fullmatch('[a-f0-9]{64}', marker[k])
                       for k in ['bindingSHA256', 'driverContractSHA256'])):
            reject('The marker does not match the fixed driver contract')
        self.expected = expected_marker_json.encode('utf8') + b'\n'
        self.spec_sha = hashlib.sha256(json.dumps({'paths': self.paths,
            'markerSHA256': hashlib.sha256(self.expected).hexdigest()}, sort_keys=True).encode()).hexdigest()
        self.fs = PinnedDirectories(_root)
        self.marker_uid = _marker_uid
        self.fchown, self.fchmod = _fchown, _fchmod

    def close(self):
        self.fs.close()

    def marker(self):
        parent, missing = self.fs.walk('/etc')
        if missing:
            reject('The fixed marker parent is unavailable')
        parent_stat = os.fstat(parent['fd'])
        if parent_stat.st_uid != self.marker_uid or parent_stat.st_mode & 0o022:
            reject('The fixed marker parent is not root controlled')
        name = os.path.basename(MARKER)
        self.fs.check()
        try:
            before = os.stat(name, dir_fd=parent['fd'], follow_symlinks=False)
        except FileNotFoundError:
            return {'exists': False}
        if (not stat.S_ISREG(before.st_mode) or before.st_nlink != 1
                or before.st_uid != self.marker_uid or before.st_mode & 0o022
                or not 2 <= before.st_size <= MAX_MARKER):
            reject('The existing marker is not a safe root-owned regular file')
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent['fd'])
        try:
            opened = os.fstat(fd)
            if not stable(before, opened) or not stat.S_ISREG(opened.st_mode) or opened.st_nlink != 1:
                reject('The marker changed while opening')
            chunks, remaining = [], opened.st_size
            while remaining:
                self.fs.check()
                part = os.read(fd, min(65536, remaining))
                if not part:
                    reject('The marker changed during its bounded read')
                chunks.append(part)
                remaining -= len(part)
            self.fs.check()
            after = os.stat(name, dir_fd=parent['fd'], follow_symlinks=False)
            if not stable(opened, os.fstat(fd)) or not stable(opened, after):
                reject('The marker changed during its bounded read')
            raw = b''.join(chunks)
            if raw != self.expected:
                reject('The existing marker belongs to a different exact contract')
            return {'exists': True, **identity(opened), 'bytes': len(raw),
                    'sha256': hashlib.sha256(raw).hexdigest()}
        finally:
            os.close(fd)

    def capture(self, phase):
        missing = set()
        for target in self.paths:
            node, absent = self.fs.walk(target)
            missing.update(absent)
            if node is not None and target not in self.fs.created and os.fstat(node['fd']).st_uid != GUEST_UID:
                reject('An existing project leaf must already belong to UID501')
        marker = self.marker()
        result = {'version': 1, 'specSHA256': self.spec_sha, 'phase': phase,
                  'directories': self.fs.snapshot(), 'absent': sorted(missing), 'marker': marker}
        if len(json.dumps(result, separators=(',', ':')).encode('utf8')) > MAX_RECEIPT:
            reject('The provision receipt exceeds its bound')
        return result

    def verify(self, receipt, expected_phase):
        if (not isinstance(receipt, dict) or set(receipt) != {'version', 'specSHA256', 'phase', 'directories', 'absent', 'marker'}
                or receipt.get('version') != 1 or receipt.get('phase') != expected_phase
                or receipt.get('specSHA256') != self.spec_sha):
            reject('The provision receipt does not match this phase and contract')
        rows = receipt['directories']
        if (not isinstance(rows, list) or not 1 <= len(rows) <= 512
                or len({row.get('path') for row in rows if isinstance(row, dict)}) != len(rows)):
            reject('Invalid inherited directory receipt')
        # Check the original ancestors before reading even the fixed marker.
        # Rebuilding a fresh chain first would inspect a replaced directory.
        for row in rows:
            if (not isinstance(row, dict) or set(row) != {'path', 'device', 'inode'}
                    or not all(isinstance(row[k], str) for k in row)):
                reject('Invalid inherited directory receipt')
            target = row['path']
            if target != '/':
                absolute(target)
            node, missing = self.fs.walk(target)
            if missing or identity(os.fstat(node['fd'])) != {k: row[k] for k in ['device', 'inode']}:
                reject('An original provision ancestor changed before access')
        self.fs.check()
        current = self.capture(expected_phase)
        if current != receipt:
            reject('An original provision ancestor, leaf or marker changed')

    def preflight(self):
        return self.capture('preflight')

    def prepare(self, receipt):
        self.verify(receipt, 'preflight')
        for target, mode in zip(self.paths, [0o755, 0o700, 0o700]):
            node, _ = self.fs.walk(target, True, self.fchmod)
            self.fs.check()
            self.fchown(node['fd'], GUEST_UID, -1)
            self.fs.check()
            self.fchmod(node['fd'], mode)
            self.fs.check()
        return self.capture('prepared')

    def commit(self, receipt):
        self.verify(receipt, 'prepared')
        for target, mode in zip(self.paths, [0o755, 0o700, 0o700]):
            node, _ = self.fs.walk(target)
            value = os.fstat(node['fd'])
            if value.st_uid != GUEST_UID or stat.S_IMODE(value.st_mode) != mode:
                reject('A prepared project leaf changed owner or mode')
        if receipt['marker']['exists']:
            return self.capture('committed')
        parent = self.fs.nodes['/etc']['fd']
        name = '.agentau-project-binding-' + uuid.uuid4().hex
        fd, owned = None, None
        try:
            self.fs.check()
            fd = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600, dir_fd=parent)
            owned = os.fstat(fd)
            offset = 0
            while offset < len(self.expected):
                self.fs.check()
                written = os.write(fd, self.expected[offset:])
                if written <= 0:
                    reject('The complete marker could not be written')
                offset += written
            self.fs.check()
            self.fchown(fd, 0, -1)
            self.fs.check()
            self.fchmod(fd, 0o444)
            os.fsync(fd)
            self.fs.check()
            actual = os.stat(name, dir_fd=parent, follow_symlinks=False)
            if not stat.S_ISREG(actual.st_mode) or actual.st_nlink != 1 or not same_identity(owned, actual):
                reject('The prepared marker changed')
            # link() is an atomic, no-replace publication under the pinned root directory.
            os.link(name, os.path.basename(MARKER), src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        finally:
            if fd is not None:
                try:
                    current = os.stat(name, dir_fd=parent, follow_symlinks=False)
                    if owned is not None and same_identity(owned, current):
                        os.unlink(name, dir_fd=parent)
                except FileNotFoundError:
                    pass
                os.close(fd)
        return self.capture('committed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase', choices=['preflight', 'prepare', 'commit'])
    parser.add_argument('--workspace', required=True)
    parser.add_argument('--runtime-data', required=True)
    parser.add_argument('--control-root', required=True)
    parser.add_argument('--expected-marker-json', required=True)
    parser.add_argument('--receipt-json')
    args = parser.parse_args()
    if (args.phase == 'preflight') != (args.receipt_json is None):
        reject('Only prepare and commit require a prior receipt')
    if args.receipt_json is not None and len(args.receipt_json.encode('utf8')) > MAX_RECEIPT:
        reject('The prior receipt exceeds its bound')
    selected = ProvisionPaths(args.workspace, args.runtime_data, args.control_root, args.expected_marker_json)
    try:
        result = selected.preflight() if args.phase == 'preflight' else getattr(selected, args.phase)(strict_json(args.receipt_json))
        print(json.dumps(result, separators=(',', ':')))
    finally:
        selected.close()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print('Provision path validation failed: ' + type(error).__name__, file=__import__('sys').stderr)
        raise SystemExit(1)
