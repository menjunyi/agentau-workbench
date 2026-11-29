# Browser credential isolation review

Reviewed on 28 November 2026. Installed harness: `0.1.0-d27ca888b826`.
Repository base: `20d4ffaf8b0bbab1895900795d4a33df6f441786`, with local harness changes recorded by its runtime manifest.

The VM, code/data separation and guest network controls remain valid within their tested scope. Browser credential isolation is **not verified**. Opening the mirror at `http://127.0.0.1:4327` in the same ordinary Chrome profile as other loopback services can deliver matching cookies to the guest. A dedicated session-cookie name prevents accidental authentication-name collisions; it does not exclude unrelated cookies from an HTTP request.

This review inspected source, official specifications and a synthetic HTTP fixture. It did not inspect real cookies, browser storage, profiles or the desktop. No live application request, service change, URL change or model request was made for this review.

## Protocol evidence

[RFC 6265 sections 8.5, 4.1.2.4 and 4.1.2.6](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.5) explain the relevant boundaries. Cookies are shared between ports on one host. Path matching can limit transmission, but cannot establish a security boundary. HttpOnly prevents script access through cookie APIs; it still permits transmission in HTTP requests. An HTTP response on another port can replace a cookie with the same applicable name, domain and path. This is a protocol risk, not evidence that a real credential was exposed here.

Origins include scheme, host and port, so different ports are different origins. Same-site rules do not isolate different ports of the same host. Consequently, a port change and `SameSite=Lax` do not establish this credential boundary. [Chrome team: same-site and same-origin](https://web.dev/articles/same-site-same-origin), [RFC 6454](https://www.rfc-editor.org/rfc/rfc6454.html#section-4).

Google documents that Guest sessions start without existing profile data and do not share existing cookies with the sites opened there. Playwright documents separate cookie/local/session storage per new browser context. These support a proposed storage boundary; neither proves that the current operator tab uses one. [Chrome privacy modes, page 5](https://services.google.com/fh/files/misc/chromebrowser_privacywp.pdf), [Chrome Guest help](https://support.google.com/chrome/answer/6130773?hl=en), [Playwright context isolation](https://playwright.dev/docs/browser-contexts).

## Inspected implementation

The mirror's `app/server.js` uses `nexora_agentau_sid`, `Path=/`, `HttpOnly` and `SameSite=Lax`. Its authentication helper reads that name from the received Cookie header. It does not filter the header before the HTTP server receives it. The harness [SSH forward](../lima-runner.mjs) carries host port 4327 to guest port 4327 without an HTTP header policy. The original browser request therefore reaches the guest server.

This distinguishes application behavior from confidentiality: ignoring unrelated cookie names during authentication does not prevent the guest process from receiving their values. No real request headers or stored cookies were collected to determine whether any such values currently exist.

The mirror's inspected HTTP request handler parses JSON for POST/PUT/PATCH without checking Content-Type, Origin or a CSRF token. The inspected route dispatcher does not add those checks. Its CSP constrains the mirror's own pages; it does not validate another page's incoming request. This is a source finding, not an executed CSRF exploit. Product changes must follow the operator's normal harness prompt flow.

## Executed synthetic fixture

The fixture source (`../../.local/candidates/browser-isolation/cookie-port-fixture.py`; private historical evidence, excluded from this source delivery) creates a fresh in-memory Python CookieJar and two temporary HTTP servers on `127.0.0.1`. It disables OS proxies and writes no persistent cookie store. It seeds only its own random markers. Both servers were closed after the run.

Run: `python3 .local/candidates/browser-isolation/cookie-port-fixture.py` from the repository root.

Observed ports: 60503 and 60504. The machine-readable results (`../../.local/candidates/browser-isolation/cookie-port-results.json`; private historical evidence, excluded from this source delivery) recorded 7/7 passing assertions:

| Assertion | Observed result |
| --- | --- |
| Host-only, HttpOnly, Path=/ marker set at port A is requested at port B | Present |
| Adding a distinct mirror-cookie name excludes the other marker | False: both are present |
| Port B sets the original name/path, then port A is requested | Replacement value is present |
| Path=/scoped marker requested at /unmatched on port B | Absent |
| The same scoped marker requested at /scoped/echo on port B | Present |
| A new, independent CookieJar requests port B | No earlier markers |
| Original host-only markers requested using localhost rather than 127.0.0.1 | Absent |

This is Python protocol evidence, **not a Chrome test**. It does not test JavaScript, SameSite enforcement, browser local-network permission policy, existing profile state or a proposed dedicated hostname. The localhost check is only a distinct-host marker check in this fixture.

## Candidate controls and their costs

No candidate below is installed by this review.

| Control | Benefit | Cost and remaining boundary |
| --- | --- | --- |
| A dedicated Chrome Guest session, kept only for the mirror | Separates existing ordinary-profile cookies and other profile data; no active URL change needed | Operator opens a separate window and logs into a mirror-only account. Guest data disappears on exit. Other sensitive services must not be used in that same Guest session. A new tab in the ordinary profile is insufficient. |
| A fresh test browser context, without imported storageState, cookies or credentials | Repeatable storage isolation for future automated checks | Requires a separate browser/test launch and normal UI acceptance. It must not attach to or reuse the ordinary-profile context. This review launched none. |
| A dedicated hostname such as nexora-agentau.localhost | Separates host-only cookie scope from 127.0.0.1 and gives an explicit origin | Requires actual macOS/Chrome resolution and IPv4/IPv6 tests, exact Host/Origin policy, CORS/redirect/download checks and entry-link updates. Domain-scoped parent cookies and untrusted sibling hosts still need review. Do not grant broad *.localhost trust. |
| A host HTTP proxy on 4327, with the SSH upstream removed from the public browser entry | Stops unrelated request-cookie headers from crossing into the guest and blocks unrelated response-cookie writes | Adds a maintained HTTP boundary and requires coordinated forward/proxy cutover, streaming/upload/download tests, limits and failure recovery. Header filtering alone does not isolate the browser's JavaScript cookie APIs. |

RFC 6761 reserves localhost names for loopback resolution, but the candidate hostname has not been tested on this machine. It must be verified before any entry URL change. [RFC 6761 section 6.3](https://www.rfc-editor.org/rfc/rfc6761.html#section-6.3).

The smallest operational storage measure is a clean Guest session dedicated to the mirror. A stronger arrangement combines clean browser storage, a validated dedicated hostname and a host proxy. The proxy adds a guest-ingress boundary even if a user opens the wrong profile. None of these measures grants desktop-control permissions or changes the VM's outbound policy.

## Required proxy contract if selected

The proxy must connect to one fixed upstream. It must not accept a client-selected host, URL or CONNECT target. It must validate the original Host and Origin before rewriting upstream headers. On ingress, forward only the exact mirror-cookie allowlist, remove Authorization/Proxy-Authorization and unneeded credential headers, reject duplicate ambiguous allowed cookie names, and enforce header/body limits. Authorization is not claimed to follow the cookie port rules; removing it is a separate defensive policy.

On egress, process every Set-Cookie field independently. Permit only the exact mirror name and approved attributes, forbid Domain, enforce Path=/, and support only the intended session/logout expiry behavior. Reject malformed or duplicate attributes; do not comma-split Set-Cookie fields. Reject or validate off-origin redirects. WebSocket/upgrade paths need the same rules or must be disabled. Logs must omit credential values.

Moving the raw SSH bridge to another loopback TCP port only makes it less visible. A browser can address that port if it learns it. Prefer a host Unix socket upstream, or an independently authenticated upstream that the browser cannot use directly. Restricting the proxy to loopback avoids LAN exposure but does not authenticate other local processes.

Cookie/Set-Cookie filtering is incomplete while mirror JavaScript runs on the same host in the ordinary profile: it can read non-HttpOnly document.cookie values and send them in a body or URL, or write unrelated non-HttpOnly cookie names. A header allowlist cannot detect every such transfer. Separate browser storage or a properly separated hostname is still required.

## CSRF and acceptance still required

CORS governs whether a requesting script can use a response; it is not general request authentication. Credentialed, non-preflighted requests can still reach a service. Same-site sibling ports need explicit protection. [Fetch standard, CORS and credentials](https://fetch.spec.whatwg.org/#cors-protocol-and-credentials), [Chrome team same-origin policy](https://web.dev/articles/same-origin-policy).

For an implemented boundary, validate exact trusted origins for state changes, reject foreign/null origins, define a fail-closed policy for missing Origin, require a session-bound CSRF mechanism where appropriate, and avoid state changes on GET. Origin checks must not be replaced by rewriting every incoming Origin into the trusted value. Fetch Metadata can supplement this policy, but same-site is broader than same-origin.

Future acceptance must use only synthetic credentials in isolated browser contexts. It must demonstrate request and response marker separation, JavaScript cookie separation, same-origin valid login/upload/download/logout, denied foreign-origin mutations, and an inaccessible raw upstream. Include form/simple-request, redirects and any WebSocket paths. Record the actual browser version/profile type and inspect normal visible interaction. No real profile needs to be read or seeded to run that test.

Current assessment: VM/network isolation remains supported by its separate evidence. Browser credential isolation remains open until an explicit boundary is implemented and tested. This review does not change the current M03 acceptance flow.
