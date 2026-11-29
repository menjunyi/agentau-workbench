# Local VM browser capability plan

Status: dependency and boundary assessment only, 28 November 2026. No browser binary was downloaded, no package installed, no VM restarted and no active harness file changed for this plan. The feature is separate from normal Mac UI acceptance and from the pending native desktop permissions.

## Purpose

Give the Agentaus coding loop a real local browser for its own application: inspect visible controls, exercise forms, inspect console errors and capture screenshots. This addresses repeated failed fake-DOM scaffolds without asking the builder to repair product code. The operator still accepts the resulting product through ordinary mouse and keyboard use in a separate Mac browser context.

## Dependencies and measured size

The current [official requirements](https://playwright.dev/docs/intro#system-requirements) support Ubuntu 26.04 on arm64 and the current Node 22 series. The guest is Ubuntu 26.04.1 arm64 with Node 22.22.1. The official [browser installation guide](https://playwright.dev/docs/browsers#chromium-headless-shell) provides a headless-only installation path; a full branded desktop Chrome installation is unnecessary for the proposed tool.

The inspected official package is `playwright-core` 1.65.1: its [registry metadata](https://registry.npmjs.org/playwright-core/1.65.1) reports 13,971,424 unpacked bytes and a SHA-512 integrity value. Its pinned [browser manifest](https://github.com/microsoft/playwright/blob/v1.65.1/packages/playwright-core/browsers.json) selects Chromium headless shell 159.0.8154.6, revision 1255. A HEAD request to the exact arm64 archive returned HTTP 200 and Content-Length 130,286,843 bytes, about 124.3 MiB. Only headers were fetched.

An unprivileged, offline APT simulation used the pinned [upstream native-dependency list](https://github.com/microsoft/playwright/blob/v1.65.1/packages/playwright-core/src/server/registry/nativeDeps.ts). It resolved 41 installation/upgrade entries, 37,323,368 archive bytes and 108,825 KiB of selected installed payload before replacements. That list includes fonts and Xvfb as well as Chromium libraries; a headless-only implementation might need less, but this has not been established by a real launch. These cached-plan sizes can change. Browser extraction size has not been measured; reserve roughly 0.5–1 GiB for the browser, dependencies and disposable profiles, rather than reporting an invented exact footprint.

The guest currently has about 15 GiB free disk and 1.5 GiB available memory. Begin with one browser, one context and one page, with a proposed 768 MiB process-memory limit and idle/operation timeouts. Resource limits and rendering under those limits require a real smoke test. Ubuntu's `chromium-browser` package is a Snap transition in this image; avoid treating its small package size as the real browser footprint or installing a Snap daemon implicitly.

Private metadata receipts: `.local/evidence/vm-browser-head-metadata.json` and `vm-browser-apt-plan.json`. They contain no application data or credentials.

## Execution boundary

- Install pinned code and browser files only through reviewed root provisioning in the existing `agentau-only` VM. Preserve authoritative application data. The model user receives no sudo, package-install authority or general network access.
- Run the browser unprivileged and explicitly launch with `chromiumSandbox: true`. Playwright defaults this option to false and otherwise adds `--no-sandbox`; leaving it unspecified is not an acceptable test. Inspect actual child-process arguments and establish namespace/seccomp behavior in the guest. If the supported sandbox cannot start under the VM's namespace restrictions, keep the capability unavailable rather than silently downgrading or adding a privileged helper.
- Use Playwright's browser pipe or a private Unix socket, not a host/LAN debugging port. The existing network policy does not need a new 9222 exception.
- Allow only the mirror origin `http://127.0.0.1:4327`. Validate navigation and redirects and install **context-level** routing before creating a page so popup/iframe traffic is included. Set `serviceWorkers: 'block'`: ordinary request routing cannot intercept requests owned by a service worker. Install `routeWebSocket` before page creation and reject WebSockets initially. Reject other schemes/destinations, including the application gateway at 8821; define necessary data/blob media narrowly. The current guest firewall permits both 4327 and 8821, so it does not independently establish the narrower browser rule. Require explicit negative tests for gateway, control, production, external and redirected/subresource/WebSocket destinations; consider a separate browser UID/cgroup network rule for independent enforcement. No extra debugging-port exception is needed.
- Use fresh dedicated guest contexts. Do not mount, import or attach the Mac's Chrome profile, cookies, saved passwords or CDP session. The [browser isolation review](browser-isolation-review.md) remains applicable to the operator's separate Mac context.
- Strip the provider and project gateway credentials from browser-process environment variables. Application AI calls continue through the application backend and the fixed Agentaus gateway; the browser tool has no new AI provider.
- Restrict file selection to validated workspace files. Reject escaping links, arbitrary home paths and runtime databases. No product implementation is supplied by the browser helper.
- Return bounded element text, roles, selectors/bounds and console errors. Mask password-field values. Screenshots remain private, expire according to an explicit policy and are sent to native Agentaus image analysis only for an explicit observation option.
- Support cancellation of the owned browser operation, with unique job IDs and process identity. Stop must not replay a pending click after recovery. Observe actual UI state after interrupted effects.

The provider's native image interpretation and deterministic DOM bounds are separate observations. A successful screenshot request does not establish accurate visual targeting. No real browser capability is marked available until startup, isolated networking, screenshot/console output and real input effects have been checked.

## Proposed tools and acceptance

The first interface can be small: open the allowed application URL; observe page controls/console; click or fill an explicitly selected control; press keys; upload an approved workspace file; capture an optional screenshot; close the owned context. Tool outputs state the current URL, operation result, truncation and any browser error. Arbitrary JavaScript execution is not required for the initial interface.

At a later agreed maintenance window: verify package/archive integrity; install through the bounded root network window; restore the final firewall and readiness marker; run a disposable DOM/screenshot/console/input fixture; reject external, control and production destinations; confirm no Mac credentials/profile exist; then let Agentaus use the tools on the isolated application. Normal operator UI checks, operation video and application data persistence remain independent acceptance requirements. This plan does not authorize the model to install dependencies or change the network policy itself.


## Independent preparation review

A read-only review checked the pinned version, arm64 archive URL and 41-entry APT size calculation against the private metadata. It also identified the two mandatory implementation details above: [Chromium sandbox defaults to false](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-option-chromium-sandbox), and [context routing cannot intercept service-worker requests](https://playwright.dev/docs/api/class-browsercontext#browser-context-route). [WebSocket routing](https://playwright.dev/docs/api/class-browsercontext#browser-context-route-web-socket) must be configured separately before creating pages. These are preparation requirements, not evidence that an isolated browser has already launched.


## Actual namespace preflight, without browser installation

An unprivileged read-only policy check in the dedicated VM returned `unprivileged_userns_clone=1` and `apparmor_restrict_unprivileged_userns=1`. A disposable `unshare --user --map-root-user true` process exited 1 because writing its own uid_map was not permitted. No system setting was changed, no browser was downloaded and no application data was accessed. The private receipt is `.local/evidence/vm-browser-namespace-preflight.json`.

This does not establish Chromium's exact failure mode, because Chromium has not been launched. It does identify a concrete preparation risk: arbitrary unprivileged user namespaces are restricted in this guest. Keep the real browser capability pending. A future implementation must either demonstrate the supported Chromium sandbox under an appropriately reviewed, narrowly scoped VM policy or report that startup is unavailable. Do not disable AppArmor/user-namespace protections globally or add `--no-sandbox` as an automatic recovery path.
