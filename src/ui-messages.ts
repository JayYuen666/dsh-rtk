// src/ui-messages.ts —— 卡片文案（双语）。
//
// 键集合与 `lib/card-logic.ts` 的字段一一对应：漏一个键会在 client-entry 把 Translate
// 传给卡片的那个位置编译期红（`LocaleDictOf<typeof NS>` 要求每语键集等于本接口）。
import type { TranslateNS as OfficialTranslateNS } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { MessagesCatalog } from "@jayyuen66/dsh-plugin-shared/client";

export interface UiMessages {
  readonly cardTitle: string;
  /** 设置页左侧一级分区的导航名（`settings.section` 的 label）。 */
  readonly navLabel: string;
  readonly statusSection: string;
  /** 今日摘要的小标题（只报今天；历史窗口在 Insights 页）。量纲不写在这里：两格各自带单位。 */
  readonly todayTitle: string;
  /** 今日摘要里改写形态那一行的标签。 */
  readonly todayPrefix: string;
  /** 今日摘要里结果压缩形态那一行的标签。 */
  readonly todayPipe: string;
  /** 今日某一形态一次都没被用上时的替换文案（不印三个 0）。 */
  readonly todayIdle: string;
  /** 次数那个数字后面的量纲词。 */
  readonly todayCommandsUnit: string;
  /** 省下的 token 那个数字后面的量纲词。 */
  readonly todaySavedUnit: string;
  readonly statsUnavailable: string;
  readonly resetStats: string;
  /**
   * 清零的二次确认。四段文案由宿主的 `RiskConfirmation` 消费：标题、正文、勾选项、
   * 确认按钮，另一枚「取消」与无障碍用的「关闭」也在这里——弹窗没有默认文案，
   * 少给一个键就是运行期缺字（类型上它们是必填的，所以漏键在这里就编译期红）。
   */
  readonly resetConfirmTitle: string;
  readonly resetConfirmDescription: string;
  readonly resetConfirmAcknowledge: string;
  readonly resetConfirmAction: string;
  readonly resetCancel: string;
  readonly resetClose: string;
  readonly switchSection: string;
  /// 小节标题旁的字段计数徽章（{count} 为字段数）。
  readonly fieldCount: string;
  readonly enabledLabel: string;
  /** 仅改写形态的总开关说明。 */
  readonly enabledHintPrefix: string;
  /** 含结果压缩形态的总开关说明（pipe / prefix+pipe）。 */
  readonly enabledHintWithPipe: string;
  readonly formsLabel: string;
  readonly formsHint: string;
  readonly formPrefix: string;
  readonly formPrefixAndPipe: string;
  readonly formPipeOnly: string;
  readonly pipeDisabledHint: string;
  readonly denyLabel: string;
  readonly denyHint: string;
  readonly filtersLabel: string;
  /** `{filters}` 是全部可选 filter 名的去重名单，不是默认启用集合。 */
  readonly filtersHint: string;
  readonly minBytesLabel: string;
  readonly minBytesHint: string;
  readonly minGainLabel: string;
  readonly minGainHint: string;
  readonly stdoutCapLabel: string;
  readonly stdoutCapHint: string;
  readonly windowHeadLabel: string;
  readonly windowHeadHint: string;
  readonly windowTailLabel: string;
  readonly windowTailHint: string;
  readonly warnHintLabel: string;
  readonly warnHintHint: string;
  readonly hostEnvLabel: string;
  readonly hostEnvHint: string;
  readonly saveHint: string;
  readonly save: string;
  readonly saving: string;
  readonly revert: string;
  readonly dirtyCount: string;
  readonly statusClean: string;
  readonly statusReadOnly: string;
  readonly saveRejected: string;
  readonly saveFailed: string;
  readonly outOfRange: string;
  /** 有数字字段越界时保存条给出的原因（保存被阻止，先修正或撤销）。 */
  readonly invalidFields: string;
  readonly statsNote: string;
  /** rtk 不在 PATH：卡片顶部那条引导行（安装命令直接给出来，别让用户去翻 README）。 */
  readonly rtkMissingHint: string;
  /** 装了但版本低于下限：告诉用户探到的是哪一版、该升到几。 */
  readonly rtkTooOldHint: string;
  /** 已装且版本够：写出解析到的二进制与版本（README 承诺的「就绪行」就是这一句）。 */
  readonly rtkReadyHint: string;
  /** 就绪徽章的短文案（徽章 + 检测，不再用一行裸 hint 当状态）。 */
  readonly rtkReadyBadge: string;
  /** 手动补检 rtk 的按钮。轮询之外给一个用户可点、结果可重复的入口。 */
  readonly rtkDetect: string;

  // ---- Insights 页（左侧栏一级面板）----
  /** 侧栏行标题。与设置分区的 `navLabel` 分开：一个进设置列表，一个进侧栏。 */
  readonly panelLabel: string;
  /** Insights 页头标题：侧栏行放得下短名，页头按设计稿写全称。 */
  readonly panelPageTitle: string;
  /** Insights 页头标题下的那句副标题。 */
  readonly panelSub: string;
  readonly tabPrefix: string;
  readonly tabPipe: string;
  readonly range7: string;
  readonly range30: string;
  readonly range90: string;
  readonly granularityDay: string;
  readonly granularityWeek: string;
  readonly granularityMonth: string;
  readonly kpiBashCalls: string;
  readonly kpiAttemptsPrefix: string;
  readonly kpiAttemptsPipe: string;
  readonly kpiSucceededPrefix: string;
  readonly kpiSucceededPipe: string;
  readonly kpiCoveragePrefix: string;
  readonly kpiCoveragePipe: string;
  /** 洞察页六格：改写/压缩次数、触发率、节省量、节省率、平均耗时、跳过次数。 */
  readonly kpiRewriteCount: string;
  readonly kpiCompressedCount: string;
  readonly kpiTrigger: string;
  readonly kpiTriggerHint: string;
  readonly kpiAverageLatency: string;
  readonly kpiLatencyHintPrefix: string;
  readonly kpiLatencyHintPipe: string;
  readonly kpiSkipped: string;
  readonly kpiSkippedHint: string;
  readonly kpiSaved: string;
  readonly kpiSavings: string;
  /** 两个下拉各自的无障碍名称：`<select>` 不能只有 `data-field`。 */
  readonly rangeLabel: string;
  readonly granularityLabel: string;
  readonly scopeLabel: string;
  readonly scopeAll: string;
  readonly scopeProject: string;
  readonly scopeProjectUnavailable: string;
  readonly recentFailuresTitle: string;
  readonly recentFailuresEmpty: string;
  readonly colTime: string;
  readonly colCommand: string;
  readonly colStatus: string;
  readonly colLocation: string;
  readonly recentRecovered: string;
  readonly recentFailed: string;
  /** 图表加载失败时填进 `loadFailed` 的 `{reason}`：写死英文会漏进中文界面。 */
  readonly loadFailedChart: string;
  /** 窗口内该形态一次调用都没有：整页换这一句话，不摊一堆 0。`{form}` 是页签名。 */
  readonly emptyWindow: string;
  /** 主图标题按形态分：柱子分别是「改写次数」与「压缩次数」。 */
  readonly chartTitlePrefix: string;
  readonly chartTitlePipe: string;
  /** 主图的读屏名称：canvas 没有文字，容器必须说明它是什么、精确值在哪。 */
  readonly chartAriaPrefix: string;
  readonly chartAriaPipe: string;
  /** 主图图例里那枚柱子的名称，与标题同源。 */
  readonly barRewrite: string;
  readonly barCompressed: string;
  readonly chartEmpty: string;
  /**
   * 有节省的桶少于 3 个时的说明：解释折线不绘制的原因，并指明节省率仍可在 KPI 和明细表中查看。
   */
  readonly chartSparseNote: string;
  /** 「最近一次」那一块的标题：两种形态问的不是同一个问题。 */
  readonly recentTitlePrefix: string;
  readonly recentTitlePipe: string;
  /** 账本里的 `command_family` 可能落成兜底串 `unknown`：给读屏与界面一句人话。 */
  readonly commandFamilyUnknown: string;
  readonly whyNone: string;
  /** `{status}`/`{family}`/`{reason}`/`{size}` 四个位。 */
  /** 跳过/失败且没量到耗时那条。 */
  readonly whyLast: string;
  /** 成功且只量到耗时。 */
  readonly whyLastLatency: string;
  /** 跳过/失败且量到耗时。 */
  readonly whyLastReasonLatency: string;
  /** 成功且两样都没量到（旧库尚未补出新列时的那一态）。 */
  readonly whyLastPlain: string;
  /** 成功且量到节省量、没量到耗时。 */
  readonly whyLastSaved: string;
  /** 成功且两样都量到：设计稿「最近一次」那一行的完整形态。 */
  readonly whyLastSavedLatency: string;
  readonly whenToday: string;
  readonly whenYesterday: string;
  /** 整页/整块空态的统一标题；正文由 `emptyWindow` / `tableEmpty` 给。 */
  readonly emptyTitle: string;
  readonly lastCompressed: string;
  readonly lastSkipped: string;
  readonly lastRewritten: string;
  readonly lastFailed: string;
  /** 改写形态只报平均（日表没留峰值），压缩形态连最大值一起报。 */
  readonly latencyLabelPrefix: string;
  readonly latencyLabelPipe: string;
  readonly dataStartLabel: string;
  readonly dataStartUnknown: string;
  /** 「数据自 YYYY-MM-DD 起」的尾字；英文不需要，留空串。 */
  readonly dataStartSuffix: string;
  /** 页脚窗口说明（{days} 为当前选择的窗口天数）。 */
  readonly windowRange: string;
  /** 可用性正常时的原因码说明；异常时改由 availability 原因码逐条给出。 */
  readonly availabilityOk: string;
  readonly loadFailed: string;
  readonly loadingLabel: string;
  readonly refresh: string;
  /** 页头的最近刷新时间（{time} 为 HH:mm）。 */
  readonly updatedAtLabel: string;
  /** KPI 瓦片的涨跌标注（{delta} 为 ↑12% 形态；粒度各自对应较前一日/周/月）。 */
  readonly kpiDeltaDay: string;
  readonly kpiDeltaWeek: string;
  readonly kpiDeltaMonth: string;
  readonly tableFilters: string;
  readonly tableCommands: string;
  readonly tableWorkdirs: string;
  readonly tableReasons: string;
  /** 明细区构成与排名部分的分组标题。 */
  readonly compositionTitle: string;
  readonly colName: string;
  readonly colFamily: string;
  readonly colWorkdir: string;
  readonly colCommands: string;
  readonly colSaved: string;
  readonly colSavings: string;
  /** 明细表底注：账本里的负数不是渲染错误，是输出变长了。 */
  readonly negativeNote: string;
  readonly colCoverage: string;
  readonly colReason: string;
  readonly colCount: string;
  /** 按目录表：该目录次数占最大目录的百分比（设计稿 D 的第三列）。 */
  readonly colShare: string;
  readonly colShareTotal: string;
  readonly tableEmpty: string;
  /** 图 + 全量表并存：details 的摘要文案（图负责趋势，表负责精确值与读屏）。 */
  readonly reasonsDetails: string;
  readonly reasonsTableCaption: string;
  readonly reasonsTableFoot: string;
  readonly workdirTableCaption: string;
  readonly workdirTableCaptionPipe: string;
  readonly filterTableCaption: string;
  readonly tableFoot: string;
  readonly workdirDetails: string;
  readonly filterDetails: string;
  /** 跳过原因构成卡右上角的总次数（{total}）。 */
  readonly pieTotal: string;
  /** 饼图的读屏名称（label/total/count 三段，按当前语言拼接）。 */
  readonly pieAria: string;
  readonly pieTooltip: string;
  readonly pieFailed: string;
  /** 行数超过单表上限时表脚的说明（total=总行数，limit=展示的上限）。 */
  readonly tableTruncated: string;
  readonly tableShown: string;
  readonly tableExpand: string;
  readonly tableCollapse: string;
  readonly reasonsOther: string;
  readonly reasonsOtherCount: string;
  readonly donutTotalLabel: string;
  readonly reasonsEmpty: string;
  readonly suggestionsTitle: string;
  readonly suggestionsEmpty: string;
  /** 建议区的四种模板：参数由 service 给（`Suggestion.params`），句子在这里拼。
   *  服务端拼中文的后果是 en 界面整块中文——界面语言只有客户端知道。 */
  readonly suggestLowYieldFilter: string;
  readonly suggestUnusedFilter: string;
  readonly suggestPotentialFilter: string;
  readonly suggestLowYieldCommand: string;
  /** 账本/统计/装配不可用的原因码。空数组时整行不出现（两个形态都可用）。 */
  readonly availPrefixReadonly: string;
  readonly availPrefixMissing: string;
  readonly availPrefixUnreadable: string;
  readonly availPrefixSchema: string;
  readonly availPrefixPtc: string;
  /** 配置里把命令改写关了。与 `missing` 分开：那是「还没跑过」，这是「不会跑」。 */
  readonly availPrefixOff: string;
  /** 配置开着、但遮蔽层一次都没装上。与 `missing` 分开：这要去看日志里的那一行。 */
  readonly availPrefixUnmounted: string;
  readonly availPipeUnavailable: string;
  readonly availProjectScopeUnavailable: string;
  /** rtk 自己那本账的对账信号（只在改写形态、账本可读、且数不为 0 时出现）。
   *  `{failures}`/`{recovered}`/`{rate}` 是解析失败数与回收率；`{locations}` 是按项目
   *  聚合的失败位置；`{oversized}` 是被 `rtk gain` 排除在汇总之外的大行数；
   *  `{entries}`/`{size}` 是取回库的条数与磁盘占用。 */
  readonly rtkSelfFailures: string;
  readonly rtkSelfFailureProjects: string;
  readonly rtkSelfOversized: string;
  readonly rtkSelfRecall: string;
  readonly rtkSelfRecallEvents: string;
  /** 这四个位全 0 时给设计稿那一句「对账一致」，而不是让页脚缺一段。 */
  readonly rtkSelfAgree: string;
}

/** 本包的 locale 命名空间。必须与 `cordis.patch.yml` 的 `id` 一致（`rtk`）。 */
const LOCALE_NS_KEY = "rtk" as const;
export type LocaleNs = typeof LOCALE_NS_KEY;
export type Translate = OfficialTranslateNS<typeof LOCALE_NS_KEY>;

// 把命名空间与键集合注册进官方的 locale 类型表：`ctx.locale.bind("rtk")` 因此能拿到键提示。
declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    rtk: keyof UiMessages;
  }
}

export const UI_MESSAGES: MessagesCatalog<UiMessages> = {
  zh: {
    cardTitle: "rtk 输出压缩",
    navLabel: "rtk 压缩",
    statusSection: "自记账统计",
    todayTitle: "今日",
    todayPrefix: "改写命令",
    todayPipe: "结果压缩",
    todayIdle: "今天还没有记录",
    todayCommandsUnit: "次",
    todaySavedUnit: "token",
    statsUnavailable: "统计读面未连接（压缩本身不受影响）",
    resetStats: "清零统计",
    resetConfirmTitle: "清零统计？",
    resetConfirmDescription:
      "会清掉 dsh 账本 $DSH_HOME/rtk/history.db 中 commands 等 rtk 表的全部记录、插件写在同一文件里的 dsh_* 统计表，以及 $DSH_HOME/rtk/recall.db 中的取回统计计数（recall_stats、tee_reads 和 recalled 标记）；已保存的取回正文会保留。这里只影响 dsh 会话的统计，你在自己终端里跑的 rtk 与它的全局账本不受影响；此操作不可撤销。",
    resetConfirmAcknowledge: "我知道这会清掉 dsh 会话的全部统计，且不可撤销",
    resetConfirmAction: "清零",
    resetCancel: "取消",
    resetClose: "关闭",
    switchSection: "开关",
    fieldCount: "{count} 字段",
    enabledLabel: "启用 rtk 压缩",
    enabledHintPrefix:
      "未手动设置时，检测到受支持的 rtk 才默认开启；手动切换会固定选择。打开后 bash 命令会先问 rtk 能否改写；问不到就原样执行。",
    enabledHintWithPipe:
      "未手动设置时，检测到受支持的 rtk 才默认开启；手动切换会固定选择。打开后按所选形态处理：改写命令，或在结果侧压缩输出；不可用或收益不足时原样放行。",
    formsLabel: "启用的形态",
    formsHint:
      "prefix = 改写命令（主路径，会 spawn `rtk rewrite`，受 rewriteTimeoutMs 管）；prefix+pipe = 额外在结果侧按 filter 压缩（B 形态）；pipe = 只压结果、不改命令（绕过拦截 bash 的护栏工具时用）。改完下一次工具调用即生效。",
    formPrefix: "仅改写命令",
    formPrefixAndPipe: "改写 + 结果压缩",
    formPipeOnly: "仅结果压缩",
    pipeDisabledHint:
      "结果压缩当前关闭：命令输出原样交给模型。打开它会按 filter 再压一遍——vitest 那一路是本包自己删掉通过行（不依赖 rtk 的解析器）。",
    denyLabel: "额外拒绝的命令（首词）",
    denyHint: "逗号分隔。命中即不改写，如 gh,npm。内置的信息损失拒绝表不受此项影响。",
    filtersLabel: "启用的结果过滤器",
    filtersHint:
      "只在包含结果压缩的形态下生效（改写 + 结果压缩 / 仅结果压缩）。可用名：{filters}。",
    minBytesLabel: "最小输入字节",
    minBytesHint: "小于它的输出不压（压了反而多出说明行）。",
    minGainLabel: "最小节省比例",
    minGainHint: "0~1。最终可见字节必须严格低于原始可见面的该比例；恰好等于阈值不采用。",
    stdoutCapLabel: "输出上限字节",
    stdoutCapHint: "工具结果正文与固定尾部的字节上限；固定尾部无法完整保留时放弃本次压缩。",
    windowHeadLabel: "日志保留头行数",
    windowHeadHint:
      "只对日志类输出（cat 日志文件 / tail / journalctl / docker logs / ps）生效，读源码不动。默认 50 行，与 rtk 的 cap 同值。",
    windowTailLabel: "日志保留尾行数",
    windowTailHint:
      "同上。尾部默认留 200 行——错误几乎总压在最后几屏。省掉的中段会落进 spill，正文首行写出取回路径。",
    warnHintLabel: "cargo test 警告提示",
    warnHintHint:
      "rtk cargo test 不保留编译警告；开着会追加一行提示，指向 cargo build / cargo check。",
    hostEnvLabel: "RTK_REWRITE_HOST",
    hostEnvHint:
      "留空 = 不设该变量（推荐）。填 openclaw 仅把无规则命中时的默认 Ask 交给 dsh 审批；rtk 仍读取 ~/.claude 规则，显式 Allow、Deny、Ask、Defer 不变。",
    saveHint: "改完点保存。带提示的项写错会让压缩整体失效，不是纯显示问题。",
    save: "保存",
    saving: "保存中…",
    revert: "撤销",
    dirtyCount: "{count} 项未保存",
    statusClean: "无改动",
    statusReadOnly: "只读（当前配置不可写）",
    saveRejected: "宿主拒绝了这次写入",
    saveFailed: "保存失败：{reason}",
    outOfRange: "超出范围",
    invalidFields: "有字段超出范围，先修正或撤销后再保存。",
    statsNote:
      "只统计 dsh 会话：改写量与压缩量的明细都记在 dsh 自己的账本（$DSH_HOME/rtk/history.db）里，rtk 由插件指到该文件，所以你终端里跑的 rtk 与 rtk gain 不受影响、也不计入这里。token 由宿主的 tokenMeter 估算（服务缺席时按 bytes/4），节省率按 token 算。",
    rtkMissingHint:
      "rtk not found：PATH 上找不到 rtk，压缩不会生效。macOS 用 brew install rtk，Windows 用 winget install rtk-ai.rtk。",
    rtkTooOldHint: "探到的 rtk 是 {version}，低于支持的 {minimum}：请升级 rtk 后再打开压缩。",
    rtkReadyHint: "就绪：{version}（{path}）",
    rtkReadyBadge: "就绪 · {version}",
    rtkDetect: "检测",
    panelLabel: "rtk 统计",
    panelPageTitle: "rtk 使用洞察",
    panelSub: "命令改写与结果压缩的效果统计",
    tabPrefix: "命令改写（prefix）",
    tabPipe: "结果压缩（pipe）",
    range7: "最近 7 天",
    range30: "最近 30 天",
    range90: "最近 90 天",
    granularityDay: "按天",
    granularityWeek: "按周",
    granularityMonth: "按月",
    kpiBashCalls: "bash 调用",
    kpiAttemptsPrefix: "尝试改写",
    kpiAttemptsPipe: "命中 filter",
    kpiSucceededPrefix: "改写成功",
    kpiSucceededPipe: "压缩成功",
    kpiCoveragePrefix: "改写覆盖",
    kpiCoveragePipe: "压缩覆盖",
    kpiRewriteCount: "改写次数",
    kpiCompressedCount: "压缩次数",
    kpiTrigger: "触发率",
    kpiTriggerHint: "改写尝试或 filter 候选 / 全部 bash 调用",
    kpiAverageLatency: "平均耗时",
    kpiLatencyHintPrefix: "改写相关命令",
    kpiLatencyHintPipe: "压缩相关命令",
    kpiSkipped: "跳过次数",
    kpiSkippedHint: "计入跳过原因的候选；改写失败、超时和校验拒绝另计",
    kpiSaved: "节省 token",
    kpiSavings: "节省率",
    rangeLabel: "时间范围",
    granularityLabel: "粒度",
    scopeLabel: "项目范围",
    scopeAll: "全部项目",
    scopeProject: "当前项目",
    scopeProjectUnavailable: "当前宿主无法解析工作目录；项目作用域暂不可用，已返回空的项目级数据。",
    recentFailuresTitle: "最近失败明细",
    recentFailuresEmpty: "当前窗口没有失败明细。",
    colTime: "时间",
    colCommand: "命令",
    colStatus: "结果",
    colLocation: "位置",
    recentRecovered: "已恢复",
    recentFailed: "未恢复",
    loadFailedChart: "图表模块没有加载起来",
    emptyWindow: "近 {days} 天没有{form}记录。换一个时间范围，或先跑几条命令。",
    chartTitlePrefix: "改写次数与节省率",
    chartTitlePipe: "压缩次数与节省率",
    chartAriaPrefix: "改写次数与节省率组合图；精确值见下方命令族表",
    chartAriaPipe: "压缩次数与节省率组合图；精确值见下方命令族表",
    barRewrite: "改写次数",
    barCompressed: "压缩次数",
    chartEmpty: "窗口内还没有数据。跑几条命令再回来。",
    chartSparseNote:
      "有节省的桶不足 3 个，所以只画柱子、不连折线（两个点连出来的线不是趋势，会当成走势读）。节省率没有丢：上面 KPI 行与下面的明细表里都有，只是没画成线。",
    recentTitlePrefix: "最近一次",
    recentTitlePipe: "最近一次",
    commandFamilyUnknown: "未识别命令",
    whyNone: "窗口内还没有任何一次尝试。",
    whyLast: "{time} · {family} · {status} · {reason}",
    whyLastLatency: "{time} · {family} {status}，耗时 {latency}",
    whyLastReasonLatency: "{time} · {family} · {status} · {reason}，耗时 {latency}",
    whyLastPlain: "{time} · {family} {status}",
    whyLastSaved: "{time} · {family} {status}，节省 {saved} token（{pct}）",
    whyLastSavedLatency: "{time} · {family} {status}，节省 {saved} token（{pct}），耗时 {latency}",
    whenToday: "今天",
    whenYesterday: "昨天",
    emptyTitle: "窗口内没有数据",
    lastCompressed: "压缩成功",
    lastSkipped: "已跳过",
    lastRewritten: "改写成功",
    lastFailed: "已失败",
    latencyLabelPrefix: "平均改写耗时",
    latencyLabelPipe: "平均 / 最大耗时",
    dataStartLabel: "数据自",
    dataStartUnknown: "还没有数据",
    dataStartSuffix: "起",
    windowRange: "窗口最近 {days} 天",
    availabilityOk: "可用性原因码 OK",
    loadFailed: "统计读面没有响应：{reason}",
    loadingLabel: "读取中…",
    refresh: "刷新",
    updatedAtLabel: "更新于 {time}",
    kpiDeltaDay: "较前一日 {delta}",
    kpiDeltaWeek: "较前一周 {delta}",
    kpiDeltaMonth: "较前一月 {delta}",
    tableFilters: "按过滤器 · 次数（全量）",
    tableCommands: "命令族排行",
    tableWorkdirs: "按目录 · 次数（全量）",
    tableReasons: "跳过原因构成",
    compositionTitle: "构成与排名：图 + 全量表",
    colName: "过滤器",
    colFamily: "命令族",
    colWorkdir: "目录",
    colCommands: "次数",
    colSaved: "节省 token",
    colSavings: "节省率",
    negativeNote: "负值表示改写后输出反而变长；量条从 0 起画，数字保留原值。",
    colCoverage: "覆盖率",
    colReason: "原因",
    colCount: "次数",
    colShare: "占最大目录",
    colShareTotal: "占比",
    tableEmpty: "这张表暂时没有记录；换个时间范围或粒度再试。",
    reasonsDetails: "查看完整原因表（{total} 类，按次数降序）",
    reasonsTableCaption: "跳过原因构成完整表",
    reasonsTableFoot: "全量 {total} 类；表内滚动，不聚合「其他」。图与表共用同一数据源。",
    workdirTableCaption: "按目录改写次数完整表",
    workdirTableCaptionPipe: "按目录压缩次数完整表",
    tableFoot: "全量降序；条形图与表同源，表负责精确值与读屏。",
    workdirDetails: "查看完整目录表（{total} 行）",
    filterDetails: "查看完整过滤器表（{total} 行）",
    filterTableCaption: "按过滤器完整表",
    pieTotal: "共 {total} 次",
    pieAria: "{label} · {total} · {count} 类",
    pieTooltip: "{name}　{value} 次（{percent}%）",
    pieFailed: "图表未能加载，精确值见下方明细",
    tableTruncated: "共 {total} 行，只展示节省最多的前 {limit} 行",
    tableShown: "已展示 {shown} / 共 {total}",
    tableExpand: "展开全量",
    tableCollapse: "收起，只看前 {limit} 行",
    reasonsOther: "其余",
    reasonsOtherCount: "其他（剩余 {count} 类）",
    donutTotalLabel: "跳过总次数",
    reasonsEmpty: "窗口内没有跳过记录。",
    suggestionsTitle: "建议",
    suggestionsEmpty: "没有需要调整的项。",
    suggestLowYieldFilter:
      "filter {filter} 收益偏低：{days} 天内命中 {attempts} 次，压成 {compressed} 次，只省下 {savingsPct}%。可以关掉它，也可以留着看长尾。配置键：enabledFilters。",
    suggestUnusedFilter:
      "filter {filter} 最近 {days} 天没有一条命令命中它。不必急着关——不命中的 filter 没有代价。配置键：enabledFilters。",
    suggestPotentialFilter:
      "最近 {days} 天有 {matches} 条命令能命中 {filter}，但它没启用。配置键：enabledFilters。",
    suggestLowYieldCommand:
      "{family} 改写收益偏低：{days} 天内改写 {attempts} 次，加权节省 {savingsPct}%。要在这类命令上省时间，得先让输出本身变小。",
    availPrefixReadonly: "沙箱是只读模式：改写的节省量读不到（改写计数照常）。",
    availPrefixMissing: "还没有 dsh 的 rtk 账本：这个 host 里还没有发生过一次成功的命令改写。",
    availPrefixUnreadable: "dsh 的 rtk 账本存在但读不出来（权限、损坏，或另一个进程正占着它）。",
    availPrefixSchema: "dsh 的 rtk 账本形状不认识（rtk 大版本变了？）。",
    availPrefixPtc:
      "当前 agent 使用 PTC 根，公开入口只有 run_code；没有可见的原始 bash 注册（宿主未提供注册解析器，或 bash 被 restrict）：prefix 未安装；pipe 仍可用。",
    availPrefixOff:
      "命令改写已在设置里关闭：这个 host 不会改写命令，压缩（pipe）不受影响。要恢复改写，在设置卡里把「命令改写」档打开。",
    availPrefixUnmounted:
      "命令改写是开着的，但这台 host 里一次都没装上遮蔽层（没有可遮蔽的 shell、rtk 不在 PATH，或注册被拒）。原因见宿主日志里的 [rtk] prefix 那一行。",
    availPipeUnavailable:
      "统计库打不开（node:sqlite 不可用或文件损坏）：压缩统计不可用，压缩本身不受影响。",
    availProjectScopeUnavailable:
      "无法确定当前项目目录：项目范围只返回空集合，未回退到全部项目数据。",
    rtkSelfFailures:
      "rtk 自己解析失败 {failures} 次，其中 {recovered} 次回落到原命令跑成了（回收率 {rate}）。",
    rtkSelfFailureProjects: "失败位置：{locations}。",
    rtkSelfOversized:
      "另有 {oversized} 次输入超过 rtk 的汇总上限（7500 token），`rtk gain` 会把这些整行排除在本页之外；本页不排除。",
    rtkSelfRecall:
      "被折叠的输出另存了 {entries} 条在 dsh 自己的 recall 库里（占 {size}），尾部指针指向那里。",
    rtkSelfRecallEvents: "rtk 另外量到 {events} 次取回，共 {tokens} token。",
    rtkSelfAgree: "与 rtk gain 对账一致。",
  },
  en: {
    cardTitle: "rtk output compression",
    navLabel: "rtk compression",
    statusSection: "Self-accounted stats",
    todayTitle: "Today",
    todayPrefix: "Command rewrite",
    todayPipe: "Output compression",
    todayIdle: "Nothing recorded today",
    todayCommandsUnit: "runs",
    todaySavedUnit: "tokens",
    statsUnavailable: "Stats channel unavailable (compression itself is unaffected)",
    resetStats: "Reset stats",
    resetConfirmTitle: "Reset the statistics?",
    resetConfirmDescription:
      "This deletes every row from rtk's tracking tables in dsh's ledger ($DSH_HOME/rtk/history.db — commands and its siblings), the dsh_* tables the plugin keeps in the same file, and recall counters in $DSH_HOME/rtk/recall.db (recall_stats, tee_reads, and recalled flags). Stored retrieval blobs are kept. Only dsh sessions are affected: the rtk you run in your own terminal and its global ledger are untouched unless the same database paths are configured. There is no undo.",
    resetConfirmAcknowledge: "I understand this clears all dsh session statistics, with no undo",
    resetConfirmAction: "Reset",
    resetCancel: "Cancel",
    resetClose: "Close",
    switchSection: "Switches",
    fieldCount: "{count} fields",
    enabledLabel: "Enable rtk compression",
    enabledHintPrefix:
      "Until set explicitly, this follows rtk readiness: on only when a supported rtk is detected; a manual toggle pins the choice. When on, bash commands are first offered to rtk; if rtk declines, the command runs unchanged.",
    enabledHintWithPipe:
      "Until set explicitly, this follows rtk readiness: on only when a supported rtk is detected; a manual toggle pins the choice. When on, the selected form rewrites commands and/or compresses their output; unavailable or low-gain results pass through unchanged.",
    formsLabel: "Enabled forms",
    formsHint:
      "prefix = rewrite the command (main path; spawns `rtk rewrite`, bounded by rewriteTimeoutMs); prefix+pipe = also compress output by filter (form B); pipe = compress output only, never rewrite (for setups that block command rewriting). A change takes effect on the next tool call.",
    formPrefix: "Rewrite only",
    formPrefixAndPipe: "Rewrite + output compression",
    formPipeOnly: "Output compression only",
    pipeDisabledHint:
      "Output compression is currently off: command output reaches the model untouched. Turning it on compresses by filter — the vitest path drops passing lines in this plugin itself, without depending on rtk's parser.",
    denyLabel: "Extra denied commands (first word)",
    denyHint:
      "Comma separated. A match skips rewriting, e.g. gh,npm. The built-in information-loss table is not affected.",
    filtersLabel: "Enabled output filters",
    filtersHint:
      "Used by every form that includes output compression (rewrite + output compression / output compression only). Available: {filters}.",
    minBytesLabel: "Minimum input bytes",
    minBytesHint: "Output smaller than this is left alone (compressing it adds lines).",
    minGainLabel: "Minimum gain ratio",
    minGainHint:
      "0-1. Final visible bytes must be strictly below this fraction of the original visible surface; equality is rejected.",
    stdoutCapLabel: "Output cap bytes",
    stdoutCapHint:
      "Byte cap for the tool result body and its fixed tail; compression is rejected when the fixed tail cannot be retained.",
    windowHeadLabel: "Log head lines kept",
    windowHeadHint:
      "Applies to log-shaped output only (cat of a log file / tail / journalctl / docker logs / ps); reading source files is never touched. Default 50, the same value rtk's cap uses.",
    windowTailLabel: "Log tail lines kept",
    windowTailHint:
      "Same scope. The tail defaults to 200 lines because failures almost always sit in the last few screens. The omitted middle goes to spill and the first body line names the retrieval path.",
    warnHintLabel: "cargo test warning hint",
    warnHintHint:
      "rtk cargo test drops compile warnings; when on, one hint line points at cargo build / cargo check.",
    hostEnvLabel: "RTK_REWRITE_HOST",
    hostEnvHint:
      "Empty = leave the variable unset (recommended). Setting openclaw only routes the default Ask after no rule matches to dsh approval; rtk still reads ~/.claude rules, and explicit Allow, Deny, Ask, or Defer decisions are unchanged.",
    saveHint:
      "Save when done. Items marked with a warning can disable compression entirely if mistyped - they are not cosmetic.",
    save: "Save",
    saving: "Saving...",
    revert: "Revert",
    dirtyCount: "{count} unsaved",
    statusClean: "No changes",
    statusReadOnly: "Read-only (configuration not writable)",
    saveRejected: "The host rejected this write",
    saveFailed: "Save failed: {reason}",
    outOfRange: "out of range",
    invalidFields: "Some fields are out of range; fix them or revert before saving.",
    statsNote:
      "Dsh sessions only: rewrite and compression details both live in dsh's own ledger ($DSH_HOME/rtk/history.db), and the plugin points rtk at that file, so the rtk you run in your own terminal and `rtk gain` are neither affected nor counted here. Tokens are estimated by the host tokenMeter (bytes/4 when that service is absent) and the savings rate is computed on tokens.",
    rtkMissingHint:
      "rtk not found on PATH, so compression cannot run. macOS: brew install rtk. Windows: winget install rtk-ai.rtk.",
    rtkTooOldHint:
      "Found rtk {version}, below the supported {minimum}: upgrade rtk before enabling compression.",
    rtkReadyHint: "Ready: {version} ({path})",
    rtkReadyBadge: "Ready · {version}",
    rtkDetect: "Detect",
    panelLabel: "rtk stats",
    panelPageTitle: "rtk insights",
    panelSub: "Effectiveness stats for command rewriting and output compression",
    tabPrefix: "Command rewrite (prefix)",
    tabPipe: "Output compression (pipe)",
    range7: "Last 7 days",
    range30: "Last 30 days",
    range90: "Last 90 days",
    granularityDay: "By day",
    granularityWeek: "By week",
    granularityMonth: "By month",
    kpiBashCalls: "bash calls",
    kpiAttemptsPrefix: "Rewrite attempts",
    kpiAttemptsPipe: "Filter hits",
    kpiSucceededPrefix: "Rewritten",
    kpiSucceededPipe: "Compressed",
    kpiCoveragePrefix: "Rewrite coverage",
    kpiCoveragePipe: "Compression coverage",
    kpiRewriteCount: "Rewrite count",
    kpiCompressedCount: "Compression count",
    kpiTrigger: "Trigger rate",
    kpiTriggerHint: "rewrite attempts or filter candidates / all bash calls",
    kpiAverageLatency: "Avg latency",
    kpiLatencyHintPrefix: "rewrite-related commands",
    kpiLatencyHintPipe: "compression-related commands",
    kpiSkipped: "Skipped",
    kpiSkippedHint:
      "candidates counted with a skip reason; rewrite failures, timeouts, and verification rejects are separate",
    kpiSaved: "Tokens saved",
    kpiSavings: "Savings",
    rangeLabel: "Time range",
    granularityLabel: "Granularity",
    scopeLabel: "Project scope",
    scopeAll: "All projects",
    scopeProject: "Current project",
    scopeProjectUnavailable:
      "The host could not resolve the working directory; project-scoped data is empty and all-project data is not substituted.",
    recentFailuresTitle: "Recent failures",
    recentFailuresEmpty: "No failure details in this window.",
    colTime: "Time",
    colCommand: "Command",
    colStatus: "Result",
    colLocation: "Location",
    recentRecovered: "Recovered",
    recentFailed: "Not recovered",
    loadFailedChart: "the chart module did not load",
    emptyWindow:
      "No {form} activity in the last {days} days. Try another range, or run a few commands first.",
    chartTitlePrefix: "Rewrites and savings rate",
    chartTitlePipe: "Compressions and savings rate",
    chartAriaPrefix:
      "Rewrite count and savings-rate chart; exact values in the command-family table below",
    chartAriaPipe:
      "Compression count and savings-rate chart; exact values in the command-family table below",
    barRewrite: "Rewrites",
    barCompressed: "Compressions",
    chartEmpty: "No data in this window yet. Run a few commands and come back.",
    chartSparseNote:
      "Fewer than 3 buckets have savings, so this is bars only — a line through two points reads as a trend that is not there. The rate is not missing: it is in the KPI row above and in the tables below, just not drawn as a line.",
    recentTitlePrefix: "Latest",
    recentTitlePipe: "Latest",
    commandFamilyUnknown: "Unknown command",
    whyNone: "No attempt in this window yet.",
    whyLast: "{time} · {family} · {status} · {reason}",
    whyLastLatency: "{time} · {family} {status}, {latency}",
    whyLastReasonLatency: "{time} · {family} · {status} · {reason}, {latency}",
    whyLastPlain: "{time} · {family} {status}",
    whyLastSaved: "{time} · {family} {status}, saved {saved} tokens ({pct})",
    whyLastSavedLatency: "{time} · {family} {status}, saved {saved} tokens ({pct}), {latency}",
    whenToday: "today",
    whenYesterday: "yesterday",
    emptyTitle: "No data in this window",
    lastCompressed: "compressed",
    lastSkipped: "skipped",
    lastRewritten: "rewritten",
    lastFailed: "failed",
    latencyLabelPrefix: "Avg rewrite latency",
    latencyLabelPipe: "Avg / max latency",
    dataStartLabel: "Data since",
    dataStartUnknown: "no data yet",
    dataStartSuffix: "onward",
    windowRange: "window last {days} days",
    availabilityOk: "availability reason OK",
    loadFailed: "The stats channel did not respond: {reason}",
    loadingLabel: "Loading...",
    refresh: "Refresh",
    updatedAtLabel: "Updated {time}",
    kpiDeltaDay: "vs prior day {delta}",
    kpiDeltaWeek: "vs prior week {delta}",
    kpiDeltaMonth: "vs prior month {delta}",
    tableFilters: "By filter · calls (all)",
    tableCommands: "Command families",
    tableWorkdirs: "By directory · calls (all)",
    tableReasons: "Why calls were skipped",
    compositionTitle: "Composition and ranking: charts + full tables",
    colName: "Filter",
    colFamily: "Command family",
    colWorkdir: "Directory",
    colCommands: "Calls",
    colSaved: "Tokens saved",
    colSavings: "Savings",
    negativeNote:
      "A negative value means the rewrite produced more output; bars start at 0 while the number keeps its sign.",
    colCoverage: "Coverage",
    colReason: "Reason",
    colCount: "Count",
    colShare: "Share of largest",
    colShareTotal: "Share",
    tableEmpty: "No records in this table yet. Try another range or granularity.",
    reasonsDetails: "Show the full reason table ({total} categories, by count)",
    reasonsTableCaption: "Complete skip-reason breakdown",
    reasonsTableFoot:
      'All {total} categories; scrolls in place, no "Other" rollup. The pie and the table share one source.',
    tableFoot:
      "All rows in descending order; the bars and the table share one source, and the table carries exact values and screen-reader text.",
    workdirTableCaption: "Complete rewrite count by directory",
    workdirTableCaptionPipe: "Complete compression count by directory",
    workdirDetails: "Show the full directory table ({total} rows)",
    filterDetails: "Show the full filter table ({total} rows)",
    filterTableCaption: "Complete by-filter table",
    pieTotal: "{total} total",
    pieAria: "{label} · {total} · {count} categories",
    pieTooltip: "{name}  {value} calls ({percent}%)",
    pieFailed: "The chart did not load; exact values are in the table below",
    tableTruncated: "{total} rows total; showing the top {limit} by savings",
    tableShown: "Showing {shown} of {total}",
    tableExpand: "Show all",
    tableCollapse: "Collapse to the top {limit}",
    reasonsOther: "Other",
    reasonsOtherCount: "Other ({count} categories)",
    donutTotalLabel: "total skips",
    reasonsEmpty: "No skips recorded in this window.",
    suggestionsTitle: "Suggestions",
    suggestionsEmpty: "Nothing to adjust.",
    suggestLowYieldFilter:
      "Filter {filter} yields little: {attempts} hits in {days} days, {compressed} actually compressed, only {savingsPct}% saved. Turn it off, or keep it for the long tail. Config key: enabledFilters.",
    suggestUnusedFilter:
      "Filter {filter} was enabled but nothing matched it in the last {days} days. No rush to disable it — a filter that never matches costs nothing. Config key: enabledFilters.",
    suggestPotentialFilter:
      "{matches} commands in the last {days} days could match {filter}, which is not enabled. Config key: enabledFilters.",
    suggestLowYieldCommand:
      "Rewriting {family} yields little: {attempts} rewrites in {days} days, {savingsPct}% weighted savings. To save time on these, the output itself has to get smaller.",
    availPrefixReadonly:
      "The sandbox is read-only, so rewrite savings cannot be read (counts still work).",
    availPrefixMissing:
      "No rtk ledger for dsh yet: no successful rewrite has happened in this host.",
    availPrefixUnreadable:
      "The rtk ledger for dsh exists but cannot be read (permissions, corruption, or another process holding it).",
    availPrefixSchema: "The rtk ledger for dsh has an unrecognised shape (did rtk change majors?).",
    availPrefixPtc:
      "This agent uses a PTC root whose only public entry is run_code; no raw bash registration is visible (the host exposes no registration resolver, or bash is restricted), so the prefix shadow is not installed; pipe remains available.",
    availPrefixOff:
      "Command rewriting is turned off in settings: this host will not rewrite commands; compression (pipe) is unaffected. Turn the rewriting option back on in the settings card to restore it.",
    availPrefixUnmounted:
      "Command rewriting is enabled, but the shadow layer was never installed on this host (no shell tool to shadow, rtk missing from PATH, or the registration was rejected). See the [rtk] prefix line in the host log.",
    availPipeUnavailable:
      "The stats database cannot be opened (node:sqlite missing or file corrupt): compression stats are unavailable, compression itself is unaffected.",
    availProjectScopeUnavailable:
      "The current project directory could not be resolved: project scope returns an empty set instead of falling back to all projects.",
    rtkSelfFailures:
      "rtk itself failed to parse {failures} commands and fell back to running {recovered} of them as-is (recovery rate {rate}).",
    rtkSelfFailureProjects: "Failure locations: {locations}.",
    rtkSelfOversized:
      "Another {oversized} calls had inputs above rtk's summary cap (7500 tokens); `rtk gain` excludes those rows entirely, this page does not.",
    rtkSelfRecall:
      "Folded output is kept in dsh's own recall database: {entries} entries, {size} on disk. The trailing pointers refer to it.",
    rtkSelfRecallEvents: "rtk measured {events} recall emissions, {tokens} tokens in total.",
    rtkSelfAgree: "Reconciled with rtk gain.",
  },
};
