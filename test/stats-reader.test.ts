// 客户端读取器测试：远端方法调用、挂载缓存、失败后重试、响应拆包、请求 codec 和明细字段映射。
//
// 命名空间端点使用官方 `@deepseek-ai/dsh-remote-mock` 承载；`RemoteHost.get` 与 `$mount`
// 使用手写替身，以覆盖按名称查找、延迟出现和挂载状态等读取器内部契约。
// 查找服务时不使用空值合并兜底，使 `{ remote: null }` 等形状错误能够进入对应失败分支。
import { afterEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { RemoteMock, ok } from "@deepseek-ai/dsh-remote-mock";
import { PACKAGE_NAME, STATS_DESCRIPTORS, createStatsReader } from "../src/stats-reader.ts";
import type { RemoteHost } from "@jayyuen66/dsh-plugin-shared/client";
import type { InsightsRequest } from "../lib/insights-shape.ts";

// 独立写死的网关键契约：期望值不能从 remoteServiceKey 或命名空间常量派生。
const SERVICE_KEY = "remote:rtkStats";

/** 复用的字面量。 */
const NAMESPACE = "rtkStats";
const METHODS = ["overview", "insights", "status", "reset"] as const;
const CARGO_FILTER = "cargo-test";
const CARGO_FAMILY = "cargo test";
const MISSING_NAMESPACE = /remote namespace remote:rtkStats is missing/u;
const REQUEST: InsightsRequest = {
  form: "pipe",
  rangeDays: 7,
  granularity: "day",
  scope: "all",
};

/** 可编程替身：`remote` 与命名空间各自可换、`$mount` 结局可逐次给。 */
interface StubOptions {
  readonly withGet?: boolean;
  readonly remote?: unknown;
  readonly namespace?: unknown;
  readonly mounts?: readonly unknown[];
}

function hostOf(options: StubOptions = {}): {
  host: RemoteHost;
  mountCalls: () => number;
  setNamespace: (next: unknown) => void;
} {
  let remote: unknown = "remote" in options ? options.remote : {};
  let namespace: unknown = "namespace" in options ? options.namespace : {};
  const mounts = options.mounts ?? [{ mounted: true }];
  if (mounts.length === 0) {
    // 挂载结果至少需要一条；空数组会使索引回退得到 undefined，并掩盖挂载配置错误。
    throw new Error("mounts 不能是空数组：至少给一条结局（成功就写 { mounted: true }）");
  }
  const mountCalls: number[] = [];
  const mounter = {
    $mount: (): Promise<unknown> => {
      mountCalls.push(1);
      const outcome = mounts.at(Math.min(mountCalls.length - 1, mounts.length - 1));
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome);
    },
  };
  // 未显式给 remote 时用一个可用的 mounter（默认走成功路径）。
  if (!("remote" in options)) {
    remote = mounter;
  }
  const services = new Map<string, unknown>([
    ["remote", remote],
    [SERVICE_KEY, namespace],
  ]);
  const host: RemoteHost = options.withGet === false ? {} : { get: (name) => services.get(name) };
  return {
    host,
    mountCalls: () => mountCalls.length,
    setNamespace: (next) => {
      namespace = next;
      services.set(SERVICE_KEY, next);
    },
  };
}

/** 今日统计字段，对应 FormTodaySchema。 */
interface Today {
  commands: number;
  savedTokens: number;
  savingsPct: number;
  compressed: number;
  attempts: number;
  coveragePct: number;
}

function todayOf(commands: number): Today {
  return {
    commands,
    savedTokens: commands * 10,
    savingsPct: 50,
    compressed: commands,
    attempts: commands,
    coveragePct: 100,
  };
}

/** 形状完整的概览回执。读取器会校验线上数据；缺少字段或类型错误应直接抛出，而不是静默转换。 */
interface Overview {
  today: { prefix: Today; pipe: Today };
  availability: { prefix: string; pipe: string; reasons: readonly never[] };
  legacy: null;
}

function overviewOf(commands: number): Overview {
  return {
    today: { prefix: todayOf(commands), pipe: todayOf(commands * 2) },
    availability: { prefix: "ok", pipe: "ok", reasons: [] },
    legacy: null,
  };
}

/** 过滤器明细行。 */
function filterOf(name: string, savedTokens: number): Record<string, unknown> {
  return {
    name,
    commands: 3,
    attempts: 3,
    compressed: 3,
    originalTokens: 900,
    compressedTokens: 300,
    savedTokens,
    savingsPct: 66.67,
    coveragePct: 30,
    latencyAvgMs: 40,
    lastUsedAt: 1,
  };
}

/** 形状完整的 Insights 回执，包含可空的 lastEvent、dataStart 和 rtkSelf 统计。 */
function insightsOf(request: InsightsRequest): Record<string, unknown> {
  const today = todayOf(1);
  return {
    form: request.form,
    rangeDays: request.rangeDays,
    granularity: request.granularity,
    availability: { prefix: "ok", pipe: "ok", reasons: [] },
    today: { prefix: today, pipe: today },
    totals: {
      bashCalls: 10,
      attempts: 4,
      compressed: 2,
      originalTokens: 1000,
      compressedTokens: 200,
      savedTokens: 800,
      savingsPct: 80,
      coveragePct: 20,
      successPct: 50,
      skipped: 2,
      latencyAvgMs: 30,
      latencyMaxMs: 90,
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
  };
}

/** 形状完整的运行时状态；supported 是必填字段。 */
function statusOf(enabled: boolean): {
  rtkPath: string | null;
  rtkVersion: string | null;
  supported: boolean | null;
  enabled: boolean;
  forms: string[];
} {
  return {
    rtkPath: "/opt/homebrew/bin/rtk",
    rtkVersion: "rtk 1.4.0",
    supported: true,
    enabled,
    forms: ["prefix"],
  };
}

/** 按提供的方法创建 RemoteMock 端点；未配置的调用会被记录为未匹配，并在测试结束时失败。失败回执使用字面量构造。 */
interface NamespaceValues {
  readonly overview?: unknown;
  readonly insights?: unknown;
  readonly status?: unknown;
  readonly reset?: unknown;
  readonly overviewFails?: boolean;
}

/** 测试创建的 mock 统一在 afterEach 检查未匹配调用。 */
const remoteMocks: RemoteMock[] = [];

/** 逐个检查 mock 是否存在未匹配调用。 */
function assertNoMissedRules(): void {
  for (const mock of remoteMocks.splice(0)) {
    mock.assertNoUnmatched();
  }
}

function namespaceOf(values: NamespaceValues): {
  namespace: Record<string, (...args: readonly unknown[]) => Promise<unknown>>;
  mock: RemoteMock;
} {
  const mock = RemoteMock.create();
  remoteMocks.push(mock);
  const answers: Record<string, unknown> = {
    overview:
      values.overviewFails === true
        ? { ok: false, error: { code: "boom", message: "网关拒绝" } }
        : ok(values.overview),
    insights: ok(values.insights),
    status: ok(values.status),
    reset: ok(values.reset),
  };
  const namespace: Record<string, (...args: readonly unknown[]) => Promise<unknown>> = {};
  // 转发 `dispatch` 而不是直调 `mock.remote.*`：只有 dispatch 走的调用进 MockLog，
  // `log.calls` 断言与 `assertNoUnmatched` 才覆盖得到读取器的真实调用。
  for (const method of METHODS) {
    namespace[method] = (...args: readonly unknown[]) =>
      mock.dispatch(`${NAMESPACE}/${method}`, args);
  }
  for (const method of METHODS) {
    // overviewFails 用于构造 overview 失败回执，同时表示该端点已配置。
    const isProvided = method in values || (method === "overview" && values.overviewFails === true);
    if (isProvided) {
      mock.unary(`${NAMESPACE}/${method}`, answers[method]);
    }
  }
  return { namespace, mock };
}

describe("descriptor 与常量", () => {
  it("四条 descriptor 的 id / service / namespace / method 两两对应", () => {
    assert.equal(STATS_DESCRIPTORS.length, 4);
    for (const descriptor of STATS_DESCRIPTORS) {
      assert.equal(descriptor.id, `${PACKAGE_NAME}#${NAMESPACE}/${descriptor.method}`);
      assert.equal(descriptor.service, NAMESPACE);
      assert.equal(descriptor.namespace, NAMESPACE);
      assert.deepEqual(descriptor.invocation, { kind: "direct" });
      assert.deepEqual(descriptor.result, { mode: "src-json" });
    }
    assert.deepEqual(
      STATS_DESCRIPTORS.map((entry) => entry.method),
      [...METHODS],
    );
  });

  it("只有 insights 带参，且那一枚是 strict codec（网关的硬要求）", () => {
    const withParams = STATS_DESCRIPTORS.filter((entry) => entry.parameters.length > 0);
    assert.deepEqual(
      withParams.map((entry) => entry.method),
      ["insights"],
    );
    const [parameter] = withParams[0]?.parameters ?? [];
    assert.ok(parameter !== undefined);
    assert.equal(parameter.name, "request");
    assert.equal(parameter.wire, "request");
    assert.equal(parameter.source, "json");
    assert.equal(parameter.codec.mode, "strict");
  });

  it("codec 的身份串按 `<包名>#<语义名>` 命名，且 parse 拒绝坏请求", () => {
    const [parameter] = STATS_DESCRIPTORS[1]?.parameters ?? [];
    assert.ok(parameter !== undefined);
    const { codec } = parameter;
    // 收窄成 strict 那一支才能读 `create`：联合里的 `src-json` 支没有它。
    if (codec.mode !== "strict") {
      assert.fail("insights 的入参 codec 必须是 strict");
    }
    assert.equal(codec.typeSymbol, `${PACKAGE_NAME}#insights-request`);
    const parser = codec.create();
    assert.deepEqual(parser.parse(REQUEST), REQUEST);
    // 分别覆盖 form、rangeDays、granularity 的非法值以及空对象。
    assert.throws(() => parser.parse({ ...REQUEST, form: "both" }), /form/u);
    assert.throws(() => parser.parse({ ...REQUEST, rangeDays: 10 }), /rangeDays/u);
    assert.throws(() => parser.parse({ ...REQUEST, granularity: "hour" }), /granularity/u);
    assert.throws(() => parser.parse({}), /form/u);
  });
});

describe("createStatsReader", () => {
  it("ctx 连 get 面都没有时返回 undefined（卡片照常渲染，统计区显示未连接）", () => {
    assert.equal(createStatsReader({}), undefined);
  });

  it("有 get 面就给读取器——remote 是否在场不在 apply 期判", () => {
    const { host } = hostOf();
    assert.notEqual(createStatsReader(host), undefined);
  });
});

describe("读取器：remote 现读与挂载缓存", () => {
  afterEach(assertNoMissedRules);

  it("命名空间晚到时先报错、到场后同一个读取器就能用（读取不钉死在 apply 期）", async () => {
    // 显式传入 undefined 表示命名空间缺失；省略字段会使用空对象默认值，无法覆盖同一分支。
    const { host, setNamespace } = hostOf({ namespace: undefined });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), MISSING_NAMESPACE);
    const late = namespaceOf({ overview: overviewOf(1) });
    setNamespace(late.namespace);
    const overview = await reader.overview();
    assert.deepEqual(overview, overviewOf(1));
  });

  it("$mount 只跑一次（成功结论被缓存），四个方法复用同一份挂载", async () => {
    const { namespace } = namespaceOf({
      overview: overviewOf(1),
      insights: insightsOf(REQUEST),
      status: statusOf(true),
      reset: overviewOf(0),
    });
    const { host, mountCalls } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await reader.overview();
    await reader.insights(REQUEST);
    await reader.status();
    await reader.reset();
    assert.equal(mountCalls(), 1);
  });

  it("并发调用只挂载一次（同一个 promise 被两处 await）", async () => {
    const { namespace } = namespaceOf({ overview: overviewOf(1) });
    const { host, mountCalls } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    const [first, second] = await Promise.all([reader.overview(), reader.overview()]);
    assert.deepEqual(first, overviewOf(1));
    assert.deepEqual(second, overviewOf(1));
    assert.equal(mountCalls(), 1);
  });

  it("挂载失败不缓存 rejected promise：第二次调用会重新挂载并成功", async () => {
    const failure = new Error("gateway restarted");
    const { namespace } = namespaceOf({ overview: overviewOf(3) });
    const { host, mountCalls } = hostOf({
      mounts: [failure, { mounted: true }],
      namespace,
    });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), /gateway restarted/u);
    const overview = await reader.overview();
    assert.deepEqual(overview, overviewOf(3));
    assert.equal(mountCalls(), 2);
  });

  it("$mount 在位但命名空间缺席时报错，点名服务键", async () => {
    const { host } = hostOf({ namespace: 42 });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), MISSING_NAMESPACE);
  });

  it("remote 在场但不是 mounter（缺 $mount）时报「通道不可用」，不炸在类型上", async () => {
    const { host } = hostOf({ remote: { $mount: 42 } });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.status(), /remote channel is not available/u);
  });
});

describe("读取器：带参端点", () => {
  afterEach(assertNoMissedRules);

  it("insights 把请求原样发给命名空间，解包后过 schema 交回", async () => {
    const { namespace, mock } = namespaceOf({ insights: insightsOf(REQUEST) });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    const response = await reader.insights(REQUEST);
    assert.deepEqual(
      mock.log.calls(`${NAMESPACE}/insights`).map((call) => call.args),
      [[REQUEST]],
      "实参就是调用方给的那个对象，读取器不替它补字段",
    );
    assert.equal(response.form, REQUEST.form);
    assert.equal(response.rangeDays, REQUEST.rangeDays);
    assert.equal(response.granularity, REQUEST.granularity);
    assert.equal(response.totals.savedTokens, 800);
  });

  it("无参方法一个实参都不传（空数组也不传）", async () => {
    const { namespace, mock } = namespaceOf({ overview: overviewOf(1) });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await reader.overview();
    assert.deepEqual(
      mock.log.calls(`${NAMESPACE}/overview`).map((call) => call.args),
      [[]],
    );
  });

  it("线上回执坏形状时点名缺哪个字段（读到坏形状就报错，不硬转）", async () => {
    // 只给请求位、没有 availability/totals：跨版本时网关可能只回旧形状。
    const { namespace } = namespaceOf({ insights: { ...REQUEST } });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.insights(REQUEST), /availability|totals/u);
  });
});

describe("读取器：线上结果拆包", () => {
  afterEach(assertNoMissedRules);

  it("result.ok 为真时交回 value", async () => {
    const { namespace } = namespaceOf({ status: statusOf(false) });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    assert.deepEqual(await reader.status(), statusOf(false));
  });

  it("命名空间少了 descriptor 声明的方法时点名方法（版本错配不会变成 undefined is not a function）", async () => {
    const { host } = hostOf({ namespace: { status: () => Promise.resolve(ok({})) } });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), /has no method overview/u);
  });

  it("result.ok 为假时把 code 与 message 一起抛出来（不吞成因）", async () => {
    const { namespace } = namespaceOf({ overviewFails: true });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), /boom: 网关拒绝/u);
  });

  it("线上回执不是记录（标量 / 数组）时报 wire result 错误，不把 42 当回执拆", async () => {
    const { host } = hostOf({ namespace: { overview: () => Promise.resolve(42) } });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), /did not return a wire result/u);
  });

  it("概览回执合 schema 但字段类型不对时点名字段", async () => {
    const broken = { ...overviewOf(1), today: { prefix: 1, pipe: 2 } };
    const { namespace } = namespaceOf({ overview: broken });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    await assert.rejects(() => reader.overview(), /today/u);
  });

  it("reset 交回的是概览形状（不是旧的 summary）", async () => {
    const { namespace } = namespaceOf({ reset: overviewOf(0) });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    const after = await reader.reset();
    assert.equal(after.today.pipe.commands, 0);
    assert.deepEqual(after.availability, { prefix: "ok", pipe: "ok", reasons: [] });
  });
});

describe("读取器：明细行两套键", () => {
  afterEach(assertNoMissedRules);

  it("filters 行按 name 归组，值原样过 schema", async () => {
    const filters = [filterOf(CARGO_FILTER, 600)];
    const { namespace } = namespaceOf({ insights: { ...insightsOf(REQUEST), filters } });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    const response = await reader.insights(REQUEST);
    assert.equal(response.filters.length, 1);
    const [row] = response.filters;
    assert.ok(row !== undefined);
    assert.equal(row.name, CARGO_FILTER);
    assert.equal(row.savedTokens, 600);
  });

  it("commands 行按 family 归组（表头不能沿用 name）", async () => {
    const commands = [{ ...filterOf(CARGO_FAMILY, 600), family: CARGO_FAMILY }];
    const { namespace } = namespaceOf({ insights: { ...insightsOf(REQUEST), commands } });
    const { host } = hostOf({ namespace });
    const reader = createStatsReader(host);
    assert.ok(reader !== undefined);
    const response = await reader.insights(REQUEST);
    const [row] = response.commands;
    assert.ok(row !== undefined);
    assert.equal(row.family, CARGO_FAMILY);
    assert.equal(Object.hasOwn(row, "name"), false, "commands 行不该留 name 这一位");
  });
});
