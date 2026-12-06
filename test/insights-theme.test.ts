// 主题兜底解析：ECharts 不认 var()，没有计算样式时必须有一份具体值。
// 这里直接打 concreteOf 的三条兜底支路，它们不会由当前 CSS 文本触发，但解析器是通用的。
import { describe, expect, it } from "vitest";

import { concreteOf, themeDefault } from "../src/insights-theme.ts";

describe("concreteOf", () => {
  it("具体值原样返回", () => {
    expect(concreteOf("#fff")).toBe("#fff");
  });

  it("var() 有 fallback 时取 fallback，嵌套也能拆到底", () => {
    expect(concreteOf("var(--a,#fff)")).toBe("#fff");
    expect(concreteOf("var(--a,var(--b,#123456))")).toBe("#123456");
  });

  it("var() 没有 fallback 或 fallback 为空都返回 undefined", () => {
    expect(concreteOf("var(--a)")).toBeUndefined();
    expect(concreteOf("var(--a,   )")).toBeUndefined();
  });

  it("未知 token 落 transparent，不抛", () => {
    expect(themeDefault("not-a-token")).toBe("transparent");
    expect(themeDefault("rtkc-chart-bar")).toBe("#3b6ef6");
  });
});

describe("themeDefault", () => {
  it("已知 token 给具体值，未知 token 退 transparent", () => {
    expect(themeDefault("rtkc-chart-bar")).not.toBe("transparent");
    expect(themeDefault("no-such-token")).toBe("transparent");
  });
});
