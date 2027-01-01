// test/stats-remote.test.ts 覆盖宿主端点注册、方法标记、请求转发、命名空间探测和注册失败处理。
//
// 宿主端点与客户端 descriptor 的方法名必须一致；网关按方法名路由，名称不一致时读取器会在
// 运行期失败。
import assert from "node:assert/strict";

import { Context } from "@deepseek-ai/cordis";
import { remoteMethods } from "@deepseek-ai/dsh-typert-protocol";
import { describe, it } from "vitest";

import type { InsightsService } from "../lib/insights-service.ts";
import type { InsightsRequest, InsightsResponse, StatsOverview } from "../lib/insights-shape.ts";
import { RTK_STATS_SERVICE_KEY, installStatsRemote } from "../lib/stats-remote.ts";
import type { StatsStatus } from "../lib/stats-shape.ts";

/** 客户端 descriptor 使用的方法名；测试独立维护期望值。 */
const METHODS = ["overview", "insights", "status", "reset"] as const;

/** 今日摘要的零值。 */
const EMPTY_TODAY = {
  commands: 0,
  savedTokens: 0,
  savingsPct: 0,
  compressed: 0,
  attempts: 0,
  coveragePct: 0,
};

/** 两个形态都正常。 */
const CLEAN: InsightsResponse["availability"] = { prefix: "ok", pipe: "ok", reasons: [] };

/** status 端点返回的运行时状态。 */
const STATUS: StatsStatus = {
  rtkPath: "/opt/homebrew/bin/rtk",
  rtkVersion: "1.2.3",
  supported: true,
  enabled: true,
  forms: ["prefix"],
};

/** 概览回执的最小合法形状。 */
const overviewOf = (commands: number): StatsOverview => ({
  today: { prefix: { ...EMPTY_TODAY, commands }, pipe: EMPTY_TODAY },
  availability: CLEAN,
  legacy: null,
});

/** 页面回执的最小合法形状。 */
const insightsOf = (request: InsightsRequest): InsightsResponse => ({
  form: request.form,
  rangeDays: request.rangeDays,
  granularity: request.granularity,
  availability: CLEAN,
  today: { prefix: EMPTY_TODAY, pipe: EMPTY_TODAY },
  totals: {
    bashCalls: 0,
    attempts: 0,
    compressed: 0,
    originalTokens: 0,
    compressedTokens: 0,
    savedTokens: 0,
    savingsPct: 0,
    coveragePct: 0,
    successPct: 0,
    skipped: 0,
    latencyAvgMs: 0,
    latencyMaxMs: 0,
  },
  series: [],
  filters: [],
  commands: [],
  workdirs: [],
  skipReasons: [],
  lastEvent: null,
  suggestions: [],
  legacy: null,
  dataStart: null,
  rtkSelf: {
    parseFailures: 0,
    recovered: 0,
    oversized: 0,
    recallEntries: 0,
    recallBytes: 0,
    recallEvents: 0,
    recallTokens: 0,
  },
});

/** 假读面记下的调用轨迹。 */
interface Seen {
  overviewCalls: number;
  resets: number;
  requests: InsightsRequest[];
}

/** 记录服务调用参数和次数的测试替身。 */
const serviceOf = (seen: Seen, commands = 1): InsightsService => ({
  overview: () => {
    seen.overviewCalls += 1;
    return Promise.resolve(overviewOf(commands));
  },
  insights: (request) => {
    seen.requests.push(request);
    return Promise.resolve(insightsOf(request));
  },
  reset: () => {
    seen.resets += 1;
    return Promise.resolve(overviewOf(0));
  },
  status: () => STATUS,
});

const seenOf = (): Seen => ({ overviewCalls: 0, resets: 0, requests: [] });
const CORDIS_SERVICES: unique symbol = Symbol.for("cordis.services") as never;

const depsOf = (seen: Seen, commands?: number): { readonly service: InsightsService } => ({
  service: serviceOf(seen, commands),
});

/** 创建尚未调用的依赖对象；单独封装以控制调用嵌套层级。 */
const freshDeps = (): { readonly service: InsightsService } => depsOf(seenOf());

const captureWarnings = (run: () => boolean): boolean[] => {
  const warnings: boolean[] = [];
  const original = console.warn;
  console.warn = () => {
    warnings.push(true);
  };
  try {
    run();
  } finally {
    console.warn = original;
  }
  return warnings;
};

/** 直接从 Context 取得服务实例，以便在端点注册后调用。 */
const serviceIn = (ctx: Context): InsightsService =>
  ctx.get(RTK_STATS_SERVICE_KEY) as InsightsService;

describe("真 Context：注册与标记", () => {
  it("服务键注册上，四个方法都被 @Remote 标记", () => {
    const ctx = new Context();
    assert.equal(installStatsRemote(ctx, freshDeps()), true);
    const raw: unknown = ctx.get(RTK_STATS_SERVICE_KEY);
    assert.ok(typeof raw === "object" && raw !== null, "服务没注册到 RTK_STATS_SERVICE_KEY 上");
    // 方法标记集合使用独立期望值；缺少标记会使对应端点无法通过远程调用暴露。
    assert.deepEqual(
      remoteMethods(raw).map((marker) => marker.method),
      [...METHODS],
    );
  });

  it("status() 现读服务，不是构造时的快照", () => {
    const ctx = new Context();
    let version = "1.2.3";
    installStatsRemote(ctx, {
      service: { ...serviceOf(seenOf()), status: () => ({ ...STATUS, rtkVersion: version }) },
    });
    assert.equal(serviceIn(ctx).status().rtkVersion, "1.2.3");
    version = "1.4.0";
    assert.equal(serviceIn(ctx).status().rtkVersion, "1.4.0", "status 必须现读，不能缓存");
  });
});

describe("四个端点", () => {
  it("overview 转给服务的 overview()", async () => {
    const ctx = new Context();
    const seen = seenOf();
    installStatsRemote(ctx, depsOf(seen, 7));
    const overview = await serviceIn(ctx).overview();
    assert.equal(overview.today.prefix.commands, 7);
    assert.equal(seen.overviewCalls, 1);
  });

  it("insights 把请求原样交给服务（含形态、窗口、粒度）", async () => {
    const ctx = new Context();
    const seen = seenOf();
    installStatsRemote(ctx, depsOf(seen));
    const request: InsightsRequest = { form: "pipe", rangeDays: 30, granularity: "week" };
    const response = await serviceIn(ctx).insights(request);
    assert.deepEqual(seen.requests, [{ ...request, scope: "all" }]);
    // 回执的形态/窗口/粒度必须与请求一致：页面按它们决定横轴与标题，错一位就画错图。
    assert.equal(response.form, "pipe");
    assert.equal(response.rangeDays, 30);
    assert.equal(response.granularity, "week");
  });

  it("reset 转给服务的 reset()，并把清零后的概览交回去", async () => {
    const ctx = new Context();
    const seen = seenOf();
    installStatsRemote(ctx, depsOf(seen, 9));
    const after = await serviceIn(ctx).reset();
    assert.equal(seen.resets, 1);
    assert.equal(after.today.prefix.commands, 0, "reset 的返回值必须是清零之后那一份");
    // reset 端点只负责转发；清零后的概览由服务层生成，因此不应额外产生一次 overview 调用。
    assert.equal(seen.overviewCalls, 0);
  });
});

describe("注册入口", () => {
  it("服务键是 camelCase 的 rtkStats（网关命名空间取它）", () => {
    assert.equal(RTK_STATS_SERVICE_KEY, "rtkStats");
  });

  it("上下文没有符号服务注册表时返回 false，且不报警（能力缺席不是失败）", () => {
    // alpha.1 起 Service 构造走 ctx[Context.services].provide；只有旧 reflect 别名的上下文
    // 不再算可注册宿主。这里覆盖非记录、null、空记录与畸形符号 host 四档。
    const malformed = [
      // type-escape: 刻意喂非记录值，验宿主给不出注册口时安静退场；合法 Context 构造不出这一格
      5 as unknown as Context,
      // type-escape: null 与数字同属最外层否定支，验空值不会让属性访问先炸
      null as unknown as Context,
      // type-escape: 空记录代表缺符号服务注册表，Context 必填面要求它有几十个成员
      {} as unknown as Context,
      // type-escape: 旧 reflect 别名存在也不能替代 Service 构造真正读取的符号宿主
      { reflect: { provide: (): undefined => undefined } } as unknown as Context,
      // type-escape: symbol host 是对象但没有 provide，验第二级探测
      { [CORDIS_SERVICES]: {} } as unknown as Context,
      // type-escape: symbol host 的 provide 不可调用，验第三级探测
      { [CORDIS_SERVICES]: { provide: 1 } } as unknown as Context,
      // type-escape: symbol host 是原始值，验宿主形状不成立
      { [CORDIS_SERVICES]: 42 } as unknown as Context,
    ];
    for (const ctx of malformed) {
      const warnings = captureWarnings(() => installStatsRemote(ctx, depsOf(seenOf())));
      assert.deepEqual(warnings, [], `畸形上下文 ${JSON.stringify(ctx)} 不该报警`);
    }
    assert.equal(installStatsRemote({}, freshDeps()), false);
  });

  it("注册口抛错时也只返回 false，不把异常交给调用方", () => {
    // type-escape: 畸形注册口替身不在 Context 结构面上，只需验证 installStatsRemote 的失败分支
    const ctx = {
      [CORDIS_SERVICES]: {
        provide: () => {
          throw new Error("service key taken");
        },
      },
    } as unknown as Context;
    const warnings = captureWarnings(() => installStatsRemote(ctx, depsOf(seenOf())));
    assert.equal(warnings.length, 1, "注册口抛错要报警一次，否则用户看不出统计栏为什么空着");
  });

  it("注册成功返回 true", () => {
    const provided: string[] = [];
    // type-escape: ctx 只带会被调用一次的符号服务注册表 provide，Context 的其余成员不参与这条判据
    const ctx = {
      [CORDIS_SERVICES]: {
        provide: (key: string) => {
          provided.push(key);
          return () => {
            /* 卸载器：本用例只关心 provide 被谁调用 */
          };
        },
      },
    } as unknown as Context;
    assert.equal(installStatsRemote(ctx, freshDeps()), true);
    assert.deepEqual(provided, ["rtkStats"]);
  });
});
