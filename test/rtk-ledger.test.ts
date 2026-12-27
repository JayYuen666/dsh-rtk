// test/rtk-ledger.test.ts 覆盖 rtk 账本聚合、清理、recall 重置、沙箱路径登记和异常分类。
//
// 路径解析由 rtk-paths 测试覆盖；本文件处理取得数据库路径后的 SQL 读取、迁移兼容和清理。
// 聚合测试使用 node:sqlite 构造临时数据库，验证日期分桶、时间窗口、排序、LIMIT、
// 边界值和 SQLite 错误分类。
//
// missing 表示账本或 commands 表不可用；schema 表示必要列缺失；unreadable 表示数据库损坏、
// 驱动失败、权限或 busy 等读取异常。
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, it, onTestFinished } from "vitest";
import assert from "node:assert/strict";

import {
  clearRtkCommands,
  createRtkLedger,
  ensureRtkDir,
  readPrefixLedger,
  registerRtkWritableRoot,
} from "../lib/rtk-ledger.ts";
import type { DatabaseFace, SqliteModule, StatementFace } from "../lib/sqlite-face.ts";

/** 重复使用的数据库文件名和 SQL 文本集中定义。 */
const HISTORY_DB = "history.db";
const RECALL_DB = "recall.db";
const ABSENT_HISTORY_DB = "absent-history.db";
const COUNT_RECALL_SQL = "SELECT COUNT(*) AS rows FROM recall";
const COUNT_RECALL_STATS_SQL = "SELECT COUNT(*) AS rows FROM recall_stats";
const CARGO_ORIGINAL = "cargo test";
const CARGO_REWRITTEN = "rtk cargo test";
const GIT_ORIGINAL = "git status";
const REPO_WORKDIR = "/repo/app";
const APP_SRC_WORKDIR = "/repo/app/src";
const OTHER_WORKDIR = "/repo/lib";
const DEFAULT_COMMAND = "rtk ps aux";

/**
 * 构造器抛出异常的测试桩。
 *
 * 放在模块作用域，避免重复定义触发函数作用域和额外类相关的 lint 规则。
 */
function refuseConstruction(): never {
  throw new Error("无法加载驱动");
}

/** 一天的毫秒数：只为造「窗口外」的行，不参与桶位移。 */
const DAY_MS = 86_400_000;

/**
 * 造一个临时目录，用例结束自动删。
 * @returns 目录绝对路径
 */
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "dsh-rtk-ledger-"));
  onTestFinished(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

/** 一行 commands 记录的造法。 */
interface CommandRowSeed {
  readonly at: number;
  readonly original?: string;
  readonly rewritten?: string;
  readonly input?: number;
  readonly output?: number;
  readonly saved?: number;
  readonly workdir?: string;
}

/**
 * 按 rtk 的建表语句造一份 commands 表。
 *
 * commands 表包含 exec_time_ms 与 project_path；缺少对应列时由 includeProjectPath 模拟。
 * 缺少必要列时，SQL 进入 schema 分支，因此列结构需与当前读取契约一致。
 * @param dbPath - 库路径
 * @param rows - 要插入的记录
 */
async function seedLedger(
  dbPath: string,
  rows: readonly CommandRowSeed[],
  options: { readonly includeProjectPath?: boolean } = {},
): Promise<void> {
  const includeProjectPath = options.includeProjectPath ?? true;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec(`CREATE TABLE commands (
    id INTEGER PRIMARY KEY,
    timestamp TEXT NOT NULL,
    original_cmd TEXT NOT NULL,
    rtk_cmd TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    saved_tokens INTEGER NOT NULL,
    savings_pct REAL NOT NULL,
    exec_time_ms INTEGER DEFAULT 0${includeProjectPath ? ", project_path TEXT DEFAULT ''" : ""}
  )`);
  const insert = db.prepare(
    `INSERT INTO commands (timestamp, original_cmd, rtk_cmd, input_tokens, output_tokens,
       saved_tokens, savings_pct, exec_time_ms${includeProjectPath ? ", project_path" : ""})
     VALUES (?, ?, ?, ?, ?, ?, 0, 0${includeProjectPath ? ", ?" : ""})`,
  );
  for (const row of rows) {
    insert.run(
      new Date(row.at).toISOString(),
      row.original ?? CARGO_ORIGINAL,
      row.rewritten ?? CARGO_REWRITTEN,
      row.input ?? 1000,
      row.output ?? 200,
      row.saved ?? 800,
      ...(includeProjectPath ? [row.workdir ?? REPO_WORKDIR] : []),
    );
  }
  db.close();
}

/**
 * 造一个只有空库、没有 commands 表的文件。
 * @param dbPath - 库路径
 */
async function seedEmptyDb(dbPath: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec("CREATE TABLE unrelated (x INTEGER)");
  db.close();
}

/**
 * parse_failures 是可选失败记录表；rtk 1.4.0 起的结构包含 project_path。
 * 缺少该列的旧库通过 includeProjectPath: false 模拟，项目维度聚合降级为空。
 * @param dbPath - 库路径
 * @param rows - `{at, succeeded, projectPath?}` 记录；其余字段使用占位值
 * @param options - 是否包含 project_path 列
 */
async function seedParseFailures(
  dbPath: string,
  rows: readonly {
    readonly at: number;
    readonly succeeded: boolean;
    readonly projectPath?: string | null;
    readonly command?: string;
  }[],
  options: { readonly includeProjectPath?: boolean } = {},
): Promise<void> {
  const includeProjectPath = options.includeProjectPath ?? true;
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec(`CREATE TABLE parse_failures (
    id INTEGER PRIMARY KEY,
    timestamp TEXT NOT NULL,
    raw_command TEXT NOT NULL,
    error_message TEXT NOT NULL,
    fallback_succeeded INTEGER NOT NULL DEFAULT 0${
      includeProjectPath ? ", project_path TEXT DEFAULT ''" : ""
    }
  )`);
  const insert = db.prepare(
    includeProjectPath
      ? `INSERT INTO parse_failures
         (timestamp, raw_command, error_message, fallback_succeeded, project_path)
         VALUES (?, ?, ?, ?, ?)`
      : `INSERT INTO parse_failures
         (timestamp, raw_command, error_message, fallback_succeeded)
         VALUES (?, ?, ?, ?)`,
  );
  for (const row of rows) {
    insert.run(
      new Date(row.at).toISOString(),
      row.command ?? DEFAULT_COMMAND,
      "error: unrecognized subcommand 'ps'",
      row.succeeded ? 1 : 0,
      ...(includeProjectPath ? [row.projectPath === undefined ? "" : row.projectPath] : []),
    );
  }
  db.close();
}

/**
 * 构造 rtk 1.3.0 的 recall_events 表，列与类型按当前读取契约设置。
 * @param dbPath - 库路径
 * @param rows - 时间、输出 token、来源 invocation 与项目路径
 */
async function seedRecallEvents(
  dbPath: string,
  rows: readonly {
    readonly at: number;
    readonly tokens: number;
    readonly source?: string | null;
    readonly projectPath?: string;
  }[],
): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec(`CREATE TABLE recall_events (
    event_id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    project_path TEXT NOT NULL DEFAULT '',
    invoking_id TEXT,
    source_invocation_id TEXT,
    source_capture_id TEXT,
    emitted_bytes INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL
  )`);
  const insert = db.prepare(
    `INSERT INTO recall_events
       (event_id, timestamp, project_path, source_invocation_id, emitted_bytes, output_tokens)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  for (const [index, row] of rows.entries()) {
    insert.run(
      `evt-${String(index)}`,
      new Date(row.at).toISOString(),
      row.projectPath ?? "",
      row.source ?? null,
      row.tokens * 4,
      row.tokens,
    );
  }
  db.close();
}

/**
 * 造一份 `recall.db`。
 *
 * 按 recall 表的当前列结构构造数据库；正文计数查询依赖表存在，结构错误会进入读取失败分支。
 * @param dbPath - 库路径
 * @param count - 插入几条
 * @returns 造完之后文件多大（字节）
 */
async function seedRecallDb(dbPath: string, count: number): Promise<number> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec(`CREATE TABLE recall (
    hash TEXT PRIMARY KEY,
    command TEXT NOT NULL,
    cwd TEXT,
    exit_code INTEGER,
    created_at INTEGER NOT NULL,
    total_lines INTEGER NOT NULL,
    shown_upto INTEGER NOT NULL,
    byte_size INTEGER NOT NULL,
    truncated INTEGER NOT NULL,
    codec TEXT NOT NULL,
    blob BLOB NOT NULL,
    recalled INTEGER NOT NULL DEFAULT 0
  )`);
  const insert = db.prepare(
    `INSERT INTO recall (hash, command, cwd, created_at, total_lines, shown_upto,
       byte_size, truncated, codec, blob) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'gzip', ?)`,
  );
  for (let index = 0; index < count; index += 1) {
    insert.run(
      `hash${String(index)}`,
      "ls-hidden",
      REPO_WORKDIR,
      1_795_048_799,
      250,
      1,
      4096,
      new Uint8Array([1, 2, 3]),
    );
  }
  db.close();
  return statSync(dbPath).size;
}

/** 构造 rtk 1.4.0 的取回统计对象；recall 正文由 seedRecallDb 准备。 */
async function seedRecallCounters(dbPath: string): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec(`CREATE TABLE tee_reads (
    path TEXT PRIMARY KEY
  )`);
  // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
  db.exec(`CREATE TABLE recall_stats (
    slug TEXT NOT NULL,
    mode TEXT NOT NULL,
    elisions INTEGER NOT NULL DEFAULT 0,
    recalls INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (slug, mode)
  )`);
  db.prepare("INSERT INTO tee_reads (path) VALUES (?)").run("/tmp/rtk-tee.log");
  db.prepare("INSERT INTO recall_stats (slug, mode, elisions, recalls) VALUES (?, ?, ?, ?)").run(
    "cargo-test",
    "sqlite",
    3,
    2,
  );
  db.prepare("UPDATE recall SET recalled = 1").run();
  db.close();
}

describe("ensureRtkDir", () => {
  it("建出目录并返回真", async () => {
    const dir = path.join(await tempDir(), "rtk");
    assert.equal(ensureRtkDir(dir), true);
  });

  it("目录已存在时也返回真", async () => {
    const dir = await tempDir();
    assert.equal(ensureRtkDir(dir), true);
  });

  it("目录是指向别处的符号链接时返回假", async () => {
    const root = await tempDir();
    const real = path.join(root, "real");
    const link = path.join(root, "link");
    await mkdir(real);
    await symlink(real, link, "dir");
    assert.equal(ensureRtkDir(link), false);
  });

  it("建不出来（父路径是文件）时返回假", async () => {
    const root = await tempDir();
    const blocker = path.join(root, "blocker");
    await writeFile(blocker, "x");
    assert.equal(ensureRtkDir(path.join(blocker, "rtk")), false);
  });
});

/** 无操作清理函数；具名函数避免空函数触发函数写法规则。 */
const noop = (): void => {
  // 这里没有东西要回收。
};

describe("registerRtkWritableRoot", () => {
  it("有沙箱策略时注册并交出 disposer", () => {
    const calls: string[] = [];
    const ctx = {
      get: (name: string) =>
        name === "sandboxPolicy"
          ? {
              registerWritableRoot: (session: unknown, dir: string) => {
                calls.push(`${String(session)}:${dir}`);
                return () => {
                  calls.push("disposed");
                };
              },
            }
          : undefined,
      effect: (run: () => () => void, label: string) => {
        calls.push(label);
        run()();
      },
    };
    registerRtkWritableRoot(ctx, { session: "s1" }, "/home/u/.dsh/rtk");
    assert.deepEqual(calls, ["rtk: tracking dir", "s1:/home/u/.dsh/rtk", "disposed"]);
  });

  it("策略缺席时安静退场", () => {
    let effects = 0;
    registerRtkWritableRoot(
      {
        get: (): undefined => {
          // 宿主未提供沙箱策略时，登记函数跳过授权。
        },
        effect: () => {
          effects += 1;
        },
      },
      { session: "s1" },
      "/x",
    );
    assert.equal(effects, 0);
  });

  it("形似但缺方法的服务也退场", () => {
    let effects = 0;
    registerRtkWritableRoot(
      {
        get: () => ({ registerWritableRoot: "not-a-function" }),
        effect: () => {
          effects += 1;
        },
      },
      { session: "s1" },
      "/x",
    );
    assert.equal(effects, 0);
  });

  // 登记前解析符号链接：宿主沙箱按物理路径校验授权根；macOS 临时目录可能位于
  // /private 下，未解析路径会被沙箱拒绝。
  it("登记前折成物理路径（符号链接的父目录要被解开）", async () => {
    const root = await tempDir();
    const real = path.join(root, "real");
    mkdirSync(real, { recursive: true });
    const alias = path.join(root, "alias");
    await symlink(real, alias);
    const seen: string[] = [];
    registerRtkWritableRoot(
      {
        get: () => ({
          registerWritableRoot: (_session: unknown, dir: string) => {
            seen.push(dir);
            return noop;
          },
        }),
        effect: (run: () => () => void) => {
          run();
        },
      },
      { session: "s1" },
      alias,
    );
    assert.deepEqual(seen, [realpathSync.native(real)]);
  });

  // 沙箱登记位于工具执行路径；登记失败只产生告警，不中断命令执行。
  it("登记抛错时只 warn，不把异常抛给调用方", () => {
    const warns: string[] = [];
    const ctx = {
      get: () => ({
        registerWritableRoot: () => {
          throw new Error("SANDBOX_INVALID_ROOT");
        },
      }),
      effect: (run: () => () => void, _label: string) => {
        run()();
      },
    };
    assert.doesNotThrow(() => {
      registerRtkWritableRoot(ctx, { session: "s1" }, "/x", (line) => {
        warns.push(line);
      });
    });
    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /cannot grant .* rtk bookkeeping will fail silently/u);
  });

  // 宿主网关可能以字符串形式拒绝；告警生成兼容非 Error 抛出值。
  it("登记抛的是非 Error 值时也照常退场", () => {
    const warns: string[] = [];
    const ctx = {
      get: () => ({
        registerWritableRoot: () => {
          // 非 Error 异常也进入统一的告警消息归一化路径。
          const rejection: unknown = "ERR_BOOM";
          throw rejection;
        },
      }),
      effect: (run: () => () => void, _label: string) => {
        run()();
      },
    };
    assert.doesNotThrow(() => {
      registerRtkWritableRoot(ctx, { session: "s1" }, "/x", (line) => {
        warns.push(line);
      });
    });
    assert.match(warns[0] ?? "", /cannot grant .*ERR_BOOM/u);
  });

  // 物理路径无法解析时保留原始路径；路径归一化由宿主沙箱策略继续判断。
  it("物理路径解不出来时原样登记", () => {
    const seen: string[] = [];
    registerRtkWritableRoot(
      {
        get: () => ({
          registerWritableRoot: (_session: unknown, dir: string) => {
            seen.push(dir);
            return noop;
          },
        }),
        effect: (run: () => () => void) => {
          run()();
        },
      },
      { session: "s1" },
      "/definitely/not/here/rtk",
    );
    assert.deepEqual(seen, ["/definitely/not/here/rtk"]);
  });
});

describe("readPrefixLedger", () => {
  it("按本地日聚合、按命令与目录排行", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    const now = Date.now();
    await seedLedger(dbPath, [
      { at: now, input: 1000, output: 200, saved: 800 },
      { at: now, input: 500, output: 100, saved: 400, workdir: OTHER_WORKDIR },
      {
        at: now,
        original: GIT_ORIGINAL,
        rewritten: "rtk git status",
        input: 300,
        output: 50,
        saved: 250,
        workdir: OTHER_WORKDIR,
      },
    ]);
    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.availability, "ok");
    assert.equal(ledger.days.length, 1);
    // node:sqlite 返回的行可能使用 null 原型；展开为普通对象后只比较业务字段。
    assert.deepEqual(
      { ...ledger.days[0] },
      { day: ledger.days[0]?.day, commands: 3, input: 1800, output: 350, saved: 1450 },
    );
    assert.equal(ledger.commands.length, 2);
    assert.deepEqual(
      { ...ledger.commands[0] },
      {
        original_cmd: CARGO_ORIGINAL,
        rtk_cmd: CARGO_REWRITTEN,
        commands: 2,
        input: 1500,
        output: 300,
        saved: 1200,
      },
    );
    assert.deepEqual(
      { ...ledger.workdirs[0] },
      { project_path: REPO_WORKDIR, commands: 1, input: 1000, saved: 800 },
    );
    assert.equal(ledger.workdirs.length, 2);
    assert.notEqual(ledger.dataStart, null);
    // 最新记录按 timestamp 选取，字段名按界面消费的响应形状投影。
    assert.deepEqual(
      { ...ledger.lastCommand },
      {
        ts: new Date(now).toISOString(),
        input: 300,
        output: 50,
        saved: 250,
        originalCmd: GIT_ORIGINAL,
      },
    );
  });

  it("窗口外的行不进聚合，但 dataStart 仍看全库", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    const now = Date.now();
    const old = now - 40 * DAY_MS;
    await seedLedger(dbPath, [
      { at: old, saved: 900 },
      { at: now, saved: 100 },
    ]);
    const weekly = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(weekly.days.length, 1);
    assert.equal(weekly.days[0]?.saved, 100);
    assert.deepEqual(
      { ...weekly.workdirs[0] },
      { project_path: REPO_WORKDIR, commands: 1, input: 1000, saved: 100 },
    );
    const monthly = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 90,
      granularity: "day",
    });
    assert.equal(monthly.days.length, 2);
    assert.equal(monthly.dataStart, new Date(old).toISOString());
  });

  it("解析失败数与回收率随窗口取，超限行也只数窗口内的", async () => {
    // 阈值边界和窗口外对照由固定输入独立构造，不依赖被测 SQL 的聚合结果推导。
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    const old = now - 40 * DAY_MS;
    await seedLedger(dbPath, [
      { at: now, input: 7501, output: 200, saved: 100 },
      { at: now, input: 7500, output: 200, saved: 100 },
      { at: old, input: 9000, output: 200, saved: 100 },
    ]);
    await seedParseFailures(dbPath, [
      { at: now, succeeded: true, projectPath: null },
      { at: now, succeeded: true },
      { at: now, succeeded: false },
      { at: old, succeeded: false },
    ]);
    const weekly = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    // 窗口内已恢复的失败计入 recovered；窗口外记录不进入分子或分母。
    assert.equal(weekly.failures.total, 3);
    assert.equal(weekly.failures.recovered, 2);
    assert.deepEqual(weekly.failures.locations, []);
    assert.deepEqual(
      weekly.failures.recent.map((failure) => ({
        command: failure.rawCommand,
        recovered: failure.recovered,
        projectPath: failure.projectPath,
      })),
      [
        { command: DEFAULT_COMMAND, recovered: false, projectPath: "" },
        { command: DEFAULT_COMMAND, recovered: true, projectPath: "" },
        { command: DEFAULT_COMMAND, recovered: true, projectPath: "" },
      ],
    );
    // oversized 的边界为严格大于；窗口外记录不进入超限计数。
    assert.equal(weekly.oversized, 1);
    const monthly = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 90,
      granularity: "day",
    });
    assert.equal(monthly.failures.total, 4);
    assert.equal(monthly.failures.recovered, 2);
    assert.deepEqual(monthly.failures.locations, []);
    assert.equal(monthly.failures.recent.length, 4);
    assert.equal(monthly.oversized, 2);
  });

  it("按非空 project_path 聚合解析失败，且最多返回计数最高的五个项目", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    const old = now - 40 * DAY_MS;
    await seedLedger(dbPath, [{ at: now, saved: 100 }]);
    await seedParseFailures(dbPath, [
      ...Array.from({ length: 4 }, () => ({
        at: now,
        succeeded: true,
        projectPath: "/repo/a",
      })),
      ...Array.from({ length: 3 }, () => ({
        at: now,
        succeeded: false,
        projectPath: "/repo/b",
      })),
      ...Array.from({ length: 2 }, () => ({
        at: now,
        succeeded: true,
        projectPath: "/repo/c",
      })),
      ...["/repo/d", "/repo/e", "/repo/f", "/repo/g"].map((projectPath) => ({
        at: now,
        succeeded: false,
        projectPath,
      })),
      { at: now, succeeded: false, projectPath: "" },
      { at: old, succeeded: false, projectPath: "/repo/old" },
    ]);

    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });

    assert.equal(ledger.failures.total, 14);
    assert.equal(ledger.failures.recovered, 6);
    assert.deepEqual(ledger.failures.locations, [
      { projectPath: "/repo/a", count: 4, recovered: 4 },
      { projectPath: "/repo/b", count: 3, recovered: 0 },
      { projectPath: "/repo/c", count: 2, recovered: 2 },
      { projectPath: "/repo/d", count: 1, recovered: 0 },
      { projectPath: "/repo/e", count: 1, recovered: 0 },
    ]);
  });

  it("旧 parse_failures 表缺少 project_path 列时项目维度为空，总数仍可读", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now(), saved: 100 }]);
    await seedParseFailures(
      dbPath,
      [
        { at: Date.now(), succeeded: true },
        { at: Date.now(), succeeded: false },
      ],
      { includeProjectPath: false },
    );

    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });

    assert.equal(ledger.failures.total, 2);
    assert.equal(ledger.failures.recovered, 1);
    assert.deepEqual(ledger.failures.locations, []);
  });

  it("project 作用域按精确目录和子路径过滤命令与失败，并保留窗口边界", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    const old = now - 40 * DAY_MS;
    await seedLedger(dbPath, [
      { at: now, workdir: "/repo/app", saved: 100 },
      { at: now, workdir: APP_SRC_WORKDIR, saved: 200 },
      { at: now, workdir: "/repo/lib", saved: 400 },
      { at: old, workdir: "/repo/app", saved: 900 },
    ]);
    await seedParseFailures(dbPath, [
      { at: now, succeeded: true, projectPath: "/repo/app" },
      { at: now, succeeded: false, projectPath: APP_SRC_WORKDIR },
      { at: now, succeeded: true, projectPath: "/repo/lib" },
      { at: now, succeeded: false, projectPath: "" },
      { at: old, succeeded: false, projectPath: "/repo/app" },
    ]);

    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: "/repo/app",
    });

    assert.equal(ledger.availability, "ok");
    assert.equal(ledger.days[0]?.commands, 2);
    assert.deepEqual(ledger.workdirs.map((row) => row.project_path).toSorted(), [
      "/repo/app",
      APP_SRC_WORKDIR,
    ]);
    assert.equal(ledger.failures.total, 2);
    assert.equal(ledger.failures.recovered, 1);
    assert.deepEqual(ledger.failures.locations.map((row) => row.projectPath).toSorted(), [
      "/repo/app",
      APP_SRC_WORKDIR,
    ]);
    assert.equal(ledger.failures.recent.length, 2);
    assert.deepEqual(ledger.failures.recent.map((row) => row.projectPath).toSorted(), [
      "/repo/app",
      APP_SRC_WORKDIR,
    ]);
  });

  it("project 作用域兼容 Windows 分隔符和 GLOB 特殊字符", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    await seedLedger(dbPath, [
      { at: now, workdir: String.raw`C:\Users\alice\repo\src` },
      { at: now, workdir: String.raw`C:\Users\alice\other` },
      { at: now, workdir: "/tmp/a*b?[c]/child" },
      { at: now, workdir: "/tmp/other" },
    ]);
    await seedParseFailures(dbPath, [
      {
        at: now,
        succeeded: false,
        projectPath: String.raw`C:\Users\alice\repo\src`,
      },
      {
        at: now,
        succeeded: false,
        projectPath: "/tmp/a*b?[c]/child",
      },
    ]);

    const windows = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: String.raw`C:\Users\alice\repo`,
    });
    assert.equal(windows.days[0]?.commands, 1);
    assert.deepEqual(
      windows.workdirs.map((row) => row.project_path),
      [String.raw`C:\Users\alice\repo\src`],
    );
    assert.equal(windows.failures.total, 1);

    const globSpecial = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: "/tmp/a*b?[c]",
    });
    assert.equal(globSpecial.days[0]?.commands, 1);
    assert.equal(globSpecial.failures.total, 1);
  });

  it("最近失败按时间和 id 倒序截断为 10 条，并投影命令与项目路径", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    await seedLedger(dbPath, [{ at: now }]);
    await seedParseFailures(
      dbPath,
      Array.from({ length: 12 }, (_value, index) => ({
        at: now,
        succeeded: index % 2 === 0,
        projectPath: `/repo/app/${index}`,
        command: `rtk cmd-${index + 1}`,
      })),
    );

    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: "/repo/app",
    });

    assert.equal(ledger.failures.total, 12);
    assert.equal(ledger.failures.recent.length, 10);
    const newest = ledger.failures.recent.at(0);
    const thirdOldest = ledger.failures.recent.at(9);
    assert.ok(newest !== undefined);
    assert.ok(thirdOldest !== undefined);
    assert.equal(newest.rawCommand, "rtk cmd-12");
    assert.equal(thirdOldest.rawCommand, "rtk cmd-3");
    assert.equal(newest.recovered, false);
    assert.equal(newest.projectPath, "/repo/app/11");
  });

  it("旧 commands 表缺少 project_path 时，project 作用域返回空聚合而不是 schema 错误", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now(), saved: 100 }], { includeProjectPath: false });

    const project = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: "/repo/app",
    });
    assert.equal(project.availability, "ok");
    assert.deepEqual(project.days, []);
    assert.deepEqual(project.commands, []);
    assert.deepEqual(project.workdirs, []);
    assert.equal(project.dataStart, null);

    const all = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(all.availability, "schema");
  });

  it("旧 parse_failures 表缺少 project_path 时，project 作用域失败数为空但不影响命令聚合", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now(), saved: 100 }]);
    await seedParseFailures(
      dbPath,
      [{ at: Date.now(), succeeded: true, projectPath: "/repo/app" }],
      { includeProjectPath: false },
    );

    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: "/repo/app",
    });

    assert.equal(ledger.availability, "ok");
    assert.equal(ledger.days[0]?.commands, 1);
    assert.equal(ledger.failures.total, 0);
    assert.equal(ledger.failures.recovered, 0);
    assert.deepEqual(ledger.failures.locations, []);
    assert.deepEqual(ledger.failures.recent, []);
  });

  it("最近失败查询的非 schema 异常归为账本不可读，不伪装成空数组", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now(), saved: 100 }]);
    await seedParseFailures(dbPath, [
      { at: Date.now(), succeeded: false, projectPath: "/repo/app" },
    ]);
    const { DatabaseSync } = await import("node:sqlite");

    function RecentFailureDatabase(file: string): DatabaseFace {
      const db = new DatabaseSync(file, { readOnly: true, timeout: 500 });
      return {
        prepare: (sql: string): StatementFace => {
          const statement = db.prepare(sql) as StatementFace;
          if (sql.includes("raw_command AS rawCommand")) {
            return {
              run: (...params) => statement.run(...params),
              get: (...params) => statement.get(...params),
              all: () => {
                // oxlint-disable-next-line no-throw-literal, typescript/only-throw-error -- 覆盖非 Error 异常归一化。
                throw { message: "recent read failed" };
              },
            };
          }
          return {
            run: (...params) => statement.run(...params),
            get: (...params) => statement.get(...params),
            all: (...params) => statement.all(...params),
          };
        },
        exec: (sql: string) => {
          db.exec(sql);
        },
        close: () => {
          db.close();
        },
      };
    }

    const stub: SqliteModule = {
      // type-escape: 注入真实 node:sqlite 数据库的局部故障替身，只覆盖失败查询路径。
      DatabaseSync: RecentFailureDatabase as unknown as SqliteModule["DatabaseSync"],
    };
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      {
        form: "prefix",
        rangeDays: 7,
        granularity: "day",
        projectRoot: "/repo/app",
      },
      () => Promise.resolve(stub),
      (line) => {
        warns.push(line);
      },
    );

    assert.equal(ledger.availability, "unreadable");
    assert.match(warns[0] ?? "", /recent read failed/u);
  });

  it("recall_events 的取回次数与 token 只聚合窗口内的行", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    const old = now - 40 * DAY_MS;
    await seedLedger(dbPath, [{ at: now }, { at: old }]);
    await seedRecallEvents(dbPath, [
      { at: now, tokens: 120, source: "inv-1" },
      { at: old, tokens: 999, source: "inv-2" },
    ]);
    const weekly = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.deepEqual({ ...weekly.recallEvents }, { events: 1, tokens: 120 });
    const monthly = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 90,
      granularity: "day",
    });
    assert.deepEqual({ ...monthly.recallEvents }, { events: 2, tokens: 1119 });
  });

  it("项目作用域按 recall_events.project_path 过滤，且不匹配同级前缀", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const now = Date.now();
    await seedLedger(dbPath, [
      { at: now, workdir: APP_SRC_WORKDIR },
      { at: now, workdir: OTHER_WORKDIR },
    ]);
    await seedRecallEvents(dbPath, [
      { at: now, tokens: 120, projectPath: APP_SRC_WORKDIR },
      { at: now, tokens: 80, projectPath: "/repo/application" },
      { at: now, tokens: 200, projectPath: OTHER_WORKDIR },
    ]);

    const app = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: REPO_WORKDIR,
    });
    const lib = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
      projectRoot: OTHER_WORKDIR,
    });
    const all = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });

    assert.deepEqual({ ...app.recallEvents }, { events: 1, tokens: 120 });
    assert.deepEqual({ ...lib.recallEvents }, { events: 1, tokens: 200 });
    assert.deepEqual({ ...all.recallEvents }, { events: 3, tokens: 400 });
  });

  it("老库没有 parse_failures 表时留 0，不把整页判成 schema", async () => {
    // parse_failures 是可选表。表缺失时解析失败计数和最近列表为空，命令聚合仍正常返回。
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now(), saved: 100 }]);
    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.availability, "ok");
    assert.deepEqual(
      { ...ledger.failures },
      {
        total: 0,
        recovered: 0,
        locations: [],
        recent: [],
      },
    );
    assert.deepEqual({ ...ledger.recallEvents }, { events: 0, tokens: 0 });
    assert.equal(ledger.oversized, 0);
  });

  it("窗口内一行都没有时 failures 仍交出两个 0（SUM 在空集上是 null）", async () => {
    // 空集上的 SUM 可能返回 NULL；读取层将恢复数等聚合值归一化为 0，避免回收率出现 NaN。
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, []);
    await seedParseFailures(dbPath, []);
    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.availability, "ok");
    assert.deepEqual(
      { ...ledger.failures },
      {
        total: 0,
        recovered: 0,
        locations: [],
        recent: [],
      },
    );
    assert.equal(ledger.oversized, 0);
    assert.equal(ledger.dataStart, null);
  });

  it("项目聚合查询发生非 schema 错误时按账本不可读处理", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now(), saved: 100 }]);
    await seedParseFailures(dbPath, [
      { at: Date.now(), succeeded: false, projectPath: REPO_WORKDIR },
    ]);
    const { DatabaseSync } = await import("node:sqlite");

    function LocationFailureDatabase(file: string): DatabaseFace {
      const db = new DatabaseSync(file, { readOnly: true, timeout: 500 });
      return {
        prepare: (sql: string): StatementFace => {
          const statement = db.prepare(sql) as StatementFace;
          if (sql.includes("GROUP BY project_path")) {
            return {
              run: (...params) => statement.run(...params),
              get: (...params) => statement.get(...params),
              all: () => {
                // oxlint-disable-next-line no-throw-literal, typescript/only-throw-error -- 覆盖非 Error 异常的消息归一化。
                throw { message: "location read failed" };
              },
            };
          }
          return {
            run: (...params) => statement.run(...params),
            get: (...params) => statement.get(...params),
            all: (...params) => statement.all(...params),
          };
        },
        exec: (sql: string) => {
          db.exec(sql);
        },
        close: () => {
          db.close();
        },
      };
    }

    const stub: SqliteModule = {
      // type-escape: 测试包装器只实现聚合读取用到的结构面，构造签名与官方驱动不同源
      DatabaseSync: LocationFailureDatabase as unknown as SqliteModule["DatabaseSync"],
    };
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      { form: "prefix", rangeDays: 7, granularity: "day" },
      () => Promise.resolve(stub),
      (line) => {
        warns.push(line);
      },
    );

    assert.equal(ledger.availability, "unreadable");
    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /location read failed/u);
  });

  it("recall 库的体检数按条数与文件大小给，不按窗口", async () => {
    // recall 库按自身保留规则整库淘汰，聚合统计不使用命令窗口；这里统计当前条目和文件大小。
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const recallDb = path.join(dir, RECALL_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const bytes = await seedRecallDb(recallDb, 3);
    const ledger = await readPrefixLedger(dbPath, recallDb, {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.recall.entries, 3);
    // 字节数取数据库文件实际大小；byte_size 表示记录正文长度，不代表磁盘文件大小。
    assert.equal(ledger.recall.bytes, bytes);
  });

  it("recall 库不存在或还没建表时给两个 0，不拖红整页", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const absent = await readPrefixLedger(dbPath, path.join(dir, "nope", RECALL_DB), {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(absent.availability, "ok");
    assert.deepEqual({ ...absent.recall }, { entries: 0, bytes: 0 });

    // 数据库文件存在但缺少 recall 表时，recall 计数按零处理，文件字节数仍可读取。
    const bare = path.join(dir, RECALL_DB);
    await seedEmptyDb(bare);
    const noTable = await readPrefixLedger(dbPath, bare, {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(noTable.recall.entries, 0);
    assert.equal(noTable.recall.bytes > 0, true, "文件在就有大小，哪怕里面没有我们认得的表");
  });

  it("recall 路径给空串时一个库都不读（用户把记账配空了）", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.deepEqual({ ...ledger.recall }, { entries: 0, bytes: 0 });
  });

  it("库不存在时报 missing", async () => {
    const dir = await tempDir();
    const ledger = await readPrefixLedger(path.join(dir, "nope.db"), "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.availability, "missing");
    assert.deepEqual(ledger.days, []);
    assert.equal(ledger.dataStart, null);
  });

  // 库在、但没有 `commands` 表：判 **missing** 而不是 schema。
  // 文件存在但缺少 commands 表时返回 missing。插件可能已创建账本文件，
  // 因此该状态表示尚无可用命令数据，而不是旧版 schema 缺列。
  it("库在但没有 commands 表时报 missing（插件自己会把文件造出来）", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedEmptyDb(dbPath);
    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.availability, "missing");
  });

  // commands 表存在但必要列不完整时归类为 schema；该分支与表缺失的 missing 分支分开断言。
  it("commands 表在但缺列时报 schema", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
    db.exec("CREATE TABLE commands (timestamp TEXT NOT NULL, original_cmd TEXT NOT NULL)");
    db.close();
    const ledger = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(ledger.availability, "schema");
  });

  it("文件损坏时报 unreadable", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await writeFile(dbPath, "this is not a sqlite file");
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      {
        form: "prefix",
        rangeDays: 7,
        granularity: "day",
      },
      undefined,
      (line) => {
        warns.push(line);
      },
    );
    assert.equal(ledger.availability, "unreadable");
    // 轮询读取失败时输出错误码；SQLite 错误码与无错误码异常使用不同日志形态。
    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /cannot read the ledger \((?!no-code)[a-z]\w*:/iu);
  });

  it("驱动加载失败时也报 unreadable", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const broken: SqliteModule = {
      // type-escape: refuseConstruction 是恒抛的构造替身，静态签名对不上真的 DatabaseSync 构造器
      DatabaseSync: refuseConstruction as unknown as SqliteModule["DatabaseSync"],
    };
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      { form: "prefix", rangeDays: 7, granularity: "day" },
      () => Promise.resolve(broken),
      (line) => {
        warns.push(line);
      },
    );
    assert.equal(ledger.availability, "unreadable");
    // 构造器抛出的普通 Error 没有 SQLite 错误码，告警中使用 no-code 标识。
    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /cannot read the ledger \(no-code: /u);
  });

  it("schema 档不播报：那不是故障，是 rtk 从没记过账", async () => {
    // commands 表缺失属于可恢复的空账本状态，不按读取故障重复告警。
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
    db.exec("DROP TABLE commands");
    db.close();
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      { form: "prefix", rangeDays: 7, granularity: "day" },
      undefined,
      (line) => {
        warns.push(line);
      },
    );
    // commands 表缺失时归类为 missing；文件可能由插件初始化，但尚未形成可用命令账本。
    assert.equal(ledger.availability, "missing");
    assert.deepEqual(warns, []);
  });

  // PRAGMA user_version 的已知取值为：1 Initial、2 EngineTables、3 InitialRecheck、
  // 4 RecallAccounting、5 ParseFailuresProject。更高版本可能增加聚合未使用的表或列；
  // 这些差异不会使现有 SQL 报错，因此读取层单独报告版本漂移。
  it("库的 user_version 比插件认识的新时播报漂移", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA user_version = 6");
    db.close();
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      { form: "prefix", rangeDays: 7, granularity: "day" },
      undefined,
      (line) => {
        warns.push(line);
      },
    );
    // 版本漂移不阻断已有数据读取，同时保留一条告警。
    assert.equal(ledger.availability, "ok");
    assert.equal(warns.length, 1);
    assert.match(
      warns[0] ?? "",
      /ledger schema is version 6, newer than the 5 .*insights may be incomplete/u,
    );
  });

  it("user_version 等于插件认识的那一档时不播报", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.exec("PRAGMA user_version = 5");
    db.close();
    const warns: string[] = [];
    await readPrefixLedger(
      dbPath,
      "",
      { form: "prefix", rangeDays: 7, granularity: "day" },
      undefined,
      (line) => {
        warns.push(line);
      },
    );
    assert.deepEqual(warns, []);
  });

  it("pragma user_version 读不到时按 0 处理，不播报漂移", async () => {
    // user_version 读取失败时按 0 处理；未知版本不判定为更新版本。
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const { DatabaseSync } = await import("node:sqlite");
    function OpenFace(file: string): DatabaseFace {
      const db = new DatabaseSync(file, { readOnly: true, timeout: 500 });
      return {
        prepare: (sql: string): StatementFace =>
          sql === "PRAGMA user_version"
            ? { run: (): unknown => null, get: (): undefined => void 0, all: () => [] }
            : db.prepare(sql),
        exec: (sql: string) => {
          db.exec(sql);
        },
        close: () => {
          db.close();
        },
      };
    }
    const stub: SqliteModule = {
      // type-escape: OpenFace 先包一层假 prepare 面再委托真句柄，构造签名与官方不同源
      DatabaseSync: OpenFace as unknown as SqliteModule["DatabaseSync"],
    };
    const warns: string[] = [];
    const ledger = await readPrefixLedger(
      dbPath,
      "",
      { form: "prefix", rangeDays: 7, granularity: "day" },
      () => Promise.resolve(stub),
      (line) => {
        warns.push(line);
      },
    );
    assert.equal(ledger.availability, "ok");
    assert.deepEqual(warns, []);
  });
});

describe("clearRtkCommands", () => {
  // rtk 1.2.1 有五张 tracking 表，1.3.0 起增加 recall_events 后为六张：
  // commands、parse_failures、hook_decisions、engine_attribution、classifier_cache、recall_events。
  //
  // 插件的 dsh_* 表由自身 store 的 reset 流程管理，清账函数不操作这些表。
  it("清掉 rtk 的六张表，插件的 dsh_ 表与未知表照旧", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
    db.exec("CREATE TABLE hook_decisions (id INTEGER PRIMARY KEY)");
    db.exec("INSERT INTO hook_decisions (id) VALUES (7)");
    // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
    db.exec("CREATE TABLE recall_events (event_id TEXT PRIMARY KEY)");
    db.exec("INSERT INTO recall_events (event_id) VALUES ('evt-1')");
    // gates-allow: 测试临时库的建表/改表语句：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
    db.exec("CREATE TABLE dsh_pipe_days (day TEXT PRIMARY KEY)");
    db.exec("INSERT INTO dsh_pipe_days (day) VALUES ('2026-11-17')");
    db.close();

    await clearRtkCommands(dbPath);

    const after = await readPrefixLedger(dbPath, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(after.availability, "ok");
    assert.deepEqual(after.days, []);
    assert.equal(after.dataStart, null);
    const check = new DatabaseSync(dbPath);
    const hooks = check.prepare("SELECT COUNT(*) AS rows FROM hook_decisions").get() as {
      rows: number;
    };
    const recalls = check.prepare("SELECT COUNT(*) AS rows FROM recall_events").get() as {
      rows: number;
    };
    const ours = check.prepare("SELECT COUNT(*) AS rows FROM dsh_pipe_days").get() as {
      rows: number;
    };
    check.close();
    assert.equal(hooks.rows, 0, "rtk 的 hook_decisions 一起清（与 reset_all 对齐）");
    assert.equal(recalls.rows, 0, "rtk 1.3.0 的 recall_events 也一起清");
    assert.equal(ours.rows, 1, "插件自己的表不归这里清");
  });

  it("重置 recall.db 的计数器和 recalled 标记，但保留取回正文", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const recallDb = path.join(dir, RECALL_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    await seedRecallDb(recallDb, 2);
    await seedRecallCounters(recallDb);

    await clearRtkCommands(dbPath, undefined, undefined, recallDb);

    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(recallDb);
    const entries = db.prepare(COUNT_RECALL_SQL).get() as {
      rows: number;
    };
    const recalled = db
      .prepare("SELECT COUNT(*) AS rows FROM recall WHERE recalled != 0")
      .get() as { rows: number };
    const stats = db.prepare(COUNT_RECALL_STATS_SQL).get() as {
      rows: number;
    };
    const teeReads = db.prepare("SELECT COUNT(*) AS rows FROM tee_reads").get() as {
      rows: number;
    };
    db.close();

    assert.equal(entries.rows, 2, "取回正文行保留，已有 hash 指针仍可解析");
    assert.equal(recalled.rows, 0, "recall.recalled 与 rtk gain --reset 一样归零");
    assert.equal(stats.rows, 0, "recall_stats 清空");
    assert.equal(teeReads.rows, 0, "tee_reads 清空");
  });

  it("recall.db 不存在时不创建文件，也不影响 history 清理", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const recallDb = path.join(dir, "absent-recall.db");
    await seedLedger(dbPath, [{ at: Date.now() }]);

    await clearRtkCommands(dbPath, undefined, undefined, recallDb);

    assert.equal(existsSync(recallDb), false);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS rows FROM commands").get() as { rows: number }).rows,
      0,
    );
    db.close();
  });

  it("旧版 recall 库缺少计数器表或 recalled 列时跳过对应语句", async () => {
    const dir = await tempDir();
    const recallDb = path.join(dir, RECALL_DB);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(recallDb);
    // gates-allow: 测试旧 schema：只建 reset 实际会探测的最小 recall 表
    db.exec("CREATE TABLE recall (hash TEXT PRIMARY KEY, command TEXT NOT NULL)");
    db.prepare("INSERT INTO recall (hash, command) VALUES (?, ?)").run("hash1", "ls");
    db.close();

    const warns: string[] = [];
    await clearRtkCommands(
      path.join(dir, ABSENT_HISTORY_DB),
      undefined,
      (line) => {
        warns.push(line);
      },
      recallDb,
    );

    assert.deepEqual(warns, []);
    const check = new DatabaseSync(recallDb);
    assert.equal((check.prepare(COUNT_RECALL_SQL).get() as { rows: number }).rows, 1);
    check.close();
  });

  it("只有 tee_reads 和 recall_stats、没有 recall 正文表时仍清空计数器", async () => {
    const dir = await tempDir();
    const recallDb = path.join(dir, RECALL_DB);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(recallDb);
    // gates-allow: 测试缺少 recall 正文表的 tee 模式库
    db.exec("CREATE TABLE tee_reads (path TEXT PRIMARY KEY)");
    db.exec(
      // gates-allow: 测试临时库的计数器表：只在本用例的 mkdtemp 路径上执行，不是运行期迁移
      "CREATE TABLE recall_stats (slug TEXT NOT NULL, mode TEXT NOT NULL, PRIMARY KEY (slug, mode))",
    );
    db.prepare("INSERT INTO tee_reads (path) VALUES (?)").run("/tmp/tee.log");
    db.prepare("INSERT INTO recall_stats (slug, mode) VALUES (?, ?)").run("ls", "tee");
    db.close();

    await clearRtkCommands(path.join(dir, ABSENT_HISTORY_DB), undefined, undefined, recallDb);

    const check = new DatabaseSync(recallDb);
    assert.equal(
      (check.prepare("SELECT COUNT(*) AS rows FROM tee_reads").get() as { rows: number }).rows,
      0,
    );
    assert.equal((check.prepare(COUNT_RECALL_STATS_SQL).get() as { rows: number }).rows, 0);
    check.close();
  });

  it("recall.db 是符号链接时拒绝重置并保留目标数据", async () => {
    const dir = await tempDir();
    const realRecall = path.join(dir, "real-recall.db");
    const linkRecall = path.join(dir, "recall.db");
    await seedRecallDb(realRecall, 1);
    await seedRecallCounters(realRecall);
    await symlink(realRecall, linkRecall);
    const warns: string[] = [];

    await clearRtkCommands(
      path.join(dir, ABSENT_HISTORY_DB),
      undefined,
      (line) => {
        warns.push(line);
      },
      linkRecall,
    );

    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /refusing to reset .* symbolic link/u);
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(realRecall);
    assert.equal((db.prepare(COUNT_RECALL_STATS_SQL).get() as { rows: number }).rows, 1);
    assert.equal(
      (
        db.prepare("SELECT COUNT(*) AS rows FROM recall WHERE recalled != 0").get() as {
          rows: number;
        }
      ).rows,
      1,
    );
    db.close();
  });

  it("recall.db 损坏时只记录警告，不把清空流程抛成失败", async () => {
    const dir = await tempDir();
    const recallDb = path.join(dir, RECALL_DB);
    await writeFile(recallDb, "not a database");
    const warns: string[] = [];

    await clearRtkCommands(
      path.join(dir, ABSENT_HISTORY_DB),
      undefined,
      (line) => {
        warns.push(line);
      },
      recallDb,
    );

    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /cannot reset rtk recall stats/u);
  });

  it("库不存在时安静退场", async () => {
    const dir = await tempDir();
    // 数据库不存在时，清空操作正常完成。
    await assert.doesNotReject(clearRtkCommands(path.join(dir, "nope.db")));
  });

  it("库文件是符号链接时拒绝清：删的是链接目标的数据", async () => {
    const dir = await tempDir();
    const real = path.join(dir, HISTORY_DB);
    await seedLedger(real, [{ at: Date.now() }]);
    const link = path.join(dir, "link.db");
    await symlink(real, link);
    const warns: string[] = [];
    await clearRtkCommands(link, undefined, (line) => {
      warns.push(line);
    });
    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /refusing to clear .* symbolic link/u);
    // 拒绝重置时目标数据保持不变。
    const after = await readPrefixLedger(real, "", {
      form: "prefix",
      rangeDays: 7,
      granularity: "day",
    });
    assert.equal(after.availability, "ok");
    assert.equal(after.days.length, 1);
  });

  it("打开失败时留一行：清零没做成也必须说出来", async () => {
    const dbPath = path.join(await tempDir(), HISTORY_DB);
    await writeFile(dbPath, "not a database at all, just text");
    const warns: string[] = [];
    await clearRtkCommands(dbPath, undefined, (line) => {
      warns.push(line);
    });
    assert.equal(warns.length, 1);
    assert.match(warns[0] ?? "", /cannot clear rtk's ledger tables/u);
  });
});

describe("createRtkLedger", () => {
  it("把读与清传给两个函数，并把 recall 重置接进 clear", async () => {
    const dir = await tempDir();
    const dbPath = path.join(dir, HISTORY_DB);
    const recallDb = path.join(dir, RECALL_DB);
    await seedLedger(dbPath, [{ at: Date.now() }]);
    await seedRecallDb(recallDb, 1);
    await seedRecallCounters(recallDb);
    const ledger = createRtkLedger(dbPath, recallDb);
    const read = await ledger.read({ form: "prefix", rangeDays: 7, granularity: "day" });
    assert.equal(read.availability, "ok");
    await ledger.clear();
    const after = await ledger.read({ form: "prefix", rangeDays: 7, granularity: "day" });
    assert.deepEqual(after.days, []);

    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(recallDb);
    assert.equal((db.prepare(COUNT_RECALL_SQL).get() as { rows: number }).rows, 1);
    assert.equal((db.prepare(COUNT_RECALL_STATS_SQL).get() as { rows: number }).rows, 0);
    db.close();
  });
});
