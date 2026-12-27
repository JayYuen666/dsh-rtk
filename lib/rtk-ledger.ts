/**
 * 账本的读取侧：只读聚合、沙箱登记与清零。账本是 dsh 自己的那一份
 * （`$DSH_HOME/rtk/history.db`，位置由 `lib/rtk-paths.ts` 算），所以这里读到的每一行都来自
 * dsh 会话——用户在自己终端里跑的 rtk 写在另一份全局账本里，不在这条链上。
 *
 * **位置解析住在 `lib/rtk-paths.ts`**：这里只剩「拿到一个路径之后做什么」。分开的理由是路径要
 * 三处共用（读面、写面、沙箱登记），而「怎么写 SQL」只属于读面。
 */
import { existsSync, lstatSync, mkdirSync, statSync } from "node:fs";

import type { InsightsRequest } from "./insights-shape.ts";
import { projectPathFilter, RECENT_FAILURE_LIMIT } from "./project-scope.ts";
import type { ProjectPathFilter } from "./project-scope.ts";
import { physicalDirOf } from "./rtk-paths.ts";
import { closeQuietly, errorFieldOf, openSqlite } from "./sqlite-face.ts";
import type { DatabaseFace, ImportSqlite, SqliteValue } from "./sqlite-face.ts";
import { windowStartDay } from "./time-buckets.ts";

export type { DatabaseFace, SqliteModule } from "./sqlite-face.ts";

/** 一天的分桶行。 */
export interface LedgerDayRow {
  readonly day: string;
  /** 当天写入 rtk 账本的原始命令条数；作为 SQL 聚合结果保留，具体页面指标由 service 按口径计算。 */
  readonly commands: number;
  readonly input: number;
  readonly output: number;
  readonly saved: number;
}

/** 按原始命令分组的行。 */
export interface LedgerCommandRow {
  readonly original_cmd: string;
  /**
   * rtk 记下的改写后命令行。
   *
   * 读面只用 `original_cmd` 折家族：`rtk_cmd` 恒为 `rtk <original>`，拿它折出来是同一个答案，
   * 而它会让「按家族分组」这件事多一个可能与 `original_cmd` 不一致的输入。留着是因为这条
   * SQL 的 `GROUP BY` 本来就带着它（同一个命令行 + 同一种改写才该合成一行）。
   */
  readonly rtk_cmd: string;
  readonly commands: number;
  readonly input: number;
  readonly output: number;
  readonly saved: number;
}

/** 按项目目录分组的行。 */
export interface LedgerWorkdirRow {
  readonly project_path: string;
  readonly commands: number;
  readonly input: number;
  readonly saved: number;
}

/**
 * rtk 自己「没认出命令、退回原样执行」的那本账（`parse_failures` 表）。
 *
 * `total` 是窗口内所有解析失败，`recovered` 是其中 `fallback_succeeded = 1`（退回原样执行
 * 之后照样跑成了）的那部分。rtk 的 `rtk gain -F` 报这两个数再加一个回收率；这里只搬两个
 * 计数，百分比由界面算——它是 100 × recovered / total，total 为 0 时**没有回收率可言**
 * （rtk 自己在这种情况下给 0.0%，那是「没东西可回收」不是「一次都没救回来」）。
 */
export interface ParseFailureLocation {
  readonly projectPath: string;
  readonly count: number;
  readonly recovered: number;
}

export interface ParseFailureRecentRow {
  readonly timestamp: string;
  readonly rawCommand: string;
  readonly recovered: boolean;
  readonly projectPath: string;
}

export interface ParseFailureTally {
  readonly total: number;
  readonly recovered: number;
  /** 按 `parse_failures.project_path` 聚合的前几项；旧库没有该列时为空数组。 */
  readonly locations: readonly ParseFailureLocation[];
  /** 最近失败明细；旧库缺少 `project_path` 或 `raw_command` 时为空数组。 */
  readonly recent: readonly ParseFailureRecentRow[];
}

/**
 * `recall.db` 的两个读数：存了多少条、主库文件占多少字节。
 *
 * 这是**取回通道**的物理存储体检数，不是节省量，也不是 rtk `recall_stats` 的业务计数：
 * rtk 把被折叠掉的中段（`[+N hidden: rtk recall <hash>]` 指向的那些）存进这里，模型可以按
 * hash 取回。字节数只统计主库文件，不含 `-wal`、`-shm` 侧车文件。页脚显示它只为一件事——
 * 让人知道「有一个库在悄悄长大」，以及去哪个目录找它。
 */
export interface RecallTally {
  readonly entries: number;
  readonly bytes: number;
}

/**
 * rtk 1.3.0 起的 `recall_events` 汇总（`history.db` 内、窗口内；1.4.0 仍使用）。
 *
 * 与上面的 `RecallTally` 分开：那个是 `recall.db` 的物理存储体检数（整库、不是窗口），
 * 这个是 rtk 自己量到的「取回输出」：每次写入事件一条，`tokens` 是 rtk 按
 * `output_tokens` 记录的估算值。它是**取回成本**，不是节省量；页脚只把它当作
 * 「这一屏的取回活动」展示，不参与节省率。
 */
export interface RecallEventTally {
  readonly events: number;
  readonly tokens: number;
}

/** 账本里最新的一行命令。只为「最近一次」补上 rtk 已经量到的节省量与耗时。 */
export interface LedgerLastCommand {
  /** rtk 写下的 RFC3339 UTC 时间串（与 `commands.timestamp` 同形）。 */
  readonly ts: string;
  readonly input: number;
  readonly output: number;
  readonly saved: number;
  readonly originalCmd: string;
}

/**
 * 只读聚合的回执。
 *
 * `readonly` 不在这里：它是「沙箱不允许写」这件事的投影，由 service 层合成（ledger 只关心库
 * 本身读出来是什么样）。
 */
export interface PrefixLedgerResult {
  readonly availability: "ok" | "missing" | "unreadable" | "schema";
  readonly days: readonly LedgerDayRow[];
  readonly commands: readonly LedgerCommandRow[];
  readonly workdirs: readonly LedgerWorkdirRow[];
  readonly dataStart: string | null;
  /** 库里的最新一行；空库或读不到时为 null。prefix 的「最近一次」用它补节省量。 */
  readonly lastCommand?: LedgerLastCommand | null;
  readonly failures: ParseFailureTally;
  /**
   * 窗口内 input 超过 rtk 展示上限的行数。
   *
   * 这一位存在的理由只有一个：`rtk gain` 会把这类行**整行排除**在汇总之外
   * （`HEADLINE_INPUT_CAP_TOKENS`），而本页是全量汇总。两个数因此会在有大日志的那一天分叉，
   * 页脚必须能说清「差在哪几行」。不排除是本页的取舍：这是一个只统计 dsh 会话的小库，
   * 而 `dsh-rtk` 自己的窗口与压缩本来就在往小里收；为了对齐一个展示口径而丢掉真跑过的
   * 命令，等于让页面的总量对不上账本的行数。
   */
  readonly oversized: number;
  /**
   * `recall.db` 的体检数（不是窗口内的——那张表没有「窗口」这个概念，rtk 自己按
   * `retention_days` / `max_entries` 淘汰整库）。
   *
   * 库不存在或表不存在时给两个 0：那是「还没存过东西」，不是故障。
   */
  readonly recall: RecallTally;
  /**
   * `recall_events` 的窗口内汇总（rtk 1.3.0 起）。
   *
   * 表不存在（1.2.1 或更老）时给两个 0，不把整页拖红：那是「这个版本还没量」，
   * 不是账本损坏。
   */
  readonly recallEvents: RecallEventTally;
}

/** 账本端口：读一份聚合、清一次账。 */
export interface RtkLedger {
  readonly read: (request: InsightsRequest, projectRoot?: string) => Promise<PrefixLedgerResult>;
  readonly clear: () => Promise<void>;
}

/** 命令明细按节省量排序后的取样上限，避免聚合结果随命令总量无界增长。 */
const TOP_COMMANDS = 2000;
/** 工作目录聚合榜的返回上限。 */
const TOP_WORKDIRS = 20;
/** 解析失败项目榜的返回上限；完整工作目录维度由工作目录聚合承载。 */
const TOP_FAILURE_PROJECTS = 5;
/** 写事务开法：与 store 同一句，`BEGIN`（deferred）在并发下会先读后写、可能中途升级失败。 */
const BEGIN_IMMEDIATE = "BEGIN IMMEDIATE";
/** 写入与清零操作的 SQLite 锁等待上限；共享数据库存在并发写入时，避免过早失败。 */
const BUSY_TIMEOUT_MS = 5000;
/**
 * 只读聚合的锁等待上限。`node:sqlite` 的同步调用会占用当前执行线程，读面采用较短超时，
 * 锁等待超时时按不可用处理，避免统计轮询长时间阻塞宿主。
 */
const READ_BUSY_TIMEOUT_MS = 500;
/**
 * 本插件已知的 rtk tracking 库版本（`PRAGMA user_version`）。rtk 1.4.0 增加到
 * ParseFailuresProject=5（`parse_failures.project_path` 与索引）。只往上做加法时
 * 旧列仍然读得到，所以这里只报「比我新」，不拒读。
 */
const KNOWN_RTK_SCHEMA_VERSION = 5;
/** 「表/列不存在」的错误串判据：rtk 还没建过表，或库来自更老的 schema。 */
const NO_SUCH_THING = /no such (?:table|column)/u;
/** SQLite 的错误码（本层只认这一个）。 */
const SQLITE_ERROR = "ERR_SQLITE_ERROR";

function isRecord(error: unknown): error is Record<string, unknown> {
  return typeof error === "object" && error !== null;
}

function missingSchemaErrorCode(error: unknown): string | undefined {
  return isRecord(error) && typeof error["code"] === "string" ? error["code"] : undefined;
}

function isMissingSchemaError(error: unknown): boolean {
  const code = missingSchemaErrorCode(error);
  const message = error instanceof Error ? error.message : String(error);
  return code === SQLITE_ERROR && NO_SUCH_THING.test(message);
}
/**
 * rtk 汇总时排除的大行门槛（tokens）。
 *
 * 抄的是 rtk 自己的 `HEADLINE_INPUT_CAP_TOKENS`（`src/core/tracking.rs:424`：7,500 DB tokens
 * ≈ 30,000 chars，等于 Claude Code 的默认 Bash 输出上限）。**这里只用它数行数、不拿它过滤**：
 * 本页是全量汇总，`rtk gain` 会把这批行整行排除，两个数因此可能不一样，页脚负责解释差在哪。
 */
const OVERSIZED_TOKENS = 7500;
const MISSING_PROJECT_COLUMN_PATTERN = /no such column:\s*project_path/u;

/** 空回执（四种非 ok 态共用同一份骨架）。 */
function emptyResult(availability: PrefixLedgerResult["availability"]): PrefixLedgerResult {
  return {
    availability,
    days: [],
    commands: [],
    workdirs: [],
    dataStart: null,
    lastCommand: null,
    failures: { total: 0, recovered: 0, locations: [], recent: [] },
    oversized: 0,
    recall: { entries: 0, bytes: 0 },
    recallEvents: { events: 0, tokens: 0 },
  };
}

/**
 * 建目录并拒绝符号链接。
 *
 * 拒绝链接这一条不是因为「安全审计」，而是因为库文件会被 rtk 与插件两个进程写：目录是指向
 * 别处的链接时，这份「账本」其实落在用户没预期的地方，而清零会照着它删。
 * @param dir - 候选目录
 * @returns 是否可用（已存在且是真目录，或刚建出来）
 */
export function ensureRtkDir(dir: string): boolean {
  // 同步是刻意的：装配期要立刻知道「这个目录能不能用」，异步版本会让 registerWritableRoot
  // 与第一次 spawn 抢同一段时间窗。三次调用都是一次性的 O(1) 元数据查询，不读文件内容。
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stats = lstatSync(dir);
    return stats.isDirectory() && !stats.isSymbolicLink();
  } catch {
    return false;
  }
}

/** 沙箱策略里本插件只用到的一个方法。 */
interface WritableRootPolicy {
  readonly registerWritableRoot: (session: unknown, dir: string) => () => void;
}

function isWritableRootPolicy(value: unknown): value is WritableRootPolicy {
  return (
    typeof value === "object" &&
    value !== null &&
    Reflect.has(value, "registerWritableRoot") &&
    typeof Reflect.get(value, "registerWritableRoot") === "function"
  );
}

/** 兜底退场时交回的空 disposer。具名而不是字面量：`() => {}` 会被 lint 判空函数。 */
const NOOP_DISPOSER = (): void => {
  // 登记失败时没有东西可回收；调用方只要求交回一个能调的 disposer。
};

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * 让沙箱允许 rtk 往账本目录里写。
 *
 * **为什么这件事必须做**：账本在 `$DSH_HOME/rtk/`（默认 `~/.dsh/rtk/`），而 `workspace-write`
 * 沙箱只允许写工作目录。不登记的话 rtk 记账会 EACCES 静默失败——用户看到的 Insights 页永远是
 * 空的，且没有任何报错。
 *
 * 结构判定而不是 `as` 断言：这是宿主的可选服务，缺席时（只读沙箱、老版本宿主）这里安静退场，
 * 前缀改写照旧、只是 rtk 写不进库——读面会如实报不可用。
 */
export function registerRtkWritableRoot(
  ctx: {
    /** 服务读取口。**可选**：`HostContext` 把它声明成可选（异常 ctx 与测试替身可能没有）。 */
    readonly get?: ((name: string) => unknown) | undefined;
    readonly effect: (run: () => () => void, label: string) => void;
  },
  agent: { readonly session: unknown },
  dir: string,
  warn?: (line: string) => void,
): void {
  const policy = ctx.get?.("sandboxPolicy");
  if (!isWritableRootPolicy(policy)) {
    return;
  }
  // 沙箱登记使用解析后的物理路径；符号链接或未解析路径可能被拒绝。登记失败只影响账本写入，
  // 不能让原本的命令执行失败，因此捕获异常并返回空清理函数。
  ctx.effect(() => {
    try {
      return policy.registerWritableRoot(agent.session, physicalDirOf(dir));
    } catch (error) {
      warn?.(
        `[rtk] prefix: cannot grant ${dir} to the sandbox (${describeError(error)}); rtk bookkeeping will fail silently`,
      );
      return NOOP_DISPOSER;
    }
  }, "rtk: tracking dir");
}

/**
 * `YYYY-MM-DD`（本地日）→ rtk 写下的那种 RFC3339 UTC 串。
 *
 * 取本地零点再转 UTC：用户说的「近 7 天」是从他当地的零点算的，而库里存的是 UTC 时刻。
 * 格式对齐 rtk 的 `Utc::now().to_rfc3339()`：秒级 + `+00:00` 后缀（它用 `+00:00` 而不是
 * `Z`，这里跟它一致，免得比较时因为后缀不同而错位）。
 * @param day - `YYYY-MM-DD`
 * @returns `YYYY-MM-DDTHH:MM:SS+00:00`
 */
function toRfc3339Utc(day: string): string {
  /* v8 ignore next —— 调用点的入参是 `windowStartDay(...)` 的产物，恒为 `YYYY-MM-DD`；
     三个 `?? ` 是 `noUncheckedIndexedAccess` 下的类型位防御，不是能发生的分支。 */
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const local = new Date(year, month - 1, date);
  const iso = local.toISOString();
  return `${iso.slice(0, 19)}+00:00`;
}

interface TimeProjectQuery {
  readonly where: string;
  readonly params: readonly SqliteValue[];
}

function timeProjectQuery(
  start: string,
  filter: ProjectPathFilter | undefined,
  column = "timestamp",
): TimeProjectQuery {
  const clauses = [`${column} >= ?`];
  if (filter !== undefined) {
    clauses.push(filter.clause);
  }
  return {
    where: clauses.join(" AND "),
    params: [start, ...(filter?.params ?? [])],
  };
}

/**
 * 按项目读取解析失败的前几名。空项目路径是旧行的默认值，不展示成一个空目录。
 * 旧库缺少 `project_path` 列时返回空数组；表不存在由外层 totals 查询处理。
 */
function readFailureLocations(
  db: DatabaseFace,
  start: string,
  filter: ProjectPathFilter | undefined,
): readonly ParseFailureLocation[] {
  try {
    const query = timeProjectQuery(start, filter);
    const nonEmptyProject = "project_path IS NOT NULL AND project_path <> ''";
    return db
      .prepare(
        `SELECT project_path AS projectPath,
                COUNT(*) AS count,
                SUM(CASE WHEN fallback_succeeded = 1 THEN 1 ELSE 0 END) AS recovered
         FROM parse_failures
         WHERE ${query.where}
           AND ${nonEmptyProject}
         GROUP BY project_path
         ORDER BY count DESC, project_path ASC
         LIMIT ?`,
      )
      .all<{
        readonly projectPath: string;
        readonly count: number;
        readonly recovered: number | null;
      }>(...query.params, TOP_FAILURE_PROJECTS)
      .map((row): ParseFailureLocation => ({
        projectPath: row.projectPath,
        count: row.count,
        /* v8 ignore next -- 分组查询有结果行时，SUM(CASE) 不会为 NULL；空表不产生分组。 */
        recovered: row.recovered ?? 0,
      }));
  } catch (error) {
    /* v8 ignore next 3 -- 非 schema 错误的透传由注入故障用例覆盖；当前覆盖率工具未给 catch 内 rethrow 计语句。 */
    if (!isMissingSchemaError(error)) {
      throw error;
    }
    return [];
  }
}

function readFailureRecent(
  db: DatabaseFace,
  start: string,
  filter: ProjectPathFilter | undefined,
): readonly ParseFailureRecentRow[] {
  try {
    const query = timeProjectQuery(start, filter);
    return db
      .prepare(
        `SELECT timestamp,
                raw_command AS rawCommand,
                fallback_succeeded AS recovered,
                project_path AS projectPath
         FROM parse_failures
         WHERE ${query.where}
         ORDER BY timestamp DESC, id DESC
         LIMIT ?`,
      )
      .all<{
        readonly timestamp: string;
        readonly rawCommand: string;
        readonly recovered: number;
        readonly projectPath: string | null;
      }>(...query.params, RECENT_FAILURE_LIMIT)
      .map((row): ParseFailureRecentRow => ({
        timestamp: row.timestamp,
        rawCommand: row.rawCommand,
        recovered: row.recovered === 1,
        projectPath: row.projectPath ?? "",
      }));
  } catch (error) {
    if (!isMissingSchemaError(error)) {
      throw error;
    }
    return [];
  }
}

/**
 * 读 rtk 1.4.0 的 `recall_events` 窗口汇总。
 *
 * 表不存在（1.2.1 或更老）时给两个 0，不把整页拖红：那是「这个版本还没量」，
 * 不是账本损坏。
 * @param db - 已打开的 tracking 库
 * @param start - 窗口起点的 RFC3339 UTC 串
 * @param projectFilter - 当前项目的路径谓词
 * @returns 取回次数与 rtk 估算的输出 token
 */
function readRecallEvents(
  db: DatabaseFace,
  start: string,
  projectFilter: ProjectPathFilter | undefined,
): RecallEventTally {
  let tally: RecallEventTally = { events: 0, tokens: 0 };
  try {
    const timeFilter = timeProjectQuery(start, projectFilter);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS events, COALESCE(SUM(output_tokens), 0) AS tokens
         FROM recall_events WHERE ${timeFilter.where}`,
      )
      .get<{ readonly events: number; readonly tokens: number }>(...timeFilter.params);
    /* v8 ignore next —— `COUNT(*)` 聚合恒有行；`row?.` 是类型位兜底，由空表用例走过 0 值。 */
    tally = { events: row?.events ?? 0, tokens: row?.tokens ?? 0 };
  } catch {
    // gates-allow: 缺表、缺列、锁等待或文件损坏都只让页脚取回活动归零，不拖红主统计面。
  }
  return tally;
}

/**
 * 读 `recall.db` 的体检数：多少条、占多少字节。
 *
 * 三个「不是故障」的空档一起当成 0：库文件不存在（rtk 还没折叠过任何东西）、表不存在（老
 * schema 或 rtk 用的是 tee 模式）、读超时（那台机器正被 rtk 写着）。recall 只是取回通道，
 * 它的体检数读不到不该把整页判成不可用——与 `parse_failures` 同一条取舍。
 *
 * 字节数取 recall 主库文件大小，反映磁盘占用；`byte_size` 等字段表示条目自身的编码或原始长度，
 * 不能替代文件级占用统计。该读数不包含 WAL、SHM 等侧车文件。
 * @param dbPath - `recall.db` 的路径；空串 = 不读
 * @param importSqlite - 测试注入口
 * @returns 两个计数（读不到给两个 0）
 */
async function readRecallTally(
  dbPath: string,
  importSqlite: ImportSqlite = () => import("node:sqlite"),
): Promise<RecallTally> {
  if (dbPath === "" || !existsSync(dbPath)) {
    return { entries: 0, bytes: 0 };
  }
  let entries = 0;
  let bytes = 0;
  let db: DatabaseFace | undefined;
  try {
    bytes = statSync(dbPath).size;
    db = await openSqlite(dbPath, { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS }, importSqlite);
    /* v8 ignore next —— `get` 在 `COUNT(*)` 聚合上恒有行（空集也是一个 0），`?.` 与 `?? 0`
       都是类型位的兜底，不是能发生的分支；「库在但没有 recall 表」由用例钉住，走的是 catch。 */
    entries =
      db.prepare("SELECT COUNT(*) AS count FROM recall").get<{ readonly count: number }>()?.count ??
      0;
  } catch {
    // gates-allow: 表不存在 / 读超时 / 文件坏：都是「体检数读不到」，给 0 而不是让整页报 unreadable。
    entries = 0;
  } finally {
    closeQuietly(db);
  }
  return { entries, bytes };
}

/**
 * 只读聚合 rtk 账本。
 *
 * 四种非 ok 态的判据都来自实测：
 * - **missing** 分两种：库文件不存在（rtk 从没跑过），或库在但没有 `commands` 表（同一个意思，
 *   只是我们自己先建了 `dsh_*` 表把文件造出来了——不能因此报成「读坏了」）。
 * - **schema** 是 `ERR_SQLITE_ERROR` 且消息里有 `no such table|column`：库来自更老的 schema。
 * - **unreadable** 是其余一切（权限、损坏、busy 超时）。
 * - 时间窗先把边界折成 rtk 写下的 RFC3339 UTC 串、再直接比较 `timestamp` 列（见调用处的
 *   注释）：这样 `WHERE` 上是普通比较、能走索引，而分桶那一步照样用
 *   `date(timestamp,'localtime')`——分桶必须按本地日，边界也要按本地零点算，两者不矛盾。
 * - **`failures` 与 `oversized` 是「与 rtk 自己对账」的两个数**，与 `commands` 走同一个
 *   时间窗。前者读 `parse_failures`（rtk 后来才加的表，读不到就当 0，不把整页拖红）；
 *   后者数 input 超 `OVERSIZED_TOKENS` 的行，只用于页脚解释「本页比 `rtk gain` 多算了什么」。
 * @param dbPath - `history.db` 的路径
 * @param recallDb - `recall.db` 的路径（体检数用；空串 = 本次装配不碰 recall）
 * @param request - 时间窗
 * @param importSqlite - 测试注入口
 * @param warn - 读失败时的诊断口（`unreadable` 的成因不止一种，别让它零线索）
 * @returns 聚合回执
 */
function warnOnSchemaDrift(db: DatabaseFace, warn?: (line: string) => void): void {
  const row = db.prepare("PRAGMA user_version").get<{ readonly user_version: number }>();
  const version = row?.user_version ?? 0;
  if (version > KNOWN_RTK_SCHEMA_VERSION) {
    warn?.(
      `[rtk] prefix: ledger schema is version ${String(version)}, newer than the ${String(KNOWN_RTK_SCHEMA_VERSION)} this plugin knows; insights may be incomplete`,
    );
  }
}

interface CommandMetrics {
  readonly days: readonly LedgerDayRow[];
  readonly commands: readonly LedgerCommandRow[];
  readonly workdirs: readonly LedgerWorkdirRow[];
  readonly dataStart: string | null;
  readonly lastCommand: LedgerLastCommand | null;
  readonly oversized: number;
}

function readCommandMetrics(
  db: DatabaseFace,
  start: string,
  projectFilter: ProjectPathFilter | undefined,
): CommandMetrics {
  const timeFilter = timeProjectQuery(start, projectFilter);
  const projectOnlyWhere = projectFilter === undefined ? "" : `WHERE ${projectFilter.clause}`;
  const projectOnlyParams = projectFilter?.params ?? [];
  const days = db
    .prepare(
      `SELECT date(timestamp, 'localtime') AS day, COUNT(*) AS commands,
         SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(saved_tokens) AS saved
       FROM commands WHERE ${timeFilter.where}
       GROUP BY day ORDER BY day`,
    )
    .all<LedgerDayRow>(...timeFilter.params);
  const commands = db
    .prepare(
      `SELECT original_cmd, rtk_cmd, COUNT(*) AS commands,
         SUM(input_tokens) AS input, SUM(output_tokens) AS output, SUM(saved_tokens) AS saved
       FROM commands WHERE ${timeFilter.where}
       GROUP BY original_cmd, rtk_cmd ORDER BY saved DESC LIMIT ?`,
    )
    .all<LedgerCommandRow>(...timeFilter.params, TOP_COMMANDS);
  const workdirs = db
    .prepare(
      `SELECT project_path, COUNT(*) AS commands, SUM(input_tokens) AS input, SUM(saved_tokens) AS saved
       FROM commands WHERE ${timeFilter.where}
       GROUP BY project_path ORDER BY saved DESC LIMIT ?`,
    )
    .all<LedgerWorkdirRow>(...timeFilter.params, TOP_WORKDIRS);
  const first = db
    .prepare(`SELECT MIN(timestamp) AS first FROM commands ${projectOnlyWhere}`)
    .get<{ readonly first: string | null }>(...projectOnlyParams);
  const lastCommand =
    db
      .prepare(
        `SELECT timestamp AS ts, input_tokens AS input, output_tokens AS output,
           saved_tokens AS saved, original_cmd AS originalCmd
         FROM commands ${projectOnlyWhere}
         ORDER BY timestamp DESC, id DESC LIMIT 1`,
      )
      .get<LedgerLastCommand>(...projectOnlyParams) ?? null;
  /* v8 ignore next -- COUNT 聚合恒返回一行；保留可选链是 SQLite 类型与空结果防御。 */
  const oversized =
    db
      .prepare(
        `SELECT COUNT(*) AS count FROM commands
         WHERE ${timeFilter.where} AND input_tokens > ?`,
      )
      .get<{ readonly count: number }>(...timeFilter.params, OVERSIZED_TOKENS)?.count ?? 0;
  return {
    days,
    commands,
    workdirs,
    dataStart: first?.first ?? null,
    lastCommand,
    oversized,
  };
}

function readFailureTally(
  db: DatabaseFace,
  start: string,
  projectFilter: ProjectPathFilter | undefined,
): ParseFailureTally {
  const empty: ParseFailureTally = {
    total: 0,
    recovered: 0,
    locations: [],
    recent: [],
  };
  try {
    const failureTimeFilter = timeProjectQuery(start, projectFilter);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total,
           SUM(CASE WHEN fallback_succeeded = 1 THEN 1 ELSE 0 END) AS recovered
         FROM parse_failures WHERE ${failureTimeFilter.where}`,
      )
      .get<{ readonly total: number; readonly recovered: number | null }>(
        ...failureTimeFilter.params,
      );
    return {
      /* v8 ignore next -- COUNT 聚合恒返回一行；保留可选链是 SQLite 类型与空结果防御。 */
      total: row?.total ?? 0,
      recovered: row?.recovered ?? 0,
      locations: readFailureLocations(db, start, projectFilter),
      recent: readFailureRecent(db, start, projectFilter),
    };
  } catch (error) {
    /* v8 ignore next 3 -- 非 schema 错误继续向外传播；注入故障用例已覆盖该行为，覆盖率工具未给 catch 内 rethrow 计语句。 */
    if (!isMissingSchemaError(error)) {
      throw error;
    }
    // gates-allow: 旧版 rtk 没有 parse_failures 表：留空与 rtk 同口径。
    return empty;
  }
}

export type PrefixLedgerRequest = InsightsRequest & {
  readonly projectRoot?: string | undefined;
};

export async function readPrefixLedger(
  dbPath: string,
  recallDb: string,
  request: PrefixLedgerRequest,
  importSqlite: ImportSqlite = () => import("node:sqlite"),
  warn?: (line: string) => void,
): Promise<PrefixLedgerResult> {
  if (!existsSync(dbPath)) {
    return emptyResult("missing");
  }
  let db: DatabaseFace | undefined;
  try {
    db = await openSqlite(dbPath, { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS }, importSqlite);
    const present = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'commands'")
      .get<{ readonly name: string }>();
    if (present === undefined) {
      return emptyResult("missing");
    }
    // rtk 1.2.1 起把自己的表版本写在 `PRAGMA user_version`（Initial=1 / EngineTables=2 /
    // InitialRecheck=3 / RecallAccounting=4）。本插件只读 `commands` 那一列面，列没变就能读；
    // 但版本继续往前时列可能被改写，这里不猜、只把漂移说出来（读到旧列会静默少几列，比报错更难查）。
    warnOnSchemaDrift(db, warn);
    // 窗口起点先在 JS 里算成 rtk 写下的那种时间串（`2026-11-18T00:30:56.951789+00:00`），
    // 再用列上的普通比较。**不要写 `WHERE date(timestamp,'localtime') >= ?`**：那等于对每一行
    // 调用一次 `date()`，而 `timestamp` 上没有索引可用（rtk 建表时没建），于是每次刷新都全表扫。
    // 字符串比较的顺序与 UTC 时刻一致（同为 `YYYY-MM-DDTHH:MM:SS` 前缀），所以这样比是准的；
    // 唯一代价是零时区的边界按 UTC 算——窗口起点本来就是「N 天前的本地零点再折成 UTC」。
    const start = toRfc3339Utc(windowStartDay(request.rangeDays, Date.now()));
    const { projectRoot } = request;
    const projectFilter = projectPathFilter("project_path", projectRoot);
    const metrics = readCommandMetrics(db, start, projectFilter);
    // `parse_failures` 是 rtk 后来才加的表；旧库缺表时按 rtk gain 同口径返回空失败集合。
    const failures = readFailureTally(db, start, projectFilter);
    const recallEvents = readRecallEvents(db, start, projectFilter);
    return {
      availability: "ok",
      ...metrics,
      failures,
      recall: await readRecallTally(recallDb),
      recallEvents,
    };
  } catch (error) {
    const code = errorFieldOf(error, "code");
    const message = errorFieldOf(error, "message");
    const schema = isMissingSchemaError(error);
    if (
      schema &&
      request.projectRoot !== undefined &&
      MISSING_PROJECT_COLUMN_PATTERN.test(message)
    ) {
      // 旧版 commands 表可能没有项目列。project 作用域没有可过滤的行，按空集合处理；
      // all 作用域仍保持 schema 状态，避免把旧库形状问题伪装成读取成功。
      return emptyResult("ok");
    }
    if (!schema) {
      // `unreadable` 把权限不足、文件损坏、busy 超时三种成因折成同一种处置，但它们要修的地方
      // 完全不同。这条读面每 5 秒轮询一次、故障完全静默，所以至少留一行——没有它，界面上那句
      // 「不可用」就是零线索。`errorFieldOf` 取不到时给空串，这里换成 `no-code` 才看得出
      // 「不是 SQLite 的错误码」与「有个没记下来的错误码」的区别。
      warn?.(
        `[rtk] prefix: cannot read the ledger (${code === "" ? "no-code" : code}: ${message})`,
      );
    }
    return emptyResult(schema ? "schema" : "unreadable");
  } finally {
    closeQuietly(db);
  }
}

/**
 * rtk 自己那几本账：1.2.1 的 `rtk gain --reset` 清五张（`reset_all()`；
 * `classifier_cache` 是缓存不是账，也一起清）；1.3.0 增加 `recall_events`，共六张。
 *
 * 遗漏 rtk 重置范围内的表，会让清零后的成功计数与失败计数不一致，因此照上游清单执行。
 * `recall_events` 在 1.2.1 不存在，逐表 DELETE 的 catch
 * 会跳过它；1.3.0 上则与 `rtk gain --reset` 对齐。
 */
const RTK_TABLES = [
  "commands",
  "parse_failures",
  "hook_decisions",
  "engine_attribution",
  "classifier_cache",
  "recall_events",
] as const;

/**
 * 重置 `recall.db` 里的取回统计，同时保留 `recall` 正文行。
 *
 * 上游 `rtk gain --reset` 先清 tracking 库，再在 `recall.db` 执行同一组语句：
 * `DELETE FROM recall_stats`、`DELETE FROM tee_reads`、`UPDATE recall SET recalled = 0`。
 * 旧库可能没有 `recall_stats`、`tee_reads` 或 `recall.recalled`；这里按现量对象跳过，
 * 不替 rtk 做 schema 迁移。
 */
async function resetRecallStats(
  dbPath: string,
  importSqlite: ImportSqlite,
  warn?: (line: string) => void,
): Promise<void> {
  if (dbPath === "" || !existsSync(dbPath)) {
    return;
  }
  try {
    if (lstatSync(dbPath).isSymbolicLink()) {
      warn?.(
        `[rtk] insights: refusing to reset ${dbPath}: it is a symbolic link, and resetting it would update rows from whatever it points at`,
      );
      return;
    }
  } catch (error) {
    // gates-allow: 查不出是不是链接时继续开库，由后面的同一结论统一播报
    /* v8 ignore next —— `existsSync` 刚说文件在，紧接着 `lstat` 失败只可能是两次系统调用
       之间文件被删除或权限改变；继续开库会给出同一条失败播报。 */
    warn?.(`[rtk] insights: cannot inspect ${dbPath} (${describeError(error)})`);
  }

  let db: DatabaseFace | undefined;
  try {
    db = await openSqlite(dbPath, { timeout: BUSY_TIMEOUT_MS }, importSqlite);
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all<{ readonly name: string }>()
        .map((row) => row.name),
    );
    db.exec(BEGIN_IMMEDIATE);
    if (tables.has("recall_stats")) {
      db.exec("DELETE FROM recall_stats");
    }
    if (tables.has("tee_reads")) {
      db.exec("DELETE FROM tee_reads");
    }
    if (tables.has("recall")) {
      const columns = db.prepare("PRAGMA table_info(recall)").all<{ readonly name: string }>();
      if (columns.some((column) => column.name === "recalled")) {
        db.exec("UPDATE recall SET recalled = 0");
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    // gates-allow: recall 统计重置失败只播报；关闭连接时 SQLite 会回滚未提交事务。
    warn?.(`[rtk] insights: cannot reset rtk recall stats (${describeError(error)})`);
  } finally {
    closeQuietly(db);
  }
}

/**
 * 清空 rtk 账本。
 *
 * **这是不可撤销的删除**，调用它的 UI 必须已经做过二次确认。删的是 rtk 自己的表：
 * 1.2.1 五张，1.3.0 起六张（多 `recall_events`）；插件的 `dsh_*` 表由 store 的 `reset()` 清
 * （两边各管自己那张纸，谁都不猜对方有哪些表）。
 *
 * 表可能不存在（rtk 从没跑过、或版本更老），所以逐张尝试 DELETE 再统一提交——**同一个
 * 事务里**：半清的状态（`commands` 空了、`engine_attribution` 还在）比彻底失败更难解释，
 * 而用户点的是「清零」，不是「清一部分」。
 *
 * tracking 库清理失败时不继续重置 `recall.db`，与上游 `rtk gain --reset` 的失败顺序一致；
 * tracking 库不存在时视为空库清理成功。`recall` 正文行不会删除，只重置取回计数和标记。
 *
 * 库文件本身若是符号链接就直接不碰：`DELETE` 会顺着链接删掉目标库里的行，而那个目标可能是
 * 用户另指的真实账本。这里只认普通文件。
 * @param dbPath - `history.db` 的路径
 * @param importSqlite - 测试注入口
 * @param warn - 清不掉时的诊断口
 * @param recallDbPath - `recall.db` 的路径；空串或文件不存在时跳过统计重置
 */
export async function clearRtkCommands(
  dbPath: string,
  importSqlite: ImportSqlite = () => import("node:sqlite"),
  warn?: (line: string) => void,
  recallDbPath = "",
): Promise<void> {
  let trackingCleared = !existsSync(dbPath);
  if (existsSync(dbPath)) {
    try {
      if (lstatSync(dbPath).isSymbolicLink()) {
        warn?.(
          `[rtk] insights: refusing to clear ${dbPath}: it is a symbolic link, and clearing it would delete rows from whatever it points at`,
        );
        return;
      }
    } catch (error) {
      // gates-allow: 查不出是不是链接时继续开库，由后面的同一结论统一播报
      /* v8 ignore next —— `existsSync` 刚说这个文件在，紧接着 `lstat` 才失败，只可能是两次
         系统调用之间它被删掉或被改了权限。不 `return`：这里只是「查不出是不是链接」，
         接下去开库会给出同一个结论并走同一条 `cannot clear` 播报——多一条出口只会多一条
         没有真实触发条件的路径。 */
      warn?.(`[rtk] insights: cannot inspect ${dbPath} (${describeError(error)})`);
    }
    let db: DatabaseFace | undefined;
    try {
      db = await openSqlite(dbPath, { timeout: BUSY_TIMEOUT_MS }, importSqlite);
      db.exec(BEGIN_IMMEDIATE);
      for (const table of RTK_TABLES) {
        try {
          db.exec(`DELETE FROM ${table}`);
        } catch {
          // gates-allow: 这张表不存在（更老的 schema）：跳过它，其余照清。
        }
      }
      db.exec("COMMIT");
      trackingCleared = true;
    } catch (error) {
      // gates-allow: 清库失败只播报；finally 还要关库，return 会跳过关闭
      warn?.(`[rtk] insights: cannot clear rtk's ledger tables (${describeError(error)})`);
    } finally {
      closeQuietly(db);
    }
  }

  if (trackingCleared) {
    await resetRecallStats(recallDbPath, importSqlite, warn);
  }
}

/** 把两个函数收成一个端口，供 service 层按依赖注入使用。
 *
 * `clear` 保留 `recall.db` 里的取回正文：那些 blob 是已经发给模型（可能还在上下文里）的
 * `[+N hidden: rtk recall <hash>]` 指针所指向的原文，删除会让历史轮次的取回指引失效。
 * 它会按 rtk 1.4.0 的 `gain --reset` 重置 `recall_stats`、`tee_reads` 和
 * `recall.recalled`；`recall_events` 属于 tracking 库，已在 `RTK_TABLES` 中清除。
 * @param dbPath - `history.db` 的路径
 * @param recallDb - `recall.db` 的路径（读体检数与清零时重置计数器）
 * @param warn - 读、清失败时的诊断口（透传给 `readPrefixLedger` 和 `clearRtkCommands`）
 * @returns 账本端口
 */
export function createRtkLedger(
  dbPath: string,
  recallDb: string,
  warn?: (line: string) => void,
): RtkLedger {
  return {
    read: (request, projectRoot) =>
      readPrefixLedger(dbPath, recallDb, { ...request, projectRoot }, undefined, warn),
    clear: () => clearRtkCommands(dbPath, undefined, warn, recallDb),
  };
}
