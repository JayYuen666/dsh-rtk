// 图表加载和挂载契约：加载失败不缓存成功状态，取消请求不触发挂载，不完整句柄也需要释放。
// 测试使用假 loader，不依赖 require.async 或真实 ECharts。
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createChartLoader,
  errorText as chunkErrorText,
  mountChartIn,
  mountPieIn,
} from "../src/insights-chart.ts";
import type { LoadedChartModule } from "../src/insights-chart.ts";
import type { ChartHandle, ChartSpec, PieSpec } from "../src/insights-chart-spec.ts";
import { errorText } from "../src/insights-chart-hook.ts";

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

const PIE: PieSpec = {
  ...SPEC,
  kind: "pie",
  slices: [{ name: "a", value: 1 }],
  labelColor: "#333333",
  lineColor: "#777777",
  cardColor: "#888888",
  pageColor: "#999999",
  pageInactiveColor: "#aaaaaa",
  formatTooltip: () => "",
  formatLegend: () => "",
};

function handle(): ChartHandle {
  return {
    update: vi.fn<(next: unknown) => void>(),
    resize: vi.fn<() => void>(),
    dispose: vi.fn<() => void>(),
  };
}

describe("chart loader 与挂载", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("错误文案把 Error、字符串与未知值收成一行", () => {
    expect(errorText(new Error("boom"))).toBe("boom");
    expect(errorText("boom")).toBe("boom");
    expect(errorText({ code: 1 })).toBe("unknown error");
    expect(chunkErrorText("boom")).toBe("boom");
    expect(chunkErrorText(new Error("boom"))).toBe("boom");
  });

  describe("createChartLoader", () => {
    it("加载失败返回 undefined 且下次会重试；成功只发一趟", async () => {
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      let calls = 0;
      const loader = createChartLoader(async () => {
        calls += 1;
        if (calls === 1) {
          await Promise.reject(new Error("string failure"));
        }
        return { chartModule: { mountChart: () => handle(), mountPie: () => handle() } };
      });

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith("[rtk] chart chunk did not load: string failure");
      expect(loader.chartModuleLoaded()).toBe(false);

      const loaded = await loader.loadChartModule();

      expect(loaded?.mountChart).toBeTypeOf("function");
      expect(loader.chartModuleLoaded()).toBe(true);
      expect(loader.chartPieLoaded()).toBe(true);

      await loader.loadChartModule();

      expect(calls).toBe(2);
    });

    it("导出面不认识时告警，不当成成功", async () => {
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      const loader = createChartLoader(async () => ({ nope: true }));

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        "[rtk] chart chunk loaded but does not export mountChart (version mismatch?)",
      );
    });

    it("console.warn 自己抛错不影响加载结果，失败仍会重试", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {
        throw new Error("warn boom");
      });
      let calls = 0;
      const loader = createChartLoader(async () => {
        calls += 1;
        throw new Error("load boom");
      });

      // 日志失败只代表这一行没写出去，不能把加载路径改成 rejected。
      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(calls).toBe(1);

      warn.mockReturnValue(undefined);

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(calls).toBe(2);
    });

    it("加载结果不是对象时按未加载处理", async () => {
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      const loader = createChartLoader(async () => null);

      await expect(loader.loadChartModule()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith(
        "[rtk] chart chunk loaded but does not export mountChart (version mismatch?)",
      );
    });
  });

  describe("mountChartIn", () => {
    it("加载成功时把 update/resize/dispose 绑回原对象", async () => {
      const chart = handle();
      const module = { receiver: {}, mountChart: () => chart };
      const mounted = await mountChartIn(NODE, SPEC, {
        loader: { loadChartModule: async () => module },
      });

      expect(mounted).toBeDefined();

      mounted?.update(SPEC);
      mounted?.resize();
      mounted?.dispose();

      expect(chart.update).toHaveBeenCalledWith(SPEC);
      expect(chart.resize).toHaveBeenCalledOnce();
      expect(chart.dispose).toHaveBeenCalledOnce();
    });

    it("已经取消时不加载也不画", async () => {
      const controller = new AbortController();
      controller.abort();
      const load = vi.fn<() => Promise<LoadedChartModule>>(async () => ({
        receiver: {},
        mountChart: () => handle(),
      }));

      await expect(
        mountChartIn(NODE, SPEC, {
          signal: controller.signal,
          loader: { loadChartModule: load },
        }),
      ).resolves.toBeUndefined();
      expect(load).not.toHaveBeenCalled();
    });

    it("等待加载期间取消：落地后不再调用 mount", async () => {
      const pending = Promise.withResolvers<{
        receiver: Record<string, unknown>;
        mountChart: () => unknown;
      }>();
      const controller = new AbortController();
      const mount = vi.fn<() => ChartHandle>(() => handle());
      const mounted = mountChartIn(NODE, SPEC, {
        signal: controller.signal,
        loader: { loadChartModule: () => pending.promise },
      });
      controller.abort();
      pending.resolve({ receiver: {}, mountChart: mount });

      await expect(mounted).resolves.toBeUndefined();
      expect(mount).not.toHaveBeenCalled();
    });

    it("加载 reject 后取消：等待方拿到 undefined，不把错误带出去", async () => {
      const pending = Promise.withResolvers<never>();
      const controller = new AbortController();
      const mounted = mountChartIn(NODE, SPEC, {
        signal: controller.signal,
        loader: { loadChartModule: () => pending.promise },
      });
      controller.abort();
      pending.reject(new Error("late reject"));

      await expect(mounted).resolves.toBeUndefined();
    });

    it("半个句柄也要 dispose，不能把 canvas 留在页面上", async () => {
      const dispose = vi.fn<() => void>();
      const mounted = await mountChartIn(NODE, SPEC, {
        loader: {
          loadChartModule: async () => ({ receiver: {}, mountChart: () => ({ dispose }) }),
        },
      });

      expect(mounted).toBeUndefined();
      expect(dispose).toHaveBeenCalledOnce();
    });

    it("mount 返回原始值时按这次没图处理", async () => {
      await expect(
        mountChartIn(NODE, SPEC, {
          loader: { loadChartModule: async () => ({ receiver: {}, mountChart: () => null }) },
        }),
      ).resolves.toBeUndefined();
    });

    it("mount 抛错按这次没图处理", async () => {
      const mounted = await mountChartIn(NODE, SPEC, {
        loader: {
          loadChartModule: async () => ({
            receiver: {},
            mountChart: () => {
              throw new Error("mount boom");
            },
          }),
        },
      });

      expect(mounted).toBeUndefined();
    });
  });

  describe("mountPieIn", () => {
    it("缺 mountPie 只告警一次，仍按没图返回", async () => {
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      const module = { receiver: {}, mountChart: () => handle() };
      const loader = { loadChartModule: async () => module };

      await expect(mountPieIn(NODE, PIE, { loader })).resolves.toBeUndefined();
      await expect(mountPieIn(NODE, PIE, { loader })).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledOnce();
    });

    it("有 mountPie 时正常画并返回句柄", async () => {
      const chart = handle();
      const mounted = await mountPieIn(NODE, PIE, {
        loader: {
          loadChartModule: async () => ({
            receiver: {},
            mountChart: () => handle(),
            mountPie: () => chart,
          }),
        },
      });
      mounted?.dispose();

      expect(chart.dispose).toHaveBeenCalledOnce();
    });
  });

  describe("mount 取消与初始化边界", () => {
    it("加载过程中被取消：不再调用 mount", async () => {
      const controller = new AbortController();
      const mount = vi.fn<() => ChartHandle>(() => ({
        update: vi.fn<() => void>(),
        resize: vi.fn<() => void>(),
        dispose: vi.fn<() => void>(),
      }));
      const loader = {
        loadChartModule: async () => {
          controller.abort();
          return { receiver: {}, mountChart: mount };
        },
      };

      await expect(
        mountChartIn(NODE, SPEC, { loader, signal: controller.signal }),
      ).resolves.toBeUndefined();
      expect(mount).not.toHaveBeenCalled();
    });

    it("饼图入口已取消时不加载", async () => {
      const controller = new AbortController();
      controller.abort();
      const load = vi.fn<() => Promise<LoadedChartModule | undefined>>();

      await expect(
        mountPieIn(NODE, PIE, { loader: { loadChartModule: load }, signal: controller.signal }),
      ).resolves.toBeUndefined();
      expect(load).not.toHaveBeenCalled();
    });
  });
});
