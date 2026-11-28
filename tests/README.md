# Standard verification fixtures

`npm test` selects eleven files containing 55 cases. Run it from a reviewed, source-only checkout on macOS with Node 22 or later, npm, Python 3 and Bash. No package installation, VM, API credential or native helper is required. `test:vm` and `test:legacy-audit` are separate commands and are not selected by `npm test`.

Runtime, file-security, permission and server tests create a short owner-private temporary project profile and validate/render that profile. They copy code into a disposable source tree and substitute only that copy's startup OS-attestation/binding boundary. Actual config, tools, runtime, provider serializer and server handlers execute. The separate explicit-profile contract suite verifies the real startup/binding boundary; these fixtures do not establish real VM or native acceptance.

Bootstrap, service staging and recovery run actual Python sources with fake contract, reservation, activation, dependency, process and credential boundaries. Fake SSM records and inherited pipe values contain synthetic markers. The FD startup exclusion case inspects only its own newly created fake-key process. It fails with an explicit unavailable message outside macOS instead of reporting a substitute as passed.

The four server race tests use private Unix HTTP sockets. They inject the configured `localPort` value at the synthetic socket boundary so the actual handler can distinguish the UI and gateway. They open no TCP listener and never contact a configured controller. Provider requests are mocked. The tests preserve partial-body synchronization, abort cleanup, request counters and exact split-UTF8 persistence.

Provisioning tests render a selected fixture profile, redirect writable system paths into temp and mock system/package/network commands. Only the trusted path-helper phase boundary returns synthetic receipts; separate helper tests cover real path/marker checks. Failed package installation, failed watchdog and final resolver/firewall restoration assertions remain part of this standard suite.

Two compaction cases intentionally follow the deterministic controller contract. They verify mutual exclusion/Stop preservation, exact human retention, zero summary-model usage and budget refusal without replacing original messages. They no longer inject or wait for a summary-provider response.

All fixture imports resolve relative to the shipped harness. No `.local/candidates` path, installed state, actual product tree, production profile, credential reference or helper bundle is needed. These unit and mocked integration checks supplement normal UI and actual isolated-project acceptance.
