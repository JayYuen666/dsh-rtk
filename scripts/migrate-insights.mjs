#!/usr/bin/env node
/**
 * dsh-rtk 统计表（`dsh_*`）的显式迁移入口。
 *
 * 运行期打开 `history.db` 只校验表/列（`lib/insights-store.ts` → `assertInsightsSchema`），
 * 建表与补列只发生在这里。旧库（没有新列，或根本没建过 `dsh_*` 表）在运行期会报错并指路
 * 本脚本；跑一次之后插件即可正常打开。
 *
 * 用法：
 *   node scripts/migrate-insights.mjs --db <path>   迁移指定库文件
 *   node scripts/migrate-insights.mjs              迁移默认账本（$DSH_HOME/rtk/history.db）
 *
 * 重复执行安全：DDL 全部 `IF NOT EXISTS`，补列前查 `PRAGMA table_info`。
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  assertInsightsSchema,
  migrateInsightsSchema,
  INSIGHTS_REQUIRED_TABLES,
} from "../lib/insights-schema.ts";

/** 与 `lib/rtk-paths.ts` 的 `resolveLedgerPaths` 同口径：`$DSH_HOME/rtk/history.db`。 */
async function defaultDbPath() {
  const { resolveDshHome } = await import("@deepseek-ai/dsh-home-paths");
  return path.join(resolveDshHome(undefined, process.env), "rtk", "history.db");
}

/**
 * 解析 argv：只认 `--db <path>`（`--db=<path>` 也收）。
 * @param {string[]} argv - 命令行参数（已去掉 node 与本脚本两个前缀）
 * @returns {{ dbPath: string | undefined }} 解析结果
 */
function parseArgs(argv) {
  let dbPath;
  for (let index = 0; index < argv.length; index += 1) {
    // 用 `at()` 读：它的返回类型带 undefined，与下面两处存在性判断同口径；
    // 直接下标读在类型层是 `string`，那两处判断会被判成「永不成立」。
    const arg = argv.at(index);
    if (arg === undefined) {
      throw new Error("参数下标越界");
    }
    if (arg === "--db") {
      const value = argv.at(index + 1);
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--db 需要一个路径");
      }
      dbPath = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--db=")) {
      dbPath = arg.slice("--db=".length);
      continue;
    }
    throw new Error(`不认识的参数：${arg}（只支持 --db <path>`);
  }
  return { dbPath };
}

async function main() {
  const { dbPath } = parseArgs(process.argv.slice(2));
  const file = path.resolve(dbPath ?? (await defaultDbPath()));
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
    db.exec("BEGIN IMMEDIATE");
    try {
      migrateInsightsSchema(db);
      assertInsightsSchema(db, file);
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // gates-allow: BEGIN 都没成：没有可回滚的事务。
      }
      throw error;
    }
  } finally {
    db.close();
  }
  process.stdout.write(
    `[rtk] insights schema ready: ${file} (${String(INSIGHTS_REQUIRED_TABLES.length)} tables)\n`,
  );
}

// 顶层 await + try/catch：退出码与 stderr 文案与原来的 `.catch()` 链一致。
try {
  await main();
} catch (error) {
  // gates-allow: 脚本的失败出口就是 exitCode=1；再抛会多一份栈、退出码反而不可控
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[rtk] migrate failed: ${message}\n`);
  process.exitCode = 1;
}
