<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/JayYuen666/dsh-rtk@main/icon.svg" width="96" height="96" alt="dsh-rtk logo" />
</p>

<h1 align="center">dsh-rtk</h1>

<p align="center"><em>Compresses bash/pwsh output with the local rtk CLI before it reaches the model: a rewritten command prefix, a post-execute pipe fallback, and a settings card that reports what it saved.</em></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@jayyuen66/dsh-rtk"><img src="https://img.shields.io/npm/v/@jayyuen66/dsh-rtk?style=flat-square&logo=npm&logoColor=white" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@jayyuen66/dsh-rtk"><img src="https://img.shields.io/npm/d18m/@jayyuen66/dsh-rtk?style=flat-square" alt="npm downloads (total)" /></a>
  <a href="https://github.com/JayYuen666/dsh-rtk/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JayYuen666/dsh-rtk/ci.yml?branch=main&style=flat-square&label=ci" alt="ci" /></a>
  <img src="https://img.shields.io/badge/license-MIT-4c1?style=flat-square" alt="MIT" />
  <img src="https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-4c1?style=flat-square&logo=nodedotjs&logoColor=white" alt="node" />
  <img src="https://img.shields.io/badge/dsh-%5E0.4.0--rc.1-658EFF?style=flat-square" alt="dsh" />
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/powered_by_dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white" alt="powered by dsh" /></a>
</p>

<p align="center">
  <img src="https://skillicons.dev/icons?i=typescript,nodejs,react,vitest,githubactions" alt="tech stack" />
</p>

<p align="center">
  <a href="https://github.com/JayYuen666"><img src="https://img.shields.io/badge/GitHub-JayYuen666-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub" /></a>
  <a href="mailto:cqwkkj@gmail.com"><img src="https://img.shields.io/badge/Email-cqwkkj@gmail.com-EA4335?style=flat-square&logo=gmail&logoColor=white" alt="Email" /></a>
  <a href="https://twitter.com/JayYuen666"><img src="https://img.shields.io/badge/Twitter-X%2FJayYuen666-000000?style=flat-square&logo=x&logoColor=white" alt="Twitter/X" /></a>
  <a href="./README.zh-CN.md"><img src="https://img.shields.io/badge/lang-简体中文-658EFF?style=flat-square" alt="简体中文" /></a>
</p>

---

**A [dsh](https://github.com/deepseek-ai/deepseek-harness) plugin that puts the local `rtk` binary between a shell tool and the model. rtk itself stays on your machine; the plugin only orchestrates it.**

## <img src="https://api.iconify.design/lucide/shield.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> What it does

- **Two compression shapes; the master switch follows rtk readiness.** `prefix` shadows `bash` per agent and routes the command through `rtk rewrite` first; `pipe` feeds a finished shell result through `rtk pipe -f <filter>` and replaces only the model-facing text. Until you set `enabled` explicitly, it is on only when a supported rtk is detected; `prefix` is the default form and `pipe` is opt-in.
- **Nothing is compressed that is not worth it.** Outputs under `minBytes` (256) and rewrites that save less than `minGainRatio` (0.95) pass through unchanged. For `pipe`, the final gate compares the complete model-visible replacement — capped stdout, retained host truncation/stderr/exit-marker text, and the separate spill retrieval message — with the original visible surface. The plugin never claims a saving it did not make.
- **Failures keep their text.** The guard rejects any compression that loses the failing assertion, the file:line, or the exit marker — a compressed failure that hides why it failed is worse than no compression.
- **The failure count is labelled.** rtk's `FAILURES (31):` counts **output lines**, not failing tests — a 15-failure run prints 31. Rather than rewrite a number it has not verified, the plugin adds one line under the header: what the count means, how many failing blocks the input really has, and whether any were folded away.
- **Fail-open everywhere.** rtk missing, rtk too old, a rewrite that rewrites destructively, a command that is not safe to rewrite: the original command runs, the original output is delivered, and nothing is lost.
- **Compound commands are rewritten segment by segment.** `cd <repo> && cargo test` — the shape multi-repo work produces constantly — is split into segments and only the one carrying the output is rewritten (`cd <repo> && rtk cargo test`). Constructs that cannot be split (command substitution, redirection, background `&`, unbalanced quotes, shell comments) still run unchanged as a whole.
- **A settings card and an insights page.** The card keeps the configuration and adds one line of today's summary (per shape) plus a two-bar chart; the full readout lives on an rtk page in the left sidebar — browsable by shape, time window, command and working directory. The data plane is the official Typert Remote namespace; no new HTTP route.

## <img src="https://api.iconify.design/lucide/package.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Install

```sh
dsh plugin --profile web add @jayyuen66/dsh-rtk
```

Remove with `dsh plugin --profile web remove @jayyuen66/dsh-rtk`. The package is on the public npm registry; no credentials, no scoped-registry line.

- **Node.js `^24.22.3 || >=26.13.1`** (24.22.3 or newer in the 24.x line, or 26.13.1 or newer; ESM-only; `engines.node` matches the host's Node support range; the host's own range still governs whether the host starts).
- **Host `dsh` on the `^0.4.0-rc.1` line.** The host reads `engines.dsh` (`^0.4.0-rc.1`) and **decides alone**, prereleases included; hosts outside the window need the explicit risk grant `dsh plugin --profile <p> allow-version <pkg>@<ver> --dsh-version <exact> --accept-risk`. The support window rolls: this package is verified against every released host version inside the window at publish time and re-verified once the window moves, so the version number in this bullet is not a standing promise.
- **No `@deepseek-ai/*` under `dependencies`** (`test/publish-manifest.test.ts`). Host packages imported as runtime values are exact-pinned in `devDependencies` and declared with the same caret window in `peerDependencies`. The bare `@deepseek-ai/dsh` umbrella and `@deepseek-ai/dsh-fs-patch` are not runtime value imports in plugin code, so they are not npm peers; `dsh-fs-patch` remains a development/test dependency. Type-only and test-only host packages stay in `devDependencies`; the exact build pin of the browser module-table entry `@deepseek-ai/dsh-client-ui-primitives/client` also remains there, while the package is declared an **optional peer** on the same caret window (`^0.4.0-rc.1`) and the client build externalizes it so the host supplies the frozen module. `react` and `react-dom` are optional peers because the shared client UI and client integration tests render through React DOM. `prepack` rebuilds the artifacts, which are never committed.
- **`rtk >= 1.4.0` must be on `PATH`.** It is the only runtime dependency beyond npm: `brew install rtk` on macOS/Linux, `winget install rtk-ai.rtk` on Windows. Without it the plugin still loads and every compression path fails open. CI runs the real CLI circuits against 1.4.0.

## <img src="https://api.iconify.design/lucide/circle-check.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Verify it is live

1. **The layer is mounted.** `dsh --profile web --dump-config` ends with `# == @jayyuen66/dsh-rtk` plus `- id: rtk`. That command is the only accepted signal and is **not read-only** — read layer lines from stdout **and** check stderr separately; accept both `# == <layer>` and `# == <layer>, patched by <path>`.
2. **rtk is found.** The card's readiness line names the binary it resolved and its version. `rtk not found` there means the host process's `PATH` differs from your shell's.
3. **A command is compressed.** With `enabled: true` and the card's counters at zero, ask the model to run a build or a test suite: the next card refresh shows the call and the byte delta.
4. **The card renders.** The settings page lists "rtk 输出压缩" (or its English title); toggling a value plus **Save** round-trips with a 200 and the dirty state clears.

## <img src="https://api.iconify.design/lucide/circle-slash.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> What it does not provide

- **No HTTP route of its own.** The card's data plane is the official Typert Remote namespace through the host `/api` gateway; auth, Host/DNS-rebinding/Origin checks and body limits are all the gateway's.
- **No CLI subcommand.** `dsh rtk …` does not exist.
- **No rtk code bundled.** The plugin invokes the `rtk` command as a subprocess and consumes its stdout. rtk's Apache-2.0 surface is what it uses; nothing from the BUSL engine is linked or redistributed.
- **No rewriting of input arguments.** dsh deliberately forbids `tools/pre-execute` from rewriting a tool call's arguments (they are already logged and rendered). The `prefix` shape therefore works by shadowing `bash` per agent, not by mutating an existing call.
- Required surfaces: `settings` / `tools` / `subprocess` / `workingDirectory` (all in `inject`). `spillStore`, `sandboxPolicy` and `storageDomain` are read through `ctx.get()` and degrade gracefully when absent — `storageDomain` is only consulted once to migrate the old accumulator, so its absence merely costs a slice of historical counters.

## <img src="https://api.iconify.design/lucide/plug.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Enabling it in dsh

- The bundle patch carries the `- id: dsh-plugin-shared` supplier row (keep it enabled; disabling it removes the cards' shared component supply) and a bare-name `- id: rtk` entry. This package declares `^0.3.10`; a profile `overrides` pin must not go lower (shared `0.3.10` is the first release on the host `0.4.0-rc.1` line). This release imports `remoteServiceKey` from `./client`, first exported in shared `0.3.8`; shared `0.3.10` is published and the umbrella catalog carries `^0.3.10`.
- A missing injection surface leaves the entry inactive (`pending (waiting for service: …)`); `settings` / `tools` / `subprocess` / `workingDirectory` are in `inject`, while `spillStore` / `sandboxPolicy` / `storageDomain` are read through `ctx.get()` and degrade gracefully.
- Precedence: card value > row `config:` > schema default. `enabled` has no static default: unset, it follows rtk readiness (off when missing or too old, on once a supported version is found); a manual toggle pins it. Switches and shape selection apply on the next tool call.

## <img src="https://api.iconify.design/lucide/sliders-horizontal.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> The two shapes

| | **prefix** | **pipe** |
| --- | --- | --- |
| When | before the command runs | after the shell result exists |
| How | shadow `bash` per agent, ask `rtk rewrite`, run the rewritten form | feed captured stdout through `rtk pipe -f <filter>` |
| What the model sees | the compressed output of the rewritten command | the compressed output, original markers and exit code preserved |
| Failure mode | rewrite rejected → original command runs | filter unusable → original text delivered |
| Compound commands | rewritten segment by segment: only the output-bearing segment changes | the whole command's output is compressed together |
| Default | on when `enabled` is on | off — it changes what the model sees, so it is turned on deliberately |

The prefix shape shadows the first shell the agent really exposes (`bash`, then `pwsh`; Windows hosts normally see the latter). Whatever keeps the shadow from being installed (`rtk` missing from `PATH`, no shell tool, `enabledForms` without `prefix`, a rejected registration) is reported once at the default log level, and `tools/change` re-checks live agents so a later registration cannot quietly displace it. A PTC root only exposes `run_code`, so it goes through the plugin-side raw registration bridge and keeps `pipe` available; it falls back to `prefixPtc` with `pipe` intact when the host stops exposing its per-scope resolver. A nested `bash` call inside a PTC program is still a separate tool call and passes through the same `tools/post-execute` waterfall; pipe decisions use the inner tool name, command, working directory, agent, and structured result, and do not branch on `rootCallId`, `parent`, or `toolStep`.

Compound commands are rewritten segment by segment: the separator sequence of the original and of rtk's product must match one for one, and every segment runs P1–P4 (untouched segments byte-identical; a touched one may only gain a leading <code>rtk </code>, with `env` / `command` / `time` / `nohup` and variable assignments allowed before it, while wrappers that change exit code or output semantics such as `sudo` / `uv run` / `timeout` / `nice` / `xargs` are rejected). Anything else runs the original command.

## <img src="https://api.iconify.design/lucide/message-square-text.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> What the model is told

Compression that the model cannot reason about is a trap: an output with its middle cut looks exactly like a short output. So the plugin registers two things when it loads.

**A resident summary** (`rtk-usage`, order 1565) goes into the system prompt. It only carries the three facts that change a decision: reading commands whose operands carry no log extension are never compressed (log files get a window instead), whatever was dropped can be retrieved, and `rtk bypass <cmd>` is the one clean way to keep a command verbatim.

**The full rules** — both compression layers, the exact "never touched" predicate (`isReadingTarget`: a reading command whose operands carry no log extension), the four retrieval markers, and where the data lives — are registered as the virtual skill `rtk`. It shows up in the skill catalog from the first step of every session, so the model can load it by name (`skill({ name: "rtk" })`) when it needs to judge whether an output is an excerpt. The body is not pushed into the context by default; the resident summary plus the catalog line is what every turn pays for.

Both are optional in the same way: `@deepseek-ai/dsh-skill` and `@deepseek-ai/dsh-system-prompt` live in `devDependencies` only (they are host-provided at runtime, and the packages are peers-free because of it). If the skill service is not loaded, only the loadable body is missing — the resident summary still describes the rules.

## <img src="https://api.iconify.design/lucide/settings.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Settings

Settings live on the **rtk** card in the plugin detail page. The ten non-master controls are grouped by purpose and carry one-line hints in the host's language. The `enabled` toggle has no inline hint; until it is set explicitly, it follows rtk readiness, and a manual toggle pins the choice.

The config schema has 15 fields; 14 of them carry built-in defaults, while `enabled` follows rtk readiness until you set it explicitly. 11 of them volatile — the settings card writes those and they take effect on the next tool call, `enabledForms` included. The remaining **non-volatile deployment values**, 4 of them, are read once at assembly, so changing them needs a restart.

| Key | Default | Effect |
| --- | --- | --- |
| `pipeTimeoutMs` | `3000` | Maximum wait for `rtk pipe`, in milliseconds. |
| `rewriteTimeoutMs` | `2000` | Maximum wait for a rewrite, in milliseconds. |
| `rewriteCacheSize` | `256` | Number of rewrite results kept in memory. |
| `logFilterMode` | `'off'` | Assembly-time log-filter mode. |

## <img src="https://api.iconify.design/lucide/chart-column.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Insights

The left sidebar gains an rtk page. **The two shapes are reported separately and never merged**: prefix reports how many commands were rewritten and how many tokens that saved; pipe reports how many outputs were compressed and how many tokens that saved. They are not the same quantity, and one blended savings rate would explain neither.

- **Tabs**: rewrite (prefix) / compression (pipe).
- **Window and granularity**: 7 / 30 / 90 days, day / week / month. Empty buckets inside the window are zero-filled, so the x-axis is a stable time axis rather than "the days that happened to have data".
- **Project scope**: switch between all projects and the current project. Requests accept only the `all` or `project` enum; clients cannot pass an arbitrary path. The current root is resolved from the host's `workingDirectory.defaultDirectory` and canonicalized with `realpath`; if that service is absent or returns an empty value, the plugin falls back to `process.cwd()`. A canonicalization error keeps the raw path and continues with it as the filter root; the scope remains available unless the final value is empty or the directory service throws. If no non-empty directory can be resolved, the project response has an empty `projects` list and `project.reason: "working-directory-unavailable"`; the availability payload separately exposes `projectScopeUnavailable`, and all-project data is never substituted. The remote insights method has no agent/session context, so it uses the host's default working directory rather than resolving the exact session that made the call.
- **KPI row**: rewrites or compressions (per form), trigger rate (prefix rewrite attempts or pipe filter candidates over all bash calls), tokens saved, savings rate, average latency (rewrite- or compression-related commands), skipped count (recorded prefix gate skips or pipe candidate skips; prefix rewrite failures, timeouts, and verification rejects have separate counters).
- **Combination chart**: bars are tokens saved per bucket, the line is the savings rate on a second axis. **Under three buckets with savings it falls back to bars, and says so** — a line through two points is not a trend, it is a misreading. The rate is not lost in that mode: it is in the KPI row and the tables, and the note under the chart points there.
- **Why this one was not compressed**: the latest event plus the top reasons in the window.
- **Parse-failure projects**: rtk 1.4.0 records `parse_failures.project_path`; the rtk self section shows the top five project locations by failure count, with recovered counts. The all-project view keeps the existing display behavior. The current-project view shows only paths relative to the project root, renders the root as `.`, and renders paths outside the root as `<other-project>`. Empty paths are excluded from project aggregation; when an old ledger lacks `project_path`, project-scoped failure totals, locations and recent details return empty collections instead of a missing-column error.
- **Recent failures**: prefix shows time, command, recovery status and location, capped at the ten most recent rows to match `rtk gain --project`; commands are truncated at 40 characters. The timestamp is truncated to the minute, and recovery comes from `fallback_succeeded`. rtk's recent-failure output has no exit-code field, so the plugin does not invent one. Commands that may contain paths are redacted before return, and the raw error message is not projected.
- **Detail tables**: prefix by the command families of the segments that were actually rewritten, plus working directory; pipe by filter, command family and working directory. A compound command only counts the segments that really got the `rtk` prefix — rtk's own ledger is one row per segment, so `cd x && rtk git diff && rtk cargo test` lands as two rows (`git diff`, `cargo test`) and `cd x` has none. Project scope filters command daily aggregates, command families, working directories, earliest timestamp, recent commands and overflow counts through `commands.project_path`; `parse_failures.project_path` and `recall_events.project_path` use the same scope. Window and granularity semantics remain unchanged.
- **Suggestions**: low-yield filters, enabled-but-never-hit filters, disabled-but-clearly-compressible filters, low-yield command families.
- **Data note**: the start date, and the concrete reason when a ledger cannot be read (read-only sandbox, missing database, unreadable file, unexpected shape), or when the agent uses a PTC root without a visible raw `bash` registration, when rewriting is switched off, or when it is on but the shadow was never installed.

Charts use [Apache ECharts](https://echarts.apache.org/) 6.1, **loaded on demand**: it is not in the entry bundle at all, and only opening this page downloads the half-megabyte charting code as a package-local chunk (`client.insights-echarts.js`, pulled by the host through `require.async`; switching tabs does not download it twice). The two-bar chart on the settings card shares the same chunk. License and copyright notices are in `THIRD_PARTY_NOTICES.md`.

## <img src="https://api.iconify.design/lucide/lock.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Data and privacy

- **Command text leaves the host process only as an argv to your own `rtk` binary.** No network call is made by this plugin.
- **One ledger for the rtk subprocesses the plugin instruments.** The ledger lives in dsh's own directory: `$DSH_HOME/rtk/history.db` (default `~/.dsh/rtk/history.db`, with `$DSH_HOME` resolved the same way the host resolves it). The plugin injects `RTK_DB_PATH` into every rewritten `rtk` segment, so those subprocesses write their command rows to this ledger. The same prefix carries `RTK_RECALL_DB` at `$DSH_HOME/rtk/recall.db`: rtk folds long output and keeps the elided middle there, so the `[+N hidden: rtk recall <hash>]` pointers in a compressed line resolve inside dsh instead of the global `recall.db` your terminal uses (without the variable rtk writes to that global file — measured: a single `rtk ls -la` under a clean `HOME` creates it). A bare `rtk recall` segment that passes through without a rewrite is given both variables, so the retrieval pointer resolves and rtk 1.4.0 records the recall in dsh's own ledger. `rtk recall <hash>` returns only the elided middle by default; add `--full` for the whole output, `--from` / `--lines` for a line range, or `--grep` to filter. The Insights footer reports how many entries that store holds and how much disk it takes, plus the window's measured recall events and tokens. The entry count is `COUNT(*)` on the physical `recall` table and the size is the main `recall.db` file size, excluding SQLite `-wal`/`-shm` sidecars. These are storage metrics, not rtk's `recall_stats` report: `recall_stats.elisions` and `recall_stats.recalls` are not separate footer metrics, and `recall_stats.recalls` counts first successful SQLite reads per stored entry while `recall_events` counts emitted retrieval events in the selected window. Calls outside the plugin's rewrite and recall-passthrough paths do not receive these environment variables; terminal `rtk` calls and `rtk gain` use rtk's default database or a path configured outside the plugin unless their environment already points at the same ledger. Pipe compression counters and the per-event detail of both shapes live in `dsh_*` tables in the same database (SQLite via `node:sqlite`; if it cannot be opened only the statistics are lost, compression is unaffected). rtk never reads those tables and never drops them; kept for 90 days, no lifetime total.
- **The plugin's own tables and page do not normally store full commands, arguments or output.** They keep the command family (a template-level name like `cargo test` or `git status`), the working directory, the filter name, the reason and counters. rtk's tables in that ledger do hold `original_cmd`; the plugin normally reads only its command family. The only exception is the recent-failure table, which projects time, recovery status, a relative location and a redacted command. The project root is used only for SQL filtering and command redaction and is never returned; the project name is the final directory component. The all-project view also hides home directories and full absolute paths: a directory directly under the home directory appears as `<home>/<name>`, while deeper paths keep only the final two components. In commands, the project root is replaced with `.`; the home directory, `$HOME`, `~`, quoted absolute paths, external absolute paths and Windows drive paths are replaced with `<home>` or `<path>`.
- **Tokens are estimated by the host's `tokenMeter`** (falling back to `bytes / 4` when the service is absent — the same density as rtk's own `estimate_tokens_from_len`). The pipe form measures both ends, so its saving is measured; what prefix saves is the book rtk keeps for "original vs rewritten command", which the plugin only reads rather than estimates itself. A successful pipe event prices the final tool-result text and each separate `additionalContexts` message separately; with a real meter, each message also carries its normal message overhead.
- **The three sandbox modes differ.** Under `read-only` the prefix savings cannot be read (the ledger is not writable, so the page says so plainly while the rewrite counters stay visible) and pipe statistics keep working; under `workspace-write` the plugin registers `$DSH_HOME/rtk/` as a session-scoped writable root (through its physical path, so a symlinked `/tmp` still lands) and both faces work normally; `danger-full-access` adds no further restriction.
- **"Clear" sits behind a confirmation and empties both sides of dsh's ledger**: rtk's tracking tables (five in 1.2.1; six from 1.3.0, including `recall_events`, deleted the same way `rtk gain --reset` deletes them) plus the plugin's own `dsh_*` tables. When `$DSH_HOME/rtk/recall.db` exists, the same rtk 1.4 reset also clears `recall_stats` and `tee_reads` and sets `recall.recalled = 0`; stored `recall` blobs are kept, so existing retrieval pointers still resolve. The plugin does not run rtk's recall schema migration, so a missing counter table or `recalled` column is skipped. A failure while resetting recall is logged and does not roll back the already committed tracking reset. Only files under the configured dsh ledger directory are touched; **your global `rtk gain` history stays put unless `RTK_DB_PATH` or `RTK_RECALL_DB` points at the same database**, which is exactly what the confirmation says. The old single accumulator (the `rtk_stats` storage domain) is migrated once into a snapshot the first time it is opened, and never accumulates again.
- **Compressed originals can be spilled** into the host's spill area when they exceed the inline budget — the same mechanism every other host tool uses, with the same per-session partition.
- **Truncated output is read in full; the gain gate and accounting use the final model-visible surface.** When a structured receipt is marked `truncated=true` and its spill file can be read, rtk receives the complete original text. Let \(B_0\) be the original visible bytes: retained stdout tail and its host truncation notice, the `[stderr]` block, and the exit marker. Let \(B_1\) be the bytes of the accepted replacement: the capped stdout body including plugin cap or recovery lines, the same host truncation notice, stderr block and exit marker, plus the standalone spill retrieval text attached through `additionalContexts`. A pipe result is accepted only when \(B_1 < B_0 \times \text{minGainRatio}\); equality at the configured ratio remains a `guard:low-gain` rejection. `originalBytes` and `originalTokens` always describe \(B_0\) and its token estimate; a successful event records \(B_1\) and the sum of token estimates for the final tool result and spill context message. A skipped event keeps `compressedBytes` and `compressedTokens` at zero. The cap reserves the host notice, stderr and exit marker; if those fixed bytes alone exceed `stdoutCapBytes`, or the capped body still cannot fit, the replacement is rejected as `cap-overflow` instead of dropping stderr or the exit marker. The spill retrieval message is a separate model message, so it is not part of the tool-result stdout byte cap but is included in \(B_1\) and token accounting. A missing spill backend, missing session, failed spill write, unavailable full-text spill, or a required cap/recovery path without a locator fails closed with the corresponding spill or cap reason rather than accepting an unrecoverable or enlarged result.

## <img src="https://api.iconify.design/lucide/triangle-alert.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Known boundaries

- **`rtk rewrite` does not know whether a flag asks for more detail.** It rewrites `cargo test -- --nocapture` and `pytest -vv` just like the quiet form, and the detail is then compressed away. The plugin refuses to rewrite any command carrying a detail flag; when it does compress, the loss is bounded by the guard, not by rtk.
- **`npm run <script>` is never rewritten.** rtk maps a script name to a tool name (`npm run lint` → `rtk lint`), which would run ESLint instead of your script. The plugin drops any rewrite that removes a word from the original command.
- **Listing commands fold.** `ls`, `find`, `grep`/`rg` can replace a long listing with a `+N more` marker; the guard detects the marker family and rejects the compression, so folded listings never reach the model through this plugin.
- **Approvals see the command you asked for, not the rewritten one.** The shadow rewrites `args.command` inside `execute`, which runs *after* the pipeline's `tools/pre-execute` stage. General command approval (auto-review, danger-guard, Claude-Code-style hooks) therefore evaluates the frozen original arguments (`cargo test`) while the rewritten form (`rtk cargo test`) is what actually runs. Sandbox escalation approval is *inside* `orig.execute` and is preserved untouched, because the plugin never spawns the command itself. The plugin's own safety net in front of that gap consists of the deny table (only `aws`, where rewriting changes the exit code: a missing `aws` gives 127 natively and 1 through rtk), the P1–P4 rewrite checks (only a prefix may be stripped, no script-runner word may disappear), and fail-closed handling for rtk `rc=2`. When rtk returns a deny message, the command stops with that message. Without a message, the command continues only after the host approval service returns `allowed-once`; rejection, cancellation, an unavailable approval service, a missing agent, an approval error or an unknown result all stop the original command. `RTK_REWRITE_HOST` only changes the default-Ask path when no rule matched; it does not relax an explicit rtk deny. Danger commands (`rm -rf`, `git push --force`) are not in rtk's rewrite surface at all, so they run unchanged and are reviewed unchanged — danger-guard is not bypassed.
- **A segment that fails the gate is restored, the rest still gets rewritten.** `cd x && aws s3 ls && cargo test` becomes `cd x && aws s3 ls && rtk cargo test`: rtk rewrites every segment it recognizes, so the plugin puts the gated ones back verbatim instead of handing the whole line back. The gate is evaluated **per segment**, because `cd x && git diff` starts with `cd` — evaluating the whole string would disable the entire table. What the gate no longer does is refuse a command because its output would merely get shorter: `git diff` / `git log` / `ls` / `find` / `grep` are rewritten like anything else, and the compression shapes own the "output got shorter" question.
- **`rtk pipe` on a failing pytest run keeps the failure names but not always the assertion body.** The guard checks for a success claim and for the failing line; a filter output that passes both but still loses detail is a known limit of the filter, not of the guard. The local Vitest text path removes passing lines directly and keeps failure blocks and summaries; rtk 1.4.0's JSON report-file parsing is a separate upstream capability (see `enabledFilters` above).
- **Project filtering currently covers the rtk ledger, not the plugin's daily aggregate tables.** `commands`, `parse_failures` and `recall_events` have `project_path`, so project scope filters them in SQLite. The plugin-owned `dsh_*` daily tables have no working-directory or project dimension, so compression metrics, plugin daily KPIs, reason counts and suggestions still use the existing global aggregation. Per-project versions of those metrics require an idempotent schema migration, historical backfill and query changes. The remote insights method also cannot identify the calling session; the project root is the host default working directory. With multiple parallel sessions and a default directory different from the calling session, results may not belong to the requested project.
- **On Windows, rtk's hook state directory is isolated on a best-effort basis.** The plugin sets `HOME` / `USERPROFILE` / `APPDATA` / `LOCALAPPDATA` for `rtk hook`, but rtk resolves its data directory through the Known Folder API, so those variables may be ignored; the pipeline config stays pinned through `RTK_CONFIG_DIR`. The status-file redirect has not been verified on a real Windows machine.

## <img src="https://api.iconify.design/lucide/wrench.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> Development

```sh
pnpm install --ignore-scripts
pnpm run check          # check:pre (gates, source only) + build + test + check:post (coverage, assembly)
pnpm run check:ci  # same chain without the trailing check:post — what CI runs; assembly evidence needs a real host (721M) and is recorded locally
```

`pnpm --config.verify-deps-before-run=false run smoke dsh-rtk` from the umbrella workspace mounts the package into a sandbox `DSH_HOME`; the accepted signal is the `--dump-config` layer line.

The integration tests spawn the real `rtk` when it is on `PATH`. Set `DSH_RTK_TEST_MODE=fake` to skip those circuits, or `real` to make a missing rtk a failure; the default `auto` runs them when present and skips them otherwise.

## Feedback

Issues and pull requests are welcome: [https://github.com/JayYuen666/dsh-rtk/issues](https://github.com/JayYuen666/dsh-rtk/issues).

If a plugin fails to boot, include the dsh host version, the profile install shape, and the browser console line. The `missed the module table` line is especially useful: it tells us whether the shared client row was materialized.

## <img src="https://api.iconify.design/lucide/scale.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> License

MIT for this plugin. rtk is Apache-2.0 for the CLI and command filters this plugin uses; see `THIRD_PARTY_NOTICES.md`.
