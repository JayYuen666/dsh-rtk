# dsh-rtk

![Capability map: two forms, the cleaning pipeline, the recall path, the Insights page, private ledgers and the settings card.](images/capability-map.svg)

![Six-stage pipeline: rewrite, execute, filter, compact, record; every stage fails open and the dashed path returns to raw output.](images/rewrite-flow.svg)

![Eleven card fields and four restart values: forms, denied prefixes, filter allowlist, byte and gain thresholds, window ends, hint toggle, host env; the four assembly-time values sit below.](images/settings-card.svg)

![The rtk Insights page counts prefix and pipe apart; on the right are history.db, recall.db, pipeline.toml, hook.db and the reset boundary; the sandbox modes sit below.](images/insights-ledger.svg)

## Insights project scope and path privacy

The insights request `scope` accepts only `all` or `project` and defaults to `all`; clients cannot submit an arbitrary project path. The host resolves the root from `workingDirectory.defaultDirectory`, canonicalizes it with `realpath`, and falls back to `process.cwd()` when the service is absent or returns an empty value. A canonicalization error keeps the original path, matching the upstream `canonicalize().unwrap_or(cwd)` behavior. If the working-directory service throws or the final value is empty or non-string, the response contains empty project-scoped data with reason `working-directory-unavailable` and does not fall back to global data. The remote insights method has no session or agent context, so it currently uses the host's default working directory rather than resolving the exact session for each remote call.

Project scope filters `commands.project_path` and `parse_failures.project_path` in the rtk ledger. The current directory matches exactly, and nested paths use prefix matching for both POSIX `/` and Windows `\` separators; GLOB metacharacters are escaped as literals. When an old ledger lacks `project_path`, project-scoped aggregates are empty instead of treating the missing column as a non-schema read error. The plugin-owned `dsh_*` daily tables have no project dimension, so compression metrics and their KPIs, reason counts and suggestions remain global. Per-project versions of those metrics require an idempotent migration, historical backfill and query changes.

Recent failures are limited to the ten most recent rows and contain timestamp, command, recovery status and location; recovery comes from `fallback_succeeded`. Upstream has no exit-code field, so no exit code is returned, and raw error messages that may contain paths are not projected. Timestamps are truncated to minutes and commands to 40 characters.

Responses omit absolute project roots, home directories and unredacted commands. Paths in project scope are relative to the root, the root itself renders as `.`, and paths outside it render as `<other-project>`. The all-project view keeps the final two path components; a direct child of the home directory renders as `<home>/<name>`. In commands, the project root is replaced with `.`, while the home directory, `$HOME`, `~`, quoted absolute paths, external absolute paths and Windows drive paths become `<home>` or `<path>`. The project name is only the final directory component; the root is used solely for server-side SQL filtering and redaction.

Issues and PRs: https://github.com/JayYuen666/dsh-rtk/issues
