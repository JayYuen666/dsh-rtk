// src/insights-tables.ts 的组件边界回归：这里只验服务端能直接看到的 DOM 形状与文案，
// 不重复验 shared DataTable 自己的行宽/浮层行为（那在 shared 仓有单测）。
import assert from "node:assert/strict";
import { createElement } from "react";
import { createRequire } from "node:module";
import { describe, it } from "vitest";
import type { CommandRow, FilterRow, SkipReasonRow, WorkdirRow } from "../lib/insights-shape.ts";
import {
  CommandTable,
  FilterTable,
  ReasonsTable,
  Suggestions,
  WorkdirTable,
  pieSlicesOf,
  pieSpecOf,
} from "../src/insights-tables.ts";
import { UI_MESSAGES } from "../src/ui-messages.ts";
import type { Translate } from "../src/ui-messages.ts";
import { CARD_CSS } from "../src/client-styles.ts";

const CARGO_TEST = "cargo-test";
const TINY_INPUT = "tiny-input";

// 这个仓没有装 `@types/react-dom`；按运行时取官方服务端渲染器，不为了一个测试改依赖。
const { renderToStaticMarkup } = createRequire(import.meta.url)("react-dom/server") as {
  renderToStaticMarkup: (element: unknown) => string;
};

/** 用真实中文模板渲染，断言的是用户真正看到的那句话，而不是 key 本身。 */
const t = ((key: keyof typeof UI_MESSAGES.zh, values?: Record<string, string | number>) =>
  UI_MESSAGES.zh[key].replaceAll(/\{(?<name>\w+)\}/gu, (_match, name: string) =>
    String(values?.[name] ?? `{${name}}`),
  )) as Translate;

const commandRow = (family: string, overrides: Partial<CommandRow> = {}): CommandRow => ({
  family,
  commands: 3,
  attempts: 3,
  compressed: 3,
  originalTokens: 1000,
  compressedTokens: 500,
  savedTokens: 500,
  savingsPct: 50,
  coveragePct: 30,
  latencyAvgMs: 12,
  lastUsedAt: null,
  ...overrides,
});

const filterRow = (name: string): FilterRow => ({
  name,
  commands: 3,
  attempts: 3,
  compressed: 3,
  originalTokens: 1000,
  compressedTokens: 500,
  savedTokens: 500,
  savingsPct: 50,
  coveragePct: 30,
  latencyAvgMs: 12,
  lastUsedAt: null,
});

const markup = (element: unknown): string => renderToStaticMarkup(element);

describe("命令族表的展开语义", () => {
  it("超过首屏上限时给出带 aria 关联的展开按钮与表名", () => {
    const rows = Array.from({ length: 13 }, (_unused, index) =>
      commandRow(`family-${String(index)}`),
    );
    const html = markup(createElement(CommandTable, { t, form: "pipe", rows }));

    assert.match(html, /<caption class="dsu-srOnly">命令族排行<\/caption>/u);
    assert.match(html, /aria-expanded="false"/u);
    const target = /aria-controls="(?<id>[^"]+)"/u.exec(html)?.groups?.["id"];
    assert.ok(target !== undefined && target.length > 0, "按钮没有 aria-controls");
    assert.ok(html.includes(`id="${target}"`), "aria-controls 指向的节点不存在");
  });
});

describe("按目录表的表名", () => {
  const rows: readonly WorkdirRow[] = [
    { path: "/repo/app", commands: 2, savedTokens: 30, savingsPct: 15 },
  ];

  it("prefix 的表名说改写次数", () => {
    const html = markup(createElement(WorkdirTable, { t, form: "prefix", rows }));
    assert.match(html, /按目录改写次数完整表/u);
  });

  it("pipe 的表名说压缩次数，不沿用改写文案", () => {
    const html = markup(createElement(WorkdirTable, { t, form: "pipe", rows }));
    assert.match(html, /按目录压缩次数完整表/u);
  });

  it("负节省量也带底注", () => {
    const negative: readonly WorkdirRow[] = [
      { path: "/repo/app", commands: 2, savedTokens: -20, savingsPct: -10 },
    ];
    const html = markup(createElement(WorkdirTable, { t, form: "pipe", rows: negative }));
    assert.match(html, /负值表示改写后输出反而变长/u);
  });
});

describe("过滤器表的覆盖率列", () => {
  const rows = [filterRow(CARGO_TEST)];

  it("pipe 形态画覆盖率列", () => {
    const html = markup(createElement(FilterTable, { t, form: "pipe", rows }));
    assert.match(html, />覆盖率</u);
  });

  it("prefix 形态不画覆盖率列（即使调用点传错形态也不画 0%）", () => {
    const html = markup(createElement(FilterTable, { t, form: "prefix", rows }));
    assert.doesNotMatch(html, />覆盖率</u);
  });

  it("负节省量带一句解释，和命令族表用同一个底注", () => {
    const negative = [{ ...filterRow(CARGO_TEST), savedTokens: -20, savingsPct: -10 }];
    const html = markup(createElement(FilterTable, { t, form: "pipe", rows: negative }));
    assert.match(html, /负值表示改写后输出反而变长/u);
  });
});

describe("跳过原因表的零计数边界", () => {
  it("只有 count=0 的行时走空态，不出现 NaN%", () => {
    const rows: readonly SkipReasonRow[] = [{ reason: "zero", count: 0 }];
    const html = markup(createElement(ReasonsTable, { t, rows }));
    assert.match(html, /窗口内没有跳过记录/u);
    assert.doesNotMatch(html, /NaN%/u);
  });

  it("超过 40 类时不再聚合，原样保留每一片", () => {
    const rows: readonly SkipReasonRow[] = Array.from({ length: 41 }, (_unused, index) => ({
      reason: `reason-${String(index)}`,
      count: 41 - index,
    }));

    const slices = pieSlicesOf(rows);

    assert.equal(slices.length, 41);
    assert.deepEqual(
      slices.map((slice) => slice.name),
      rows.map((row) => row.reason),
    );
  });

  it("详情滚动区预留滚动条槽位，短表长表列宽一致", () => {
    // 长表出现纵向滚动条时，滚动条会吃掉 9px 内容宽度，而短表没有这条滚条；
    // 不给滚动条留槽位，同一张表的列宽会在两种状态间跳。
    assert.match(
      CARD_CSS,
      /\.rtkc-details \.dsu-tblWrap\{[^}]*scrollbar-gutter:stable/u,
      "原因表详情区必须预留滚动条槽位",
    );
    // 分隔线画在滚动容器上会被 gutter 拉进轨道，浅色主题还会被 shared 提成 1px。
    assert.doesNotMatch(
      CARD_CSS,
      /\.rtkc-details \.dsu-tblWrap\{[^}]*border-top/u,
      "原因表滚动容器不应再画 border-top",
    );
    assert.match(
      CARD_CSS,
      /\.rtkc-details \.dsu-tblWrap thead th:last-child\{[^}]*box-shadow:9px 0 0 var\(--rtkc-tile\)/u,
      "原因表表头必须用不占布局的阴影补上滚动条槽位",
    );
    assert.match(
      CARD_CSS,
      /\.rtkc-details \.dsu-tblWrap tbody td:last-child\{[^}]*box-shadow:9px 0 0 var\(--rtkc-surface\)/u,
      "原因表行必须用不占布局的阴影补上滚动条槽位",
    );
  });
});

describe("命令表的负节省量", () => {
  it("负节省量也带底注", () => {
    const html = markup(
      createElement(CommandTable, {
        t,
        form: "pipe",
        rows: [
          commandRow("git", {
            savedTokens: -20,
            savingsPct: -10,
          }),
        ],
      }),
    );

    assert.match(html, /负值表示改写后输出反而变长/u);
  });
});

describe("空表与建议区", () => {
  it("命令表没有行时走空态，不画只有表头的空壳", () => {
    const html = markup(createElement(CommandTable, { t, form: "pipe", rows: [] }));
    assert.match(html, /窗口内没有数据/u);
    assert.doesNotMatch(html, /<table/u);
  });

  it("命令表少于首屏上限时没有展开按钮，表脚仍报已展示/共", () => {
    const html = markup(
      createElement(CommandTable, { t, form: "pipe", rows: [commandRow("git")] }),
    );
    assert.match(html, /已展示 1 \/ 共 1/u);
    assert.doesNotMatch(html, /rtkc-expand/u);
  });

  it("建议区空列表给一句「没有建议」，非空列表逐条按语气渲染", () => {
    const empty = markup(createElement(Suggestions, { t, lines: [] }));
    assert.match(empty, /没有需要调整的项/u);

    const html = markup(
      createElement(Suggestions, {
        t,
        lines: [
          {
            key: "a",
            messageKey: "suggestPotentialFilter",
            values: { filter: CARGO_TEST, attempts: 12 },
            tone: "warn",
          },
          {
            key: "b",
            messageKey: "suggestUnusedFilter",
            values: { filter: "rg" },
            tone: "muted",
          },
        ],
      }),
    );
    assert.match(html, /data-tone="warn"/u);
    assert.match(html, /data-tone="muted"/u);
    assert.match(html, /cargo-test/u);
  });

  it("饼图规格把 tooltip 与图例文案交给界面语言", () => {
    const spec = pieSpecOf(t, [{ reason: TINY_INPUT, count: 2 }]);
    assert.equal(
      spec.formatTooltip({ name: TINY_INPUT, value: 2, percent: 40 }),
      "tiny-input　2 次（40%）",
    );
    assert.equal(spec.formatLegend({ name: TINY_INPUT, value: 2 }), "tiny-input　2");
  });

  it("非有限计数不参与峰值比较，量条按 0 处理", () => {
    const row = {
      ...filterRow("bad"),
      commands: Number.NaN,
      savedTokens: Number.POSITIVE_INFINITY,
    };
    const html = markup(createElement(FilterTable, { t, form: "pipe", rows: [row] }));
    assert.match(html, /width:0%/u);
    assert.doesNotMatch(html, /width:NaN/u);
  });
});
