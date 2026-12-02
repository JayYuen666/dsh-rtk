// lib/prefix-health.ts 单测：把“命令改写是否真的在跑”折成卡片能读的一格。
//
// 账本只能证明“发生过一次改写”。分母为 0 有三种完全不同的成因——用户在设置里关了、
// 这台 host 里遮蔽层一次都没装上、或者只是还没跑过命令——账本上它们全是 0，
// 所以判据必须落在装配期的安装记录上，且“关掉”优先于账本（那时读账本只会读出老数据）。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { prefixHealthOf } from "../lib/prefix-health.ts";

/** 一次装配的基线：开着、两种形态都有、装了且没失败。 */
const BASE = {
  enabled: true,
  forms: ["prefix", "pipe"],
  supported: true,
  mounted: { failed: false, installed: true },
};

describe("prefixHealthOf", () => {
  it("装了且没失败 → ok", () => {
    assert.equal(prefixHealthOf(BASE), "ok");
  });

  it("总开关关掉 → off", () => {
    assert.equal(prefixHealthOf({ ...BASE, enabled: false }), "off");
  });

  it("rtk 不支持（探测说 false）→ off", () => {
    assert.equal(prefixHealthOf({ ...BASE, supported: false }), "off");
  });

  it("卡片选了只压缩 → off（前缀层根本没被要求安装）", () => {
    assert.equal(prefixHealthOf({ ...BASE, forms: ["pipe"] }), "off");
  });

  it("没装成且失败 → unmounted（而不是笼统的 missing）", () => {
    assert.equal(
      prefixHealthOf({ ...BASE, mounted: { failed: true, installed: false } }),
      "unmounted",
    );
  });

  it("没装成也没报失败 → 维持 ok（还没走到安装那一步，账本自己会说 missing）", () => {
    assert.equal(prefixHealthOf({ ...BASE, mounted: { failed: false, installed: false } }), "ok");
  });

  it("“关掉”优先于“装成过”：成功只记一次、不回退，配置却是现读的", () => {
    assert.equal(
      prefixHealthOf({ ...BASE, enabled: false, mounted: { failed: false, installed: true } }),
      "off",
    );
  });
});
