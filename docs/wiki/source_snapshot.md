# Source snapshot and documentation scope

Selected completed guides were generated with CodeWiki on 2026-11-28 and reconciled against source commit `e0eb9b571d09aa0d62415b65c4d4342236a934ae`. The extended whole-repository expansion was stopped; this export contains the completed installation, profile, session, transport, recovery and desktop guides listed in the index. It does not claim exhaustive source documentation.

The fingerprints below identify the source used for final reconciliation. Documentation changes following this source commit do not change these application files. Compare current source before relying on a guide, and refresh changed behavior. No personal source, key, runtime state or generation logs are included.

## Executed evidence

The [acceptance record](../acceptance.md) records two real clean VM provisions on Apple Silicon, normal browser/provider code creation and modification, reload persistence and the successful five-job CI run. It distinguishes the initial installation correction from the subsequent clean first-run success.

## Desktop module review

Linux X11 and native Windows fixture checks passed in [CI run 46135393056](https://github.com/menjunyi/agentau-workbench/actions/runs/46135393056). Common schema/permit checks, screenshot capture, native accessibility metadata, input and resulting state are distinct evidence. These fixtures do not establish model screenshot interpretation, arbitrary application compatibility, full Windows WSL2 installation, or model-driven desktop acceptance. See [desktop prerequisites](../../desktop/README.md) and the [acceptance limits](../acceptance.md#platform-limits).

The desktop entry points and Stop/revocation behavior were reviewed against source. Linux uses an owner-local Python venv with system AT-SPI packages. Windows uses its native Python backend called from WSL2. macOS retains the signed helper path.

Mermaid diagrams were reviewed textually; no dedicated Mermaid renderer was run. Repository-relative Markdown destinations were checked after reconciliation.

## Source fingerprints

| Source | SHA-256 |
| --- | --- |
| [scripts/setup.mjs](../../scripts/setup.mjs) | `5b758df195c6328e1f92ef7bde94e721173d81c63080bb9a92f53919c6aebddb` |
| [bootstrap.py](../../bootstrap.py) | `ed5fe256d4025e578b73969fd00c766d54539d3f6e2713377c577c8d672b9e57` |
| [scripts/start.py](../../scripts/start.py) | `981f8f4cc4c11b49571e1bd340060b4d1fc426d35bcb7ab739e0cd8815528e2b` |
| [project-profile.mjs](../../project-profile.mjs) | `34eedb7e3e7a93030fb3738130e00d48c89c1a0e844f70cf0b3fbdccf63e5c34` |
| [project-binding.mjs](../../project-binding.mjs) | `f45429f87ce1239de110788c34badbb8c03f54fb13585c49e3d99b476c6defd8` |
| [project-startup.mjs](../../project-startup.mjs) | `8140d1e72d5fbd0bd995ee702877366902339ac86d813d558d2c67d5ef67eeca` |
| [config.mjs](../../config.mjs) | `6f7e152de49cee801f6da8c312c3e1233dd51e2ccb254c5b6f1e256d4b248167` |
| [core-installation.mjs](../../core-installation.mjs) | `a0a3948786a70b3578bc750f902125214d5d64b76ed29f095fa1a00789ba68cb` |
| [host-platform.mjs](../../host-platform.mjs) | `8ffface84167ddd214ca037c9a37a7e4f75b57a1e0452b05c8da2024b12abc56` |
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

Return to the [guide index](index.md).
