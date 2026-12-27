// lib/stats-shape.ts 测试运行时状态 schema、未知字段处理，以及宿主与客户端命名空间常量的一致性。
//
// `statsStatusSchema` 是独立打包的宿主与客户端之间的形状契约。`supported` 使用三态值，使客户端
// 能区分不支持、探测失败和正常可用；缺失字段、错误类型和额外字段分别由拒绝或剥离行为处理。
//
// `RTK_STATS_NAMESPACE` 同时出现在宿主注册和客户端 descriptor 中，测试通过 descriptor 比对
// 防止两侧漂移。历史累计账本的迁移输入类型位于 `lib/legacy-stats.ts`，读取行为由
// `test/stats-store.test.ts` 覆盖。
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { RTK_STATS_NAMESPACE, statsStatusSchema } from "../lib/stats-shape.ts";
import type { StatsStatus } from "../lib/stats-shape.ts";
import { STATS_DESCRIPTORS } from "../src/stats-reader.ts";

/** 高频字面量提取为常量，避免重复字符串触发 lint 规则。 */
const RTK_PATH = "/opt/homebrew/bin/rtk";
const RTK_VERSION = "rtk 1.4.0";
const PREFIX_FORM = "prefix";
const STATUS_FIELD = "supported";

/** 形状完整的运行时状态；各用例只覆盖需要变化的字段。 */
function statusOf(overrides: Partial<StatsStatus> = {}): StatsStatus {
  return {
    rtkPath: RTK_PATH,
    rtkVersion: RTK_VERSION,
    supported: true,
    enabled: true,
    forms: [PREFIX_FORM],
    ...overrides,
  };
}

/** 提取校验错误的字段路径，用于断言具体失败位置。 */
function issuePaths(value: unknown): string[] {
  const parsed = statsStatusSchema.safeParse(value);
  assert.equal(parsed.success, false, `本该被拒，却通过了：${JSON.stringify(value)}`);
  return parsed.error.issues.map((issue) => issue.path.join("."));
}

describe("statsStatusSchema 字段集", () => {
  it("恰好五个字段（多一位少一位都要改这份期望，别让字段集悄悄漂）", () => {
    assert.deepEqual(Object.keys(statsStatusSchema.shape).toSorted(), [
      "enabled",
      "forms",
      "rtkPath",
      "rtkVersion",
      "supported",
    ]);
  });

  it("完整形状原样通过（parse 不增不改）", () => {
    const status = statusOf();
    assert.deepEqual(statsStatusSchema.parse(status), status);
  });

  it("supported 三态都接受：true / false / null", () => {
    for (const supported of [true, false, null]) {
      assert.equal(
        statsStatusSchema.parse(statusOf({ supported })).supported,
        supported,
        `supported=${String(supported)} 不该被拒`,
      );
    }
  });

  it("rtkPath 与 rtkVersion 允许 null（探不到时的两种落点）", () => {
    const parsed = statsStatusSchema.parse(statusOf({ rtkPath: null, rtkVersion: null }));
    assert.equal(parsed.rtkPath, null);
    assert.equal(parsed.rtkVersion, null);
  });
});

describe("statsStatusSchema 拒绝面", () => {
  it("少 supported 一位就拒，且点名 supported", () => {
    // 缺少 supported 的对象用于覆盖旧状态形状；该字段是三态就绪判断的必填项。
    const fourFields = {
      rtkPath: RTK_PATH,
      rtkVersion: RTK_VERSION,
      enabled: true,
      forms: [PREFIX_FORM],
    };
    assert.deepEqual(issuePaths(fourFields), [STATUS_FIELD]);
  });

  it("supported 用字符串冒充 boolean 也拒", () => {
    assert.deepEqual(issuePaths({ ...statusOf(), supported: "true" }), [STATUS_FIELD]);
  });

  it("enabled 非 boolean、forms 非字符串数组都拒", () => {
    assert.deepEqual(issuePaths({ ...statusOf(), enabled: "yes" }), ["enabled"]);
    assert.deepEqual(issuePaths({ ...statusOf(), forms: [1] }), ["forms.0"]);
  });
});

describe("statsStatusSchema 的未知键", () => {
  it("多出来的字段被剥掉（不是被拒）——宿主加字段不会打红旧客户端，但也传不到卡片", () => {
    const parsed = statsStatusSchema.parse({ ...statusOf(), futureField: 1 });
    assert.equal(Object.hasOwn(parsed, "futureField"), false);
  });
});

describe("命名空间在宿主与客户端两侧同源", () => {
  it("每条 descriptor 的 namespace / service 都等于 RTK_STATS_NAMESPACE", () => {
    assert.ok(STATS_DESCRIPTORS.length > 0);
    for (const descriptor of STATS_DESCRIPTORS) {
      assert.equal(descriptor.namespace, RTK_STATS_NAMESPACE, `${descriptor.id} 的 namespace 漂了`);
      assert.equal(descriptor.service, RTK_STATS_NAMESPACE, `${descriptor.id} 的 service 漂了`);
    }
  });
});

describe("命名空间常量本身", () => {
  it("是 camelCase 的 rtkStats：线上路径 /api/rtkStats/<method> 就是它拼出来的", () => {
    assert.equal(RTK_STATS_NAMESPACE, "rtkStats");
  });
});
