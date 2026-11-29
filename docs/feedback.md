# Operator feedback and repair record

## Round 1, 2026-11-28

Input: read Nexora requirements and create a coverage checklist through the Web UI.

Observed: 18 actual Agentaus requests. Shell returned exit 65 because the seatbelt network filter required `localhost` rather than `127.0.0.1`. The model repeatedly attempted shell commands and ended with prose announcing more reading, without the requested checklist. The control area required scrolling through the long transcript.

Repairs: corrected the network filter and added a positive sandbox write test; isolated the project gateway from the UI control port; added `finish_turn` with existing-artifact checks and bounded follow-through for plain-prose turns; confined logs to a scrollable transcript and pinned the composer/Stop controls. No completion claim was made for the failed round.

Root security review additionally identified control-state access through shell, temporary-file and skill symlink escapes, process metadata trust and missing interruption reconciliation. The builder repaired these and added fixture regression tests.

## Round 2 onward

Operator resumed the same persisted session and submitted smaller increments. Real Agentaus tool calls created requirements coverage, storage/password modules and the application server. This is progress, not full Nexora acceptance. Further findings and retest results remain to be recorded.

## Composer and settings repair, round 7

Operator reported native-select focus loss and an unsent draft disappearing. The client now avoids all DOM mutations for an unchanged idle state, preserves per-session versioned drafts, verifies accepted user events before clearing submitted text, preserves edits made during an in-flight submission, and ignores stale poll responses. Six local client fixtures pass. Operator then confirmed low reasoning survived refresh and a mixed Chinese/English draft survived polling, editing and refresh before full submission. Root verified a click-sequence followed by successful paste while the model was running; prior focus blur was not independently confirmed, so pointer hit testing remains unverified. Idle-dropdown pointer behavior remains a separate check.

## Computer-permission entry repair

The original button required the session control flag while that flag was disabled during a coding turn. The server did receive a later user-generated enable event, and two CLI-style helper processes started. Operator could not observe a normal helper window; both processes subsequently exited. The input issue was not conclusively attributed to those helpers. The new entry opens a visible AppKit window without requesting permissions automatically, separates OS preparation from the session control switch, prevents duplicate in-flight windows and records a receipt. Live OS grant and desktop action acceptance remain pending.

Root and operator reviewed the new visible passive window. While awaiting the user's answer, the 15-minute open-W controller timed out even though the window remained open. The operator later closed it normally without clicking either request button. The receipt confirmed both OS grants and both requested flags false. A persistent process-identity/output tracker now adopts only this app's owned window, preserves pending receipts across timeout/restart, blocks duplicate windows and reports “waiting for user” separately from a launch failure. The recovered receipt is stored privately; no new permission request was made.

## Stop and continue, round 10

Operator used Stop at 05:01:30, observed saved tool results, then appended a more precise contract and resumed at 05:01:48. Both prompts and the stopped event remained in the same session. No completed tool was observed replaying. The task resumed context compaction normally.

## Efficient source inspection and language following, round 11

Operator reported the model reading an 8354-character source file in many 500–900-character chunks despite `read_lines` being available. The generic read tool description now explains that omitting offset/limit reads a small file completely by default. The build skill recommends targeted literal search/line reads and evaluating a different hypothesis after two failed checks. This is model guidance, not a claim that the operator's current run already improved. The existing numeric step budget is enforced by model rounds, not by parsing a prompt or counting individual tools.

Separate synthetic live requests with none and low reasoning both followed the requested JSON shape but failed an explicit Chinese-output instruction. Gateway inspection found no language injection. Current official system-prompt documentation conflicts with the pinned upstream overwrite claim. These results and the documentation difference are recorded in provider-capabilities.md. No further automatic probe or default change was made, and no mirror product file was edited by the builder.

## Confirmed task loss across compression and critical repair

At 06:17:08 Sydney, the operator submitted a 1171-UTF16-unit handoff explicitly prioritizing a single ASCII fixture and server startup, with fake-DOM repair deferred. After compression at 06:17:55, the persisted model message list contained only a generated summary as its user message; the exact handoff was absent. The summary prioritized the older fake-DOM work and broader fixtures instead. This establishes loss of the latest human instruction across compression. The preserved evidence does not establish whether the old prefix cap excluded it from the summary request or the summary model ignored it.

The critical three-file release `0.1.0-d27ca888b826` now pins the latest durable human instruction verbatim in every actual primary request. It also preserves current-increment human contracts independently of generated summaries, packs complete tool groups into bounded valid JSON, and keeps the original context on truncation, budget failure or cancellation. Explicit numerical round controls reserve space for honest completion. After-await cancellation guards prevent late responses from changing a stopped context or executing tools. Pure summary calls explicitly disable native tools.

Independent checks passed: 14 pure contract/compaction fixtures, 9 tests running the exact critical runtime against a fake provider (including the 1171-unit lost-message case), and 10 existing-service update/recovery fixtures. The default 55 regression checks passed after installation. Actual post-cutover readback matched all 25 manifest files and all three complete persisted sessions; the original VM, application process and SSH tunnel remained in place. The registry changed only this service's release. The operating agent was released to submit its next ordinary task; the real request's hash-only contract receipt remains a separate acceptance observation.

The first normal post-update task at 06:34:16 Sydney supplied two real materials-UI failures, with no extra diagnostic request. Root independently calculated its 1625-UTF16-unit user-event hash. Primary rounds 8, 9 and 10 each reported the same human event ID, hash and length with `verbatimIncluded=true`; their complete request-message hashes differed as tool history advanced. This verifies the live request pin. Whether the model fixes the reported UI behaviors remains a separate operator acceptance check.


## Post-critical materials checks and remaining efficiency issue

The operator confirmed the latest task no longer jumped back to the deferred fake-DOM work. After a longer 20-round attempt repeatedly inspected source and fixed only the new-brand path, a narrower 10-round task finished in five actual requests. Normal UI checks passed: a new third brand immediately showed an empty materials list; uploading another invalid PDF immediately added its persisted failed record, while earlier materials remained. This accepts those observed paths and the practical contract-preservation repair. It does not establish satisfaction with general long-task efficiency.

A later fixture-only task exhausted ten rounds on directory and permission discovery despite an exact writable workspace path and already installed local document tools. This occurred with a correct latest-task pin. Treat repeated discovery as a remaining model/tool usability problem, not new evidence that compression lost the task. A future trusted environment inventory should state guest and host paths, the guest home, authoritative runtime data, available local tools and when binary outputs synchronize back to the host.

## Literal input preservation and CJK document boundary

Two model attempts to reproduce a supplied Chinese fixture translated or corrupted the literal input. Root supplied a frozen read-only ASCII base64 input; an explicit Agentaus tool call then read and mechanically decoded it, producing the expected 190-byte UTF-8 text and matching hash before creating PDF/DOCX files. This demonstrates a faithful data-input path, not repaired Chinese text generation. A future attachment or source-file reference should carry a source hash and let an explicit tool read the existing bytes instead of asking the model to retype the document body. The builder did not generate the product fixtures directly.

One generated two-page PDF used ReportLab STSong-Light / UniGB-UCS2-H without an embedded font. pypdf extracted both expected pages, while Poppler returned exit 0 with empty page text and reported a missing Adobe-GB1 language pack; host rendering was blank as well. This is a local PDF resource/compatibility difference, not evidence that the input was a scanned or corrupt PDF. Installed Noto fonts alone do not establish the required CMap resources. The operator is reporting the observed failure through the harness so Agentaus can repair the product parsing/error path. No package was installed and no active service was restarted for this diagnosis. Any later generic document-writing tool needs extraction and rendered-page verification for CJK output.

## Versioned editing and visible work categories requested

The operator reported repeated edit_file exact-match failures while reconstructing quoted/backslash-heavy Python templates. The existing tool correctly rejected ambiguous or missing original text, but retrying large old_string blocks consumed the round budget. A separate unpublished line-replacement planner now requires a fresh whole-file SHA and inclusive line range, preserves unaffected bytes and rejects stale versions. It has not been exposed as a tool; its scoped filesystem adapter and actual model use still need review. The builder did not apply it to the mirror.

The operator also requested visible counts of reads, edits and checks for a bounded task and a notice for repeated identical reads. Such counters must be derived from actual tool events and remain descriptive. They must not infer task meaning from keywords, count an edit failure as a saved change, or replace real verification with a progress score. This request is recorded; no counter feature has been installed.


## Incremental history maintenance and fixture adaptation

At the operator's 172-request idle handoff, the reviewed four-file performance/frame-protection update installed release 5320. All durable sessions, usage, settings, current-task protection, VM application/tunnel identity and data hashes were independently preserved. The latest selected-session page and incremental polling now avoid returning every old transcript; older records remain explicitly loadable. No unrelated candidate was promoted.

The first default check reported 49/55: six older client fixtures had no URLSearchParams and rejected the new query URL. The mocked browser was updated to supply those normal APIs and construct the real backend pagination/summary contract with numeric event IDs. Original draft/focus/stale-response/submission assertions were kept. The default suite then passed 55/55 and the twelve independent incremental UI cases passed. This is a fixture compatibility repair, separate from the operator's actual refreshed UI acceptance.


Operator's normal post-maintenance check passed: all three old sessions were visible; loading earlier records and scrolling revealed the real 05:19:07 event; returning to M03 retained 172 requests, the prior handoff, none reasoning, ten-round limit and computer control false. A mixed-language two-line draft survived ten seconds of polling, a third appended line and refresh, with the selected M03 session retained. The operator reported lighter loading/switching and resumed the next ordinary task. These are actual UI observations; no extra model diagnostic was required.

## Later bounded tasks and code-argument fidelity

After the performance update, the operator again observed a correctly scoped storage task spend its final rounds searching documents rather than reporting a concise finish. Numeric remaining-round metadata was present; the model did not follow it. A future explicit final-round completion constraint may be evaluated separately, without exceeding the configured limit or labeling unfinished work done. It is not part of the environment/editor candidate.

Root also observed literal backslash-n text inside a generated JavaScript comment, undefined identifiers and an incorrect directory traversal in the actual product test source. The stored bytes establish a model/code-argument quality failure; this was not attributed to UTF-8 transport. The builder did not repair the product. The new unpublished replacement-lines contract joins array entries as physical lines while preserving every backslash inside an entry. It does not silently unescape or infer intended source. A real model still needs to supply correct line bodies and execute meaningful checks; shell exit 0 alone is not a passed test.


## Environment and versioned editor candidate review

A seven-file candidate now adds a fixed environment inventory, fresh-SHA line replacement, normalized line/body metadata and a shared workspace queue around controller writes and full shell synchronization. Sixty local checks and the 55 default checks in a disposable complete-harness overlay passed. The exact current runtime remained unchanged in the mock-provider integration tests. These are candidate checks, not observed real-provider efficiency or operator tool acceptance.

Independent review found and repaired three concrete boundaries before release: the configured edit root/ancestors must be checked before realpath resolution; a read must open non-blocking and reject special/oversized sources before allocation; guest special/device files must not synchronize to the host. Real disposable FIFO/rsync negative checks passed, while ordinary binary bytes copied exactly. The candidate does not alter product code, the VM firewall, desktop permissions, current-task protection or the performance UI. It is awaiting an agreed idle deployment and real use.

The first complete shadow-default run was 51/55 because four old fixtures used the macOS /tmp alias as their configured workspace, correctly rejected by the new no-symlink-root policy. Only the temporary directory construction was canonicalized; the original assertions were retained, and the next run was 55/55. Following independent review and explicit root authorization, that one test-only line was also adapted in the real repository before any deployment; its four cases passed and before/after hashes are retained privately.


The seven-file tools update was installed at 07:36 Sydney as release 10d8. Independent source/state/application/data and network readback passed, as did the 55 default checks against the installed source. All earlier current-task and incremental-history code remained byte-identical. Actual real-provider use of environment_info and versioned line replacement is still pending the operator's next normal task; no builder prompt or product edit was used as a substitute.


Normal operator use subsequently verified the new tools: environment_info returned the fixed guest UID/home/workspace/data paths, twelve commands and four Python modules with discovery-only caveats. A real boundary task then used readSHA and three replace_lines calls (events 86/90/107), with previous/new hashes chaining 341a → 1078 → 4ba0 → fde584. Root independently read back the saved source and a real shell syntax check returned SYNTAX_OK. The later HTTP behavior checks exposed product defects; they did not establish a line-tool failure. This is observed use, not a general model-quality claim.

The operator requested more readable file-output presentation: a short path/range/SHA header with collapsible rendered text/raw JSON would be easier to inspect than dense escaped JSON. This is a future UI request, not a change to stored data or source fidelity. An apparent old-524 error persisting into a new turn was not confirmed: API state correctly showed the new waiting task with error false, while the prior 524 remained in its historical event. Stale CUA frames and old history were distinguished. No UI-state repair or test is justified by that observation.

The boundary task also completed seventeen separate read/list calls before an HTTP 524 upstream timeout. The current payload still sets parallel_tool_calls=false for compatibility; the observed calls were different, not exact repeat requests. Separate future work may review that historical choice and official SSE support with mocks. Neither multi-call/streaming changes nor a claimed fix for 524 is included in the diagnostic candidate. No new live provider probe was made.

## VM command domains: direct signals and live test targets

The boundary session's real shell history contained six broad `pkill -f app/server.js` commands. They violated the operator's exact-process contract and stopped the formal same-UID mirror server. The persistent list still held its prior running state; a later explicit process_status correctly observed exit. This is a command-boundary failure and cached-state limitation, not a reproduced failure of explicit status checking. The builder did not stop or restore the product. The operator restored it through an ordinary harness prompt.

A later materials task ran the legacy live HTTP script despite a temporary-data-only contract. The operator used Stop. Current Origin checks rejected its legacy POSTs, and the old script was subsequently made fail-closed by Agentaus. At the builder's first post-event snapshot there were 22 files; the earlier 18 material files matched their old hashes, with legitimate material 10 present. There was no pre-event post-material-10 database/counter hash, so that snapshot could not establish that both mutable files were unchanged. Later generic harness tests compared all 22 files to this fresh snapshot and found no changes.

An unpublished nine-file execution candidate adds separate Landlock signal scopes, foreground content-write restrictions, exact TCP capabilities, a trusted supervisor with stable process descriptors, and a fixed read-only preview status tool. Foreground commands can connect only to gateway TCP8821 and cannot bind TCP; explicit background mode additionally permits binding TCP4327 and authoritative data content writes. Both modes cannot connect to live TCP4327. Temporary pathname Unix sockets remain available for isolated HTTP tests. An explicit host-attested process identity replaces guest-writable PID files as stop authority. Existing formal-process identity must be independently attested before deployment.

These protections cover the observed direct signals, accidental live TCP tests and out-of-root content writes. They do not establish malicious-command isolation: filesystem metadata changes and pathname Unix IPC proxies remain separate limitations. The active runner has not been upgraded. Generic kernel, supervisor and actual adapter tests use only nonce processes/files; the parent explicitly allowed one ignored `.agentau/tmp/adapter-<nonce>` subtree for adapter synchronization. They do not modify or import Nexora product source, and they are not product acceptance.

## Materials compaction working-set evidence

An independent read-only audit of session 7a79 found that the first forty primary requests performed no edit. Compression was triggered by 214476 serialized UTF-16 units even though the prior prompt usage, 59796 tokens, was below the token threshold. The summary was a fenced compaction-input-schema echo; the relevant application source was absent from both that summary and the retained recent groups. The final hash-verified reconstruction identified five repeated pages across four files (49,804 UTF-16 source units), including router head and tail. The earlier partial report called the tail new relative to the head; event 98 had already delivered that same tail before event 155. The latest human contract remained pinned. A future separate change must distinguish previously delivered source from source actually included in the current model request, with a bounded mechanical working set rather than trusting prose summaries. No provider-cause claim or new probe follows from this evidence.

The execution package was installed at09:13 Sydney as release344593 after independent review and a frozen operator handoff. It now sends readiness only after actual enforcement. Fixed preview status uses three owner/inode snapshots around its two GETs; changed ownership is unconfirmed. Execution results distinguish configured policy from confirmed enforcement. The final generic adapter8, supervisor9 (including both no-ready failure modes), protocol/preview8, publisher16, shadow55 and installed55 checks passed with zero provider requests. All22 data hashes, five durable sessions, current formal process and both VM configurations were preserved. Normal operator use still needs to accept the new boundary; diagnostic and source-working-set candidates were not promoted.


Normal post-update use verified environment_info's exact new capabilities and preview_status on the independently attested b4 process: owned listener, before/after ownership checks, and both fixed GETs200. Subsequent actual foreground syntax and product checks ran with phase=enforced/enforcedBeforeReady=true; the operator reported no false rejection of the legitimate isolated test workflow. Product failure counts and shell exit-code propagation were reviewed separately; this is not full product or general harness usability acceptance. Refresh selecting the older basis session remains an observed, separate UI persistence issue and is not part of the source-working-set candidate.

## Session selection reproduced; three-file repair awaiting normal use

Background tabs running the installed UI write the shared selected-session key even on unchanged polls. A local browser-API fixture reproduced an old basis tab replacing the active tab's refresh default. Separate fixtures reproduced a late poll or create response taking over a newer selection and an unchanged stale draft tab overwriting or resurrecting another tab's draft. These are mechanical navigation/revision races, not provider failures. A V2 explicit-choice default with URL/per-tab precedence isolates mixed old/new client tabs without clearing browser storage. The first upgrade cannot infer an earlier tab choice for which no URL/per-tab evidence exists.

The candidate preserves prior draft/history assertions, delays stale-response adoption, and disables New only while its request is pending. Two real parallel UI tasks and an extra empty session were later observed by the operator; the delayed screenshot between clicks does not establish that the server duplicated one request. The candidate does not deduplicate later completed clicks or remove empty sessions.

Actual low and none tasks have both returned a later empty model response after earlier successful actions. The candidate error explicitly says this response dispatched no new local action and earlier saved tool results remain. Passive diagnostics record bounded type/length/hash/finite metadata only, without arbitrary provider body, reasoning, prompt or argument text. It adds no retry, inferred action or provider change. The combined candidate passed64 checks plus55 default-shadow checks and five temporary-file evidence-reader checks. It has not been installed or accepted through the normal browser. Current working release remains6a46.

## Parallel UI work and unverified blocked completion

The operator ran two real harness sessions concurrently with separate requested file ownership: one for app.js/index and another for CSS and the narrow T2c check. An additional completely empty session remained after two explicit clicks separated by a potentially stale screenshot. The extra record was not deleted and is not classified as duplicate server execution. Future maintenance must capture every then-current session rather than reusing the earlier six-session baseline.

The CSS worker's first model response actually called finish_turn with blocked status before any environment/list/read attempt, claiming it could not establish the mount. A short normal UI continuation required checking the available environment and source; environment_info succeeded, the worker later wrote CSS and completed its real check. There was no reported permission or tool error in that initial response. Requiring a catalog tool alone would not prevent this case because finish_turn is already a catalog tool. A future separate protocol review may require relevant actual inspection evidence for a technical blocked status; no such gate is installed or included in the three-file navigation/diagnostic package.

## Navigation/diagnostic maintenance completed

After the operator saved and re-read the real rejected digest in history, root froze submissions and approved a fresh dynamic baseline. The later three-file update installed e454 at10:39 Sydney. All8 current complete session files,52 project-file hashes,24 current data hashes and the exact new application lease/process relationships were preserved;55 installed tests and43 independent readback groups passed. No old six-session/22-data baseline was reused, and no product code, application process, VM, tunnel, authority or browser storage was restored. Root then released normal UI use. The operator's actual multi-tab/refresh/draft acceptance and later failure-copy observations are still required; overall usability remains unaccepted.

Normal e454 retest passed the reported restoration problem: explicit c6 URL, mixed-language draft through poll/refresh, duplicate tab with the same draft, independent CSS selection in that tab without redirecting the original, and cleared-draft refresh. The first legacy no-URL landing still required explicit selection. No provider request was added; this is narrow usability acceptance, not all harness satisfaction.
