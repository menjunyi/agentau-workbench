"""Read or stop exactly one host-attested job. This is not model-executed code."""
import hashlib, json, os, pathlib, re, signal, stat, sys, time

def observed(pid):
    p = pathlib.Path('/proc') / str(pid)
    raw = (p / 'stat').read_text(); a = raw[raw.rfind(')') + 2:].split()
    return {'pid': pid, 'startTicks': a[19], 'pgid': int(a[2]), 'uid': p.stat().st_uid,
            'bootID': pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip(),
            'commandSHA256': hashlib.sha256((p / 'cmdline').read_bytes()).hexdigest(),
            'cwd': os.readlink(p / 'cwd'), 'state': a[0]}

def matches(expected, current):
    return all(expected.get(k) == current.get(k) for k in ('pid', 'startTicks', 'pgid', 'uid', 'bootID', 'commandSHA256', 'cwd')) and current['state'] not in ('Z', 'X')

def family(root):
    parents = {}
    for p in pathlib.Path('/proc').iterdir():
        if not p.name.isdigit(): continue
        try:
            raw = (p / 'stat').read_text(); a = raw[raw.rfind(')') + 2:].split()
            if p.stat().st_uid == 501: parents[int(p.name)] = int(a[1])
        except (OSError, ValueError): pass
    members = {root}
    while True:
        more = {p for p, parent in parents.items() if parent in members} - members
        if not more: return members
        members |= more

def preview_lease(root, port):
    listeners = set()
    for table in ('tcp', 'tcp6'):
        for line in pathlib.Path('/proc/net', table).read_text().splitlines()[1:]:
            a = line.split()
            if a[3] == '0A' and int(a[1].split(':')[1], 16) == port:
                listeners.add(a[9])
    owned = set(); owners = []; owner_identities = []
    for pid in family(root):
        found = False
        try:
            for fd in pathlib.Path('/proc', str(pid), 'fd').iterdir():
                try: target = os.readlink(fd)
                except OSError: continue
                if target.startswith('socket:[') and target[8:-1] in listeners:
                    owned.add(target[8:-1]); found = True
        except OSError: pass
        if found:
            owners.append(pid)
            try:
                current = observed(pid)
                owner_identities.append({key: current[key] for key in ('pid', 'startTicks', 'commandSHA256')})
            except OSError:
                return {'port': port, 'owned': False}
    owners.sort(); owner_identities.sort(key=lambda value: value['pid'])
    fingerprint = hashlib.sha256(json.dumps({'inodes': sorted(listeners), 'owners': owner_identities}, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    return {'port': port, 'owned': bool(listeners) and owned == listeners,
            'listenerPIDs': owners, 'listenerInodes': sorted(listeners), 'identitySHA256': fingerprint,
            'observedAtUnixMs': int(time.time() * 1000)}

def read_bounded(path, maximum):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid != 501 or st.st_size > maximum:
            raise RuntimeError('Unsafe controller output')
        os.lseek(fd, max(0, st.st_size - min(maximum, 30000)), os.SEEK_SET)
        return os.read(fd, min(maximum, 30000)).decode('utf-8', errors='replace')
    finally:
        os.close(fd)

def control(request):
    if request.get('action') not in ('status', 'stop', 'preview_lease') or not re.fullmatch(r'[a-f0-9-]{36}', request['id']):
        raise RuntimeError('Invalid controller request')
    for key in ('bindingSHA256', 'driverContractSHA256'):
        if not isinstance(request.get(key), str) or not re.fullmatch(r'[a-f0-9]{64}', request[key]):
            raise RuntimeError('Missing project-bound controller request')
    port = request.get('previewGuestPort')
    if type(port) is not int or not 1024 <= port <= 65535:
        raise RuntimeError('Invalid project preview port')
    expected = request['authority']
    if expected.get('uid') != 501 or not isinstance(expected.get('pid'), int) or expected['pid'] < 2:
        raise RuntimeError('Missing host-attested process identity')
    if request.get('control'):
        control_root = pathlib.Path(request['control'])
        if str(control_root.resolve()) != str(control_root) or not control_root.is_absolute():
            raise RuntimeError('Noncanonical control root')
        metadata = control_root / (request['id'] + '.identity.json')
        stored = json.loads(read_bounded(metadata, 32768))
        if stored.get('id') != request['id'] or stored.get('supervisor') != expected:
            # Host receipts omit the observational state field from the identity.
            if stored.get('id') != request['id'] or any(stored.get('supervisor', {}).get(k) != v for k, v in expected.items()):
                raise RuntimeError('Controller metadata identity mismatch')
        stamped = 'bindingSHA256' in stored or 'driverContractSHA256' in stored
        if stamped:
            if any(stored.get(k) != request[k] for k in ('bindingSHA256', 'driverContractSHA256')):
                raise RuntimeError('Controller metadata belongs to another project')
        elif request.get('legacyBindingAuthorized') is not True:
            raise RuntimeError('Legacy controller metadata has no owner-attested binding')
    elif request.get('legacyBindingAuthorized') is not True:
        raise RuntimeError('Unprotected job control requires explicit legacy evidence')
    try:
        current = observed(expected['pid'])
    except (FileNotFoundError, ProcessLookupError):
        current = None
    verified = current is not None and matches(expected, current)
    state = 'running' if verified else 'exited' if current is None or current.get('state') in ('Z', 'X') else 'identity_mismatch'
    if request['action'] == 'stop' and verified:
        fd = os.pidfd_open(expected['pid'])
        try:
            if not matches(expected, observed(expected['pid'])):
                raise RuntimeError('Process identity changed before stop')
            signal.pidfd_send_signal(fd, signal.SIGTERM)
        finally:
            os.close(fd)
        deadline = time.monotonic() + 3
        while time.monotonic() < deadline:
            try:
                again = observed(expected['pid'])
                if not matches(expected, again): break
            except (FileNotFoundError, ProcessLookupError): break
            time.sleep(0.05)
        try:
            alive = matches(expected, observed(expected['pid']))
        except (FileNotFoundError, ProcessLookupError):
            alive = False
        if alive:
            # Never escalate to KILL on the trusted supervisor: it must reap children.
            state = 'stop_unconfirmed'
        else:
            state = 'stopped'
    result = {'id': request['id'], 'bindingSHA256': request['bindingSHA256'], 'driverContractSHA256': request['driverContractSHA256'], 'status': state, 'verifiedIdentity': verified,
              'observedAtUnixMs': int(time.time() * 1000), 'authoritySource': 'host-attestation'}
    if request['action'] == 'preview_lease':
        result['previewLease'] = preview_lease(expected['pid'], port) if verified else {'port': port, 'owned': False}
    if request.get('control'):
        control = pathlib.Path(request['control'])
        if str(control.resolve()) != str(control) or not control.is_absolute():
            raise RuntimeError('Noncanonical control root')
        try: result['output'] = read_bounded(control / (request['id'] + '.log'), 1048576)
        except FileNotFoundError: result['output'] = ''
        try: result['completion'] = json.loads(read_bounded(control / (request['id'] + '.result.json'), 32768))
        except FileNotFoundError: pass
    return result

if __name__ == '__main__':
    try:
        print(json.dumps(control(json.loads(sys.argv[1])), separators=(',', ':')))
    except BaseException:
        print(json.dumps({'status': 'unknown', 'error': 'Trusted job identity or controller readback failed'}))
        sys.exit(78)
