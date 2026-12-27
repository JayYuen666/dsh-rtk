// test/stats-store.test.ts 覆盖历史累计账本的只读加载、存储服务缺失、字段或表缺失、
// 打开与读取异常、域关闭以及历史存储域名和版本。
//
// 测试使用同形存储设施替身，覆盖加载流程的分支；真实存储后端的读写回路由已发布产物验收覆盖。
// 历史账本结构与默认值位于 `lib/legacy-stats.ts`，存储域名称和版本用于识别兼容记录。
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { EMPTY_LEGACY_ACCUMULATOR } from "../lib/legacy-stats.ts";
import type { LegacyAccumulator } from "../lib/legacy-stats.ts";
import { SUMMARY_KEY, legacyStatsDomain, loadLegacyAccumulator } from "../lib/stats-store.ts";
import type { LegacyStatsDomain, LegacyStatsFacility } from "../lib/stats-store.ts";

/** 非零命令数用于区分读到记录和空表。 */
const STORED: LegacyAccumulator = {
  ...EMPTY_LEGACY_ACCUMULATOR,
  commands: 7,
  originalBytes: 700,
  compressedBytes: 70,
  byForm: { prefix: 3, pipe: 4 },
};

/** 记录 close 调用次数，用于验证打开的域均被关闭。 */
interface Closes {
  count: number;
}

/** 创建存储设施替身，分别模拟打开成功、打开失败和读取失败。 */
function facilityOf(
  options: {
    readonly stored?: LegacyAccumulator | undefined;
    readonly openError?: Error | undefined;
    readonly readError?: Error | undefined;
  } = {},
): { readonly facility: LegacyStatsFacility; readonly closes: Closes } {
  const closes: Closes = { count: 0 };
  const domain: LegacyStatsDomain = {
    table: () => ({
      get: (): LegacyAccumulator | undefined => {
        if (options.readError !== undefined) {
          throw options.readError;
        }
        return options.stored;
      },
    }),
    close: () => {
      closes.count += 1;
      return Promise.resolve();
    },
  };
  return {
    closes,
    facility: {
      open: () =>
        options.openError === undefined
          ? Promise.resolve(domain)
          : Promise.reject(options.openError),
    },
  };
}

/** 空表读取结果表示没有历史记录。 */
const noRecord = (): undefined => void 0;

/** 宿主面的最小替身：只回答 `storageDomain` 这一个名字。 */
function hostOf(value: unknown): { readonly get: (name: string) => unknown } {
  return {
    get: (name: string): unknown => (name === "storageDomain" ? value : undefined),
  };
}

describe("legacyStatsDomain 的持久面身份", () => {
  it("域名与版本逐字沿用旧版：改它就读不到旧文件", () => {
    // 域名用于定位存储文件，兼容版本决定历史记录能否被打开；这两个值属于迁移契约。
    assert.equal(legacyStatsDomain.name, "rtk_stats");
    assert.equal(legacyStatsDomain.version, 2);
    assert.equal(SUMMARY_KEY, "summary");
  });
});

describe("loadLegacyAccumulator：四种「没有」", () => {
  it("宿主没有 storageDomain 服务时给 null（只问了这一个名字）", async () => {
    const asked: string[] = [];
    const result = await loadLegacyAccumulator({
      get: (name: string): unknown => {
        asked.push(name);
        return undefined;
      },
    });
    assert.equal(result, null);
    // 服务缺席是「这个部署没有存储面」，不是故障：调用点不该看到一次 open。
    assert.deepEqual(asked, ["storageDomain"]);
  });

  it("宿主连 get 都没有时也给 null（半栈夹具的形状）", async () => {
    assert.equal(await loadLegacyAccumulator({}), null);
  });

  it("服务在但形状不对（没有 open）时给 null，不是硬转一句柄", async () => {
    // 本层只检查存储域是否提供 open；表工厂的行为不参与该分支。
    assert.equal(await loadLegacyAccumulator(hostOf({ table: () => ({ get: noRecord }) })), null);
    assert.equal(await loadLegacyAccumulator(hostOf(5)), null);
    assert.equal(await loadLegacyAccumulator(hostOf(null)), null);
  });

  it("服务在、表里没有记录时给 null", async () => {
    const { facility } = facilityOf();
    assert.equal(await loadLegacyAccumulator(hostOf(facility)), null);
  });
});

describe("loadLegacyAccumulator：读到与关掉", () => {
  it("读到那一份账本原样交回，并且读完就关域（谁 open 谁 close）", async () => {
    const { facility, closes } = facilityOf({ stored: STORED });
    const result = await loadLegacyAccumulator(hostOf(facility));
    assert.deepEqual(result, STORED);
    // 历史账本读取完成后立即关闭，避免重复打开同名域。
    assert.equal(closes.count, 1);
  });

  it("open 抛错时要抛给调用方（sink 会 warn 一句），不能吞成 null", async () => {
    // 打开失败与无记录需要区分，异常不能被转换为 null。
    const { facility } = facilityOf({ openError: new Error("backend offline") });
    await assert.rejects(async () => loadLegacyAccumulator(hostOf(facility)), /backend offline/u);
  });

  it("读表抛错时也把名字还回去（finally），并且照样抛给调用方", async () => {
    const { closes, facility } = facilityOf({ readError: new Error("table corrupt") });
    await assert.rejects(async () => loadLegacyAccumulator(hostOf(facility)), /table corrupt/u);
    // 读取异常时同样需要关闭存储域。
    assert.equal(closes.count, 1);
  });
});
