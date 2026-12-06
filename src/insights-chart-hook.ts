// 图表容器的 React 绑定：卡片上的两柱图与 Insights 页的组合图共用这一段。
//
// 两处都要的东西只有三件——一个 ref 回调、一次挂载/更新、卸载时 dispose。写两份的后果不是
// 体积，而是**只有一份会跟着 ECharts 的生命周期改**：漏 dispose 的那一份会往 window 上多挂
// 一个 resize 监听，而这只在切换页面许多次之后才看得出来。
//
// chunk 是异步来的（第一次真要画图才请求 `client.insights-echarts.js`），所以挂载要 await；
// 期间容器是空的，但那一段只有几十毫秒，不做骨架屏。
//
// 并发规则已经收进 `./insights-chart-lifecycle.ts`：同一容器同时最多一趟挂载，任何 await
// 之后重新读最新意图，结果只报给仍然有效的那一屏。这个文件只做三件事：把 ref 上的真实节点
// 交给运行时、把 spec / 生命周期 / 主题变化转成运行时的请求、把尺寸观察接到当前节点上。
//
// 为什么挂载不能继续只依赖 `[spec]`：容器是 ref 回调给的，ref 换节点、条件渲染后重新出现、
// 或 StrictMode 解绑重绑，都不会让 `spec` 变。用 `spec` 间接触发重挂，上述任一条都会留下
// 空白容器；反过来，`spec` 变成 undefined 时若直接早退，调用方保留容器就永远撤不掉旧图。
import { useCallback, useEffect, useRef, useState } from "react";

import type { ChartHandle, ChartInput } from "./insights-chart-spec.ts";
import { createChartRuntime } from "./insights-chart-lifecycle.ts";
import type { ChartRuntime } from "./insights-chart-lifecycle.ts";
import { mountChartIn, mountPieIn, paletteOf, piePaletteOf } from "./insights-chart.ts";

/**
 * 把主题色叠进规格。
 *
 * `colors` / `textColor` / `gridColor` 由调用方留空（它拿不到容器的计算样式），所以**每一条**
 * 下沉到 ECharts 的路径都要先过这一步。只在首次挂载时叠、更新时把原规格原样递下去，表现是
 * 切一次页签图表就从本包配色跳回 ECharts 自带调色板——实测就是这样丢掉线色的。
 * @param node - 图表容器（取色从这里读）
 * @param spec - 调用方给的规格
 * @returns 叠好主题色的规格
 */
function themedOf(node: HTMLElement, spec: ChartInput): ChartInput {
  if (spec.kind === "pie") {
    const palette = piePaletteOf(node);
    return {
      ...spec,
      colors: palette.colors,
      textColor: palette.textColor,
      labelColor: palette.labelColor,
      tooltipBg: palette.tooltipBg,
      tooltipText: palette.tooltipText,
      gridColor: palette.gridColor,
      lineColor: palette.lineColor,
      cardColor: palette.cardColor,
      pageColor: palette.pageColor,
      pageInactiveColor: palette.pageInactiveColor,
    };
  }
  const palette = paletteOf(node);
  return {
    ...spec,
    colors: palette.colors,
    textColor: palette.textColor,
    gridColor: palette.gridColor,
    tooltipBg: palette.tooltipBg,
    tooltipText: palette.tooltipText,
  };
}

/** 两种图走同一条挂载管线，只有 chunk 内的装配函数不同。 */
async function mountIn(
  node: HTMLElement,
  spec: ChartInput,
  signal: AbortSignal,
): Promise<ChartHandle | undefined> {
  return spec.kind === "pie"
    ? mountPieIn(node, spec, { signal })
    : mountChartIn(node, spec, { signal });
}

/** 日志里只放一行可读的原因；未知对象不直接 String（那会变成 `[object Object]`）。 */
export function errorText(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  return "unknown error";
}

/** 运行时把失败回报给 React；这里只保留一条日志格式，避免每个调用点各写一份。 */
function warnOf(message: string, error: unknown): void {
  // 所有调用点都在 catch 里带着错误进来；`errorText` 负责把未知对象收成一行，
  // 不再为「没有错误」留一条只打半句的分支。
  console.warn(`${message}: ${errorText(error)}`);
}

/**
 * 把一张图挂到调用方给的容器上。
 *
 * 返回的 `containerRef` 要交给 React 的 `ref`（**不是** `useRef` 的 `.current`）：容器是在
 * 渲染之后才存在的，`useEffect` 那一跑必须读得到它。
 *
 * 失败后容器**不摘**：调用方保留节点，等下一次 `spec` 更新（卡片与 Insights 页本来就在轮询）
 * 或在 StrictMode 重绑时自动重试；成功一次就清掉失败标记。若调用方在失败时把节点摘掉，
 * 运行时拿不到新节点，就只能一直等容器回来。
 * @param spec - 要画的图；`undefined` 表示这一屏暂时没有图
 * @returns 容器 ref 与「这次没画成」的标记
 */
export function useChart(spec: ChartInput | undefined): {
  readonly containerRef: (node: HTMLElement | null) => void;
  readonly failed: boolean;
  readonly setLoading: (loading: boolean) => void;
} {
  const [failed, setFailed] = useState(false);
  const observerRef = useRef<ResizeObserver | undefined>(undefined);
  const runtimeRef = useRef<ChartRuntime<HTMLElement> | null>(null);
  const runtime =
    runtimeRef.current ??
    createChartRuntime<HTMLElement>(
      {
        mount: mountIn,
        theme: themedOf,
        report: (didFail) => {
          setFailed((current) => (current === didFail ? current : didFail));
        },
        warn: warnOf,
      },
      spec,
    );
  runtimeRef.current ??= runtime;

  /**
   * 让尺寸观察跟着运行时的当前节点走。`ResizeObserver` 在 ref 回调里构造，不在挂载的
   * try/catch 保护范围内，所以这里自己兜：目标环境缺这个 API 时退化成只看 window resize
   * （ECharts canvas 自己会监听），构造或 observe 抛错也不该让整张卡片挂掉。
   */
  const syncSize = useCallback((): void => {
    const { node } = runtime;
    observerRef.current?.disconnect();
    if (node === undefined || typeof ResizeObserver !== "function") {
      observerRef.current = undefined;
      return;
    }
    try {
      observerRef.current ??= new ResizeObserver(() => {
        runtime.resize();
      });
      observerRef.current.observe(node);
    } catch (error) {
      // gates-allow: 观察器装不上就退回不跟随尺寸；effect 回调没有可返回的结果
      observerRef.current = undefined;
      warnOf("[rtk] cannot observe the chart size", error);
    }
  }, [runtime]);

  const containerRef = useCallback(
    (node: HTMLElement | null): void => {
      // 实际绑定的节点就是挂载输入：换节点会 dispose 旧图并请求新图，节点晚于 effect
      // 出现也会在这里补上请求，不依赖 `spec` 是否变化。
      runtime.bind(node);
      syncSize();
    },
    [runtime, syncSize],
  );

  // 生命周期只负责「在场 / 离场」。StrictMode 会成对重放这一对，运行时按 activate 次数
  // 只认最后一次意图，不会因为重放多挂一趟。
  useEffect(() => {
    runtime.activate();
    syncSize();
    return () => {
      runtime.deactivate();
      observerRef.current?.disconnect();
      observerRef.current = undefined;
    };
  }, [runtime, syncSize]);

  useEffect(() => {
    runtime.setSpec(spec);
  }, [runtime, spec]);

  // 主题切换：宿主只改 `body` 上的属性，本组件不会重渲染。观察那一处属性，让运行时用
  // **最新**规格重新取色；这里不保存 themed 快照，等待挂载的调用也不会回放旧配色。
  useEffect(() => {
    const observer = new MutationObserver(() => {
      runtime.request();
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-ds-dark-theme", "class", "style"],
    });
    return () => {
      observer.disconnect();
    };
  }, [runtime]);

  // 切换窗口时由调用方打开；句柄还没挂上时运行时先记住，挂上那一刻补.
  const setLoading = useCallback(
    (loading: boolean): void => {
      runtime.setLoading(loading);
    },
    [runtime],
  );

  return { containerRef, failed, setLoading };
}
