// src/ui-messages.ts 单测：设置卡两语字典的键集 / 占位符同源（卡片没有 jsdom 渲染用例，
// 字典完整性就是这半边 i18n 把关的那一步；产物层面的断言在 build-client.test.ts）。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { UI_MESSAGES } from "../src/ui-messages.ts";
import type { UiMessages } from "../src/ui-messages.ts";
import { CJK_RESIDUE } from "./cjk-residue.ts";

/**
 * 模板插值语法为 `{name}`，名称使用 `\w+`，并执行全局替换。
 * 重复占位符需要保留出现次数，因此返回数组而不是集合。
 * 无法匹配的花括号模板会原样显示，由 assertBracesFilled 单独检查。
 */
const PLACEHOLDER = /\{(?<name>\w+)\}/gu;

/** 捕获组对每一条匹配必然参与（整个模式就是它），这里的 `?? ""` 只是给类型收窄提供一个位置。 */
function placeholders(template: string): string[] {
  return Array.from(template.matchAll(PLACEHOLDER), (found) => found.groups?.["name"] ?? "");
}

/** 剥掉所有会被填的占位符后，不该再有落单的花括号。 */
function assertBracesFilled(template: string, label: string): void {
  assert.doesNotMatch(
    template.replaceAll(PLACEHOLDER, ""),
    /[{}]/u,
    `${label} 有填不掉的花括号（渲染器只认 {\\w+}）：${template}`,
  );
}

const KEYS = Object.keys(UI_MESSAGES.zh) as (keyof UiMessages)[];

describe("设置卡双语字典", () => {
  it("zh / en 键集一致（一个不多一个不少）", () => {
    const zhKeys = new Set(KEYS);
    const enKeys = new Set(Object.keys(UI_MESSAGES.en));
    assert.equal(zhKeys.size, enKeys.size, "键数不等");
    for (const key of zhKeys) {
      assert.equal(enKeys.has(key), true, `en 缺键 ${key}`);
    }
  });

  it("每条模板的 {占位符} 集合在两语间一致（翻译不许漏插值）", () => {
    for (const key of KEYS) {
      assertBracesFilled(UI_MESSAGES.zh[key], `zh.${key}`);
      assertBracesFilled(UI_MESSAGES.en[key], `en.${key}`);
      const zhNames = placeholders(UI_MESSAGES.zh[key]).toSorted();
      const enNames = placeholders(UI_MESSAGES.en[key]).toSorted();
      assert.deepEqual(
        enNames,
        zhNames,
        `${key} 占位符不一致（含重复次数）：zh=${zhNames.join(",")} en=${enNames.join(",")}`,
      );
    }
  });

  it("文案非空，且英文那份通篇不残留中文（卡片整面可切换）", () => {
    for (const key of KEYS) {
      // 纯空白一样渲染成空白标签，所以判 trim 之后的长度。
      assert.ok(UI_MESSAGES.zh[key].trim().length > 0, `zh.${key} 为空或纯空白`);
      assert.ok(UI_MESSAGES.en[key].trim().length > 0, `en.${key} 为空或纯空白`);
    }
    assert.doesNotMatch(JSON.stringify(UI_MESSAGES.en), CJK_RESIDUE);
  });

  it("带插值的条目是模板，且每个占位符都被独立登记（渲染点漏参数会红）", () => {
    // 期望值独立维护，避免两种语言同时遗漏同一占位符时一致性检查仍通过。
    const EXPECTED: Partial<Record<keyof UiMessages, readonly string[]>> = {
      dirtyCount: ["count"],
      saveFailed: ["reason"],
      rtkTooOldHint: ["version", "minimum"],
      rtkReadyHint: ["version", "path"],
      rtkReadyBadge: ["version"],
      filtersHint: ["filters"],
      // 最近一次结果的模板根据失败原因、延迟、节省量和 token 等可用字段选择。
      whyLast: ["time", "family", "status", "reason"],
      whyLastLatency: ["time", "family", "status", "latency"],
      whyLastReasonLatency: ["time", "family", "status", "reason", "latency"],
      whyLastPlain: ["time", "family", "status"],
      whyLastSaved: ["time", "family", "status", "saved", "pct"],
      whyLastSavedLatency: ["time", "family", "status", "saved", "pct", "latency"],
      reasonsDetails: ["total"],
      reasonsTableFoot: ["total"],
      // 原因码超过 40 条时的聚合片名称：剩余类数必须写明。
      reasonsOtherCount: ["count"],
      workdirDetails: ["total"],
      filterDetails: ["total"],
      pieTotal: ["total"],
      pieAria: ["label", "total", "count"],
      // 饼图提示包含原因、次数和占比；中英文分隔格式分别维护。
      pieTooltip: ["name", "value", "percent"],
      loadFailed: ["reason"],
      // 空窗口文案使用天数和表单名称占位符；缺失参数会导致模板花括号直接显示。
      emptyWindow: ["days", "form"],
      // 建议文案由服务提供数据字段，模板在字典中维护；占位符缺失会直接显示花括号。
      suggestLowYieldFilter: ["filter", "days", "attempts", "compressed", "savingsPct"],
      suggestUnusedFilter: ["filter", "days"],
      suggestPotentialFilter: ["filter", "days", "matches"],
      suggestLowYieldCommand: ["family", "days", "attempts", "savingsPct"],
      // rtk 自账文案分别使用失败、恢复、比率和超大输出计数；新增占位符需同步登记。
      rtkSelfFailures: ["failures", "recovered", "rate"],
      rtkSelfFailureProjects: ["locations"],
      rtkSelfOversized: ["oversized"],
      // recall 库体检包含条目数和磁盘占用。
      rtkSelfRecall: ["entries", "size"],
      // recallEvents 计量取回事件次数和 token 消耗。
      rtkSelfRecallEvents: ["events", "tokens"],
      // 截断说明需要总行数和显示上限，用于表达被省略的行数。
      tableTruncated: ["total", "limit"],
      tableShown: ["shown", "total"],
      tableExpand: [],
      tableCollapse: ["limit"],
      // 页头最近刷新时间：时间位漏了页面会原样印出花括号。
      updatedAtLabel: ["time"],
      // KPI 涨跌标注：涨跌位漏了就原样印花括号。
      kpiDeltaDay: ["delta"],
      kpiDeltaWeek: ["delta"],
      kpiDeltaMonth: ["delta"],
      // 页头副标题：整句直出，无占位符；登记只为钉住两语同键。
      panelSub: [],
      // 页脚窗口说明：天数位漏了会原样印出花括号。
      windowRange: ["days"],
      // 小节字段计数徽章：字段数位漏了会原样印花括号。
      fieldCount: ["count"],
    };
    for (const [key, expected] of Object.entries(EXPECTED) as [
      keyof UiMessages,
      readonly string[],
    ][]) {
      for (const locale of ["zh", "en"] as const) {
        assert.deepEqual(
          placeholders(UI_MESSAGES[locale][key]).toSorted(),
          [...expected].toSorted(),
          `${locale}.${key} 的占位符与登记不符`,
        );
      }
    }
    // 反向：字典里出现带花括号的模板却没登记，等于新增了一个没人守的插值规则。
    for (const key of KEYS) {
      if (placeholders(UI_MESSAGES.zh[key]).length > 0) {
        assert.ok(key in EXPECTED, `${key} 带占位符，却没登记到期望表`);
      }
    }
  });

  it("退柱那句说明必须同时交代「没画线」与「比率在哪」（否则会被读成比率丢了）", () => {
    // 稀疏数据下图表可能只显示柱状图；提示需要说明比率并未缺失，并指向 KPI 行和明细表。
    const anchors = {
      zh: { table: /表/u, rate: /节省率/u },
      en: { table: /table/iu, rate: /rate/iu },
    } as const;
    for (const locale of ["zh", "en"] as const) {
      const note = UI_MESSAGES[locale].chartSparseNote;
      // 文案需要包含稀疏阈值，使读者能理解折线图未启用的条件。
      assert.match(note, /3/u, `${locale} 该给出稀疏阈值`);
      // KPI 行和明细表是比率数据的实际展示位置，提示中的名称需要与界面文案对应。
      assert.match(note, /KPI/u, `${locale} 该指向 KPI 行`);
      assert.match(note, anchors[locale].table, `${locale} 该指向明细表`);
      assert.match(note, anchors[locale].rate, `${locale} 该点名它没丢的那个量`);
    }
  });

  it("ptc 降级原因码两语都点明 run_code、prefix 与 pipe", () => {
    for (const locale of ["zh", "en"] as const) {
      assert.equal(
        Object.hasOwn(UI_MESSAGES[locale], "availPrefixPtc"),
        true,
        `${locale} 缺 PTC 降级原因码`,
      );
      const text: unknown = Reflect.get(UI_MESSAGES[locale], "availPrefixPtc");
      if (typeof text !== "string") {
        assert.fail(`${locale}.availPrefixPtc 必须是字符串`);
      }
      assert.match(text, /PTC/u);
      assert.match(text, /run_code/u);
      assert.match(text, /prefix/u);
      assert.match(text, /pipe/u);
    }
  });

  it("今日摘要与形态提示写清口径、热更新与越界处理", () => {
    // 今日摘要需要标明命令数与 token 数的单位；prefix 和 pipe 分别展示，避免把次数与 token 合并表达。
    assert.ok(UI_MESSAGES.zh.todayCommandsUnit.length > 0);
    assert.ok(UI_MESSAGES.zh.todaySavedUnit.length > 0);
    assert.ok(UI_MESSAGES.en.todayCommandsUnit.length > 0);
    assert.ok(UI_MESSAGES.en.todaySavedUnit.length > 0);
    // 空态文案用于说明当前形态尚无数据，不能为空字符串。
    assert.ok(UI_MESSAGES.zh.todayIdle.length > 0);
    assert.ok(UI_MESSAGES.en.todayIdle.length > 0);
    // prefix 与 pipe 是独立统计形态，需要分别使用标签。
    assert.notEqual(UI_MESSAGES.zh.todayPrefix, UI_MESSAGES.zh.todayPipe);
    assert.notEqual(UI_MESSAGES.en.todayPrefix, UI_MESSAGES.en.todayPipe);
    assert.match(UI_MESSAGES.zh.filtersHint, /仅结果压缩/u);
    assert.match(UI_MESSAGES.zh.formsHint, /下一次工具调用/u);
    assert.match(UI_MESSAGES.zh.enabledHintPrefix, /检测到受支持的 rtk/u);
    assert.notEqual(UI_MESSAGES.zh.enabledHintPrefix, UI_MESSAGES.zh.enabledHintWithPipe);
    assert.match(UI_MESSAGES.zh.invalidFields, /超出范围|修正/u);
    assert.match(UI_MESSAGES.en.formsHint, /next tool call/u);
    assert.match(UI_MESSAGES.en.enabledHintPrefix, /follows rtk readiness/u);
  });
});
