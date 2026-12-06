// 图表入口（`src/insights-chart.ts`）的单测：不碰宿主 `require.async`，用假加载器驱动
// 结构核对、取消、日志与回收。真正的 ECharts 行为在 `test/insights-echarts.test.ts`。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";

import {
  createChartLoader,
  mountChartIn,
  mountPieIn,
  paletteOf,
  piePaletteOf,
} from "../src/insights-chart.ts";
import type { ChartFunction } from "../src/insights-chart.ts";
import type { ChartHandle, ChartInput, ChartSpec, PieSpec } from "../src/insights-chart-spec.ts";

const NODE = {} as HTMLElement;

const SPEC: ChartSpec = {
  kind: "bars",
  labels: ["a"],
  bar: { name: "bar", values: [1] },
  countAxisName: "times",
  colors: ["#111111", "#222222"],
  textColor: "#333333",
  gridColor: "#444444",
  tooltipBg: "#555555",
  tooltipText: "#666666",
};

const MISSING_MAIN = "does not export mountChart";
const DID_NOT_LOAD = "did not load";

const PIE: PieSpec = {
  kind: "pie",
  slices: [{ name: "a", value: 1 }],
  colors: ["#111111"],
  textColor: "#222222",
  labelColor: "#333333",
  tooltipBg: "#444444",
  tooltipText: "#555555",
  gridColor: "#666666",
  lineColor: "#777777",
  cardColor: "#888888",
  pageColor: "#999999",
  pageInactiveColor: "#aaaaaa",
  formatTooltip: () => "",
  formatLegend: () => "",
};

const noop = (): void => {
  // 测试里不关心可选的回收动作。
};

function handleWith(dispose: () => void = noop): ChartHandle {
  return {
    update: vi.fn<(next: ChartInput) => void>(),
    resize: vi.fn<() => void>(),
    dispose,
  };
}

function moduleWith(
  mountChart: ChartFunction,
  mountPie?: ChartFunction,
): { readonly chartModule: Record<string, unknown> } {
  return {
    chartModule: {
      mountChart,
      ...(mountPie === undefined ? {} : { mountPie }),
    },
  };
}

let warn: MockInstance<typeof console.warn>;

function warnText(): string {
  return warn.mock.calls.flat().join(" ");
}

describe("insights-chart entry", () => {
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // 测试只断言日志，不打印。
    });
  });

  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  describe("createChartLoader", () => {
    it("加载拒绝只记一条 did not load，并允许下一次重试", async () => {
      const load = vi.fn<() => Promise<unknown>>().mockRejectedValue(new Error("404"));
      const loader = createChartLoader(load);

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(load).toHaveBeenCalledOnce();
      expect(warnText()).toContain(DID_NOT_LOAD);
      expect(warnText()).not.toContain(MISSING_MAIN);

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(load).toHaveBeenCalledTimes(2);
    });

    it("无原型拒绝值不会让诊断本身抛错，仍可重试", async () => {
      const load = vi.fn<() => Promise<unknown>>().mockRejectedValue(Object.create(null) as object);
      const loader = createChartLoader(load);

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(warnText()).toContain(`${DID_NOT_LOAD}: unknown error`);
      expect(load).toHaveBeenCalledOnce();
    });

    it("加载失败不冒充缺 mountPie，饼图入口也只报加载失败", async () => {
      const load = vi.fn<() => Promise<unknown>>().mockRejectedValue(new Error("offline"));
      const loader = createChartLoader(load);

      await expect(mountPieIn(NODE, PIE, { loader })).resolves.toBeUndefined();
      expect(warnText()).toContain(DID_NOT_LOAD);
      expect(warnText()).not.toContain("does not export mountPie");
    });

    it("只有 mountChart 的模块可画主图，饼图能力单独为 false 且只警告一次", async () => {
      const raw = handleWith();
      const mountChart = vi.fn<() => ChartHandle>(() => raw);
      const load = vi.fn<() => Promise<unknown>>(async () => moduleWith(mountChart));
      const loader = createChartLoader(load);

      expect(loader.chartModuleLoaded()).toBe(false);
      expect(loader.chartPieLoaded()).toBe(false);
      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeDefined();
      expect(loader.chartModuleLoaded()).toBe(true);
      expect(loader.chartPieLoaded()).toBe(false);

      await expect(mountPieIn(NODE, PIE, { loader })).resolves.toBeUndefined();
      await expect(mountPieIn(NODE, PIE, { loader })).resolves.toBeUndefined();
      expect(load).toHaveBeenCalledOnce();
      expect(
        warn.mock.calls.filter(([message]) => String(message).includes("mountPie")),
      ).toHaveLength(1);
    });

    it("两个导出都在时两项能力都为 true", async () => {
      const mountChart = vi.fn<() => ChartHandle>(() => handleWith());
      const mountPie = vi.fn<() => ChartHandle>(() => handleWith());
      const loader = createChartLoader(async () => moduleWith(mountChart, mountPie));

      await loader.loadChartModule();

      expect(loader.chartModuleLoaded()).toBe(true);
      expect(loader.chartPieLoaded()).toBe(true);
    });

    it("缺 mountChart 只报一次版本错配，入口退 undefined", async () => {
      const load = vi.fn<() => Promise<unknown>>(async () => ({}));
      const loader = createChartLoader(load);

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeUndefined();
      expect(warnText()).toContain(MISSING_MAIN);
      expect(load).toHaveBeenCalledOnce();
    });
  });

  describe("mountChartIn / mountPieIn", () => {
    it("以 chartModule 为接收者调用 mount，支持依赖 this 的实现", async () => {
      const raw = handleWith();
      const receiver: Record<string, unknown> = {
        mountChart(this: unknown) {
          expect(this).toBe(receiver);

          return raw;
        },
      };
      const loader = createChartLoader(async () => ({ chartModule: receiver }));

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeDefined();
    });

    it("mount 返回 Promise 时等待并接管，不把 thenable 当成无效句柄", async () => {
      const dispose = vi.fn<() => void>();
      const raw = handleWith(dispose);
      const mountChart = vi.fn<() => Promise<ChartHandle>>(() => Promise.resolve(raw));
      const loader = createChartLoader(async () => moduleWith(mountChart));

      const result = await mountChartIn(NODE, SPEC, { loader });

      expect(result).toBeDefined();

      result?.dispose();

      expect(dispose).toHaveBeenCalledOnce();
    });

    it("mount 返回 Promise 拒绝时入口不抛，也不留下未处理拒绝", async () => {
      const mountChart = vi.fn<() => Promise<never>>(() =>
        Promise.reject(new Error("mount failed")),
      );
      const loader = createChartLoader(async () => moduleWith(mountChart));

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeUndefined();
    });

    it("signal 在加载前已 abort 时不启动加载", async () => {
      const controller = new AbortController();
      controller.abort();
      const mountChart = vi.fn<() => ChartHandle>(() => handleWith());
      const load = vi.fn<() => Promise<unknown>>(async () => moduleWith(mountChart));
      const loader = createChartLoader(load);

      await expect(
        mountChartIn(NODE, SPEC, { loader, signal: controller.signal }),
      ).resolves.toBeUndefined();
      expect(load).not.toHaveBeenCalled();
      expect(mountChart).not.toHaveBeenCalled();
    });

    it("加载期间 abort 时不调用 mount", async () => {
      const gate = Promise.withResolvers<unknown>();
      const controller = new AbortController();
      const mountChart = vi.fn<() => ChartHandle>(() => handleWith());
      const loader = createChartLoader(() => gate.promise);

      const pending = mountChartIn(NODE, SPEC, { loader, signal: controller.signal });
      controller.abort();
      gate.resolve(moduleWith(mountChart));

      await expect(pending).resolves.toBeUndefined();
      expect(mountChart).not.toHaveBeenCalled();
    });

    it("加载期间 abort 会立即结束本次挂载，不等共享加载", async () => {
      const gate = Promise.withResolvers<unknown>();
      const controller = new AbortController();
      const mountChart = vi.fn<() => ChartHandle>(() => handleWith());
      const loader = createChartLoader(() => gate.promise);

      const pending = mountChartIn(NODE, SPEC, { loader, signal: controller.signal });
      controller.abort();

      await expect(pending).resolves.toBeUndefined();
      expect(mountChart).not.toHaveBeenCalled();

      gate.resolve(moduleWith(mountChart));
    });

    it("mount 返回后才发现已 abort 时拆掉刚画出来的句柄", async () => {
      const controller = new AbortController();
      const dispose = vi.fn<() => void>();
      const raw = handleWith(dispose);
      const mountChart = vi.fn<() => ChartHandle>(() => {
        controller.abort();
        return raw;
      });
      const loader = createChartLoader(async () => moduleWith(mountChart));

      await expect(
        mountChartIn(NODE, SPEC, { loader, signal: controller.signal }),
      ).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledOnce();
    });

    it("半个句柄也要回收：缺 update 时调用 dispose", async () => {
      const dispose = vi.fn<() => void>();
      // type-escape: 半个句柄只有 dispose 是刻意造的残缺实现，验的就是缺 update 时也要回收
      const mountChart = vi.fn<() => ChartHandle>(() => ({ dispose }) as unknown as ChartHandle);
      const loader = createChartLoader(async () => moduleWith(mountChart));

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledOnce();
    });

    it("mountChart getter 抛错不 reject，按版本错配降级", async () => {
      const receiver: Record<string, unknown> = {};
      Object.defineProperty(receiver, "mountChart", {
        get() {
          throw new Error("getter boom");
        },
      });
      const loader = createChartLoader(async () => ({ chartModule: receiver }));

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeUndefined();
      expect(warnText()).toContain(MISSING_MAIN);
    });

    it("句柄 update getter 抛错不 reject，并回收同对象的 dispose", async () => {
      const dispose = vi.fn<() => void>();
      const raw = {
        get update() {
          throw new Error("update getter boom");
        },
        resize: vi.fn<() => void>(),
        dispose,
      };
      // type-escape: update 是抛错的 getter，任何真实 ChartHandle 都写不出这个形状
      const mountChart = vi.fn<() => ChartHandle>(() => raw as unknown as ChartHandle);
      const loader = createChartLoader(async () => moduleWith(mountChart));

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeUndefined();
      expect(dispose).toHaveBeenCalledOnce();
    });

    it("句柄 dispose getter 抛错时安全降级，不把挂载 reject 掉", async () => {
      const raw = {
        update: vi.fn<(next: ChartInput) => void>(),
        resize: vi.fn<() => void>(),
        get dispose() {
          throw new Error("dispose getter boom");
        },
      };
      // type-escape: dispose 是抛错的 getter，要的就是读取时抛错的这条路径
      const mountChart = vi.fn<() => ChartHandle>(() => raw as unknown as ChartHandle);
      const loader = createChartLoader(async () => moduleWith(mountChart));

      await expect(mountChartIn(NODE, SPEC, { loader })).resolves.toBeUndefined();
    });
  });

  describe("paletteOf / piePaletteOf", () => {
    it("getComputedStyle 缺失时返回兜底色", () => {
      vi.stubGlobal("getComputedStyle", undefined);

      expect(paletteOf(NODE).colors).toStrictEqual(["#3b6ef6", "#b45309"]);
      expect(piePaletteOf(NODE).colors[0]).toBe("#3b6ef6");
    });

    it("饼图色板固定 40 槽，前 6 是宿主色且其余不重复", () => {
      vi.stubGlobal("getComputedStyle", undefined);

      const { colors } = piePaletteOf(NODE);

      expect(colors).toHaveLength(40);
      expect(colors.slice(0, 6)).toStrictEqual([
        "#3b6ef6",
        "#8b5cf6",
        "#06b6d4",
        "#e08a2e",
        "#22c55e",
        "#ef4444",
      ]);
      expect(new Set(colors).size).toBe(40);
    });

    it("getComputedStyle 抛错时返回兜底色", () => {
      vi.stubGlobal("getComputedStyle", () => {
        throw new Error("no style");
      });

      expect(paletteOf(NODE).textColor).toBe("#667085");
      expect(piePaletteOf(NODE).textColor).toBe("#667085");
    });

    it("空 CSS 值逐项落兜底，非空值原样返回", () => {
      vi.stubGlobal("getComputedStyle", () => ({
        getPropertyValue: (name: string) => (name === "--rtkc-chart-bar" ? " #123456 " : ""),
      }));

      const palette = paletteOf(NODE);

      expect(palette.colors).toStrictEqual(["#123456", "#b45309"]);
      expect(palette.textColor).toBe("#667085");
      expect(piePaletteOf(NODE).colors[0]).toBe("#3b6ef6");
    });

    it("样式读取方法本身抛错时仍退兜底色", () => {
      vi.stubGlobal("getComputedStyle", () => ({
        get getPropertyValue() {
          throw new Error("style getter boom");
        },
      }));

      expect(() => paletteOf(NODE)).not.toThrow();
      expect(paletteOf(NODE).textColor).toBe("#667085");
      expect(piePaletteOf(NODE).colors[0]).toBe("#3b6ef6");
    });
  });
});
