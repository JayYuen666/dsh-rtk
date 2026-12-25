// src/client-entry.ts —— 设置卡入口：配置表单绑定 + 插槽注册。
// 取值与判定全部落在 lib/card-logic.ts；本文件只做 React 渲染与副作用挂载。
//
// 槽位 key（BUNDLE_PKG）与宿主模块表键必须逐字相同——build-client.mjs 在构建期核对它，
// 因此这个字面量不能改成模板串。导出形态与兄弟仓一致：只有命名导出，没有 default——
// 两者混用会让 rolldown 报 MIXED_EXPORTS，且外壳那层取默认导出时拿到的是命名空间对象。
import { Fragment, createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RiskConfirmation } from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { ReactNode } from "react";
import {
  Badge,
  Callout,
  CardForm,
  FieldTwoCol,
  ListField,
  NumberField,
  SaveBar,
  Section,
  SectionToggle,
  SelectField,
  TextField,
  ToggleField,
  errorText,
  splitHint,
  useCardDraft,
} from "@jayyuen66/dsh-plugin-shared/client";
import type { SelectOption } from "@jayyuen66/dsh-plugin-shared/client";

import {
  FORM_MODES,
  cardStore,
  draftFields,
  formModeOf,
  formsOf,
  hintOf,
  numberOf,
  stringListOf,
} from "../lib/card-logic.ts";
import type { CardSnapshot, CardFields, SettingScope } from "../lib/card-logic.ts";
import { ALL_FILTERS } from "../lib/command-filter.ts";
import { MIN_RTK_VERSION } from "../lib/rtk-version.ts";
import type { AvailabilityReason, StatsOverview } from "../lib/insights-shape.ts";
import type { StatsStatus } from "../lib/stats-shape.ts";
import { createStatsReader } from "./stats-reader.ts";
import type { StatsReader } from "./stats-reader.ts";
import { RtkPanelIcon } from "./insights-icon.ts";
import { InsightsPage } from "./insights-page.ts";
import { useChart } from "./insights-chart-hook.ts";
import type { ChartSpec } from "./insights-chart-spec.ts";
import {
  PANEL_ID,
  PANEL_ORDER,
  cardKpiRowsOf,
  overviewHasData,
} from "../lib/insights-page-logic.ts";
import type { CardKpiRow } from "../lib/insights-page-logic.ts";
import { UI_MESSAGES } from "./ui-messages.ts";
import type { Translate, UiMessages } from "./ui-messages.ts";

/** 卡片上那句不可用提示：原因码 → 文案键（与 Insights 页脚共用同一组键）。 */
const CARD_AVAILABILITY_KEYS: Readonly<Record<AvailabilityReason, keyof UiMessages>> = {
  prefixReadonly: "availPrefixReadonly",
  prefixMissing: "availPrefixMissing",
  prefixUnreadable: "availPrefixUnreadable",
  prefixSchema: "availPrefixSchema",
  prefixPtc: "availPrefixPtc",
  prefixOff: "availPrefixOff",
  prefixUnmounted: "availPrefixUnmounted",
  pipeUnavailable: "availPipeUnavailable",
  projectScopeUnavailable: "availProjectScopeUnavailable",
};

/** bundle 包名。槽位 key 必须用它（owner 派发 `entryKey: pkg.name`），用 `id: rtk` 卡片不渲染。
 *  必须是**字面量声明**：build-client.mjs 的 verifyName 用 `/(?:const|let|var)\s+BUNDLE_PKG\s*=\s*"…"/`
 *  读它并跟 package.json 的 name 逐字比对，写成 `= PACKAGE_NAME` 会让那条核对当场红。 */
export const BUNDLE_PKG = "@jayyuen66/dsh-rtk";
/** 设置命名空间 = cordis.patch.yml 的条目 id。 */
const NS = "rtk";
/** 设置页左侧一级分区的 id（`settings.section` 的 `id`，图标靠同一个值对上）。
 *  与 NS 分开写：分区 id 是**页面位置**的名字，命名空间是**配置与文案**的名字，两者
 *  哪天拆开（比如一个分区放两张卡）时不该互相牵连。 */
const SECTION_ID = "rtk";
/** 分区在导航里的位次：宿主已占 -10/0/10/15/20，本包三个分区排 30 起。 */
const SECTION_ORDER = 31;
/** 统计轮询间隔：卡片挂在设置页/插件页期间每 5 秒拉一次概览与 status。 */
const STATS_REFRESH_MS = 5000;

export const inject = ["slots", "configForms", "locale"];

interface CardSlotProps {
  readonly t: Translate;
  readonly useCard: <Type>(selector: (snap: CardSnapshot) => Type) => Type;
  readonly set: (field: string, value: unknown) => Promise<boolean>;
  readonly unset: (field: string) => Promise<boolean>;
  readonly statsRemote: StatsReader | undefined;
}

/** 数值输入：空串表示「清空 = 恢复默认」，不是 0。 */
function numberField(props: {
  t: Translate;
  field: string;
  label: string;
  hint: string;
  value: number | undefined;
  min: number;
  max: number;
  step: number;
  editable: boolean;
  resetToken: number;
  onInvalidChange: (invalid: boolean) => void;
  onChange: (next: number | undefined) => void;
}): ReactNode {
  return createElement(NumberField, {
    label: props.label,
    hint: props.hint,
    field: props.field,
    value: props.value,
    min: props.min,
    max: props.max,
    step: props.step,
    invalidHint: props.t("outOfRange"),
    resetToken: props.resetToken,
    onInvalidChange: props.onInvalidChange,
    disabled: !props.editable,
    onChange: props.onChange,
  });
}

/**
 * rtk 缺失 / 版本过低时卡片顶部那条引导行。
 *
 * 判定本身在 `lib/card-logic.ts` 的 `hintOf`（DOM-free，能在 node 里单测；本文件只做渲染，
 * 不参与覆盖率门禁）。两句话分别对应两种不同的失败，**不能合并**：`rtkPath === null` 是
 * 「这台机器上没装」，该给安装命令；`supported === false` 是「装了但太旧」，该说升到几。
 * `rtkVersion` 分不开它们——探测失败也交 `null`，所以判据取 `supported`。
 */
function RtkHint(props: {
  t: Translate;
  status: StatsStatus | undefined;
  detecting: boolean;
  onDetect: () => void;
}): ReactNode {
  const { t, status, detecting, onDetect } = props;
  const hint = hintOf(status);
  if (hint === undefined) {
    return null;
  }
  // 三支各自一句话：缺失与过旧是错误/警告，就绪支不再是裸 hint——设计稿 C 决定
  // 「徽章 + 检测」与 ocrReview 的状态件对齐，手动检测补足 5s 轮询；四态文案仍按现码口径。
  let node: ReactNode;
  if (hint.kind === "missing") {
    node = createElement(Callout, { tone: "err" }, t("rtkMissingHint"));
  } else if (hint.kind === "too-old") {
    const tooOld = t("rtkTooOldHint", { version: hint.version, minimum: MIN_RTK_VERSION });
    node = createElement(Callout, { tone: "warn" }, tooOld);
  } else {
    node = createElement(
      "div",
      { className: "rtkc-cliRow" },
      createElement(
        Badge,
        { tone: "ok", dot: "ok", field: "rtk-cli-badge" },
        t("rtkReadyBadge", { version: hint.version }),
      ),
      createElement(
        "span",
        {
          className: "rtkc-cliPath",
          title: t("rtkReadyHint", { version: hint.version, path: hint.path }),
        },
        hint.path,
      ),
      createElement(
        "button",
        {
          type: "button",
          className: "dsu-btn dsu-btnSm",
          disabled: detecting,
          onClick: onDetect,
        },
        t("rtkDetect"),
      ),
    );
  }
  return node;
}

/** `67 次 · 81.3k token`：数字加粗、量纲词小一号且淡一档，换行时以「·」为界断开。 */
function kpiLineOf(t: Translate, row: CardKpiRow): ReactNode {
  return createElement(
    "div",
    { className: "rtkc-kpi-line" },
    createElement("strong", { className: "rtkc-kpi-value" }, row.commands),
    createElement("span", { className: "rtkc-kpi-unit" }, t("todayCommandsUnit")),
    createElement("span", { className: "rtkc-kpi-sep" }, "·"),
    createElement("strong", { className: "rtkc-kpi-value" }, row.saved),
    createElement("span", { className: "rtkc-kpi-unit" }, t("todaySavedUnit")),
  );
}

/** 节省率量条 + 百分比数字。条给占比感，数字给准值。 */
function kpiMeterOf(row: CardKpiRow): ReactNode {
  const fill = createElement("span", {
    className: "rtkc-kpi-bar-fill",
    style: { width: `${String(row.meterPct)}%` },
  });
  const bar = createElement("span", { className: "rtkc-kpi-bar" }, fill);
  return createElement(
    "div",
    { className: "rtkc-kpi-meter" },
    bar,
    createElement("span", { className: "rtkc-kpi-rate" }, row.savings),
  );
}

/** 非空态的那两行：数字行 + 量条行。 */
function cardKpiBodyOf(t: Translate, row: CardKpiRow): ReactNode {
  return createElement("div", { className: "rtkc-kpi-body" }, kpiLineOf(t, row), kpiMeterOf(row));
}

/** 一格形态摘要：标签 + 次数/省下/节省率 + 一条节省率量条。
 *
 * 为什么用卡片格而不是一行文字：卡片里是一格一格的配置项，纯文字行在它们中间读起来像脚注；
 * 洞察页已经把「一格一个数」这套语言立起来了，两处同一套才不会像两个插件。
 *
 * `idle` 那一支渲染「还没有记录」而不是三个 0：0 会被读成「跑了命令但一分钱没省」，
 * 而事实是今天这条形态没被用过（真机反馈原话「没有的就不要显示避免误导」）。
 */
function CardKpi(props: { t: Translate; row: CardKpiRow }): ReactNode {
  const { t, row } = props;
  const head = createElement("span", { className: "rtkc-kpi-label" }, t(row.labelKey));
  const body = row.idle
    ? createElement("span", { className: "rtkc-kpi-idle" }, t("todayIdle"))
    : cardKpiBodyOf(t, row);
  return createElement(
    "div",
    { className: "rtkc-kpi rtkc-kpi-card", "data-idle": row.idle },
    head,
    body,
  );
}

/**
 * 设置卡里的今日摘要（`StatsOverview`）。
 *
 * 只报**今天**：一屏之内说清「今天省了多少」就够，要看历史去 Insights 页。
 * 两形态并排写而不是合并成一个节省率——spec §6 的口径是两档分开记账，
 * 合起来算会得到一个既不是改写收益也不是压缩收益的数。
 *
 * 读数缺席（remote 未连接 / 库打不开 / 首读还没回来）时给一行说明，不判错：
 * 压缩本身不依赖统计，卡片上没有数字不等于功能坏了。
 */
function availabilityNoteOf(t: Translate, reasons: readonly AvailabilityReason[]): ReactNode {
  // 首个原因已经足够说明这一屏为什么没有数：后面的原因是同一件事的下一层。
  // 不补一个假的 fallback 码；空列表就是没有可说的原因。
  const [reason] = reasons;
  if (reason === undefined) {
    return null;
  }
  return createElement("p", { className: "rtkc-note" }, t(CARD_AVAILABILITY_KEYS[reason]));
}

function StatsSummaryLine(props: { t: Translate; overview: StatsOverview | undefined }): ReactNode {
  const { t, overview } = props;
  if (overview === undefined) {
    return createElement("p", { className: "rtkc-note" }, t("statsUnavailable"));
  }
  const { availability } = overview;
  const rows = cardKpiRowsOf(overview.today);
  const cells = createElement(
    "div",
    { className: "rtkc-kpis" },
    ...rows.map((row) => createElement(CardKpi, { t, row, key: row.key })),
  );
  return createElement(
    "div",
    { className: "rtkc-today-block" },
    createElement("p", { className: "rtkc-subtitle" }, t("todayTitle")),
    cells,
    // 只有非 ok 才补一句：正常状态不该被一句提示占位。原因是**码**，句子在这里、按界面
    // 语言拼（service 拼中文的话，en 宿主这张卡上就是一段中文）。
    availabilityNoteOf(t, availability.reasons),
  );
}

/**
 * 卡片里的两柱图：今日改写省下的 token 与结果压缩省下的 token。
 *
 * 为什么是两柱而不是一根：spec §6 的账是分形态记的，合成一根就得先回答「改写收益怎么和
 * 压缩收益相加」——它们量的不是同一件事（一个省的是命令输出，一个省的是被压缩的那段）。
 * 两根并排放在同一个纵轴上，读者看到的是真实比例，不需要先信一个换算。
 *
 * 数据全部来自已经取回的 `overview`：**不额外发请求**。ECharts 本体在 chunk 里，选中这一屏
 * 才会去要（`./insights-chart.ts` 负责那一步），所以卡片本身不会因此变重。
 */
function CardChart(props: { t: Translate; overview: StatsOverview | undefined }): ReactNode {
  const { t, overview } = props;
  // 三元而不是早退：`return undefined` 在 `consistent-return` 与 `no-useless-undefined`
  // 两条规则之间没有合法写法，表达式形态一次过。
  const spec = useMemo<ChartSpec | undefined>(
    () =>
      overview === undefined
        ? undefined
        : {
            kind: "bars",
            labels: [t("todayPrefix"), t("todayPipe")],
            countAxisName: t("kpiSaved"),
            bar: {
              name: t("kpiSaved"),
              values: [overview.today.prefix.savedTokens, overview.today.pipe.savedTokens],
            },
            colors: ["", ""],
            textColor: "",
            gridColor: "",
            tooltipBg: "",
            tooltipText: "",
            // 这张图只有 132px 高（`.rtkc-card-chart`）：走紧凑档，刻线降到三条。
            compact: true,
          },
    [overview, t],
  );
  const { containerRef, failed } = useChart(spec);
  // 两形态都还没跑过命令时不画空图：两根零高度的柱子看起来像「画坏了」。
  // 判据跟 KPI 的 idle 口径同源（commands），不看 savedTokens：命令跑过但收益为 0
  // 是「今天没有省下钱」，不是「今天没有数据」。
  const empty =
    overview === undefined ||
    (overview.today.prefix.commands === 0 && overview.today.pipe.commands === 0);
  if (empty) {
    return null;
  }
  // chunk 没加载起来时不能留一个空白图位：图位空着与「数据为 0」在视觉上同义，
  // 用户会以为统计已读而图坏了。这里落一句原因（与 Insights 页同一条文案）。
  //
  // 提示是**追加**在容器后面的，不替换容器：`failed` 为 true 时若把节点摘掉，运行时
  // 就再也拿不到新节点，下一次轮询即使数据变了也没法重试。容器常驻还让成功后的
  // `failed → false` 只收起提示，不会重建图表节点。
  const failedReason = t("loadFailedChart");
  const note = failed
    ? createElement(
        "p",
        { key: "note", className: "rtkc-note" },
        t("loadFailed", { reason: failedReason }),
      )
    : null;
  return createElement(
    Fragment,
    null,
    createElement("div", { key: "chart", className: "rtkc-card-chart", ref: containerRef }),
    note,
  );
}

/**
 * 清零的二次确认弹窗。
 *
 * 用宿主的 `RiskConfirmation`（`@deepseek-ai/dsh-client-ui-primitives`，平台模块）：它自带
 * `role="dialog"` / `aria-modal` / Escape 与焦点回归，未勾选时确认键保持 disabled。自己拼一个
 * 弹窗要重做这一整套无障碍行为，而漏掉的那半在键盘用户那里就是「关不掉」或「直接执行」。
 *
 * 为什么值得一次确认：清零不是只清本插件的表——它连同一份库里的 rtk `commands` 一起删，
 * 删掉的行里带着每条改写命令的原始与改写后文本，误点一次找不回来。（清的是 dsh 自己的库，
 * 用户终端里的 `rtk gain` 历史不受影响——这一点写在弹窗正文里，免得用户以为全局数据被清。）
 */
function ResetConfirmation(props: {
  t: Translate;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}): ReactNode {
  const { t, busy, onCancel, onConfirm } = props;
  const [acknowledged, setAcknowledged] = useState(false);
  return createElement(RiskConfirmation, {
    open: true,
    title: t("resetConfirmTitle"),
    description: t("resetConfirmDescription"),
    acknowledgeLabel: t("resetConfirmAcknowledge"),
    cancelLabel: t("resetCancel"),
    closeLabel: t("resetClose"),
    confirmLabel: t("resetConfirmAction"),
    acknowledged,
    disabled: busy,
    onAcknowledgedChange: setAcknowledged,
    onCancel,
    onConfirm,
  });
}

/**
 * 统计区：一行今日摘要 + 两柱图 + 清零按钮（历史窗口在 Insights 页）。
 */
function StatsSection(props: {
  t: Translate;
  reader: StatsReader | undefined;
  overview: StatsOverview | undefined;
  onReset: () => Promise<void>;
}): ReactNode {
  const { t, reader, overview, onReset } = props;
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      await onReset();
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }, [onReset]);
  const cancel = useCallback((): void => {
    setConfirming(false);
  }, []);
  // 三元而不是早退：与 CardChart 同一条理由（`consistent-return` 与 `no-useless-undefined`
  // 之间没有合法的早退写法）。
  const reset =
    reader === undefined
      ? null
      : createElement(
          "button",
          {
            type: "button",
            className: "dsu-btn dsu-btnSm dsu-btnDanger",
            disabled: overview === undefined || !overviewHasData(overview),
            onClick: () => {
              setConfirming(true);
            },
          },
          t("resetStats"),
        );
  const dialog = confirming
    ? createElement(ResetConfirmation, {
        t,
        busy,
        onCancel: cancel,
        onConfirm: () => {
          void confirm();
        },
      })
    : null;
  return createElement(
    Section,
    { title: t("statusSection"), actions: reset },
    createElement(StatsSummaryLine, { t, overview }),
    // 两柱图只吃 overview 已经带回来的数：卡上多一条请求就是每次开设置都多付一次扫描。
    createElement(CardChart, { t, overview }),
    createElement("p", { className: "rtkc-note" }, t("statsNote")),
    dialog,
  );
}

/**
 * 十一个可写字段的写入分派。**字段名必须是字面量**：schema-coverage 门禁按 `set("字段名")`
 * 的字面量识别「这一格有绑定」，拼变量名会让它判成未绑定、整包门禁红。
 */
async function writeField(
  set: (field: string, value: unknown) => Promise<boolean>,
  key: string,
  draft: unknown,
): Promise<boolean> {
  if (key === "enabled") {
    return set("enabled", draft === true);
  }
  if (key === "enabledForms") {
    return set("enabledForms", formsOf(formModeOf(draft)));
  }
  if (key === "denyCommands") {
    return set("denyCommands", stringListOf(draft));
  }
  if (key === "enabledFilters") {
    return set("enabledFilters", stringListOf(draft));
  }
  if (key === "minBytes") {
    return set("minBytes", numberOf(draft));
  }
  if (key === "minGainRatio") {
    return set("minGainRatio", numberOf(draft));
  }
  if (key === "stdoutCapBytes") {
    return set("stdoutCapBytes", numberOf(draft));
  }
  if (key === "windowHeadLines") {
    return set("windowHeadLines", numberOf(draft));
  }
  if (key === "windowTailLines") {
    return set("windowTailLines", numberOf(draft));
  }
  if (key === "warnHint") {
    return set("warnHint", draft !== false);
  }
  // 到这里只剩文本字段：调用方是 `TextField`，它只会交出字符串；`String` 兜住
  // 外部直接调用 `writeField` 时传进来的其他原始值，不再为不可达的类型分支留一条死路。
  return set("rewriteHostEnv", String(draft));
}

/** 一个键的落盘动作：草稿不存在（= 用户清空）走 unset 恢复默认，否则写。 */
async function commitField(props: CardSlotProps, key: string, draft: unknown): Promise<boolean> {
  if (draft === undefined) {
    return props.unset(key);
  }
  return writeField(props.set, key, draft);
}

/** 草稿副本去掉一批键（保存成功后的清理；不就地改 state）。 */
function withoutKeys(
  touched: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  // 用重建而不是 `delete`：工作区的 no-dynamic-delete 判 error，而这里删的键本来就是
  // 一批动态键名，逐个 `delete` 既过不了 lint、也让「哪些键留下」这件事读起来要追副作用。
  return Object.fromEntries(Object.entries(touched).filter(([key]) => !keys.includes(key)));
}

/**
 * 开关控件：把「文案 → splitHint → props」这三跳收在一处。
 *
 * 不抽出来的写法必须在调用点写 `createElement(ToggleField, { …splitHint(t("…")) })`，
 * 那是三层嵌套调用，会触发 unicorn/max-nested-calls（上限 3）。
 */
function toggleField(props: {
  label: string;
  hint: string;
  field: string;
  checked: boolean;
  editable: boolean;
  onChange: (next: boolean) => void;
}): ReactNode {
  return createElement(ToggleField, {
    label: props.label,
    ...splitHint(props.hint),
    field: props.field,
    checked: props.checked,
    disabled: !props.editable,
    onChange: props.onChange,
  });
}

/** 逗号分隔的列表控件（同 `toggleField` 的理由）。 */
function listField(props: {
  label: string;
  hint: string;
  field: string;
  value: readonly string[];
  editable: boolean;
  onChange: (next: readonly string[]) => void;
}): ReactNode {
  return createElement(ListField, {
    label: props.label,
    ...splitHint(props.hint),
    field: props.field,
    value: props.value,
    separator: "comma",
    disabled: !props.editable,
    onChange: props.onChange,
  });
}

/** 单行文本控件（同 `toggleField` 的理由）。 */
function textField(props: {
  label: string;
  hint: string;
  field: string;
  value: string;
  editable: boolean;
  onChange: (next: string) => void;
}): ReactNode {
  return createElement(TextField, {
    label: props.label,
    ...splitHint(props.hint),
    field: props.field,
    value: props.value,
    placeholder: "",
    monospace: true,
    disabled: !props.editable,
    onChange: props.onChange,
  });
}

/** 三个分区共用的入参（拆分区只为压住单函数体量，不改变任何一格的语义）。 */
interface FieldSectionProps {
  readonly t: Translate;
  readonly view: CardFields;
  readonly writable: boolean;
  readonly setField: (name: string, draft: unknown) => void;
  readonly resetToken: number;
  readonly reportInvalid: (field: string, invalid: boolean) => void;
}

/** 形态区：总开关、形态选择，以及 B 形态未开时的一行说明。 */
function cardModeFields(props: FieldSectionProps): ReactNode[] {
  const { t, view, writable, setField } = props;
  // 三档顺序按「层级从少到多」排，而不是按 FORM_MODES（那是给表单取默认值用的顺序）。
  // 少一档都不行：`['pipe']` 若无处可选，卡片会把用户的存储值投影成别的档，
  // 用户只点一次保存就静默改了形态（见 lib/card-logic.ts 的 FORM_MODES 注释）。
  const modeOptions: SelectOption[] = [
    { value: FORM_MODES[0], label: t("formPrefix") },
    { value: FORM_MODES[1], label: t("formPrefixAndPipe") },
    { value: FORM_MODES[2], label: t("formPipeOnly") },
  ];
  return [
    createElement(SelectField, {
      label: t("formsLabel"),
      ...splitHint(t("formsHint")),
      field: "enabledForms",
      value: view.forms,
      options: modeOptions,
      disabled: !writable,
      onChange: (next: string) => {
        // 草稿里存**存储单位**（数组），不是档位字符串：`draftFields` 与 `writeField` 都按
        // 存储单位读，混一种单位就会「下拉点得动、值不跟着变」。
        setField("enabledForms", formsOf(formModeOf(next)));
      },
    }),
    view.forms === "prefix"
      ? createElement("p", { className: "rtkc-note" }, t("pipeDisabledHint"))
      : null,
  ];
}

/** 两张清单：拒绝前缀与 filter 白名单。 */
function cardFilterFields(props: FieldSectionProps): ReactNode[] {
  const { t, view, writable, setField } = props;
  return [
    listField({
      label: t("denyLabel"),
      hint: t("denyHint"),
      field: "denyCommands",
      value: view.denyCommands,
      editable: writable,
      onChange: (next) => {
        setField("denyCommands", next);
      },
    }),
    listField({
      label: t("filtersLabel"),
      hint: t("filtersHint", { filters: ALL_FILTERS.join(", ") }),
      field: "enabledFilters",
      value: view.enabledFilters,
      editable: writable,
      onChange: (next) => {
        setField("enabledFilters", next);
      },
    }),
  ];
}

/** 数字阈值一行的公共形状：cardNumberFields 的五行只差字段名/标签/提示/边界，
 *  越界上报与落态的接线逐字相同，抽一份避免抄五遍（其中两遍会漏接）。 */
function thresholdField(
  props: FieldSectionProps,
  spec: {
    readonly field: string;
    readonly label: string;
    readonly hint: string;
    readonly value: number | undefined;
    readonly min: number;
    readonly max: number;
    readonly step: number;
  },
): ReactNode {
  const { t, writable, setField, resetToken, reportInvalid } = props;
  return numberField({
    t,
    field: spec.field,
    label: spec.label,
    hint: spec.hint,
    value: spec.value,
    min: spec.min,
    max: spec.max,
    step: spec.step,
    editable: writable,
    resetToken,
    onInvalidChange: (invalid) => {
      reportInvalid(spec.field, invalid);
    },
    onChange: (next) => {
      setField(spec.field, next);
    },
  });
}

/** 三个字节/比例阈值 + 提示开关 + 宿主环境变量。数字对按设计稿双列排布
 *  （字节阈值与收益比一对、窗口头/尾一对），单出的输出上限独占整行。 */
function cardNumberFields(props: FieldSectionProps): ReactNode[] {
  const { t, view, setField } = props;
  return [
    createElement(
      FieldTwoCol,
      null,
      thresholdField(props, {
        field: "minBytes",
        label: t("minBytesLabel"),
        hint: t("minBytesHint"),
        value: view.minBytes,
        min: 0,
        max: 1_048_576,
        step: 1,
      }),
      thresholdField(props, {
        field: "minGainRatio",
        label: t("minGainLabel"),
        hint: t("minGainHint"),
        value: view.minGainRatio,
        min: 0,
        max: 1,
        step: 0.01,
      }),
    ),
    thresholdField(props, {
      field: "stdoutCapBytes",
      label: t("stdoutCapLabel"),
      hint: t("stdoutCapHint"),
      value: view.stdoutCapBytes,
      min: 1,
      max: 10_485_760,
      step: 1,
    }),
    // 窗口那两位排在一起（头 / 尾），与它们在上游 `cap` method 里的相邻关系一致：
    // 分开摆会让「这两个数是同一件事的两半」读不出来。
    createElement(
      FieldTwoCol,
      null,
      thresholdField(props, {
        field: "windowHeadLines",
        label: t("windowHeadLabel"),
        hint: t("windowHeadHint"),
        value: view.windowHeadLines,
        min: 0,
        max: 5000,
        step: 1,
      }),
      thresholdField(props, {
        field: "windowTailLines",
        label: t("windowTailLabel"),
        hint: t("windowTailHint"),
        value: view.windowTailLines,
        min: 0,
        max: 5000,
        step: 1,
      }),
    ),
    toggleField({
      label: t("warnHintLabel"),
      hint: t("warnHintHint"),
      field: "warnHint",
      checked: view.warnHint,
      editable: props.writable,
      onChange: (next) => {
        setField("warnHint", next);
      },
    }),
    textField({
      label: t("hostEnvLabel"),
      hint: t("hostEnvHint"),
      field: "rewriteHostEnv",
      value: view.rewriteHostEnv,
      editable: props.writable,
      onChange: (next) => {
        setField("rewriteHostEnv", next);
      },
    }),
  ];
}

/**
 * 统计读面的状态与刷新。
 *
 * 卡片挂载期间每 `STATS_REFRESH_MS` 拉一次 overview/status；页面不可见时跳过，
 * 一次刷新还在路上时也跳过下一拍，避免慢请求叠出并发。
 *
 * 只拉概览、不拉明细：卡片上要的是今日几个数，按天/按 filter 的明细在 Insights 页里读
 * ——那一条请求比概览贵得多（要按窗口扫事件行），挂在设置卡上等于每次开设置都付一次。
 */
function useStatsRefresh(reader: StatsReader | undefined): {
  readonly overview: StatsOverview | undefined;
  readonly status: StatsStatus | undefined;
  readonly detecting: boolean;
  readonly detectStatus: () => Promise<void>;
  readonly resetStats: () => Promise<void>;
} {
  const [overview, setOverview] = useState<StatsOverview | undefined>(undefined);
  const [status, setStatus] = useState<StatsStatus | undefined>(undefined);
  const [detecting, setDetecting] = useState(false);
  const refreshing = useRef(false);

  const refresh = useCallback(async (): Promise<void> => {
    if (reader === undefined || refreshing.current) {
      return;
    }
    refreshing.current = true;
    try {
      try {
        setOverview(await reader.overview());
      } catch {
        // gates-allow: 读面报错不清空已显示的数字：保留上一次成功的读数，比闪成「未连接」更少误导。
      }
      // 状态与统计各读各的：一条失败不该把另一条也抹掉（统计读面缺席时压缩照常，
      // 而 rtk 装没装正是用户最需要看到的那一句）。
      try {
        setStatus(await reader.status());
      } catch {
        // gates-allow: 轮询失败不代表 rtk 被卸载（网关抖动、会话还没结果都会走这里），保留
        // 上一份已显示的状态；这个回调和上面读统计那条各自独立，一条失败不抹另一条。
      }
    } finally {
      refreshing.current = false;
    }
  }, [reader]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const timer = globalThis.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    }, STATS_REFRESH_MS);
    return () => {
      globalThis.clearInterval(timer);
    };
  }, [refresh]);

  /**
   * 手动检测只读 status（fs 探测，不起 rtk 进程），不捎带 overview：
   * 轮询失败时用户点「检测」要的是「到底装没装、版本够不够」，不该顺带再扫一遍统计表。
   */
  const detectStatus = useCallback(async (): Promise<void> => {
    if (reader === undefined) {
      return;
    }
    setDetecting(true);
    try {
      setStatus(await reader.status());
    } catch {
      // gates-allow: 探测失败保留上一份状态：按钮的可重复点击本身就是反馈，不把已显示的就绪行抹掉。
    } finally {
      setDetecting(false);
    }
  }, [reader]);

  const resetStats = useCallback(async (): Promise<void> => {
    if (reader === undefined) {
      return;
    }
    try {
      setOverview(await reader.reset());
    } catch {
      // gates-allow: 重置失败按"没有总览"显示；effect 回调没有可返回的结果
      setOverview(undefined);
    }
  }, [reader]);

  return { overview, status, detecting, detectStatus, resetStats };
}

function RtkCard(props: CardSlotProps): ReactNode {
  const snap = props.useCard((state) => state);
  const writable = snap.status === "ready" && snap.writable;
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const { statsRemote: reader, t } = props;
  const { overview, status, detecting, detectStatus, resetStats } = useStatsRefresh(reader);
  // 越界集与重置信号由 shared 的 `useCardDraft()` 提供（多个消费仓共用同一套判定）。
  const { touched, setTouched, setField, discard, invalid, dirtyKeys, pendingCount } = useCardDraft(
    snap.value,
    {
      onDiscard: () => {
        setSaveError(null);
      },
    },
  );
  const { blocked, resetToken, reportInvalid } = invalid;

  const view = draftFields(touched, snap.value, status?.supported === true);
  const dirty = dirtyKeys;

  const save = async (): Promise<void> => {
    if (dirty.length === 0 || blocked) {
      return;
    }
    setBusy(true);
    setSaveError(null);
    // 发起保存那一刻的越界集：写请求在途期间字段仍可编辑，这期间新上报的越界草稿
    // 不能因为「保存成功」被 clear 连带抹掉。`clear(guard)` 按引用判「期间有没有人上报过」，
    // 不一致就整次作废（集合与 resetToken 都不动），用户的新草稿与保存门禁一起保住。
    const invalidAtSubmit = invalid.fields;
    try {
      const results = await Promise.all(dirty.map((key) => commitField(props, key, touched[key])));
      if (results.some((accepted) => !accepted)) {
        setSaveError(t("saveRejected"));
        return;
      }
      setTouched((prev) => withoutKeys(prev, dirty));
      invalid.clear({ guard: invalidAtSubmit });
    } catch (error) {
      // gates-allow: 写失败已经把原因显示在 UI 上；finally 还要清 busy
      setSaveError(t("saveFailed", { reason: errorText(error) }));
    } finally {
      setBusy(false);
    }
  };

  const saveBar = createElement(SaveBar, {
    dirty: pendingCount > 0,
    blocked,
    busy,
    writable,
    error: saveError ?? (blocked ? t("invalidFields") : null),
    saveLabel: t("save"),
    savingLabel: t("saving"),
    revertLabel: t("revert"),
    dirtyLabel: t("dirtyCount", { count: pendingCount }),
    cleanLabel: t("statusClean"),
    readOnlyLabel: t("statusReadOnly"),
    onSave: () => {
      void save();
    },
    onDiscard: discard,
  });

  const enabledToggle = createElement(SectionToggle, {
    field: "enabled",
    label: t("enabledLabel"),
    checked: view.enabled,
    disabled: !writable,
    onChange: (next: boolean) => {
      setField("enabled", next);
    },
  });
  // 计数跟着 `CardFields` 的实际投影走：`draftFields` 每次返回完整的一枚对象，字段增减只改那一处。
  // 先算成局部量，避免 createElement 参数里的嵌套调用超过 lint 上限。
  const switchFieldCount = t("fieldCount", { count: String(Object.keys(view).length) });
  return createElement(
    CardForm,
    null,
    // 宿主 settings.section 的标题由左侧选中项承担；卡内不画 h1/h2 页头，只留 Section 小标题。
    // 引导行在说明之前：rtk 不在 PATH 时下面所有开关都不会有效果，先说这件事。
    createElement(RtkHint, {
      t,
      status,
      detecting,
      onDetect: () => {
        void detectStatus();
      },
    }),
    // 直接把 resetStats 交下去：确认弹窗要等它真的清完才关，包一层 void 就丢了那个 promise。
    createElement(StatsSection, { t, reader, overview, onReset: resetStats }),
    createElement(
      Section,
      {
        title: t("switchSection"),
        count: switchFieldCount,
        toggle: enabledToggle,
      },
      cardModeFields({ t, view, writable, setField, resetToken, reportInvalid }),
      cardFilterFields({ t, view, writable, setField, resetToken, reportInvalid }),
      cardNumberFields({ t, view, writable, setField, resetToken, reportInvalid }),
    ),
    saveBar,
  );
}

/**
 * 设置页导航图标（`settings.section.icon`）。
 *
 * 图形是 **rtk 官方标记**（`src/rtk-icon.ts` 里内联的那张 PNG，字节与 sha256 都记在那边）：
 * 用户明确要求「直接使用 rtk 官方的」，不要矢量化、不要剪影。这里只做一件事——把官方位图
 * 当 alpha 遮罩、用 `currentColor` 上色，于是深色主题是浅色标记、浅色主题是深色标记，
 * 与宿主导航行同色。**形状与 alpha 一个像素都不改**。
 *
 * 为什么用遮罩而不是直接 `<img src>`：官方标记是**白色**线稿，浅色主题下直接放进去就是
 * 白底白图看不见；而先改图再内联等于动官方像素（正是被否决的那条路）。遮罩只取 alpha。
 *
 * 样式写在 `client-styles.ts` 的 `.rtkc-icon` 里（data URI 那份长字符串只在样式表里出现一次）。
 *
 * @param props - `size` 是导航行要的方形边长，`active` 表示该分区当前被选中。
 * @returns 一个用遮罩上色的方块。
 */
function RtkSectionIcon(props: { readonly size: number; readonly active: boolean }): ReactNode {
  return createElement("span", {
    className: "rtkc-icon",
    style: { width: props.size, height: props.size },
    "aria-hidden": true,
    "data-rtk-section-icon": props.active ? "active" : "idle",
  });
}

/** 分区页面外壳：一级分区里没有插件页那层卡片外壳，这里补一点留白。 */
function RtkSection(props: CardSlotProps): ReactNode {
  return createElement("div", { className: "rtkc-page" }, createElement(RtkCard, props));
}

/**
 * 侧栏行的图标适配层（`sidebar.panellist` 的 owner props 是 `{size, active}`）。
 *
 * 只把两位透给 `RtkPanelIcon`，不直接把它挂上槽位：槽位组件的 props 由宿主按槽位类型注入，
 * 多一位少一位都只在运行期看出来，这里显式收窄一次，形状不对时编译期就红。
 */
function PanelIconSlot(props: { readonly size: number; readonly active: boolean }): ReactNode {
  return createElement(RtkPanelIcon, { size: props.size, active: props.active });
}

/** 侧栏读数压缩：百万给 M、千给 k，其余原样；三段早退，不用嵌套三元。 */
function shortTokensOf(saved: number): string {
  if (saved >= 1_000_000) {
    return `${(saved / 1_000_000).toFixed(1)}M`;
  }
  if (saved >= 1000) {
    return `${(saved / 1000).toFixed(1)}k`;
  }
  return String(saved);
}

/** 导航行尾的今日节省量：非交互，只在侧栏展开时显示。 */
function RtkTrailing(props: {
  readonly t: Translate;
  readonly reader: StatsReader | undefined;
  readonly wide: boolean;
}): ReactNode {
  const [saved, setSaved] = useState<number | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    const read = async (): Promise<void> => {
      if (props.reader === undefined) {
        return;
      }
      try {
        const overview = await props.reader.overview();
        if (alive) {
          setSaved(overview.today.prefix.savedTokens + overview.today.pipe.savedTokens);
        }
      } catch {
        // gates-allow: 导航尾只是附加信息：读不到就保持上一次的读数或空着。
      }
    };
    void read();
    return () => {
      alive = false;
    };
  }, [props.reader]);
  if (!props.wide || saved === undefined || saved <= 0) {
    return null;
  }
  return createElement("span", { className: "rtkc-navCount" }, shortTokensOf(saved));
}

/** 会话侧栏的 rtk 小节：只读今日概览，不重复 Insights 页的明细。 */
function RtkPanelSection(props: {
  readonly reader: StatsReader | undefined;
  readonly t: Translate;
}): ReactNode {
  const [overview, setOverview] = useState<
    Awaited<ReturnType<StatsReader["overview"]>> | undefined
  >(undefined);
  useEffect(() => {
    let alive = true;
    const read = async (): Promise<void> => {
      if (props.reader === undefined) {
        return;
      }
      try {
        const value = await props.reader.overview();
        if (alive) {
          setOverview(value);
        }
      } catch {
        // gates-allow: 侧栏小节可缺席，读不到就不画。
      }
    };
    void read();
    return () => {
      alive = false;
    };
  }, [props.reader]);
  if (overview === undefined) {
    return null;
  }
  const saved = overview.today.prefix.savedTokens + overview.today.pipe.savedTokens;
  const attempts = overview.today.prefix.attempts + overview.today.pipe.attempts;
  const savedLine = createElement(
    "span",
    null,
    `${props.t("kpiSaved")} `,
    createElement("strong", null, String(saved)),
  );
  const attemptsLine = createElement(
    "span",
    null,
    `${props.t("kpiAttemptsPrefix")} `,
    createElement("strong", null, String(attempts)),
  );
  return createElement("div", { className: "rtkc-panelSection" }, savedLine, attemptsLine);
}

/** 客户端上下文里本模块用到的那几位（方法子集投影：官方的服务类带私有字段，替身满足不了）。 */
interface ClientCtx {
  effect: (run: () => () => void, label: string) => void;
  configForms: { get: (entryId: string) => SettingScope };
  locale: {
    register: (ns: typeof NS, dicts: typeof UI_MESSAGES) => () => void;
    bind: (ns: typeof NS) => Translate;
  };
  slots: {
    inject: (name: string, run: () => () => void) => void;
    register: (slot: Record<string, unknown>, component: unknown) => () => void;
  };
  get?: (name: string, strict?: boolean) => unknown;
}

function apply(ctx: ClientCtx): void {
  // 本条目的共享表单：条目 id == cordis.patch.yml 里的裸 id `rtk`（settings 命名空间即条目 id），
  // 与 host 侧隐式注册的命名空间同源，故直接复用 NS。表单生命周期归 provider。
  const scope = ctx.configForms.get(NS);
  const store = cardStore(scope);
  ctx.effect(() => ctx.locale.register(NS, UI_MESSAGES), "rtk-card: locale dictionaries");
  const t = ctx.locale.bind(NS);
  const statsRemote = createStatsReader(ctx);

  // 写通道受理结果**原样透传**给卡片（消费在 save()：false → saveRejected 且保留 touched；
  // 这里只补字段级 console.error 供排查，rejection 照旧上抛、统一处理成 saveFailed 文案）。
  const writeFieldOf = async (field: string, value: unknown): Promise<boolean> => {
    try {
      return await scope.set(field, value);
    } catch (error) {
      console.error(`[rtk] set ${field} failed:`, error);
      throw error;
    }
  };
  const unsetField = async (field: string): Promise<boolean> => {
    try {
      return await scope.unset(field);
    } catch (error) {
      console.error(`[rtk] unset ${field} failed:`, error);
      throw error;
    }
  };

  // 卡片的两份 inject 完全同形：`plugins.bundle.config`（插件详情页）与 `settings.section`
  // （设置页一级分区）吃同一批位。写成一处工厂是为了「两处显示同一份配置」这件事没有第二
  // 种实现——注入面各写一份，迟早出现「详情页能改、设置页改不动」这种只差一位的故障。
  const cardInject = (): {
    readonly t: Translate;
    readonly hooks: { readonly card: typeof store };
    readonly set: (field: string, value: unknown) => Promise<boolean>;
    readonly unset: (field: string) => Promise<boolean>;
    readonly statsRemote: StatsReader | undefined;
  } => ({
    t,
    hooks: { card: store },
    set: writeFieldOf,
    unset: unsetField,
    statsRemote,
  });

  ctx.slots.inject("plugins.bundle.config", () =>
    ctx.slots.register(
      {
        name: "plugins.bundle.config",
        // 必须是 bundle 包名：owner 派发时给的是 `entryKey: pkg.name`，按裸条目 id 注册 = 卡片完全不渲染。
        key: BUNDLE_PKG,
        inject: cardInject,
      },
      RtkCard,
    ),
  );

  // 设置页左侧一级分区。`label` 给的是 thunk 而不是字符串：宿主每次读导航行都重新求值，
  // 于是切语言时这一行跟着变，而不需要本插件重新注册。
  ctx.slots.inject("settings.section", () =>
    ctx.slots.register(
      {
        name: "settings.section",
        id: SECTION_ID,
        order: SECTION_ORDER,
        label: () => t("navLabel"),
        inject: cardInject,
      },
      RtkSection,
    ),
  );

  // 导航图标：id 必须与上面那条 `settings.section` 的 id 逐字相同，对不上时宿主
  // 一条都不渲染（`settings.section.icon` 的 doc 原文），症状是分区还在、图标一直是默认齿轮。
  ctx.slots.inject("settings.section.icon", () =>
    ctx.slots.register(
      {
        name: "settings.section.icon",
        id: SECTION_ID,
        order: SECTION_ORDER,
      },
      RtkSectionIcon,
    ),
  );

  // ---- 左侧栏一级面板：Insights ----
  //
  // `main` 是 keyed 槽，`key` 由我们定（宿主已占 conversation/plugins/schedule，`rtk` 不撞）；
  // `sidebar.panellist` 是 list 槽，`id` 与 `main` 的 key 必须是同一个值——点侧栏那一行时宿主
  // 拿这个 id 去 `main` 里找入口，两边不同源就是「点了没反应」。
  //
  // 用 `PANEL_ID`/`PANEL_ORDER` 而不是就地写字面量：`lib/insights-page-logic.ts` 是纯逻辑层，
  // 这两个值在那里被测试断言过，组件这边只消费。
  const panelInject = (): { readonly t: Translate; readonly reader: StatsReader | undefined } => ({
    t,
    reader: statsRemote,
  });

  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: PANEL_ID,
        locale: NS,
        inject: panelInject,
        // 面板本体与侧栏行共用同一份文案字典；`label` 写在这里会让宿主每次读导航都重新求值，
        // 切语言时跟着变。
      },
      InsightsPage,
    ),
  );

  ctx.slots.inject("sidebar.panellist", () =>
    ctx.slots.register(
      {
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: PANEL_ORDER,
        locale: NS,
        label: () => t("panelLabel"),
      },
      PanelIconSlot,
    ),
  );

  ctx.slots.inject("sidebar.panellist.trailing", () =>
    ctx.slots.register(
      {
        name: "sidebar.panellist.trailing",
        id: PANEL_ID,
        order: PANEL_ORDER,
        inject: panelInject,
      },
      RtkTrailing,
    ),
  );

  ctx.slots.inject("conversation.session.panel.section", () =>
    ctx.slots.register(
      {
        name: "conversation.session.panel.section",
        id: "rtk-stats",
        order: 100,
        label: () => t("panelLabel"),
        inject: panelInject,
      },
      RtkPanelSection,
    ),
  );
}

export { apply };
