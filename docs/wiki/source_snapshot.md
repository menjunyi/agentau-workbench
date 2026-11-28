# Source snapshot and documentation scope

Selected completed guides were generated with CodeWiki on 2026-11-28 against source commit `e0eb9b571d09aa0d62415b65c4d4342236a934ae`. Installation, platform guidance and acceptance evidence were reconciled against tested Windows release source `19d5f63ba16e1d13212bbc65aec725d3f079359c`. The extended whole-repository expansion was stopped; this export contains the completed installation, profile, session, transport, recovery and desktop guides listed in the index. It does not claim exhaustive source documentation.

The fingerprints below identify application and acceptance-harness files at the tested Windows source commit. The current documentation-only reconciliation leaves those files unchanged. Runtime/session, model, compaction and recovery implementation files retain their earlier fingerprints and review scope; the new Windows route does not add controller-restart, compaction or recovery acceptance. Compare current source before relying on a guide. No personal source, key, runtime state or generation logs are included. The original import hashes in `docs/source-provenance.json` remain historical provenance.

## Executed evidence

The [acceptance record](../acceptance.md) records two real clean VM provisions on Apple Silicon, normal browser/provider code creation and modification, reload persistence and the successful five-job CI run. It distinguishes the initial installation correction from the subsequent clean first-run success.

[Windows WSL2 run 46140373472](https://github.com/menjunyi/agentau-workbench/actions/runs/46140373472) additionally passed a complete Windows Server 2025 x64 installation, real-provider code edit, eight VM tests, 26 independent behavior cases, model-driven native desktop actions, reload persistence and cleanup. The [WSL2 record](../wsl2-acceptance.md) links the artifact and recording, source hashes, rejected observation attempts and remaining device limits.

## Desktop module review

Linux X11 and native Windows fixture checks passed in [CI run 46135393056](https://github.com/menjunyi/agentau-workbench/actions/runs/46135393056). Common schema/permit checks, screenshot capture, native accessibility metadata, input and resulting state are distinct evidence. The later full Windows WSL2 route exercised model image analysis and native actions on one owned neutral fixture; it accepted three analyses and rejected four invalid analysis attempts. These results do not establish arbitrary application compatibility, physical Windows 11 deployment, multiple-monitor input or model-driven Linux/macOS desktop acceptance. See [desktop prerequisites](../../desktop/README.md) and the [acceptance limits](../acceptance.md#platform-limits).

The desktop entry points and Stop/revocation behavior were reviewed against source. Linux uses an owner-local Python venv with system AT-SPI packages. Windows uses its native Python backend called from WSL2. macOS retains the signed helper path.

Mermaid diagrams were reviewed textually; no dedicated Mermaid renderer was run. Repository-relative Markdown destinations were checked after reconciliation.

## Source fingerprints

| Source | SHA-256 |
| --- | --- |
| [scripts/setup.mjs](../../scripts/setup.mjs) | `c7f71a195d5f09a68e657ff289bae5c6df4e2feca2b5cfd193f5904888d767e7` |
| [bootstrap.py](../../bootstrap.py) | `ed5fe256d4025e578b73969fd00c766d54539d3f6e2713377c577c8d672b9e57` |
| [scripts/start.py](../../scripts/start.py) | `981f8f4cc4c11b49571e1bd340060b4d1fc426d35bcb7ab739e0cd8815528e2b` |
| [project-profile.mjs](../../project-profile.mjs) | `34eedb7e3e7a93030fb3738130e00d48c89c1a0e844f70cf0b3fbdccf63e5c34` |
| [project-binding.mjs](../../project-binding.mjs) | `f45429f87ce1239de110788c34badbb8c03f54fb13585c49e3d99b476c6defd8` |
| [project-startup.mjs](../../project-startup.mjs) | `8140d1e72d5fbd0bd995ee702877366902339ac86d813d558d2c67d5ef67eeca` |
| [config.mjs](../../config.mjs) | `6f7e152de49cee801f6da8c312c3e1233dd51e2ccb254c5b6f1e256d4b248167` |
| [core-installation.mjs](../../core-installation.mjs) | `a0a3948786a70b3578bc750f902125214d5d64b76ed29f095fa1a00789ba68cb` |
| [host-platform.mjs](../../host-platform.mjs) | `8b17fff75dae2f5aab5bc86ea635d02ef281661efab5dc84ed6a8c4a065e3a8c` |
| [lima-runner.mjs](../../lima-runner.mjs) | `c6ef8be8ab0969ef70ef6adae57070b2c4d7434fc941a1df86bb1a9632ba2de0` |
| [runtime.mjs](../../runtime.mjs) | `55d14ae5f3e1a256d8356d32e0f66201ab2f91f5a1c4bfe5397d16c36146d72d` |
| [server.mjs](../../server.mjs) | `08f4e436efa32b2b7180a290cbb835fe906d8e4ebf1b530efa322edae52c00ac` |
| [permissions.mjs](../../permissions.mjs) | `7c3d165883255e605b531d2e0dc52a0ea0bf55158c43d613b812d5bfe09c9400` |
| [tools.mjs](../../tools.mjs) | `c586af16587bf276ebc4154832bc2de9fea41f86167e791fc519dbc2afbc256e` |
| [portable-desktop.mjs](../../portable-desktop.mjs) | `c9a8d0980f0bbc6f0e239fa84e78e9bfc620144af7b9638fc0132a87a5e83002` |
| [desktop/portable_desktop.py](../../desktop/portable_desktop.py) | `67435d62a7b3414bb73dba2585602cf1b8aa91ea7aa2f7d57e6e6fa323bff263` |
| [desktop/linux_x11.py](../../desktop/linux_x11.py) | `80bac894c163091980cd4a405478a4ff8a59f23792e65438f01896f867bd1a09` |
| [desktop/windows_backend.py](../../desktop/windows_backend.py) | `479fc04522f979fded71a281621f2d6a0b3f3295b2da380761b4b626c691703d` |
| [desktop/gui_smoke.py](../../desktop/gui_smoke.py) | `0620397eae7cfd9e18441db7d528b428bc67182c5aab85bf165793c52f9b0e1d` |
| [desktop/windows_selftest.py](../../desktop/windows_selftest.py) | `e1688b5c184f0c37d791c8cd13995bf7cd0da0866015546af5f9a0584a33cbfc` |
| [desktop/requirements.txt](../../desktop/requirements.txt) | `faed3400f263fb835a98d29aac0a1c2991e1615c8932fde60eaadf6766334d4d` |
| [action-authorization.mjs](../../action-authorization.mjs) | `ed383627ad89fbca24e4ac3adbf647f3fe90f3854d24542b47896b4db09f1fa0` |
| [desktop-controller.mjs](../../desktop-controller.mjs) | `7e4ded5cacd5e8c2223408d1dbba360085046e8adb5b50baa8752a7066fef986` |
| [observation-contract.mjs](../../observation-contract.mjs) | `9cb58603b95629a0a69ccc778f1c27d97e5e22d47333fb9ced123d0db4f26f49` |
| [compaction-context.mjs](../../compaction-context.mjs) | `768200bdcf03d450a7afca779cf983526d1a6ee7af8b3cd5f752b1c4b594e795` |
| [continuation-records.mjs](../../continuation-records.mjs) | `d9a2ead7a62d6bb79b0fca5abfce2bb635044f5b162e9459a42efa0a6088cac9` |
| [model.mjs](../../model.mjs) | `c9ec884293544b89b56ed65338ea9dee263981bedcdcf8410acfb3e4efd9cf42` |
| [model-diagnostics.mjs](../../model-diagnostics.mjs) | `07b697404c9c53d9e0c6f805cb9a3a89ad5ce8501f0c21f4c25547db23e9d0d4` |
| [project-guidance.mjs](../../project-guidance.mjs) | `da214fbe66ac800b4328040d175e46062547fab978eb31e3bf0e695f4a48a6e4` |
| [scripts/vm-agentau.yaml](../../scripts/vm-agentau.yaml) | `7681641551ed9a0aeea9edbd6ef51cd67866b1f4b26c74c369be546811cadd87` |
| [package.json](../../package.json) | `e632f00caa909d42abf576dd3629e4bac87ca6b135ac0d8ee917d9ab000be89b` |
| [public/app.js](../../public/app.js) | `2298e18c0df34ac0373ca24c20e2e1331e9965fe969029d6befc7e3271dee89c` |
| [.github/workflows/ci.yml](../../.github/workflows/ci.yml) | `bd1e32fd0d450616df6e6f07dfdc338b9e0e811fd8d91a7ee7b2494ac7819e89` |

## Windows acceptance harness fingerprints

These files reproduce the complete route at the same tested source commit. The recording and result receipts are linked from the [WSL2 record](../wsl2-acceptance.md).

| Source | SHA-256 |
| --- | --- |
| [.gitattributes](../../.gitattributes) | `d60f352d0db1404c70afb4bb8b2ca3fd1c610572aa40720e8a0b7baa7885418c` |
| [.github/workflows/wsl2-acceptance.yml](../../.github/workflows/wsl2-acceptance.yml) | `a1eae5c689c2934a664247bccea4b27c6083ba073bf2483ce860b7de38bb091b` |
| [scripts/acceptance/wsl2-install.sh](../../scripts/acceptance/wsl2-install.sh) | `f62895f0a93df01108e7dbc5428b43b56b0d33d7ac7dc308519ef89a62ac2f31` |
| [scripts/acceptance/windows-controller.py](../../scripts/acceptance/windows-controller.py) | `082fb3be5052fa03ce6c7f8c887e3210406179b8e0b839dad706c41771abaf33` |
| [scripts/acceptance/controller-process.py](../../scripts/acceptance/controller-process.py) | `f00a4f2685ccfff10a3a0ca7f7fc2b24d9819aa35b51aa128cfa3017f25b1cbb` |
| [scripts/acceptance/windows-wsl2-ui.py](../../scripts/acceptance/windows-wsl2-ui.py) | `30b2cfdd4b623a74a0e517b7d5f3d138c9ed14ddd0e1246ce29713f06b56c8eb` |
| [scripts/acceptance/verify-calculator.mjs](../../scripts/acceptance/verify-calculator.mjs) | `53e5de99a18b328fb89bf0b189575a7ff332c7053b8966462af1e7dc2f9dede2` |

Return to the [guide index](index.md).

## Verified campaign source fingerprints

This table describes the current campaign implementation. The historical platform fingerprints above retain their original scope.

| Source | SHA-256 |
| --- | --- |
| [verified-campaign.mjs](../../verified-campaign.mjs) | `1b532340e10a353dc1409299bf6d3f9af22944ff1b5fdbe6190f768241ffe65c` |
| [little-fern-fixture.mjs](../../little-fern-fixture.mjs) | `024b295dcb9bd90ccc1a25b2dc197de0a9879fae8618b02ee2ee7de4647a89c8` |
| [runtime.mjs](../../runtime.mjs) | `fe7f6edec7af39221e68e2af7dd995e3a713d4ff827baa338a60dd67814e3f1f` |
| [server.mjs](../../server.mjs) | `84c100a165b489880c48766996b1db5f86e8bcdc71eee1b4b20b54ded4f6adb5` |
| [public/app.js](../../public/app.js) | `7833b92dd50d952a01cfc9e3647c683cbed669aaa1647ecb7d61e77ccc041acb` |
| [public/index.html](../../public/index.html) | `9951958661910c49bbe50897d72b97910c5bdd2e0c96c5691c4eb5f90a628dd5` |
| [public/style.css](../../public/style.css) | `93e2b84af100b4dbff355cf3178a036e1b28cf098eb154817b34835509ef7f91` |
| [tests/verified-campaign.test.mjs](../../tests/verified-campaign.test.mjs) | `2c5746911e03315dd5523727f4c38dc1f3652ed56abc865d95af002efa96f246` |
| [tests/runtime-integration-review.test.mjs](../../tests/runtime-integration-review.test.mjs) | `b82ed97cb906b016f82c3f6ef76339948f10487ba6047f1f6060e1379846fede` |

## Interactive launcher source fingerprints

| Source | SHA-256 |
| --- | --- |
| [bootstrap.py](../../bootstrap.py) | `0db4e6d882cf60c89b8838b3937175126654f85c77c300a60e45e92ca1cc5f14` |
| [scripts/start.py](../../scripts/start.py) | `cc50f604ac9595ad2b8805f52e4eb462624f9cd149028b6781b8fb2060185240` |

## Local Fieldnote bridge fingerprints

| Source | SHA-256 |
| --- | --- |
| [server.mjs](../../server.mjs) | `70ae95565c2fba91340bb98f5ac7ba9ff565bededa715496bf1ad375e61ac8fe` |
| [runtime.mjs](../../runtime.mjs) | `00c8892ee44fdcf28aa69892484a9c0ad53e26603883854e11d288ecfa36d785` |
| [tests/runtime-integration-review.test.mjs](../../tests/runtime-integration-review.test.mjs) | `69ea0d3cd3af7e9560a2b9bbf00832e699d2eb99a2c387ae0be2d90a09180bc9` |
| [tests/maintenance-gate-review.test.mjs](../../tests/maintenance-gate-review.test.mjs) | `15e4ba9c2b555fce7135fac07c8214dd3a5791259865a52e7fb082845bb50efa` |
| [tests/fieldnote-bridge-smoke.mjs](../../tests/fieldnote-bridge-smoke.mjs) | `81414f0aeba468e858dc7d3366d6e56886b87f42e43f86427be79953c4230a4c` |
