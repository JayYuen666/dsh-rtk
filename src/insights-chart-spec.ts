// 图表的数据契约：入口（`src/insights-chart.ts`，必进 client.js）与图表块
// （`src/insights-echarts.ts`，延迟加载）共用这一份。
//
// 这个文件**只有类型**：两侧各自独立构建（入口一趟、chunk 一趟），类型导入会被擦掉，
// 所以它既不进任何一个产物，也不会让入口被迫 import ECharts。
//
// 图表绘制实现体积较大，因此延迟加载；入口只负责整理数据契约，图表 chunk 负责坐标系和图形渲染。

/** 图表的三种形态。`bars` 只有柱；`combo` 是柱 + 折线（双 Y 轴）。 */
export type ChartKind = "bars" | "combo";

/** 一条序列：名字（图例/提示里用）+ 与 `labels` 等长的数值。 */
export interface ChartSeries {
  readonly name: string;
  /** 与 `labels` 等长；缺的位按 0 画。 */
  readonly values: readonly number[];
}

/**
 * 一份可直接交给 ECharts 的图。
 *
 * 颜色由**入口**从计算样式里取好再传进来：chunk 在另一个构建单元里，它拿不到本包的
 * CSS 变量名，也不该知道主题怎么切换——它只画，不管配色从哪来。
 */
export interface ChartSpec {
  readonly kind: ChartKind;
  readonly labels: readonly string[];
  /** 柱序列；`combo` 下是第一根柱。 */
  readonly bar: ChartSeries;
  /** 左轴名称；由入口按当前界面语言传入，图表实现不写死具体语言。 */
  readonly countAxisName: string;
  /** `combo` 的折线序列；`bars` 下不传。 */
  readonly line?: ChartSeries;
  /** `[柱, 折线]` 两个颜色（`bars` 只用第一个）。 */
  readonly colors: readonly [string, string];
  /** 轴文字与网格线的颜色（跟随主题）。 */
  readonly textColor: string;
  readonly gridColor: string;
  /** tooltip 底色与文字色（跟随主题；深浅两套，由入口从计算样式取）。 */
  readonly tooltipBg: string;
  readonly tooltipText: string;
  /** 紧凑档用于设置卡中的小型图表，减少刻度密度和边距；精确数值由 KPI 提供。 */
  readonly compact?: boolean;
}

/** 饼图一片：名字就是原因原文，值是该原因的命中次数。 */
export interface PieSlice {
  readonly name: string;
  readonly value: number;
}

/** 饼图规格：实心扇区、外置标签，图例采用可滚动的分页布局。 */
export interface PieSpec {
  readonly kind: "pie";
  readonly slices: readonly PieSlice[];
  /** 饼图类别色序列：前 6 位取宿主语义色，其余由基础色派生深浅档位。 */
  readonly colors: readonly string[];
  readonly textColor: string;
  /** 片外标签文字色，与图例使用同一辅助文字层级。 */
  readonly labelColor: string;
  readonly tooltipBg: string;
  readonly tooltipText: string;
  /** tooltip 描边色和标签引导线色分别从对应主题令牌读取。 */
  readonly gridColor: string;
  readonly lineColor: string;
  /** 扇区之间的 1px 缝取卡片底色，不能取页面底色。 */
  readonly cardColor: string;
  /** 图例翻页箭头（业务色）与非当前页箭头。 */
  readonly pageColor: string;
  readonly pageInactiveColor: string;
  readonly formatTooltip: (slice: {
    readonly name: string;
    readonly value: number;
    readonly percent: number;
  }) => string;
  readonly formatLegend: (slice: PieSlice) => string;
}

/** 两种图的规格：主图（柱/组合）与饼图共用一条挂载管线。 */
export type ChartInput = ChartSpec | PieSpec;

/** 挂上去之后的把手：更新数据 / 拆掉。 */
export interface ChartHandle {
  readonly update: (spec: ChartInput) => void;
  readonly dispose: () => void;
  /** 容器尺寸变化后重算画布（观察器在入口侧，chunk 只认这把钥匙）。 */
  readonly resize: () => void;
  /** 覆盖一层 ECharts loading（切换窗口时用）；旧版 chunk 可以没有。 */
  readonly showLoading?: () => void;
  readonly hideLoading?: () => void;
}

/** 图表块的导出面（chunk 侧实现，入口侧按这个形状用）。 */
export interface ChartModule {
  readonly mountChart: (container: HTMLElement, spec: ChartSpec) => ChartHandle;
  /** 饼图与柱图同在一个延迟 chunk；两者都注册才能共用一趟下载。 */
  readonly mountPie: (container: HTMLElement, spec: PieSpec) => ChartHandle;
}
