// 图表取色：浏览器里读容器的计算样式，没有 DOM / 取值失败时退到同一份 CSS 基线。
// 这些分支决定深色主题与 iframe 里图表的颜色，不能靠 ECharts 自己兜底。
import { afterEach, describe, expect, it, vi } from "vitest";

import { paletteOf, piePaletteOf } from "../src/insights-chart.ts";

const NODE = {} as HTMLElement;

function styleOf(values: Record<string, string>): { getPropertyValue: (name: string) => string } {
  return {
    getPropertyValue: (name) => values[name] ?? "",
  };
}

describe("图表取色", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("paletteOf", () => {
    it("没有 getComputedStyle 时用基线值", () => {
      vi.stubGlobal("getComputedStyle", undefined);

      expect(paletteOf(NODE)).toStrictEqual({
        colors: ["#3b6ef6", "#b45309"],
        textColor: "#667085",
        gridColor: "rgba(0,0,0,.12)",
        tooltipBg: "#fff",
        tooltipText: "#1c1d22",
      });
    });

    it("读到容器变量时原样采用，空值仍落兜底", () => {
      vi.stubGlobal("getComputedStyle", () =>
        styleOf({
          "--rtkc-chart-bar": "#123456",
          "--rtkc-chart-line": "  #abcdef  ",
          "--rtkc-chart-grid": "#eeeeee",
        }),
      );
      const palette = paletteOf(NODE);

      expect(palette.colors).toStrictEqual(["#123456", "#abcdef"]);
      expect(palette.gridColor).toBe("#eeeeee");
      expect(palette.tooltipBg).toBe("#fff");
    });

    it("getComputedStyle 抛错时整组落兜底，不把页面打挂", () => {
      vi.stubGlobal("getComputedStyle", () => {
        throw new Error("iframe denied");
      });

      expect(paletteOf(NODE).colors).toStrictEqual(["#3b6ef6", "#b45309"]);
    });

    it("单个变量读取抛错只影响那一位", () => {
      vi.stubGlobal("getComputedStyle", () => ({
        getPropertyValue: (name: string) => {
          if (name === "--rtkc-chart-bar") {
            throw new Error("denied");
          }
          return "#222222";
        },
      }));
      const palette = paletteOf(NODE);

      expect(palette.colors[0]).toBe("#3b6ef6");
      expect(palette.colors[1]).toBe("#222222");
    });
  });

  describe("piePaletteOf", () => {
    it("六个基色扩成四十槽，非 hex 原样保留", () => {
      vi.stubGlobal("getComputedStyle", () =>
        styleOf({
          "--dsw-alias-state-business-primary": "#abc",
          "--dsw-alias-chart-tools": "rgb(1, 2, 3)",
          "--dsw-alias-chart-messages": "not-a-color",
          "--dsw-alias-state-warn-primary": "#123456",
          "--dsw-alias-state-success-secondary": "#abcdef",
          "--dsw-alias-state-error-secondary": "#000",
        }),
      );
      const palette = piePaletteOf(NODE);

      expect(palette.colors).toHaveLength(40);
      expect(palette.colors[0]).toBe("#abc");
      expect(palette.colors[2]).toBe("not-a-color");
      expect(new Set(palette.colors).size).toBeGreaterThan(6);
      expect(palette.tooltipBg).toBe("#fff");
      expect(palette.pageColor).toBe("#abc");
    });

    it("没有计算样式时四十槽仍齐全", () => {
      vi.stubGlobal("getComputedStyle", undefined);
      const palette = piePaletteOf(NODE);

      expect(palette.colors).toHaveLength(40);
      expect(palette.colors.every((color) => color.length > 0)).toBe(true);
    });
  });
});
