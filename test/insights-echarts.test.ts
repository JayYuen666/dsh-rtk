// ECharts chunk 的失败清理单测：只关心「初始化/装配失败后有没有留下实例」。
// `echarts/core` 用假实现替换，图表本身的渲染不在单测里。
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";

import { chartModule } from "../src/insights-echarts.ts";
import type { ChartSpec } from "../src/insights-chart-spec.ts";

const echartsMocks = vi.hoisted(() => ({
  init: vi.fn<(...args: unknown[]) => unknown>(),
  use: vi.fn<(...args: unknown[]) => void>(),
  getInstanceByDom: vi.fn<(element: HTMLElement) => unknown>(),
}));

vi.mock("echarts/core", () => ({
  init: echartsMocks.init,
  use: echartsMocks.use,
  getInstanceByDom: echartsMocks.getInstanceByDom,
}));

const NODE = {} as HTMLElement;
const SET_OPTION_BOOM = "setOption boom";
const PIE_SET_OPTION_BOOM = "pie setOption boom";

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

interface FakeChart {
  readonly setOption: Mock<(...args: unknown[]) => unknown>;
  readonly resize: Mock<() => void>;
  readonly dispose: Mock<() => void>;
  readonly showLoading: Mock<(...args: unknown[]) => unknown>;
  readonly hideLoading: Mock<() => void>;
}

interface GradientStop {
  readonly offset: number;
  readonly color: string;
}

interface GradientColor {
  readonly type: string;
  readonly x: number;
  readonly y: number;
  readonly x2: number;
  readonly y2: number;
  readonly colorStops: readonly GradientStop[];
}

interface SeriesOption {
  readonly itemStyle?: { readonly color?: GradientColor };
  readonly lineStyle?: { readonly color?: GradientColor };
  readonly areaStyle?: { readonly color?: GradientColor };
}

interface ChartOption {
  readonly animation?: boolean;
  readonly series: readonly SeriesOption[];
  readonly tooltip: { readonly backgroundColor: string };
}

function fakeChart(): FakeChart {
  return {
    setOption: vi.fn<(...args: unknown[]) => unknown>(),
    resize: vi.fn<() => void>(),
    dispose: vi.fn<() => void>(),
    showLoading: vi.fn<(...args: unknown[]) => unknown>(),
    hideLoading: vi.fn<() => void>(),
  };
}

function installChart(chart: FakeChart): void {
  echartsMocks.init.mockReturnValue(chart);
}

describe("chart chunk failure cleanup", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("setOption 抛错时先 detach 监听器再 dispose，并保留原错", () => {
    const chart = fakeChart();
    installChart(chart);
    const add = vi.fn<(type: string, listener: () => void) => void>();
    const remove = vi.fn<(type: string, listener: () => void) => void>();
    vi.stubGlobal("addEventListener", add);
    vi.stubGlobal("removeEventListener", remove);
    chart.setOption.mockImplementation(() => {
      throw new Error(SET_OPTION_BOOM);
    });

    expect(() => chartModule.mountChart(NODE, SPEC)).toThrow(SET_OPTION_BOOM);
    expect(add).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledOnce();
    expect(chart.dispose).toHaveBeenCalledOnce();
  });

  it("没有 removeEventListener 时 detach 不掩盖原错，dispose 仍执行", () => {
    const chart = fakeChart();
    installChart(chart);
    vi.stubGlobal("addEventListener", vi.fn<(type: string, listener: () => void) => void>());
    vi.stubGlobal("removeEventListener", undefined);
    chart.setOption.mockImplementation(() => {
      throw new Error(SET_OPTION_BOOM);
    });

    expect(() => chartModule.mountChart(NODE, SPEC)).toThrow(SET_OPTION_BOOM);
    expect(chart.dispose).toHaveBeenCalledOnce();
  });

  it("没有 addEventListener 的环境仍能挂载，dispose 不抛", () => {
    const chart = fakeChart();
    installChart(chart);
    vi.stubGlobal("addEventListener", undefined);
    vi.stubGlobal("removeEventListener", undefined);

    const handle = chartModule.mountChart(NODE, SPEC);

    expect(chart.setOption).toHaveBeenCalledOnce();
    expect(() => {
      handle.dispose();
    }).not.toThrow();
    expect(chart.dispose).toHaveBeenCalledOnce();
  });

  it("loading 用当前柱色盖在图上，hide 收回", () => {
    const chart = fakeChart();
    installChart(chart);

    const handle = chartModule.mountChart(NODE, SPEC);
    handle.showLoading?.();

    expect(chart.showLoading).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "",
        color: "#111111",
        maskColor: "rgba(127,127,127,.12)",
      }),
    );

    handle.hideLoading?.();

    expect(chart.hideLoading).toHaveBeenCalledOnce();
  });

  it("正常句柄的 dispose 是幂等的，监听器只移除一次", () => {
    const chart = fakeChart();
    installChart(chart);
    const remove = vi.fn<(type: string, listener: () => void) => void>();
    vi.stubGlobal("addEventListener", vi.fn<(type: string, listener: () => void) => void>());
    vi.stubGlobal("removeEventListener", remove);

    const handle = chartModule.mountChart(NODE, SPEC);
    handle.dispose();
    handle.dispose();

    expect(remove).toHaveBeenCalledOnce();
    expect(chart.dispose).toHaveBeenCalledOnce();
  });

  it("init 注册后抛错时按容器反查并 dispose 残留实例", () => {
    const chart = fakeChart();
    const error = new Error("after-init boom");
    echartsMocks.init.mockImplementation(() => {
      throw error;
    });
    echartsMocks.getInstanceByDom.mockReturnValueOnce(undefined).mockReturnValueOnce(chart);

    expect(() => chartModule.mountChart(NODE, SPEC)).toThrow(error);
    expect(echartsMocks.getInstanceByDom).toHaveBeenCalledWith(NODE);
    expect(chart.dispose).toHaveBeenCalledOnce();
  });

  it("init 失败时不销毁容器里原本就存在的实例", () => {
    const existing = fakeChart();
    const error = new Error("init boom");
    echartsMocks.init.mockImplementation(() => {
      throw error;
    });
    echartsMocks.getInstanceByDom.mockReturnValue(existing);

    expect(() => chartModule.mountChart(NODE, SPEC)).toThrow(error);
    expect(existing.dispose).not.toHaveBeenCalled();
  });

  it("init 失败且反查也失败时保留原始 init 错误", () => {
    const error = new Error("init boom");
    echartsMocks.init.mockImplementation(() => {
      throw error;
    });
    echartsMocks.getInstanceByDom.mockImplementation(() => {
      throw new Error("fake DOM");
    });

    expect(() => chartModule.mountChart(NODE, SPEC)).toThrow(error);
  });

  it("饼图所有片都显示标签，不再只给前 6 片", () => {
    const chart = fakeChart();
    installChart(chart);
    const slices = Array.from({ length: 8 }, (_unused, index) => ({
      name: `reason-${String(index)}`,
      value: 8 - index,
    }));

    chartModule.mountPie(NODE, {
      ...SPEC,
      kind: "pie",
      slices,
      labelColor: "#333333",
      lineColor: "#777777",
      cardColor: "#888888",
      pageColor: "#999999",
      pageInactiveColor: "#aaaaaa",
      formatTooltip: () => "",
      formatLegend: () => "",
    });

    const option = chart.setOption.mock.calls[0]?.[0] as {
      readonly series: readonly {
        readonly label?: { readonly show?: boolean };
        readonly data?: readonly { readonly label?: { readonly show?: boolean } }[];
      }[];
    };
    const [series] = option.series;

    expect(series?.label?.show).toBe(true);
    expect(series?.data).toHaveLength(8);
    expect(series?.data?.every((item) => item.label?.show !== false)).toBe(true);
  });

  it("饼图悬停只强调当前扇区，其余扇区淡出", () => {
    const chart = fakeChart();
    installChart(chart);

    chartModule.mountPie(NODE, {
      ...SPEC,
      kind: "pie",
      slices: [
        { name: "a", value: 3 },
        { name: "b", value: 1 },
      ],
      labelColor: "#333333",
      lineColor: "#777777",
      cardColor: "#888888",
      pageColor: "#999999",
      pageInactiveColor: "#aaaaaa",
      formatTooltip: () => "",
      formatLegend: () => "",
    });

    const option = chart.setOption.mock.calls[0]?.[0] as {
      readonly series: readonly {
        readonly emphasis?: {
          readonly focus?: string;
          readonly label?: { readonly show?: boolean };
        };
        readonly blur?: { readonly itemStyle?: { readonly opacity?: number } };
      }[];
    };

    expect(option.series[0]?.emphasis?.focus).toBe("self");
    expect(option.series[0]?.emphasis?.label?.show).toBe(true);
    expect(option.series[0]?.blur?.itemStyle?.opacity).toBe(0.3);
  });

  it("饼图 setOption 抛错也走同一条清理路径", () => {
    const chart = fakeChart();
    installChart(chart);
    const remove = vi.fn<(type: string, listener: () => void) => void>();
    vi.stubGlobal("addEventListener", vi.fn<(type: string, listener: () => void) => void>());
    vi.stubGlobal("removeEventListener", remove);
    chart.setOption.mockImplementation(() => {
      throw new Error(PIE_SET_OPTION_BOOM);
    });

    expect(() =>
      chartModule.mountPie(NODE, {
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
      }),
    ).toThrow(PIE_SET_OPTION_BOOM);
    expect(remove).toHaveBeenCalledOnce();
    expect(chart.dispose).toHaveBeenCalledOnce();
  });

  it("柱图与折线都交给 ECharts 同色渐变，tooltip 用 spec 的主题色", () => {
    const chart = fakeChart();
    installChart(chart);
    chartModule.mountChart(NODE, {
      ...SPEC,
      kind: "combo",
      colors: ["#abc", "#112233"],
      line: { name: "line", values: [2] },
    });

    const option = chart.setOption.mock.calls[0]?.[0] as ChartOption;

    expect(option.tooltip.backgroundColor).toBe("#555555");
    expect(option.series[0]?.itemStyle?.color).toStrictEqual({
      type: "linear",
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: "rgb(202, 213, 223)" },
        { offset: 1, color: "#abc" },
      ],
    });
    expect(option.series[1]?.lineStyle?.color).toStrictEqual({
      type: "linear",
      x: 0,
      y: 0,
      x2: 1,
      y2: 0,
      colorStops: [
        { offset: 0, color: "rgb(93, 105, 116)" },
        { offset: 1, color: "#112233" },
      ],
    });
    expect(option.series[1]?.areaStyle?.color).toStrictEqual({
      type: "linear",
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: "rgba(17, 34, 51, 0.18)" },
        { offset: 1, color: "rgba(17, 34, 51, 0)" },
      ],
    });
  });

  it("用 SVG 渲染器，窗口更新只替换 series", () => {
    const chart = fakeChart();
    installChart(chart);
    const handle = chartModule.mountChart(NODE, SPEC);

    handle.update({ ...SPEC, labels: ["b"], bar: { name: "bar", values: [2] } });

    expect(echartsMocks.init).toHaveBeenCalledWith(NODE, undefined, { renderer: "svg" });
    expect(chart.setOption).toHaveBeenCalledTimes(2);
    expect(chart.setOption.mock.calls[1]?.[1]).toStrictEqual({ replaceMerge: ["series"] });

    const updated = chart.setOption.mock.calls[1]?.[0] as ChartOption;

    expect(updated.animation).toBe(false);
  });

  it("渐变遇到非 hex 色时原样保留，不把颜色弄丢", () => {
    const chart = fakeChart();
    installChart(chart);
    chartModule.mountChart(NODE, { ...SPEC, colors: ["red", "blue"] });

    const option = chart.setOption.mock.calls[0]?.[0] as ChartOption;

    expect(option.series[0]?.itemStyle?.color?.colorStops).toStrictEqual([
      { offset: 0, color: "red" },
      { offset: 1, color: "red" },
    ]);
  });
});
