// 图表主题的唯一真源：token 文本在这里，页面 CSS 与入口侧兜底都读这一份。
//
// 为什么单独一处：ECharts 只吃具体色值（不认 `var()`），没有计算样式时（jsdom、样式表
// 未注入）必须有一份默认值；这份默认值与页面里的 `:root` / `body` 定义同源，才不会出现
// 「图表里的橙」与「CSS 里的橙」两个值。浏览器内仍优先 `getComputedStyle`，这里的默认值
// 只服务取不到样式的那条降级路径。
export const INSIGHTS_THEME_CSS = [
  ":root{--rtkc-chart-bar:#3b6ef6;--rtkc-chart-line:#b45309;--rtkc-chart-text:#667085;--rtkc-chart-grid:rgba(0,0,0,.12);--rtkc-chart-tooltip-bg:#fff;--rtkc-chart-tooltip-text:#1c1d22;--rtkc-chart-cat-1:#3b6ef6;--rtkc-chart-cat-2:#8b5cf6;--rtkc-chart-cat-3:#06b6d4;--rtkc-chart-cat-4:#e08a2e;--rtkc-chart-cat-5:#22c55e;--rtkc-chart-cat-6:#ef4444;--rtkc-gap:12px}",
  "body{--rtkc-surface:var(--dsu-surface,#fff);--rtkc-tile:var(--dsu-tile,#f5f5f5);--rtkc-line:var(--dsu-line,rgba(0,0,0,.12));--rtkc-hover:var(--dsu-hover,rgba(0,0,0,.06));--rtkc-raised:var(--dsu-surface,#fff);--rtkc-chart-bar:var(--dsw-alias-state-business-primary,#3b6ef6);--rtkc-chart-line:#b45309;--rtkc-chart-text:var(--dsu-chart-text,#65676b);--rtkc-chart-grid:rgba(0,0,0,.12);--rtkc-chart-tooltip-bg:var(--dsu-tip-surface,#fff);--rtkc-chart-tooltip-text:var(--dsu-tip-ink,#1c1d22)}",
  "body[data-ds-dark-theme]{--rtkc-chart-line:#f59e0b;--rtkc-chart-grid:rgba(255,255,255,.12);--rtkc-chart-tooltip-bg:var(--dsu-tip-surface,#2c2c2e);--rtkc-chart-tooltip-text:var(--dsu-tip-ink,#fff)}",
].join("\n");

/** 把 `var()` 链拆到最后一个具体值；拆不出具体值时返回 `undefined`。 */
/** 纯解析函数：把 `var()` 链拆到具体值。导出只为单测直接覆盖兜底分支。 */
export function concreteOf(value: string): string | undefined {
  const text = value.trim();
  let result: string | undefined = text;
  if (text.startsWith("var(") && text.endsWith(")")) {
    const inner = text.slice("var(".length, -1);
    const comma = inner.indexOf(",");
    const fallback = comma === -1 ? "" : inner.slice(comma + 1).trim();
    result = fallback.length === 0 ? undefined : concreteOf(fallback);
  }
  return result;
}

/** 一份 `--name: value` 声明；值在 `;` / `}` 前截止。 */
const DECLARATION = /--[a-z0-9-]+:[^;{}]+/giu;

const DECLARED = new Map<string, string | undefined>();
for (const match of INSIGHTS_THEME_CSS.matchAll(DECLARATION)) {
  const [declaration] = match;
  const colon = declaration.indexOf(":");
  const name = declaration.slice(2, colon).trim();
  const value = declaration.slice(colon + 1).trim();
  // 先出现的是浅色基线；深色覆盖在同一份文本里排在后面，兜底只取基线。
  // 解析不出具体值的声明也写进表（值为 undefined），由 `themeDefault` 统一退 transparent。
  if (!DECLARED.has(name)) {
    DECLARED.set(name, concreteOf(value));
  }
}

/**
 * 取一个 token 的浅色基线值，供 ECharts 在没有计算样式时使用。
 * @param name - 不带 `--` 前缀的 token 名（如 `rtkc-chart-bar`）
 * @returns 具体色值；未知 token 返回 `transparent`，不抛
 */
export function themeDefault(name: string): string {
  return DECLARED.get(name) ?? "transparent";
}
