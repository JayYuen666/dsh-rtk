// 图表生命周期引擎的单测：不碰 DOM、不碰 React、不碰真正的 ECharts。
//
// 这里盯的是「一个容器上同时只许一趟挂载」以及 await 之后世界变了怎么办。旧实现的两处
// 坏法都在这层：两趟挂载各自 init、先回来的 dispose 把后回来的共用实例拆掉；以及等待者
// 回放排队时的主题快照，把观察器刚写进去的深色覆盖回浅色。
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import type { ChartHandle, ChartInput, ChartSpec, PieSpec } from "../src/insights-chart-spec.ts";
import { createChartRuntime } from "../src/insights-chart-lifecycle.ts";
import type { ChartLifecycleDeps, ChartRuntime } from "../src/insights-chart-lifecycle.ts";

const B_UPDATE = "b:update:bars:light";

interface FakeNode {
  readonly id: string;
}

const NODE_A: FakeNode = { id: "a" };
const NODE_B: FakeNode = { id: "b" };

/** 一份最小的合法柱图规格；测试只关心 kind 与 textColor。 */
function bars(label: string): ChartSpec {
  return {
    kind: "bars",
    labels: [label],
    bar: { name: "bar", values: [1] },
    countAxisName: "times",
    colors: ["#111111", "#222222"],
    textColor: "light",
    gridColor: "#333333",
    tooltipBg: "#444444",
    tooltipText: "#555555",
  };
}

/** 同一族里的另一种形态：柱图与组合图共用 `mountChart`，不该因此重挂。 */
function combo(label: string): ChartSpec {
  return {
    ...bars(label),
    kind: "combo",
    line: { name: "line", values: [1] },
  };
}

/** 饼图规格；两个格式化函数是契约的一部分，给最小实现即可。 */
function pie(label: string): PieSpec {
  return {
    kind: "pie",
    slices: [{ name: label, value: 1 }],
    colors: ["#111111"],
    textColor: "light",
    labelColor: "#222222",
    tooltipBg: "#333333",
    tooltipText: "#444444",
    gridColor: "#555555",
    lineColor: "#666666",
    cardColor: "#777777",
    pageColor: "#888888",
    pageInactiveColor: "#999999",
    formatTooltip: () => "",
    formatLegend: () => "",
  };
}

interface Pending<Value> {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
  readonly reject: (reason?: unknown) => void;
}

function pendingOf<Value>(): Pending<Value> {
  return Promise.withResolvers<Value>();
}

/** 假句柄把每次 update / dispose 记进账本，断言只读账本，不读实现细节。 */
function handleFor(name: string, events: string[]): ChartHandle {
  return {
    update: (spec) => {
      events.push(`${name}:update:${spec.kind}:${spec.textColor}`);
    },
    resize: vi.fn<() => void>(),
    showLoading: () => {
      events.push(`${name}:showLoading`);
    },
    hideLoading: () => {
      events.push(`${name}:hideLoading`);
    },
    dispose: () => {
      events.push(`${name}:dispose`);
    },
  };
}

/** 排空 microtask，让 pump 走到下一次 await（或走完）。 */
async function flush(): Promise<void> {
  await delay(0);
}

interface Harness {
  readonly runtime: ChartRuntime<FakeNode>;
  readonly mount: Mock<ChartLifecycleDeps<FakeNode>["mount"]>;
  readonly theme: Mock<ChartLifecycleDeps<FakeNode>["theme"]>;
  readonly report: Mock<(failed: boolean) => void>;
  readonly warn: Mock<(message: string, error?: unknown) => void>;
}

/** 默认主题直接透传；各用例按需替换 `theme` 的行为。 */
function harness(
  mount: ChartLifecycleDeps<FakeNode>["mount"],
  theme: ChartLifecycleDeps<FakeNode>["theme"] = (_node, spec) => spec,
  initial: ChartInput = bars("a"),
): Harness {
  const report = vi.fn<(failed: boolean) => void>();
  const warn = vi.fn<(message: string, error?: unknown) => void>();
  const mountFn = vi.fn<ChartLifecycleDeps<FakeNode>["mount"]>(mount);
  const themeFn = vi.fn<ChartLifecycleDeps<FakeNode>["theme"]>(theme);
  const runtime = createChartRuntime<FakeNode>(
    { mount: mountFn, theme: themeFn, report, warn },
    initial,
  );
  return { runtime, mount: mountFn, theme: themeFn, report, warn };
}

describe("createChartRuntime", () => {
  it("同一 spec 换容器：旧句柄 dispose，新容器重新挂载", async () => {
    const events: string[] = [];
    const deps = harness(async (node) => handleFor(node.id, events));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();

    deps.runtime.bind(NODE_B);
    await flush();

    expect(deps.mount).toHaveBeenCalledTimes(2);
    expect(events).toContain("a:dispose");
    expect(events).toContain(B_UPDATE);
  });

  it("spec 变成 undefined：撤掉当前图并清掉失败状态", async () => {
    const events: string[] = [];
    const deps = harness(async (node) => handleFor(node.id, events));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.setSpec(undefined);
    await flush();

    expect(events).toContain("a:dispose");
    expect(deps.report).toHaveBeenLastCalledWith(false);
  });

  it("strictMode 式解绑重绑：旧趟取消，按同一意图重挂，不拆新图", async () => {
    const first = pendingOf<ChartHandle | undefined>();
    const second = pendingOf<ChartHandle | undefined>();
    const signals: AbortSignal[] = [];
    const events: string[] = [];
    let calls = 0;
    const deps = harness((_node, _spec, signal) => {
      signals.push(signal);
      const firstCall = calls === 0;
      calls += 1;
      return firstCall ? first.promise : second.promise;
    });
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();

    // StrictMode 的开发态重放：ref 先 null 再同一个节点，effect 先 cleanup 再 setup。
    deps.runtime.bind(null);
    deps.runtime.deactivate();
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();

    expect(signals[0]?.aborted).toBe(true);

    first.resolve(handleFor("old", events));
    await flush();

    expect(deps.mount).toHaveBeenCalledTimes(2);

    second.resolve(handleFor("new", events));
    await flush();

    expect(events).toContain("old:dispose");
    expect(events).not.toContain("new:dispose");
    expect(events).toContain("new:update:bars:light");
    expect(deps.report).not.toHaveBeenCalledWith(true);
  });

  it("挂载失败后 spec 变化可以重试，成功一次就收起失败标记", async () => {
    const events: string[] = [];
    const deps = harness(async (node) => handleFor(node.id, events));
    deps.mount.mockResolvedValueOnce(undefined);
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();
    expect(deps.report).toHaveBeenLastCalledWith(true);

    deps.runtime.setSpec(bars("b"));
    await flush();

    expect(deps.mount).toHaveBeenCalledTimes(2);
    expect(events).toContain("a:update:bars:light");
    expect(deps.report).toHaveBeenLastCalledWith(false);
  });

  it("等待挂载期间同时换 spec 与主题：旧趟取消，重挂后只按最新主题 update", async () => {
    const first = pendingOf<ChartHandle | undefined>();
    const second = pendingOf<ChartHandle | undefined>();
    const signals: AbortSignal[] = [];
    const events: string[] = [];
    let color = "light";
    let calls = 0;
    const deps = harness(
      (_node, _spec, signal) => {
        signals.push(signal);
        const firstCall = calls === 0;
        calls += 1;
        return firstCall ? first.promise : second.promise;
      },
      (_node, spec) => ({ ...spec, textColor: color }),
    );
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();

    deps.runtime.setSpec(bars("b"));
    color = "dark";
    deps.runtime.request();

    expect(signals[0]?.aborted).toBe(true);

    first.resolve(handleFor("old", events));
    await flush();

    expect(deps.mount).toHaveBeenCalledTimes(2);

    second.resolve(handleFor("new", events));
    await flush();

    expect(events).toContain("old:dispose");
    expect(events).not.toContain("new:dispose");
    expect(events.filter((event) => event.startsWith("new:update:"))).toStrictEqual([
      "new:update:bars:dark",
    ]);
  });

  it("bars→combo 同族：不重挂，直接 update", async () => {
    const events: string[] = [];
    const deps = harness(async (_node, spec) => handleFor(spec.kind, events));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();

    deps.runtime.setSpec(combo("b"));
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();
    expect(events).not.toContain("bars:dispose");
    expect(events).toContain("bars:update:combo:light");
  });

  it("跨类型更新：旧图拆掉后按新类型重挂，不把 pie 交给柱图 update", async () => {
    const events: string[] = [];
    const deps = harness(async (_node, spec) => handleFor(spec.kind, events));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.setSpec(pie("p"));
    await flush();

    expect(events).toContain("bars:dispose");
    expect(events).toContain("pie:update:pie:light");
    expect(deps.mount).toHaveBeenCalledTimes(2);
  });

  it("旧容器上的失败晚到：不把它报成新容器的失败", async () => {
    const pending = pendingOf<ChartHandle | undefined>();
    const events: string[] = [];
    const deps = harness((node) => {
      if (node.id === "a") {
        return pending.promise;
      }
      return Promise.resolve(handleFor(node.id, events));
    });
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();

    deps.runtime.bind(NODE_B);
    pending.resolve(undefined);
    await flush();

    expect(deps.mount).toHaveBeenCalledTimes(2);
    expect(deps.report.mock.calls.some(([failed]) => failed)).toBe(false);
    expect(events).toContain(B_UPDATE);
  });

  it("loading 先于句柄到达时，挂上那一刻补开；隐藏直接落到句柄", async () => {
    const pending = pendingOf<ChartHandle | undefined>();
    const events: string[] = [];
    const deps = harness(() => pending.promise);
    deps.runtime.setLoading(true);
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    pending.resolve(handleFor("a", events));
    await flush();

    expect(events).toContain("a:showLoading");

    deps.runtime.setLoading(false);

    expect(events).toContain("a:hideLoading");
  });

  it("loading 打开后就地更新会再把遮罩盖回去", async () => {
    const events: string[] = [];
    const deps = harness(async () => handleFor("a", events));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.setLoading(true);
    // 就地更新（同一句柄上的 setOption）会把 ECharts 的 loading 摘掉；更新后必须重放。
    deps.runtime.setSpec(combo("b"));
    await flush();

    expect(events).toContain("a:update:combo:light");
    expect(events.filter((event) => event === "a:showLoading")).toHaveLength(2);

    deps.runtime.setLoading(false);

    expect(events).toContain("a:hideLoading");
  });

  it("update 抛错后下一次成功 update 会恢复失败标记", async () => {
    const events: string[] = [];
    let updates = 0;
    const deps = harness(async () => ({
      update: (spec) => {
        updates += 1;
        if (updates === 2) {
          throw new Error("boom");
        }
        events.push(`a:update:${spec.kind}:${spec.textColor}`);
      },
      resize: vi.fn<() => void>(),
      dispose: () => {
        events.push("a:dispose");
      },
    }));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.setSpec(bars("b"));
    await flush();

    expect(deps.report).toHaveBeenLastCalledWith(true);

    deps.runtime.setSpec(bars("c"));
    await flush();

    expect(deps.report).toHaveBeenLastCalledWith(false);
    expect(deps.warn).toHaveBeenCalledWith("[rtk] cannot update the chart", expect.any(Error));
  });

  it("卸载时挂载才落地：拆掉刚画出来的图，不把结果报给已卸载的组件", async () => {
    const pending = pendingOf<ChartHandle | undefined>();
    const events: string[] = [];
    const deps = harness(() => pending.promise);
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.deactivate();
    pending.resolve(handleFor("a", events));
    await flush();

    expect(events).toContain("a:dispose");
    expect(deps.report).not.toHaveBeenCalledWith(true);
  });

  it("卸载后迟到的失败不报成组件失败", async () => {
    const pending = pendingOf<ChartHandle | undefined>();
    const deps = harness(() => pending.promise);
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.deactivate();
    pending.reject(new Error("late mount failure"));
    await flush();

    expect(deps.report).not.toHaveBeenCalledWith(true);
    expect(deps.warn).toHaveBeenCalledWith("[rtk] cannot attach the chart", expect.any(Error));
  });

  it("同一个节点重复 bind 直接早退，不重建也不重挂", async () => {
    const events: string[] = [];
    const deps = harness(async (node) => handleFor(node.id, events));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();

    deps.runtime.bind(NODE_A);
    await flush();

    expect(deps.mount).toHaveBeenCalledOnce();
    expect(events.filter((event) => event === "a:dispose")).toHaveLength(0);
  });

  it("resize 没有句柄时是空操作，有句柄时转发，抛错只告警", async () => {
    const deps = harness(async () => handleFor("a", []));

    expect(() => {
      deps.runtime.resize();
    }).not.toThrow();

    const resize = vi.fn<() => void>();
    deps.mount.mockResolvedValueOnce({
      update: vi.fn<() => void>(),
      resize,
      dispose: vi.fn<() => void>(),
    });
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();
    deps.runtime.resize();

    expect(resize).toHaveBeenCalledOnce();

    const failing = harness(async () => ({
      update: vi.fn<() => void>(),
      resize: () => {
        throw new Error("resize boom");
      },
      dispose: vi.fn<() => void>(),
    }));
    failing.runtime.bind(NODE_A);
    failing.runtime.activate();
    await flush();
    failing.runtime.resize();

    expect(failing.warn).toHaveBeenCalledWith("[rtk] cannot resize the chart", expect.any(Error));
  });

  it("loading 同值不重复下发；show/hide 抛错都只告警", async () => {
    const showLoading = vi.fn<() => void>(() => {
      throw new Error("show boom");
    });
    const hideLoading = vi.fn<() => void>(() => {
      throw new Error("hide boom");
    });
    const deps = harness(async () => ({
      update: vi.fn<() => void>(),
      resize: vi.fn<() => void>(),
      showLoading,
      hideLoading,
      dispose: vi.fn<() => void>(),
    }));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.setLoading(false);
    deps.runtime.setLoading(true);
    deps.runtime.setLoading(true);
    await flush();

    expect(showLoading).toHaveBeenCalledOnce();
    expect(deps.warn).toHaveBeenCalledWith("[rtk] cannot toggle chart loading", expect.any(Error));

    deps.runtime.setLoading(false);

    expect(hideLoading).toHaveBeenCalledWith();
    expect(deps.warn).toHaveBeenCalledWith("[rtk] cannot toggle chart loading", expect.any(Error));
  });

  it("卸载后的请求不再向组件报状态", async () => {
    const deps = harness(async () => handleFor("a", []));
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();
    deps.runtime.deactivate();
    deps.report.mockClear();

    deps.runtime.setSpec(undefined);
    await flush();

    expect(deps.report).not.toHaveBeenCalled();
  });

  it("挂载期间清空规格：落地实例拆掉并按「没有图」收尾", async () => {
    const pending = pendingOf<ChartHandle | undefined>();
    const events: string[] = [];
    const deps = harness(() => pending.promise);
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.setSpec(undefined);
    pending.resolve(handleFor("a", events));
    await flush();

    expect(events).toContain("a:dispose");
    expect(deps.report).toHaveBeenLastCalledWith(false);
    expect(deps.report).not.toHaveBeenCalledWith(true);
  });

  it("挂载期间解绑容器：落地实例拆掉，不报失败", async () => {
    const pending = pendingOf<ChartHandle | undefined>();
    const events: string[] = [];
    const deps = harness(() => pending.promise);
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.bind(null);
    pending.resolve(handleFor("a", events));
    await flush();

    expect(events).toContain("a:dispose");
    expect(deps.report).not.toHaveBeenCalledWith(true);
  });

  it("取色失败按这一屏没图处理，不发起挂载", async () => {
    const deps = harness(
      async () => handleFor("a", []),
      () => {
        throw new Error("theme boom");
      },
    );
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.mount).not.toHaveBeenCalled();
    expect(deps.warn).toHaveBeenCalledWith(
      "[rtk] cannot read the chart palette",
      expect.any(Error),
    );
    expect(deps.report).toHaveBeenLastCalledWith(true);
  });

  it("dispose 抛错只告警，换容器照常继续", async () => {
    const events: string[] = [];
    const deps = harness(async (node) =>
      node.id === "a"
        ? {
            update: vi.fn<() => void>(),
            resize: vi.fn<() => void>(),
            dispose: () => {
              throw new Error("dispose boom");
            },
          }
        : handleFor(node.id, events),
    );
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    deps.runtime.bind(NODE_B);
    await flush();

    expect(deps.warn).toHaveBeenCalledWith("[rtk] cannot dispose the chart", expect.any(Error));
    expect(events).toContain(B_UPDATE);
  });

  it("挂载失败连告警本身都抛错时，pump 兜底并报失败", async () => {
    const deps = harness(async () => {
      throw new Error("mount boom");
    });
    deps.warn.mockImplementation((message) => {
      if (message === "[rtk] cannot attach the chart") {
        throw new Error("warn boom");
      }
    });
    deps.runtime.bind(NODE_A);
    deps.runtime.activate();
    await flush();

    expect(deps.warn).toHaveBeenCalledWith("[rtk] chart lifecycle failed", expect.any(Error));
    expect(deps.report).toHaveBeenLastCalledWith(true);
  });
});
