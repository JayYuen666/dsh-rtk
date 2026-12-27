/**
 * `lib/sqlite-face.ts` 的边界行为。
 *
 * 测试覆盖真实 `node:sqlite` 与抽象接口的类型兼容、打开参数传递、省略 options 时的参数形状，
 * 以及错误字段提取对非对象、null、undefined 和非字符串字段的处理。
 *
 * 注入加载器用于控制测试依赖；默认加载路径还需要真实导入 `node:sqlite`，以验证省略 options
 * 时不会显式传入 `undefined`。
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";

import { closeQuietly, errorFieldOf, openSqlite } from "../lib/sqlite-face.ts";
import type { DatabaseFace, SqliteModule, StatementFace } from "../lib/sqlite-face.ts";

/** 每次构造驱动时收到的参数，用例开始时清空。 */
const ctorArgs: (readonly unknown[])[] = [];

/** 记录构造参数并转调真实驱动；方法保留实例接收者。 */
class RecordingDatabase implements DatabaseFace {
  readonly #inner: DatabaseFace;
  public constructor(
    path: string,
    options?: { readonly readOnly?: boolean; readonly timeout?: number },
  ) {
    ctorArgs.push(options === undefined ? [path] : [path, options]);
    this.#inner = options === undefined ? new DatabaseSync(path) : new DatabaseSync(path, options);
  }
  public exec(sql: string): void {
    this.#inner.exec(sql);
  }
  public prepare(sql: string): StatementFace {
    return this.#inner.prepare(sql);
  }
  public close(): void {
    this.#inner.close();
  }
}

const RECORDING_MODULE: SqliteModule = { DatabaseSync: RecordingDatabase };

describe("openSqlite", () => {
  it("把调用方给的 options 原样递给驱动", async () => {
    ctorArgs.length = 0;
    const db = await openSqlite(":memory:", { timeout: 1000 }, () =>
      Promise.resolve(RECORDING_MODULE),
    );
    assert.deepEqual(ctorArgs, [[":memory:", { timeout: 1000 }]]);
    db.close();
  });

  it("省略 options 时省掉第二个实参（node:sqlite 对显式 undefined 会报错）", async () => {
    ctorArgs.length = 0;
    const db = await openSqlite(":memory:", undefined, () => Promise.resolve(RECORDING_MODULE));
    // 测试替身无法区分省略参数和显式传入 undefined；本用例断言调用参数中没有第二个实参。
    assert.deepEqual(ctorArgs, [[":memory:"]]);
    db.close();
  });

  it("不给加载器时真的 import node:sqlite，且不需要任何断言", async () => {
    // 默认加载路径会真实导入 node:sqlite；类型不兼容会在类型检查阶段失败，
    // 显式传入 undefined 则会在运行时抛出参数类型错误。
    const db = await openSqlite(":memory:");
    const row = db.prepare("SELECT 1 AS one").get<{ readonly one: number }>() ?? { one: -1 };
    assert.equal(row.one, 1);
    db.close();
  });
});

describe("closeQuietly", () => {
  it("undefined 与关库抛错都不外泄", () => {
    closeQuietly(undefined);
    const db: DatabaseFace = {
      exec: () => {
        throw new Error("这个用例不 exec");
      },
      prepare: () => {
        throw new Error("这个用例不 prepare");
      },
      close: () => {
        throw new Error("关第二次时真驱动抛的是 database is not open");
      },
    };
    // 关不掉只影响本进程的句柄，不该把上层刚读到的判读盖掉。
    assert.doesNotThrow(() => {
      closeQuietly(db);
    });
  });
});

describe("errorFieldOf", () => {
  it("取到字符串字段时原样给回", () => {
    const error = Object.assign(new Error("no such table: commands"), { code: "ERR_SQLITE_ERROR" });
    assert.equal(errorFieldOf(error, "code"), "ERR_SQLITE_ERROR");
    assert.equal(errorFieldOf(error, "message"), "no such table: commands");
  });

  it("非对象与 null 都回空串", () => {
    // 错误值可能是字符串、数字、null 或 undefined；这些输入都不应使字段提取抛出异常。
    assert.equal(errorFieldOf("boom", "code"), "");
    assert.equal(errorFieldOf(7, "code"), "");
    assert.equal(errorFieldOf(null, "code"), "");
    assert.equal(errorFieldOf(undefined, "code"), "");
  });

  it("对象上没有该键、或该键不是字符串时回空串", () => {
    assert.equal(errorFieldOf({}, "code"), "");
    assert.equal(errorFieldOf({ code: 42 }, "code"), "");
    assert.equal(errorFieldOf({ code: null }, "code"), "");
  });
});
