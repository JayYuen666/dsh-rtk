/**
 * `dsh_*` 统计表的 DDL 与两段迁移/校验逻辑，运行期与显式迁移入口共用这一份。
 *
 * **为什么单独一个模块**：运行期（`insights-store.ts`）只做校验，建表/补列只在用户显式跑的
 * `scripts/migrate-insights.mjs` 里发生。DDL 只能有一份，否则「脚本建的表」与「运行期以为的表」迟早
 * 分家；把它放在 `lib/` 而不是塞进脚本里，是为了让脚本能直接 import 这份单一来源
 * （Node 24+ 默认的 type stripping 允许脚本 import `.ts`，不依赖构建产物）。
 *
 * 校验只回答「能不能用」，不修库：缺表/缺列时抛错，消息里给出可复跑的迁移命令。旧库因此
 * 不会在打开时被静默改结构——用户先跑迁移，再打开插件。
 */
import type { DatabaseFace } from "./sqlite-face.ts";

/** 建表语句。全部 `IF NOT EXISTS`：重复执行（迁移脚本跑两次）是幂等的。 */
export const INSIGHTS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS dsh_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dsh_pipe_days (
  day TEXT PRIMARY KEY, bash_calls INTEGER NOT NULL DEFAULT 0, compressed INTEGER NOT NULL DEFAULT 0,
  original_tokens INTEGER NOT NULL DEFAULT 0, compressed_tokens INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0, latency_ms_sum INTEGER NOT NULL DEFAULT 0,
  latency_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dsh_pipe_events (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, filter TEXT NOT NULL,
  command_family TEXT NOT NULL, workdir TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL,
  original_tokens INTEGER NOT NULL DEFAULT 0, compressed_tokens INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0, original_bytes INTEGER NOT NULL DEFAULT 0,
  compressed_bytes INTEGER NOT NULL DEFAULT 0, latency_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dsh_pipe_skip_reasons (
  day TEXT NOT NULL, reason TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, reason)
);
CREATE TABLE IF NOT EXISTS dsh_prefix_days (
  day TEXT PRIMARY KEY, bash_calls INTEGER NOT NULL DEFAULT 0, gate_skips INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0, rewritten INTEGER NOT NULL DEFAULT 0,
  no_rewrite INTEGER NOT NULL DEFAULT 0, verify_rejected INTEGER NOT NULL DEFAULT 0,
  rewrite_error INTEGER NOT NULL DEFAULT 0, timeout INTEGER NOT NULL DEFAULT 0,
  latency_ms_sum INTEGER NOT NULL DEFAULT 0, latency_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dsh_prefix_gate_reasons (
  day TEXT NOT NULL, reason TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, reason)
);
CREATE TABLE IF NOT EXISTS dsh_prefix_events (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, day TEXT NOT NULL, reason TEXT NOT NULL,
  command_family TEXT NOT NULL, workdir TEXT NOT NULL, latency_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS dsh_potential_filters (
  day TEXT NOT NULL, filter TEXT NOT NULL, matches INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day, filter)
);
CREATE TABLE IF NOT EXISTS dsh_last_events (
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, form TEXT NOT NULL, status TEXT NOT NULL,
  reason TEXT NOT NULL, command_family TEXT NOT NULL, workdir TEXT NOT NULL,
  filter TEXT, size_bucket TEXT NOT NULL,
  saved_tokens INTEGER, savings_pct REAL, latency_ms INTEGER
);
`;

/** 旧库的 `dsh_last_events` 只有八列，这三列是后加的（建表语句已含，旧库由迁移补）。 */
const LAST_EVENT_ADDED_COLUMNS: readonly (readonly [string, string])[] = [
  ["saved_tokens", "INTEGER"],
  ["savings_pct", "REAL"],
  ["latency_ms", "INTEGER"],
];

/**
 * 运行期必需的九张表与各自的列。列清单必须与建表语句一致：运行期的 SQL 会直接用这些列，
 * 少了任何一列都会在查询时炸在更难读的地方。
 */
export const INSIGHTS_REQUIRED_TABLES: readonly (readonly [string, readonly string[]])[] = [
  ["dsh_meta", ["key", "value"]],
  [
    "dsh_pipe_days",
    [
      "day",
      "bash_calls",
      "compressed",
      "original_tokens",
      "compressed_tokens",
      "saved_tokens",
      "latency_ms_sum",
      "latency_count",
    ],
  ],
  [
    "dsh_pipe_events",
    [
      "id",
      "ts",
      "day",
      "filter",
      "command_family",
      "workdir",
      "status",
      "reason",
      "original_tokens",
      "compressed_tokens",
      "saved_tokens",
      "original_bytes",
      "compressed_bytes",
      "latency_ms",
    ],
  ],
  ["dsh_pipe_skip_reasons", ["day", "reason", "count"]],
  [
    "dsh_prefix_days",
    [
      "day",
      "bash_calls",
      "gate_skips",
      "attempts",
      "rewritten",
      "no_rewrite",
      "verify_rejected",
      "rewrite_error",
      "timeout",
      "latency_ms_sum",
      "latency_count",
    ],
  ],
  ["dsh_prefix_gate_reasons", ["day", "reason", "count"]],
  ["dsh_prefix_events", ["id", "ts", "day", "reason", "command_family", "workdir", "latency_ms"]],
  ["dsh_potential_filters", ["day", "filter", "matches"]],
  [
    "dsh_last_events",
    [
      "id",
      "ts",
      "form",
      "status",
      "reason",
      "command_family",
      "workdir",
      "filter",
      "size_bucket",
      "saved_tokens",
      "savings_pct",
      "latency_ms",
    ],
  ],
];

/** 可复跑的迁移命令（校验失败时原样写进错误消息）。 */
export function insightsMigrationCommand(dbPath: string): string {
  return `node scripts/migrate-insights.mjs --db "${dbPath}"`;
}

function tableNames(db: DatabaseFace): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all<{ readonly name: string }>();
  return new Set(rows.map((row) => row.name));
}

function columnNames(db: DatabaseFace, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all<{ readonly name: string }>();
  return new Set(rows.map((row) => row.name));
}

/** 单张表的缺口：表本身缺失只回一句，否则逐列点名缺哪几列。 */
function tableIssues(
  db: DatabaseFace,
  tables: ReadonlySet<string>,
  table: string,
  columns: readonly string[],
): string[] {
  if (!tables.has(table)) {
    return [`missing table ${table}`];
  }
  const present = columnNames(db, table);
  return columns
    .filter((column) => !present.has(column))
    .map((column) => `missing column ${table}.${column}`);
}

/** 校验结果：每条是一句可直接读的缺口描述；空数组表示库可用。 */
export function inspectInsightsSchema(db: DatabaseFace): string[] {
  const tables = tableNames(db);
  return INSIGHTS_REQUIRED_TABLES.flatMap(([table, columns]) =>
    tableIssues(db, tables, table, columns),
  );
}

/**
 * 运行期校验：库结构不是迁移后的形状时抛错（调用方按「统计不可用」处置）。
 * @param db - 已打开、已设过 PRAGMA 的库
 * @param dbPath - 库文件路径（只用于错误消息里的迁移命令）
 */
export function assertInsightsSchema(db: DatabaseFace, dbPath: string): void {
  const issues = inspectInsightsSchema(db);
  if (issues.length === 0) {
    return;
  }
  throw new Error(
    `insights schema is not migrated (${issues.join("; ")}); run ${insightsMigrationCommand(dbPath)}`,
  );
}

/**
 * 显式迁移：建缺的表、补缺的列。只由 `scripts/migrate-insights.mjs`（或测试夹具）调用，运行期不调用。
 * 重复执行安全：全部 DDL 带 `IF NOT EXISTS`，补列前先查 `PRAGMA table_info`。
 * @param db - 已打开的库
 */
export function migrateInsightsSchema(db: DatabaseFace): void {
  db.exec(INSIGHTS_SCHEMA_SQL);
  const present = columnNames(db, "dsh_last_events");
  for (const [name, type] of LAST_EVENT_ADDED_COLUMNS) {
    if (!present.has(name)) {
      db.exec(`ALTER TABLE dsh_last_events ADD COLUMN ${name} ${type}`);
    }
  }
}
