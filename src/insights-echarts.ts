/*!
 * Apache ECharts — https://echarts.apache.org/
 * Copyright 2017-2026 The Apache Software Foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License"); you may not use this
 * file except in compliance with the License. You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * This product includes software developed at The Apache Software Foundation
 * (https://www.apache.org/). The full license text and the upstream NOTICE file are
 * reproduced in THIRD_PARTY_NOTICES.md of this package.
 *
 * 这个 `/*!` 开头的块是承重的：rolldown 的 legal-comments 只保留带感叹号的那种块，
 * ECharts 自己 dist 顶部那段不带感叹号的许可注释在 minify 时会被抹掉。
 */
// 图表块：ECharts 的按需装配 + 挂载。
//
// **这个文件不进 client.js**：它被 `build-client.mjs` 声明成包内 chunk
// （`client.insights-echarts.js`），只有真的要把图画出来时，`src/insights-chart.ts`
// 才会 `require.async("./client.insights-echarts.js")` 把它拉下来。
//
// 按需加载在这里是两层：
//   1. **按需下载**——整块代码不在入口产物里，用户没打开 Insights 页就一个字节都不下载；
//   2. **按需装配**——只 `import` 要用的三个图（bar / line / pie）、四个组件（grid /
//      tooltip / legend）与 SVG 渲染器，`echarts/core` 之外的东西一概不进包。
//
// 关于写法：从 `echarts/core` 取 `use`/`init` 是官方 ESM 按需入口；`echarts/charts` 这类
// 再导出表必须**按名字**取（`import { BarChart } from "echarts/charts"`），写成
// `import * as charts` 会把全部图表实现都拖进产物——那样按需就白做了。
//
// 许可：ECharts 是 Apache-2.0。产物头部由 `build-client.mjs` 用 `/*!` banner 写一份许可
// 摘要（rolldown 的 `comments: { legal: true }` 会保留它），全文与 NOTICE 见
// `THIRD_PARTY_NOTICES.md`。
// 别名不是风格问题：`use` 这个名字会被 `react-hooks` 那条规则当成 React Hook，
// 在模块顶层调用就判「Hook 不能在组件外调用」。改名即绕过，语义一个字没变。
import { getInstanceByDom, init as echartsInit, use as echartsUse } from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  LegendComponent,
  LegendScrollComponent,
  TooltipComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsType } from "echarts/core";

import type {
  ChartHandle,
  ChartInput,
  ChartModule,
  ChartSpec,
  PieSpec,
} from "./insights-chart-spec.ts";

echartsUse([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  LegendComponent,
  LegendScrollComponent,
  TooltipComponent,
  SVGRenderer,
]);

/** 坐标轴文字与分割线：颜色全从 `spec` 来，chunk 不认识本包的 CSS 变量。 */
interface AxisStyle {
  readonly textColor: string;
  readonly gridColor: string;
}

/**
 * ECharts 的渐变是画布对象，不认 CSS `color-mix()`。这里把主题色拆成通道再交给它；
 * 只处理 `#rgb` / `#rrggbb`，其余原样返回（调用方的图表色当前都是 hex）。
 */
const HEX_COLOR = /^#(?<hex>[0-9a-f]{3}|[0-9a-f]{6})$/iu;
/** 中性遮罩：轴指示器与 loading 共用，深浅主题都不偏色。 */
const MUTED_WASH = "rgba(127,127,127,.12)";

interface Rgb {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

function rgbOf(color: string): Rgb | null {
  const match = HEX_COLOR.exec(color.trim());
  if (match === null) {
    return null;
  }
  const raw = match.groups?.["hex"] ?? "";
  const hex =
    raw.length === 3
      ? raw
          .split("")
          .map((part) => part + part)
          .join("")
      : raw;
  return {
    red: Number.parseInt(hex.slice(0, 2), 16),
    green: Number.parseInt(hex.slice(2, 4), 16),
    blue: Number.parseInt(hex.slice(4, 6), 16),
  };
}

function alphaColor(color: string, alpha: number): string {
  const rgb = rgbOf(color);
  if (rgb === null) {
    return color;
  }
  return `rgba(${String(rgb.red)}, ${String(rgb.green)}, ${String(rgb.blue)}, ${String(alpha)})`;
}

/** 与白色混合，得到同一色相的浅端；非 hex 原样返回（宁可不渐变也不猜色）。 */
function lightenColor(color: string, amount: number): string {
  const rgb = rgbOf(color);
  if (rgb === null) {
    return color;
  }
  const mix = (channel: number): number => Math.round(channel + (255 - channel) * amount);
  return `rgb(${String(mix(rgb.red))}, ${String(mix(rgb.green))}, ${String(mix(rgb.blue))})`;
}

/** 浅端到主色的线性渐变；`x2` / `y2` 取 1 表示沿该轴铺满。 */
function gradientOf(
  color: string,
  x2: number,
  y2: number,
  lighten: number,
): Record<string, unknown> {
  return {
    type: "linear",
    x: 0,
    y: 0,
    x2,
    y2,
    colorStops: [
      { offset: 0, color: lightenColor(color, lighten) },
      { offset: 1, color },
    ],
  };
}

/** 从主题色淡出到透明；面积填充用，避免浅端变成一块实色。 */
function fadeOf(
  color: string,
  x2: number,
  y2: number,
  fromAlpha: number,
  toAlpha: number,
): Record<string, unknown> {
  return {
    type: "linear",
    x: 0,
    y: 0,
    x2,
    y2,
    colorStops: [
      { offset: 0, color: alphaColor(color, fromAlpha) },
      { offset: 1, color: alphaColor(color, toAlpha) },
    ],
  };
}

/** 柱序列；`combo` 下它是左轴那根。 */
function barSeriesOf(spec: ChartSpec): Record<string, unknown> {
  return {
    name: spec.bar.name,
    type: "bar",
    data: [...spec.bar.values],
    itemStyle: {
      // 柱顶浅、柱脚实：浅→深的明暗方向与表格量条一致。
      color: gradientOf(spec.colors[0], 0, 1, 0.38),
      borderRadius: [4, 4, 0, 0],
    },
    barWidth: spec.compact === true ? 20 : 14,
    yAxisIndex: 0,
    emphasis: { focus: "series" },
  };
}

/** 折线序列；`combo` 下它走右轴的百分比刻度。 */
function lineSeriesOf(
  spec: ChartSpec,
  line: { readonly name: string; readonly values: readonly number[] },
): Record<string, unknown> {
  return {
    name: line.name,
    type: "line",
    data: [...line.values],
    lineStyle: {
      // 2px 的线本身很细，沿横轴做一段从浅到深的同色渐变；面积淡出负责让渐变更容易读。
      color: gradientOf(spec.colors[1], 1, 0, 0.32),
      width: 2,
    },
    itemStyle: { color: spec.colors[1] },
    areaStyle: { color: fadeOf(spec.colors[1], 0, 1, 0.18, 0) },
    symbol: "circle",
    symbolSize: 6,
    smooth: false,
    // 恒为 1：`lineSeriesOf` 只从 `optionOf` 的 `combo` 分支调进来（右侧百分比轴），
    // 写一个 `kind === "combo" ? 1 : 0` 的条件在那里永远为真，而且它会让读者以为
    // 折线也能画在左轴上——真要那样得先解决「token 与百分比同一根轴」的问题。
    yAxisIndex: 1,
    // 轴上的 `%` 是 formatter 加的后缀，tooltip 不走那个 formatter —— 不单独写一次，
    // 悬停时同一列会显示成 `63.96` 而轴上是 `64%`，看着像两个不同的量。
    // 一位小数与表格里的 `61.3%` 对齐：图上轴值是整数刻度，悬停时给更多精度会让
    // 同一数据在喉咙（图）与表格两处显示成两个数。
    tooltip: {
      valueFormatter: (value: number): string => `${String(Math.round(value * 10) / 10)}%`,
    },
  };
}

/** 左轴：token 量。分割线画在这里，右轴不再画。紧凑档只留三条刻线。 */
function tokenAxisOf(style: AxisStyle, compact: boolean, name: string): Record<string, unknown> {
  return {
    type: "value",
    // 设计稿 D 的 renderMain 用 4 条刻线、左轴名「次数」；紧凑档不写轴名。
    ...(compact ? {} : { name }),
    splitNumber: 4,
    nameTextStyle: { color: style.textColor, fontSize: 10 },
    axisLabel: { color: style.textColor, fontSize: compact ? 9 : 10 },
    axisLine: { lineStyle: { color: style.gridColor } },
    axisTick: { show: false },
    splitLine: { lineStyle: { color: style.gridColor } },
  };
}

/** 右轴：百分比。`formatter` 后缀是必需的，否则 0.4 与 40 在两条轴上分不清。 */
function pctAxisOf(style: AxisStyle, name: string): Record<string, unknown> {
  return {
    type: "value",
    name,
    splitNumber: 4,
    nameTextStyle: { color: style.textColor, fontSize: 10 },
    axisLabel: { color: style.textColor, fontSize: 10, formatter: "{value}%" },
    axisLine: { lineStyle: { color: style.gridColor } },
    axisTick: { show: false },
    splitLine: { show: false },
  };
}

/** `matchMedia` 在无 DOM 环境不存在；只问一次，不把 option 构造打掉。 */
function prefersReducedMotion(): boolean {
  let result = false;
  const matchMedia = Reflect.get(globalThis, "matchMedia");
  if (typeof matchMedia === "function") {
    try {
      const media: unknown = Reflect.apply(matchMedia, globalThis, [
        "(prefers-reduced-motion: reduce)",
      ]);
      if (typeof media === "object" && media !== null) {
        const matches: unknown = Reflect.get(media, "matches");
        result = matches === true;
      }
    } catch {
      result = false;
    }
  }
  return result;
}

/**
 * 拼 option。
 *
 * 只有**首次挂载**开 240ms 进场动画；后续更新一律关。这张图会被窗口/刷新反复替换，
 * 跨窗口时桶数会变，补间只会把折线拉成一条错线，而读它的人要的是「这一周哪天省得多」。
 */
function optionOf(spec: ChartSpec, animate = false): Record<string, unknown> {
  const style: AxisStyle = { textColor: spec.textColor, gridColor: spec.gridColor };
  const compact = spec.compact === true;
  const series: Record<string, unknown>[] = [barSeriesOf(spec)];
  const yAxis: Record<string, unknown>[] = [tokenAxisOf(style, compact, spec.countAxisName)];
  if (spec.kind === "combo" && spec.line !== undefined) {
    series.push(lineSeriesOf(spec, spec.line));
    yAxis.push(pctAxisOf(style, "%"));
  }
  // 紧凑档：设置卡里那张 132px 高的两柱图。刻度降到三档、外框收紧——同一套 option 在
  // 220px 的洞察页上正好（六条刻线各占一行），在 132px 里六条标签会叠成一团墨。
  const grid = compact
    ? { top: 24, right: 8, bottom: 26, left: 26 }
    : { top: 26, right: 46, bottom: 28, left: 46 };
  const reduceMotion = prefersReducedMotion();
  return {
    animation: animate && !reduceMotion,
    animationDuration: reduceMotion ? 0 : 240,
    animationDurationUpdate: 0,
    grid,
    tooltip: {
      trigger: "axis",
      confine: true,
      // tooltip 底色与文字色随主题（入口从 CSS 变量取好放进 spec）；浅色主题下不再是深底。
      backgroundColor: spec.tooltipBg,
      borderColor: spec.gridColor,
      textStyle: { color: spec.tooltipText, fontSize: 12 },
      axisPointer: { type: "shadow", shadowStyle: { color: MUTED_WASH } },
    },
    // 图例由卡片头那一行承担（设计稿 `.chart-card .c-head .legend`）。ECharts 自己也画一份
    // 时同一个「压缩次数/节省率」会出现两次，而且画布内那份会把 grid 顶部吃掉 28px。
    xAxis: {
      type: "category",
      data: [...spec.labels],
      axisLabel: {
        color: spec.textColor,
        fontSize: 10,
        interval: 1,
        hideOverlap: true,
      },
      axisLine: { lineStyle: { color: spec.gridColor } },
      axisTick: { show: false },
    },
    yAxis,
    series,
  };
}

/**
 * 饼图 option：逐字对设计稿 `renderPie()`。
 *
 * 五个承重点：实心 `radius:'55%'`（不是环）、`center:['40%','50%']` 给右图例让位、
 * 所有片都显示外置标签、`labelLayout` 防叠、图例 `type:'scroll'` 竖排并带次数。
 * 扇区之间 1px 缝取卡片底色；强调阴影是设计稿写死的 10px。
 */
function optionOfPie(spec: PieSpec): Record<string, unknown> {
  const reduceMotion = prefersReducedMotion();
  return {
    animation: !reduceMotion,
    animationDuration: reduceMotion ? 0 : 240,
    color: [...spec.colors],
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: spec.tooltipBg,
      borderColor: spec.gridColor,
      borderWidth: 0.5,
      textStyle: { color: spec.tooltipText, fontSize: 12 },
      formatter: (params: {
        readonly name?: string;
        readonly value?: number;
        readonly percent?: number;
      }): string =>
        spec.formatTooltip({
          name: params.name ?? "",
          value: params.value ?? 0,
          percent: params.percent ?? 0,
        }),
    },
    legend: {
      type: "scroll",
      orient: "vertical",
      right: 8,
      top: "middle",
      textStyle: { color: spec.textColor, fontSize: 12 },
      pageIconColor: spec.pageColor,
      pageIconInactiveColor: spec.pageInactiveColor,
      pageTextStyle: { color: spec.textColor, fontSize: 11 },
      formatter: (name: string): string => {
        const slice = spec.slices.find((item) => item.name === name);
        return slice === undefined ? name : spec.formatLegend(slice);
      },
    },
    series: [
      {
        type: "pie",
        radius: "55%",
        center: ["40%", "50%"],
        data: spec.slices.map((slice) => ({
          name: slice.name,
          value: slice.value,
        })),
        label: { show: true, color: spec.labelColor, fontSize: 12 },
        labelLine: { lineStyle: { color: spec.lineColor } },
        labelLayout: { hideOverlap: true, moveOverlap: "shiftY" },
        itemStyle: { borderColor: spec.cardColor, borderWidth: 1 },
        emphasis: {
          // 悬停时只让当前扇区保持完整，其余扇区淡出：分类多时不用再靠加标签找目标。
          focus: "self",
          label: { show: true, fontWeight: 600 },
          itemStyle: { shadowBlur: 10, shadowOffsetX: 0, shadowColor: "rgba(0, 0, 0, 0.5)" },
        },
        blur: {
          itemStyle: { opacity: 0.3 },
          label: { opacity: 0.3 },
          labelLine: { lineStyle: { opacity: 0.3 } },
        },
      },
    ],
  };
}

/**
 * 只在真实浏览器上挂 window resize；测试/无 DOM 环境没有 `addEventListener` 时不能因此
 * 把整次挂载打掉。返回的 detach 必须幂等：成功路径与失败路径都会调用它。
 */
function attachResize(chart: EChartsType): () => void {
  const addEventListener = Reflect.get(globalThis, "addEventListener");
  const removeEventListener = Reflect.get(globalThis, "removeEventListener");
  const onResize = (): void => {
    chart.resize();
  };
  let listening = false;
  if (typeof addEventListener === "function") {
    // 先置位再注册：注册器即使「加了一半再抛」，detach 也有机会把可能的残留移掉。
    listening = true;
    try {
      Reflect.apply(addEventListener, globalThis, ["resize", onResize]);
    } catch {
      // 注册失败不影响挂载；detach 仍会尽力清理。
    }
  }
  return (): void => {
    if (!listening) {
      return;
    }
    listening = false;
    if (typeof removeEventListener !== "function") {
      return;
    }
    try {
      Reflect.apply(removeEventListener, globalThis, ["resize", onResize]);
    } catch {
      // 没有 removeEventListener 的环境不该掩盖真正的 init/setOption 错误。
    }
  };
}

/** 尽力拆掉半成品；拆失败只留一行诊断，不覆盖原错。 */
function disposeChart(chart: EChartsType): void {
  try {
    chart.dispose();
  } catch (error) {
    console.warn("[rtk] cannot dispose a half-built chart", error);
  }
}

/**
 * `echarts.init` 的失败兜底。
 *
 * 构造函数在注册实例之前抛错时，`getInstanceByDom` 查不到东西；但源码在 `new ECharts`
 * 之后、`afterinit` 之前还有 `setAttribute` / `enableConnect` 几步，极端环境下可能在
 * 注册之后才抛。此时容器上已经留下 `_echarts_instance_`，入口又拿不到句柄，只能在这里
 * 按 DOM 反查并拆掉。
 */
function initChart(container: HTMLElement): EChartsType {
  let before: EChartsType | undefined;
  let beforeKnown = false;
  try {
    before = getInstanceByDom(container);
    beforeKnown = true;
  } catch {
    // 假容器没有 getAttribute：没有基线就不敢在失败时按容器清理。
  }
  try {
    return echartsInit(container, undefined, { renderer: "svg" });
  } catch (error) {
    if (beforeKnown) {
      try {
        const current = getInstanceByDom(container);
        // 只拆本次 init 新建的那一个：before 已存在说明容器原本就有图，不能顺手毁掉。
        if (current !== undefined && current !== before) {
          current.dispose();
        }
      } catch {
        // 回收失败时保留原始 init 错误。
      }
    }
    throw error;
  }
}

/**
 * 把图画进 `container`，返回更新与拆掉的把手。
 *
 * 一个容器只 `init` 一次：每次 `init` 都会往 DOM 里塞一张新 canvas，重复 init 的结果是
 * 画布叠罗汉。尺寸变化走 `resize`——重建会丢掉 tooltip 的开合状态。
 */
function mountChart(container: HTMLElement, spec: ChartSpec): ChartHandle {
  const chart = initChart(container);
  const detach = attachResize(chart);
  try {
    chart.setOption(optionOf(spec, true), true);
  } catch (error) {
    // init 已经把实例登记在容器的 `_echarts_instance_` 上；不 dispose 的话，下一次
    // init 会把这个半成品原样交回来，而它的 option 从未装配成功。先拆干净再抛原错。
    detach();
    disposeChart(chart);
    throw error;
  }
  let disposed = false;
  let current = spec;
  return {
    update: (next: ChartInput) => {
      if (next.kind !== "pie") {
        current = next;
        chart.setOption(optionOf(next), { replaceMerge: ["series"] });
      }
    },
    resize: () => {
      chart.resize();
    },
    showLoading: () => {
      chart.showLoading({
        text: "",
        color: current.colors[0],
        maskColor: MUTED_WASH,
        spinnerRadius: 12,
        lineWidth: 3,
      });
    },
    hideLoading: () => {
      chart.hideLoading();
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      detach();
      chart.dispose();
    },
  };
}

/** 饼图挂载：与柱图共用 `init` 与 window resize 兜底；更新走 merge，保留图例点击后的选中态。 */
function mountPie(container: HTMLElement, spec: PieSpec): ChartHandle {
  const chart = initChart(container);
  const detach = attachResize(chart);
  try {
    chart.setOption(optionOfPie(spec), true);
  } catch (error) {
    detach();
    disposeChart(chart);
    throw error;
  }
  let disposed = false;
  let current = spec;
  return {
    update: (next: ChartInput) => {
      if (next.kind === "pie") {
        current = next;
        chart.setOption(optionOfPie(next));
      }
    },
    resize: () => {
      chart.resize();
    },
    showLoading: () => {
      chart.showLoading({
        text: "",
        color: current.colors[0],
        maskColor: MUTED_WASH,
        spinnerRadius: 12,
        lineWidth: 3,
      });
    },
    hideLoading: () => {
      chart.hideLoading();
    },
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      detach();
      chart.dispose();
    },
  };
}

/** chunk 的导出面；`src/insights-chart.ts` 按 `ChartModule` 的形状核对它。 */
const chartModule: ChartModule = { mountChart, mountPie };

export { chartModule };
