"""Trusted host-inlined runner. GUARD_SOURCE is supplied by the host package."""
import ctypes, errno, hashlib, json, os, pathlib, re, selectors, signal, stat, sys, time

PREFIX = 'AGENTAU_JOB_READY:'
PR_SET_CHILD_SUBREAPER = 36
PR_SET_PDEATHSIG = 1
STOPPING = False
MAX_LOG = 1048576
class ProtectionNotReady(RuntimeError):
    pass

def identity(pid):
    p = pathlib.Path('/proc') / str(pid)
    raw = (p / 'stat').read_text()
    a = raw[raw.rfind(')') + 2:].split()
    return {'pid': pid, 'startTicks': a[19], 'pgid': int(a[2]),
            'uid': p.stat().st_uid, 'bootID': pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
            'commandSHA256': hashlib.sha256((p / 'cmdline').read_bytes()).hexdigest(),
            'cwd': os.readlink(p / 'cwd'), 'state': a[0]}

def checked_directory(path):
    p = pathlib.Path(path)
    if not p.is_absolute() or str(p.resolve()) != str(p):
        raise RuntimeError('Noncanonical controller directory')
    # The parent chain is trusted HOME, not a project or temporary directory.
    for a in [*reversed(p.parents), p]:
        if a.exists():
            s = a.lstat()
            sticky_system_temporary = s.st_uid == 0 and bool(s.st_mode & stat.S_ISVTX)
            if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or ((s.st_mode & 0o022) and not sticky_system_temporary):
                raise RuntimeError('Unsafe controller directory chain')
        else:
            a.mkdir(mode=0o700)
    if p.stat().st_uid != os.getuid():
        raise RuntimeError('Controller directory owner mismatch')
    return p

def write_new(path, value):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        data = (json.dumps(value, separators=(',', ':')) + '\n').encode()
        while data:
            n = os.write(fd, data)
            data = data[n:]
        os.fsync(fd)
    finally:
        os.close(fd)

def process_family(root):
    parents = {}
    for p in pathlib.Path('/proc').iterdir():
        if not p.name.isdigit():
            continue
        try:
            if p.stat().st_uid != os.getuid():
                continue
            text = (p / 'stat').read_text()
            a = text[text.rfind(')') + 2:].split()
            parents[int(p.name)] = int(a[1])
        except (OSError, ValueError):
            continue
    family = {root}
    while True:
        added = {pid for pid, parent in parents.items() if parent in family} - family
        if not added:
            return family - {root}
        family |= added

def signal_family(root, sig):
    # A pidfd remains bound to one process, including across PID reuse.
    for pid in process_family(root):
        try:
            fd = os.pidfd_open(pid)
            try:
                # Recheck ancestry after opening the stable process descriptor.
                if pid in process_family(root):
                    signal.pidfd_send_signal(fd, sig)
            finally:
                os.close(fd)
        except ProcessLookupError:
            pass

def request_stop(_sig, _frame):
    global STOPPING
    STOPPING = True

def serve(policy, command, readiness_fd):
    global STOPPING
    STOPPING = False
    if not re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}', policy['id']):
        raise RuntimeError('Invalid job identity')
    if os.getuid() != 501 or not sys.flags.isolated or not sys.flags.no_site:
        raise RuntimeError('Isolated trusted startup is required')
    guard = {'__name__': 'agentau_guard'}
    exec(compile(GUARD_SOURCE, '<trusted-landlock-guard>', 'exec'), guard)
    guard['validate_policy'](policy)
    guard['verify_project_marker'](policy)
    control = checked_directory(policy['control'])
    for root in (policy['workspace'], policy['temporary'], policy['runtimeData']):
        if os.path.commonpath([str(control), root]) == root:
            raise RuntimeError('Controller metadata overlaps payload write roots')
    os.umask(0o077)
    os.chdir(policy['workspace'])
    c = ctypes.CDLL(None, use_errno=True)
    if c.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise RuntimeError('Child supervision unavailable')
    if not hasattr(os, 'pidfd_open') or not hasattr(signal, 'pidfd_send_signal'):
        raise RuntimeError('Stable process descriptors unavailable')
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, request_stop)
    guard['verify_baseline'](policy['startupBaseline'])
    out_r, out_w = os.pipe2(os.O_CLOEXEC)
    ready_r, ready_w = os.pipe2(os.O_CLOEXEC)
    gate_r, gate_w = os.pipe2(os.O_CLOEXEC)
    child = os.fork()
    if child == 0:
        try:
            for fd in (out_r, ready_r, gate_w, readiness_fd):
                if fd > 2:
                    os.close(fd)
            os.setsid()
            if c.prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0) != 0:
                os._exit(78)
            os.dup2(out_w, 1); os.dup2(out_w, 2)
            guard['enforce'](policy)
            os.write(ready_w, b'R'); os.close(ready_w)
            if os.read(gate_r, 1) != b'G':
                os._exit(78)
            os.close(gate_r)
            for name in os.listdir('/proc/self/fd'):
                fd = int(name)
                if fd > 2:
                    try: os.close(fd)
                    except OSError: pass
            os.execv('/bin/bash', ['/bin/bash', '--noprofile', '--norc', '-c', command])
        except BaseException:
            os.write(2, b'AgentAU execution protection failed; payload was not executed.\n')
            os._exit(78)
    os.close(out_w); os.close(ready_w); os.close(gate_r)
    wait_ready = selectors.DefaultSelector(); wait_ready.register(ready_r, selectors.EVENT_READ)
    if not wait_ready.select(5) or os.read(ready_r, 1) != b'R':
        os.close(gate_w)
        signal_family(os.getpid(), signal.SIGKILL)
        raise ProtectionNotReady('Trusted payload protection did not become ready')
    wait_ready.close(); os.close(ready_r)
    record = {'version': 1, 'id': policy['id'], 'mode': policy['mode'], 'enforcedBeforeReady': True,
              'bindingSHA256': policy['bindingSHA256'], 'driverContractSHA256': policy['driverContractSHA256'],
              'profileSHA256': policy['profileSHA256'], 'supervisor': identity(os.getpid()), 'payload': identity(child),
              'guardSHA256': hashlib.sha256(GUARD_SOURCE.encode()).hexdigest(),
              'policySHA256': hashlib.sha256(json.dumps(policy, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()}
    write_new(control / (policy['id'] + '.identity.json'), record)
    os.write(readiness_fd, (PREFIX + json.dumps(record, separators=(',', ':')) + '\n').encode())
    if readiness_fd > 2: os.close(readiness_fd)
    os.write(gate_w, b'G'); os.close(gate_w)
    logfd = os.open(control / (policy['id'] + '.log'), os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    os.set_blocking(out_r, False)
    selector = selectors.DefaultSelector(); selector.register(out_r, selectors.EVENT_READ)
    started = time.monotonic(); output = b''; exit_code = None; reason = 'exited'; stop_started = None
    try:
        while True:
            if policy['mode'] == 'foreground' and time.monotonic() - started >= policy['timeout']:
                STOPPING = True; reason = 'timeout'
            if STOPPING and stop_started is None:
                stop_started = time.monotonic()
                if reason != 'timeout': reason = 'stopped'
                signal_family(os.getpid(), signal.SIGTERM)
            if stop_started is not None and time.monotonic() - stop_started >= 0.5:
                signal_family(os.getpid(), signal.SIGKILL)
            for _key, _events in selector.select(0.05):
                chunk = os.read(out_r, 32768)
                if chunk:
                    output = (output + chunk)[-MAX_LOG:]
                    os.lseek(logfd, 0, os.SEEK_SET); os.write(logfd, output); os.ftruncate(logfd, len(output))
                    if policy['mode'] == 'foreground':
                        try: os.write(1, chunk)
                        except BrokenPipeError: STOPPING = True
            while True:
                try: pid, result = os.waitpid(-1, os.WNOHANG)
                except ChildProcessError: pid = 0
                if pid == 0: break
                if pid == child:
                    exit_code = os.waitstatus_to_exitcode(result)
            if exit_code is not None:
                remaining = process_family(os.getpid())
                if not remaining: break
                # Foreground '&' is not a persistent background-job API.
                STOPPING = True
        status = {'id': policy['id'], 'bindingSHA256': policy['bindingSHA256'], 'driverContractSHA256': policy['driverContractSHA256'], 'exitCode': exit_code, 'reason': reason,
                  'finishedAtUnixMs': int(time.time() * 1000), 'remainingDescendants': 0}
        write_new(control / (policy['id'] + '.result.json'), status)
        return exit_code if exit_code is not None and exit_code >= 0 else 1
    finally:
        signal_family(os.getpid(), signal.SIGKILL)
        selector.close(); os.close(out_r); os.close(logfd)

def main():
    try:
        policy = json.loads(sys.argv[1]); command = sys.argv[2]
        if policy['mode'] == 'background':
            read_fd, write_fd = os.pipe2(os.O_CLOEXEC)
            pid = os.fork()
            if pid:
                os.close(write_fd)
                s = selectors.DefaultSelector(); s.register(read_fd, selectors.EVENT_READ)
                if not s.select(8): raise RuntimeError('Background handshake timed out')
                line = b''
                while not line.endswith(b'\n') and len(line) < 32768:
                    chunk = os.read(read_fd, 32768 - len(line))
                    if not chunk: break
                    line += chunk
                os.close(read_fd); s.close()
                if not line.startswith(PREFIX.encode()) or not line.endswith(b'\n'):
                    raise RuntimeError('Background identity was not received')
                os.write(1, line)
                return 0
            os.close(read_fd); os.setsid()
            # The detached supervisor holds only pipes, never the SSH channel.
            devnull = os.open('/dev/null', os.O_RDWR)
            for fd in (0, 1, 2): os.dup2(devnull, fd)
            if devnull > 2: os.close(devnull)
            os._exit(serve(policy, command, write_fd))
        return serve(policy, command, 1)
    except ProtectionNotReady:
        print('AgentAU execution protection did not become ready; the payload was not executed.', file=sys.stderr)
        return 78
    except BaseException:
        print('Trusted AgentAU job startup failed; no success is inferred.', file=sys.stderr)
        return 78

if __name__ == '__main__':
    sys.exit(main())
