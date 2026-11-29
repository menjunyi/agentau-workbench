# Local document and media tools for the AgentAU VM

Status: applied on 28 November 2026, 05:29–05:32 Sydney, only to `agentau-only`. The owned guest application was stopped before the VM restart. Code remained in place and the authoritative data file's size and SHA-256 were identical before/after maintenance. Application restart and normal account/history readback are assigned to the operating agent through the workbench.

Actual guest smoke passed: Chinese DOCX round-trip; PDF text extraction and PNG rasterization; Noto CJK image rendering; H.264 generation and ffprobe inspection; ZIP verification; and Git. The final two VM-isolation tests passed after the gateway tunnel was restored, including rejection of host control, production 4184, staging 4186 and external HTTPS. No other VM was stopped or reconfigured. Private pre/post data evidence is in `.local/maintenance/vm-local-tools-20261128-052940/`.

The first provision installed the tools but did not publish readiness because its generic `:lang=zh` font match selected DejaVu despite Noto being installed. The test now explicitly selects `Noto Sans CJK SC:lang=zh-cn`; an actual font lookup and rendered image then passed. A second short provision found no missing packages and published the read-only readiness marker. Readiness was never bypassed.

## Files and purpose

`scripts/vm-agentau.yaml` is the canonical VM configuration. Its relative `file` reference loads `scripts/vm-provision.sh`; Lima stores that script inline when creating an instance. `scripts/vm-maintenance.mjs stage` also renders a self-contained inline configuration for the existing instance. The host maintenance command always targets `agentau-only`, refuses a running VM, saves the previous configuration and never stops or starts a VM itself.

The root provision script adds git, Python, FFmpeg/ffprobe, Poppler, zip/unzip, fontconfig, Noto CJK fonts, python-docx, pypdf, Pillow and ReportLab. Node/npm, rsync, nftables and the existing transport utilities remain available. All new processing is local. The script does not select another model or speech provider, install a browser, or add Chromium/Playwright. Any model, voice or image service used by the product still has to use the authorized Agentaus interface.

An unprivileged cached APT simulation resolved the missing tools to 176 new packages and two dependency upgrades. The selected archives total 166.4 MiB; their installed payload before replaced files is about 384.5 MiB. These are cached-plan figures, not measurements from an installation. They can change after the next repository update.

## Network and recovery controls

Provisioning removes the readiness marker before maintenance. Persistent IPv4 and IPv6 policy rules prohibit external routes for every non-root UID, including UID 501 and the system DNS resolver. The local routing table still permits loopback; nftables limits that traffic to the fixed gateway and preview ports and established replies.

For the existing VM, nftables is already installed. Its final configuration contains empty, expiring maintenance port sets. The script starts an independent root rollback timer before adding any port allowance. Only UID 0 can use DNS or HTTP(S) while the sets contain their temporary 15-minute elements. APT explicitly uses UID 0 for downloading. The script temporarily points the resolver at the managed uplink resolver file so that it does not require opening the non-root DNS service.

The kernel expires the temporary elements even if the installer is killed. Explicit drop rules precede the general established-connection rule, so an expired element cannot leave an established maintenance download open. A root systemd timer restores the final configuration and original resolver after 15 minutes. EXIT/HUP/INT/TERM handling restores them on ordinary success or failure. If the timer cannot be armed, no temporary firewall element is added. APT update is limited to three minutes; installation is limited to ten minutes, with forced termination ten seconds later. A failed provision leaves the readiness marker absent.

A fresh cloud image that lacks nftables first installs that base utility with the non-root route prohibition already active and no harness readiness marker. That initial trusted root bootstrap precedes the port-specific nftables layer. The existing VM maintenance path does not need that bootstrap. The ordinary guest user never receives sudo, package-install authority or a route to external services.

## Maintenance window

Coordinate this sequence with the operator after all sessions are idle. Expect a temporary interruption of the guest application and its tunnels. Allow roughly 3–10 minutes for the current package plan, subject to download speed; this is an estimate. The VM still uses 2 CPUs, 2 GiB RAM and a 20 GiB sparse disk. No host mounts, guest-agent access, SSH-agent forwarding or LAN listeners are added.

1. Save the operator's draft. Record the owned guest preview process and dedicated SSH tunnel. Stop only those owned processes as required by the builder's existing process management.
2. Stop only `agentau-only`. Leave `postiz`, production Nexora and shared services running.
3. Stage the reviewed configuration. The command prints its backup path and refuses to proceed if the instance is not already stopped.
4. Start the VM and wait for provisioning. Do not resume task execution until its readiness marker is restored. If provisioning fails, retain the paused state and inspect the guest cloud-init log; do not bypass the marker or use a host shell fallback.
5. Run the disposable local-tool smoke check. Re-establish the owned gateway/preview tunnel, then rerun the existing VM isolation checks. Confirm gateway reachability and rejection of control, production and external addresses.
6. Restore the owned application through the harness and check its actual saved data and preview. Then return control to the operator.

Commands, from the harness directory:

```sh
node scripts/vm-maintenance.mjs plan
~/.local/opt/lima-2.2.1/bin/limactl stop agentau-only
node scripts/vm-maintenance.mjs stage
~/.local/opt/lima-2.2.1/bin/limactl start --tty=false agentau-only
node scripts/vm-maintenance.mjs verify
npm run test:vm
```

The tool smoke check creates only a temporary guest directory. It round-trips a Chinese DOCX, extracts and rasterizes a PDF, renders CJK text with Pillow, creates and inspects a short H.264 fixture, and verifies a ZIP. It makes no application or model request. Its temporary files are removed after the check.

The previous configuration backup can restore the provisioning definition while the VM is stopped. It does not undo installed packages. No data rollback is needed for these scripts because they do not modify application data. Do not delete the VM or its guest disk as a recovery step.

## Verification completed before activation

The canonical YAML passed Lima validation. Bash, Node and Python syntax checks passed. Four isolated host-fixture tests passed: self-contained rendering and active/unrelated-instance refusal; failed package installation restoring resolver/firewall without readiness; successful provisioning restoring restrictions before publishing read-only readiness/manifest files; and rollback-timer failure preventing any firewall opening. The tests replace system, APT and firewall commands with mocks and write only to a temporary fixture tree.

The initial preparation used no package downloads or installs. During the actual maintenance, the root provision checked nftables before opening its bounded maintenance ports, installed the required tools and restored the final restrictions. The post-maintenance smoke and isolation checks passed. The earlier unprivileged namespace syntax-check attempt remained denied, as expected; it was not used to bypass guest restrictions.

## References

- [Lima provisioning template and file support](https://github.com/lima-vm/lima/blob/v2.2.1/templates/default.yaml)
- [nftables rules and expiring sets](https://netfilter.org/projects/nftables/manpage.html)
- [systemd transient timers](https://www.freedesktop.org/software/systemd/man/latest/systemd-run.html)
- [Linux routing policy and UID selectors](https://man7.org/linux/man-pages/man8/ip-rule.8.html)
