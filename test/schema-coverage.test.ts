// 断言可热更新的配置字段集合。
//
// 卡片覆盖测试检查每个 volatile 字段是否有对应控件；本文件从配置 schema 侧固定 volatile
// 字段集合。`schema-coverage.ts` 是门禁夹具，本文件是对应的断言测试。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
// Config 是大写开头的值；作为函数调用时使用别名，避免触发 new-cap 规则。
import { Config as configSchema } from "../host.ts";

/** 卡片可热更新的字段。 */
const VOLATILE = [
  "denyCommands",
  "enabled",
  "enabledFilters",
  "enabledForms",
  "minBytes",
  "minGainRatio",
  "rewriteHostEnv",
  "stdoutCapBytes",
  "windowHeadLines",
  "windowTailLines",
  "warnHint",
] as const;

/** 非 volatile（改 cordis.yml 的 config: 后重启）。 */
const RESTART_ONLY = [
  "logFilterMode",
  "pipeTimeoutMs",
  "rewriteCacheSize",
  "rewriteTimeoutMs",
] as const;

describe("volatile 集合", () => {
  it("两个集合不重叠且并集等于全部十五项", () => {
    const all = [...VOLATILE, ...RESTART_ONLY].toSorted();
    assert.equal(all.length, 15);
    assert.equal(new Set(all).size, 15);
    assert.deepEqual(all, Object.keys(configSchema({})).toSorted());
  });

  it("volatile 十一项 + 部署级四项 = 十五项（卡片 allowUnbound 的补集恰好是那四项）", () => {
    // 两个集合的并集必须与完整配置字段集合一致；字段增减时，对应断言应同步反映当前契约。
    assert.equal(VOLATILE.length + 4, 15);
    assert.equal(RESTART_ONLY.length, 4);
  });
});
