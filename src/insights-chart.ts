// 图表挂载器（入口侧）：负责「什么时候去要 ECharts」，不负责「怎么画」。
//
// 为什么要有这一层：`require.async("./client.insights-echarts.js")` 这句必须出现在**入口**
// 产物里——构建期有一道门核对「声明了 chunk 就必须有人引用它」，而宿主也按同一根字面量串
// 算 chunkId。把它藏进一个运行时拼出来的变量里，两道判据都会落空，所以串写死一次。
//
// `require` 不是全局：宿主的工厂函数把它作为参数传进来（`factory: (require) => {…}`）。
// 这里只声明用到的那一个成员，别的一概不碰。
//
// 这一段全是**结构核对**而不是类型断言：chunk 与入口分别构建、分别发布，版本错配时它可能
// 只导出了半个模块。用谓词逐层判形状，错配就退化成「没有图表」，而不是在渲染中途抛。
import type { ChartHandle, ChartInput, ChartSpec, PieSpec } from "./insights-chart-spec.ts";

/** 宿主工厂注入的模块加载器；本文件只用到 `async`。 */
declare const require: {
  readonly async: (specifier: string) => Promise<unknown>;
};

/** 任意函数：先确认可调用，再把它当「参数与返回值都未知」的东西调用。 */
export type ChartFunction = (...args: readonly unknown[]) => unknown;

/**
 * chunk 成功加载后入口真正需要的东西。
 *
 * `receiver` 保留下来，是为了让 `mountChart.call(receiver, …)` 成立：当前 chunk 是模块级
 * 函数、不依赖 `this`，但入口是跨版本边界，不能假设下一版不会把这些函数写成对象方法。
 */
export interface LoadedChartModule {
  readonly receiver: Record<string, unknown>;
  readonly mountChart: ChartFunction;
  readonly mountPie: ChartFunction | undefined;
}

/** 入口只依赖这一位；测试可以注入假加载器，不必碰宿主的 `require.async`。 */
export interface ChartModuleLoader {
  readonly loadChartModule: () => Promise<LoadedChartModule | undefined>;
}

export interface ChartLoader extends ChartModuleLoader {
  readonly chartModuleLoaded: () => boolean;
  readonly chartPieLoaded: () => boolean;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isFunction = (value: unknown): value is ChartFunction => typeof value === "function";

/**
 * 读一个成员，getter 抛错按「缺失」处理。
 *
 * 入口与 chunk 是两个构建产物，不能因为对方某个导出是带 getter 的访问器就把整次挂载
 * reject 掉；这里读一次、把函数抓在手里，后面不再重复触碰 getter。
 */
function readMember(value: unknown, key: string): unknown {
  let result: unknown;
  if (isObject(value)) {
    try {
      result = value[key];
    } catch {
      result = undefined;
    }
  }
  return result;
}

/** 诊断只放一行可读原因；不能 String 的值（例如无原型对象）退成固定文本。 */
function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  try {
    return String(error);
  } catch {
    return "unknown error";
  }
}

/**
 * 把 chunk 的导出面收成入口认识的三件东西。
 *
 * 只要求 `mountChart`：主图是这条 chunk 的存在理由；`mountPie` 是同一趟下载里的可选能力。
 * 两者都抓成函数并连同接收者返回，后续不再重复读属性。
 */
function chartModuleOf(loaded: unknown): LoadedChartModule | undefined {
  let result: LoadedChartModule | undefined;
  const receiver = readMember(loaded, "chartModule");
  if (isObject(receiver)) {
    const mountChart = readMember(receiver, "mountChart");
    if (isFunction(mountChart)) {
      const mountPie = readMember(receiver, "mountPie");
      result = {
        receiver,
        mountChart,
        mountPie: isFunction(mountPie) ? mountPie : undefined,
      };
    }
  }
  return result;
}

/**
 * 建一个图表模块加载器。
 *
 * **只缓存成功**。第一版连失败也缓存，于是一条 404 会让图表在整个会话里再也画不出来——而
 * 它可能只是那次请求抢在宿主模块表就绪之前，或者用户重载页面之后 chunk 已经在了。失败后
 * 清掉缓存，下一次挂载再试一趟；每趟失败都留一行诊断（否则「图一直不出来」没有任何线索）。
 *
 * `load` 由入口用字面量 `require.async("./client.insights-echarts.js")` 提供；工厂本身
 * 不认识宿主，测试可以用假函数直接驱动。
 * @param load - 拉取 chunk 的函数
 * @returns 加载器与两项能力标记
 */
export function createChartLoader(load: () => Promise<unknown>): ChartLoader {
  let loading: Promise<LoadedChartModule | undefined> | undefined;
  let loaded = false;
  let pieLoaded = false;

  async function loadOnce(): Promise<LoadedChartModule | undefined> {
    let result: LoadedChartModule | undefined;
    try {
      const module = chartModuleOf(await load());
      if (module === undefined) {
        // chunk 到了、导出面却不认识：入口与 chunk 版本错配。这一条也该说出来，它和 404 的
        // 修法完全不同（一个是打包漏件，一个是重装）。
        console.warn("[rtk] chart chunk loaded but does not export mountChart (version mismatch?)");
      }
      result = module;
    } catch (error) {
      // 加载失败只报这一条。上面那条是「chunk 到了但导出面不认识」，不能拿来解释 404。
      console.warn(`[rtk] chart chunk did not load: ${errorText(error)}`);
    }
    return result;
  }

  async function loadChartModule(): Promise<LoadedChartModule | undefined> {
    const pending = loading ?? loadOnce();
    loading = pending;
    let module: LoadedChartModule | undefined;
    try {
      module = await pending;
    } catch (error) {
      // `loadOnce` 自己会吞掉 require 失败；这里兜住它之外抛出的那一段（例如它的
      // console.warn 被宿主替换成会抛的实现）。不把 rejected 的 Promise 留在 `loading`
      // 里，否则之后每一次挂载都会在同一处再抛一次。
      if (loading === pending) {
        loading = undefined;
      }
      throw error;
    }
    if (module === undefined) {
      // 失败不留缓存：把这一趟清掉，下一次挂载重新试。并发等待同一趟的调用者看到
      // `loading` 已经不是自己那一份时不再重复清，避免把别人新发起的一趟抹掉。
      if (loading === pending) {
        loading = undefined;
      }
    } else {
      loaded = true;
      pieLoaded = module.mountPie !== undefined;
    }
    return module;
  }

  return {
    loadChartModule,
    chartModuleLoaded: () => loaded,
    chartPieLoaded: () => pieLoaded,
  };
}

/**
 * 入口那一份加载器。
 *
 * 这串必须写成**字面量**：构建期与宿主比的都是字面量原文，模板串插值不算引用。
 */
const chartLoader = createChartLoader(() => require.async("./client.insights-echarts.js"));
const { loadChartModule, chartModuleLoaded, chartPieLoaded } = chartLoader;

/** 取图表模块；成功之后只发一趟请求，失败则下次重试。 */
export { loadChartModule };

/** 主图模块是否已经成功加载过（`false` 时下一次挂载还会再请求一趟）。 */
export { chartModuleLoaded };

/** 饼图能力是否随已加载的 chunk 一起可用。 */
export { chartPieLoaded };

interface CapturedHandle {
  readonly handle: ChartHandle | undefined;
  readonly dispose: (() => void) | undefined;
}

/**
 * 把挂载结果抓成入口自己的句柄。
 *
 * 只读一次 `update` / `resize` / `dispose`：getter 抛错按缺失处理，缺少 `update` 的半句柄
 * 仍然保留可回收的 `dispose`。返回的句柄把方法调用绑回原对象，因此跨版本 chunk 即使把
 * 这些函数写成依赖 `this` 的方法也能工作。
 * @param value - `mount` 的返回值（形状未核）
 * @returns 可用句柄与回收函数
 */
function captureHandle(value: unknown): CapturedHandle {
  if (!isObject(value)) {
    return { handle: undefined, dispose: undefined };
  }
  const update = readMember(value, "update");
  const resize = readMember(value, "resize");
  const dispose = readMember(value, "dispose");
  const disposeFn = isFunction(dispose)
    ? (): void => {
        dispose.call(value);
      }
    : undefined;
  if (!isFunction(update) || !isFunction(resize) || disposeFn === undefined) {
    return { handle: undefined, dispose: disposeFn };
  }
  const handle: ChartHandle = {
    update: (next) => {
      update.call(value, next);
    },
    resize: () => {
      resize.call(value);
    },
    dispose: disposeFn,
  };
  return { handle, dispose: disposeFn };
}

/** 回收半成品；失败不比泄漏更响。 */
function releaseCaptured(captured: CapturedHandle): void {
  try {
    captured.dispose?.();
  } catch {
    // 回收失败不该比泄漏更响。
  }
}

/** 缺饼图只提醒一次；同一个模块反复挂载时不要刷屏。 */
const warnedPieModules = new WeakSet<LoadedChartModule>();

function warnMissingPie(module: LoadedChartModule): void {
  if (warnedPieModules.has(module)) {
    return;
  }
  warnedPieModules.add(module);
  console.warn("[rtk] chart chunk loaded but does not export mountPie (version mismatch?)");
}

/** 挂载选项：取消信号与可替换的加载器（测试注入）。 */
export interface ChartMountOptions {
  readonly signal?: AbortSignal;
  readonly loader?: ChartModuleLoader;
}

/** 取消只在明确提供且已触发时生效。 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * 等一个加载 Promise，但取消时立刻收手。
 *
 * **不取消共享加载本身**：`loadChartModule` 的 Promise 可能还有别的图表在等，取消的只是
 * 「本次挂载还要不要等它」。这样卸载时 runtime 不会被一条永远不回来的 chunk 请求卡住。
 */
async function untilAborted<Value>(
  promise: Promise<Value>,
  signal: AbortSignal | undefined,
): Promise<Value | undefined> {
  let result: Value | undefined;
  if (signal === undefined) {
    result = await promise;
  } else if (signal.aborted) {
    result = undefined;
  } else {
    const abortSignal = signal;
    const deferred = Promise.withResolvers<Value | undefined>();
    const listener: { onAbort?: () => void } = {};
    let settled = false;
    const settle = (value: Value | undefined): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (listener.onAbort !== undefined) {
        abortSignal.removeEventListener("abort", listener.onAbort);
      }
      deferred.resolve(value);
    };
    listener.onAbort = () => {
      settle(undefined);
    };
    abortSignal.addEventListener("abort", listener.onAbort, { once: true });
    void (async () => {
      try {
        settle(await promise);
      } catch (error) {
        settled = true;
        if (listener.onAbort !== undefined) {
          abortSignal.removeEventListener("abort", listener.onAbort);
        }
        deferred.reject(error);
      }
    })();
    result = await deferred.promise;
  }
  return result;
}

/** 拉模块；失败交给调用方按「这次没图」处理。 */
async function loadSafely(loader: ChartModuleLoader): Promise<LoadedChartModule | undefined> {
  let result: LoadedChartModule | undefined;
  try {
    result = await loader.loadChartModule();
  } catch {
    result = undefined;
  }
  return result;
}

/**
 * 调用 chunk 的挂载函数并收成句柄。
 *
 * 调用后、接管前都再看一次取消信号；`mount` 若返回 Promise，`await` 会等它落地再判断。
 * 形状不对或已取消时先尽力回收，避免把 canvas 留在容器里。
 */
async function drawWith(
  module: LoadedChartModule | undefined,
  mount: ChartFunction | undefined,
  container: HTMLElement,
  spec: ChartInput,
  signal: AbortSignal | undefined,
): Promise<ChartHandle | undefined> {
  let result: ChartHandle | undefined;
  if (!isAborted(signal) && module !== undefined && mount !== undefined) {
    let drawn: unknown;
    try {
      drawn = await mount.call(module.receiver, container, spec);
    } catch {
      // 画图失败与加载失败同一个口径：不让它把整页带走。
      drawn = undefined;
    }
    const captured = captureHandle(drawn);
    if (!isAborted(signal) && captured.handle !== undefined) {
      result = captured.handle;
    } else {
      releaseCaptured(captured);
    }
  }
  return result;
}

/**
 * 把一个容器变成图表。
 *
 * 返回 `undefined` 表示这次没画成，调用方应保留占位（表格与数字本身不依赖它）。
 * `signal` 在等待 chunk 与等待异步挂载两个边界上各查一次：卸载/换容器/换规格之后，
 * 本次挂载不再调用 chunk 的 `mount`，已经建出来的句柄也会被拆掉。
 * 画完一定要在卸载时 `dispose`：ECharts 会往容器里塞 canvas。
 *
 * **形状不对时也得收**：chunk 与入口各自构建，版本错配时 `mount` 可能返回一个没有 `update`
 * 的半个句柄。那种情况下 canvas **已经建出来了**，直接 `return undefined`
 * 会把它永远留在页面上（每切一次页签多一份）。所以先尽力调它的 `dispose`，再判定失败。
 * @param container - 图表容器
 * @param spec - 要画的规格
 * @param options - 取消信号与加载器
 * @returns 句柄；没画成时 `undefined`
 */
export async function mountChartIn(
  container: HTMLElement,
  spec: ChartSpec,
  options: ChartMountOptions = {},
): Promise<ChartHandle | undefined> {
  const { signal, loader = chartLoader } = options;
  let result: ChartHandle | undefined;
  if (!isAborted(signal)) {
    const module = await untilAborted(loadSafely(loader), signal);
    result = await drawWith(module, module?.mountChart, container, spec, signal);
  }
  return result;
}

/**
 * 把一个容器变成饼图。与 `mountChartIn` 同一套失败口径：画不出来就退 `undefined`，
 * 页面保留卡片头与下方全量表，不因为附加图形失败而整块消失。
 * 只在 chunk 确实导出 `mountPie` 时才报「缺 mountPie」；加载失败不冒充能力缺失。
 * @param container - 图表容器
 * @param spec - 饼图规格
 * @param options - 取消信号与加载器
 * @returns 句柄；没画成时 `undefined`
 */
export async function mountPieIn(
  container: HTMLElement,
  spec: PieSpec,
  options: ChartMountOptions = {},
): Promise<ChartHandle | undefined> {
  const { signal, loader = chartLoader } = options;
  let result: ChartHandle | undefined;
  if (!isAborted(signal)) {
    const module = await untilAborted(loadSafely(loader), signal);
    if (module !== undefined && module.mountPie === undefined) {
      warnMissingPie(module);
    }
    result = await drawWith(module, module?.mountPie, container, spec, signal);
  }
  return result;
}

/** CSS 没定义时的兜底色（与卡片样式里的两支同调）。 */
const FALLBACK_PALETTE: ChartPalette = {
  colors: ["#3b6ef6", "#e08a2e"],
  textColor: "#667085",
  gridColor: "#e4e7ec",
  tooltipBg: "rgba(24,26,32,.94)",
  tooltipText: "#f2f4f7",
};

/** 饼图容器的主色：类别色序列必须从计算样式取，ECharts 不接受 CSS `var()` 字符串。 */
export interface PiePalette {
  readonly colors: readonly string[];
  readonly textColor: string;
  readonly labelColor: string;
  readonly tooltipBg: string;
  readonly tooltipText: string;
  readonly gridColor: string;
  readonly lineColor: string;
  readonly cardColor: string;
  readonly pageColor: string;
  readonly pageInactiveColor: string;
}

const TERTIARY_LABEL = "--dsw-alias-label-tertiary";

const FALLBACK_PIE_COLORS = [
  "#3b6ef6",
  "#8b5cf6",
  "#06b6d4",
  "#e08a2e",
  "#22c55e",
  "#ef4444",
] as const;

/** 饼图最多 40 类；色板固定 40 槽，前 6 槽是宿主语义色，后 34 槽由它们派生。 */
const PIE_COLOR_COUNT = 40;

interface RgbColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
}

const SHORT_HEX = /^#(?<hex>[0-9a-f]{3})$/iu;
const LONG_HEX = /^#(?<hex>[0-9a-f]{6})$/iu;
const RGB_FUNCTION =
  /^rgba?\(\s*(?<red>\d{1,3})\s*,\s*(?<green>\d{1,3})\s*,\s*(?<blue>\d{1,3})\b/iu;

const hasText = (value: string | undefined): value is string =>
  typeof value === "string" && value.length > 0;

/** 只认当前 token 会给出的 hex / rgb / rgba；别的写法原样保留，不猜。 */
function parseRgbColor(value: string): RgbColor | undefined {
  const text = value.trim();
  let result: RgbColor | undefined;
  const short = SHORT_HEX.exec(text);
  const shortHex = short?.groups?.["hex"];
  if (hasText(shortHex)) {
    const [first, second, third] = shortHex;
    result = {
      red: Number.parseInt(`${first ?? "0"}${first ?? "0"}`, 16),
      green: Number.parseInt(`${second ?? "0"}${second ?? "0"}`, 16),
      blue: Number.parseInt(`${third ?? "0"}${third ?? "0"}`, 16),
    };
  } else {
    const long = LONG_HEX.exec(text);
    const longHex = long?.groups?.["hex"];
    if (hasText(longHex)) {
      result = {
        red: Number.parseInt(longHex.slice(0, 2), 16),
        green: Number.parseInt(longHex.slice(2, 4), 16),
        blue: Number.parseInt(longHex.slice(4, 6), 16),
      };
    } else {
      const fn = RGB_FUNCTION.exec(text);
      if (fn?.groups) {
        result = {
          red: Number(fn.groups["red"]),
          green: Number(fn.groups["green"]),
          blue: Number(fn.groups["blue"]),
        };
      }
    }
  }
  return result;
}

const hexByte = (value: number): string =>
  Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");

/** 向白/黑混一档；解不出的颜色原样返回，宁可不派生也不猜。 */
function mixColor(value: string, target: "white" | "black", amount: number): string {
  const rgb = parseRgbColor(value);
  if (rgb === undefined) {
    return value;
  }
  const end = target === "white" ? 255 : 0;
  const channel = (start: number): number => start + (end - start) * amount;
  return `#${hexByte(channel(rgb.red))}${hexByte(channel(rgb.green))}${hexByte(channel(rgb.blue))}`;
}

/**
 * 把宿主 6 个分类色扩成 40 槽：同一色相向白/黑各走三档，不引入新的色相。
 *
 * 7 类以后不再回环到第 1 色；40 类时每个索引都有独立值。深浅档都从当前主题的宿主色读，
 * 因此浅色/深色切换时底六色跟着变，派生档也一起变。
 */
function pieColorsOf(base: readonly string[]): string[] {
  const shifts = [
    { amount: 0, target: "white" },
    { amount: 0.1, target: "white" },
    { amount: 0.1, target: "black" },
    { amount: 0.2, target: "white" },
    { amount: 0.2, target: "black" },
    { amount: 0.3, target: "white" },
    { amount: 0.3, target: "black" },
  ] as const;
  const colors: string[] = [];
  for (const shift of shifts) {
    for (const value of base) {
      if (colors.length === PIE_COLOR_COUNT) {
        return colors;
      }
      colors.push(shift.amount === 0 ? value : mixColor(value, shift.target, shift.amount));
    }
  }
  return colors;
}

/** 计算样式里本文件用到的那一位；不依赖 DOM lib 的 `CSSStyleDeclaration`。 */
interface ComputedStyle {
  readonly getPropertyValue: unknown;
}

const isComputedStyle = (value: unknown): value is ComputedStyle =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "getPropertyValue") === "function";

/**
 * 读容器的计算样式；无 DOM/iframe/测试环境里 `getComputedStyle` 缺失或抛错时返回 undefined。
 * @param container - 图表容器
 * @returns 计算样式；取不到时 undefined
 */
function computedStyleOf(container: HTMLElement): ComputedStyle | undefined {
  let result: ComputedStyle | undefined;
  try {
    const getComputedStyle = Reflect.get(globalThis, "getComputedStyle");
    if (typeof getComputedStyle === "function") {
      const style = Reflect.apply(getComputedStyle, globalThis, [container]);
      if (isComputedStyle(style)) {
        result = style;
      }
    }
  } catch {
    result = undefined;
  }
  return result;
}

/**
 * 读一个 CSS 变量；样式对象取不到、读取抛错时退兜底色。非空值按浏览器计算样式原样交给
 * ECharts；当前 token 是 hex/rgba，若未来改成 `color-mix()`/`oklch()` 需要另测。
 */
function readCssValue(style: ComputedStyle | undefined, name: string, fallback: string): string {
  let result = fallback;
  if (style !== undefined) {
    try {
      const getter = style.getPropertyValue;
      if (typeof getter === "function") {
        const value: unknown = Reflect.apply(getter, style, [name]);
        if (typeof value === "string" && value.trim() !== "") {
          result = value.trim();
        }
      }
    } catch {
      result = fallback;
    }
  }
  return result;
}

/** 读饼图主题色；取不到的位逐枚落兜底色，不整组放弃。 */
export function piePaletteOf(container: HTMLElement): PiePalette {
  const style = computedStyleOf(container);
  const read = (name: string, fallback: string): string => readCssValue(style, name, fallback);
  const categoryNames = [
    "--dsw-alias-state-business-primary",
    "--dsw-alias-chart-tools",
    "--dsw-alias-chart-messages",
    "--dsw-alias-state-warn-primary",
    "--dsw-alias-state-success-secondary",
    "--dsw-alias-state-error-secondary",
  ] as const;
  const baseColors = categoryNames.map((name, index) =>
    read(name, FALLBACK_PIE_COLORS[index] ?? "#3b6ef6"),
  );
  return {
    colors: pieColorsOf(baseColors),
    // 图例与片外标签都取 --t2（label-secondary）；引导线取 label-tertiary。设计稿
    // `renderPie()` 的 `label.color` 就是 `cssVar('--t2')`，三档分开读，不能共用
    // --rtkc-chart-text（主图轴字是 --t3）。
    textColor: read("--dsw-alias-label-secondary", FALLBACK_PALETTE.textColor),
    labelColor: read("--dsw-alias-label-secondary", FALLBACK_PALETTE.textColor),
    tooltipBg: read("--rtkc-chart-tooltip-bg", FALLBACK_PALETTE.tooltipBg),
    tooltipText: read("--rtkc-chart-tooltip-text", FALLBACK_PALETTE.tooltipText),
    gridColor: read("--rtkc-chart-grid", FALLBACK_PALETTE.gridColor),
    lineColor: read(TERTIARY_LABEL, FALLBACK_PALETTE.textColor),
    cardColor: read("--rtkc-surface", "#1c1d20"),
    pageColor: read("--dsw-alias-state-business-primary", FALLBACK_PIE_COLORS[0]),
    pageInactiveColor: read(TERTIARY_LABEL, FALLBACK_PALETTE.textColor),
  };
}

/** 主题相关的取色：从容器的计算样式里读，chunk 不认识本包的 CSS 变量。 */
export interface ChartPalette {
  readonly colors: readonly [string, string];
  readonly textColor: string;
  readonly gridColor: string;
  readonly tooltipBg: string;
  readonly tooltipText: string;
}

/** 从容器读主题色；读不到就给兜底色，绝不抛。 */
export function paletteOf(container: HTMLElement): ChartPalette {
  const style = computedStyleOf(container);
  const read = (name: string, fallback: string): string => readCssValue(style, name, fallback);
  return {
    colors: [
      read("--rtkc-chart-bar", FALLBACK_PALETTE.colors[0]),
      read("--rtkc-chart-line", FALLBACK_PALETTE.colors[1]),
    ],
    textColor: read("--rtkc-chart-text", FALLBACK_PALETTE.textColor),
    gridColor: read("--rtkc-chart-grid", FALLBACK_PALETTE.gridColor),
    tooltipBg: read("--rtkc-chart-tooltip-bg", FALLBACK_PALETTE.tooltipBg),
    tooltipText: read("--rtkc-chart-tooltip-text", FALLBACK_PALETTE.tooltipText),
  };
}
