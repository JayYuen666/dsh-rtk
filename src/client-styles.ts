import { RTK_LOGO_DATA_URI } from "./rtk-icon.ts";

/** 卡片自有样式；共享卡片样式由 shared 客户端行通过 meta.stylesheets 注册。 */
export const CARD_CSS = [
  ".rtkc-note{font-size:12px;line-height:1.7;color:var(--dsw-alias-label-secondary,inherit);margin:6px 0}",
  // 提示条：宿主没有「警告底色」这一档别名（`--dsw-alias-state-warn-primary` 是实心琥珀色，
  // 铺成底会把正文压死），所以这里用同色系淡底写死——深浅主题各看得清，也不冒充宿主的语义色。
  // 今日摘要：卡片里的 KPI 格。**不复用洞察页那六格**：那是窗口总量、这是今日单形态，
  // 标签与量纲都不同；共用一套类名会让两处任何一次微调互相牵连。
  ".rtkc-today-block{margin:8px 0 4px}",
  ".rtkc-today-block .rtkc-subtitle{margin:0 0 10px}",
  // 卡片里的两格：比洞察页的六格高一点点（多一行量条），窄屏各占一半、再窄就整行。
  ".rtkc-today-block .rtkc-kpis{grid-template-columns:repeat(auto-fit,minmax(150px,1fr))}",
  // 这里只补卡片特有的两点（竖排、给右上角留位）；`gap` 与 `padding` 交给 `.rtkc-kpi`
  // ——两处都写时后加载的那条赢，而「哪条赢」取决于样式注入顺序，不是我们能保证的事。
  ".rtkc-kpi-card{flex-direction:column;position:relative}",
  '.rtkc-kpi-card[data-idle="true"]{opacity:.72}',
  ".rtkc-kpi-body{display:flex;flex-direction:column;gap:6px;min-width:0}",
  ".rtkc-kpi-line{display:flex;align-items:baseline;gap:4px;flex-wrap:wrap;line-height:1.35}",
  ".rtkc-kpi-line .rtkc-kpi-value{font-size:16px}",
  // 量纲词比数字小两档、比标签淡：`67 次 · 81.3k token` 里读者先看数字，但不知道单位就
  // 得回头猜「67 是什么」。放在数字右侧而不是标签里，是因为两格的单位都不同。
  ".rtkc-kpi-unit{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,inherit)}",
  ".rtkc-kpi-sep{font-size:11px;color:var(--dsw-alias-label-secondary,inherit);opacity:.6;margin:0 2px}",
  // 量条 + 百分比：条给「占比感」，数字给准值。条在前数字在后，读起来是「占这么多，61.3%」。
  // 条自己是独立元素而不是伪元素：宽度要跟着 `style.width` 走，伪元素塞不进去。
  ".rtkc-kpi-meter{display:flex;align-items:center;gap:8px}",
  ".rtkc-kpi-bar{flex:1;height:4px;border-radius:2px;background:var(--dsw-alias-border-l3,rgba(127,127,127,.28));overflow:hidden}",
  ".rtkc-kpi-bar-fill{display:block;height:100%;border-radius:2px;background:var(--rtkc-chart-bar);transition:width .2s ease-out}",
  ".rtkc-kpi-rate{font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,inherit);min-width:44px;text-align:right}",
  ".rtkc-kpi-idle{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit)}",
  // 一级分区里没有插件页那层卡片外壳，自己给一点上下留白，样式与插件页那张卡一致。
  // 导航图标：官方标记的 PNG 当 alpha 遮罩，颜色由 `background-color: currentColor` 给，
  // 于是深色主题是浅色标记、浅色主题是深色标记，跟宿主导航行同色。图形一个像素都不改。
  // data URI 来自 `./rtk-icon.ts` 的常量而不是在这里再抄一份字面量：两处字面量迟早会不同步。
  `.rtkc-icon{display:inline-block;background-color:currentColor;-webkit-mask-size:100% 100%;mask-size:100% 100%;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-image:url(${RTK_LOGO_DATA_URI});mask-image:url(${RTK_LOGO_DATA_URI})}`,
  // ---- Insights 页 ----
  //
  // 字号阶梯（页面只用这四档，别再临时插 13px / 14px）：11 元信息与表头、12 正文与表格、
  // 17 KPI 数字、1.05em 页标题。行高统一 1.5~1.65——这张页面数字多，行距紧了会挤成一团。
  //
  // 颜色只走三个来源：宿主别名变量（`--dsw-alias-*`，深浅主题自动跟）、本包四个图表变量、
  // 三个语义色（成功绿 / 跳过黄 / 失败红）。语义色在浅色主题下要另一套，所以按
  // `body:not([data-ds-dark-theme])` 覆盖一次，而不是把深色值写死。
  //
  // 宿主**没有** `bg-secondary` / `bg-primary` / `border-dim` / `bg-warning` 这四个别名（那是
  // 我们早期凭空写的，全会静默落到 fallback）。真实的对应物记在这里，别再靠猜：
  //   卡片底   `--dsw-alias-card-fill`（暗 #212123 / 亮 #fafafa）
  //   内层块   `--dsw-alias-card-tile-fill`（暗 5% 白 / 亮 50% 白，叠在卡片底上）
  //   边框     `--dsw-alias-border-l1/l2/l3`（暗 #ffffff0f/1f/29，亮 #0000000a/1a/1f）
  //   hover 底 `--dsw-alias-interactive-bg-hover`（暗 #ffffff14 / 亮 #2631480f）
  //   层底     `--dsw-alias-bg-layer-1/2/3`（暗 #232324/#2c2c2e/#353638，亮三档都是 #fff）
  // 下面四个本包变量把「表面 / 内层 / 描边 / 悬停」收成一层间接：改主题只改这四行。
  ":root{--rtkc-chart-bar:#3b6ef6;--rtkc-chart-line:#e08a2e;--rtkc-chart-text:#667085;--rtkc-chart-grid:#e4e7ec;--rtkc-chart-tooltip-bg:rgba(255,255,255,.96);--rtkc-chart-tooltip-text:#1c1d22;--rtkc-gap:12px}",
  // 四个表面变量必须挂在 **body** 上而不是 :root：宿主把 `--dsw-alias-*` 全定义在 body
  // （真机 `getComputedStyle(document.body).getPropertyValue("--dsw-alias-card-fill")` 有值，
  // `document.documentElement` 上是空串）。挂在 :root 时 `var()` 在 html 上求值就落到 fallback，
  // 于是主题换了、卡片底纹却一直是写死的那个 #1c1d20。
  "body{--rtkc-surface:var(--dsw-alias-card-fill,#1c1d20);--rtkc-tile:var(--dsw-alias-card-tile-fill,rgba(255,255,255,.06));--rtkc-line:var(--dsw-alias-border-l2,rgba(127,127,127,.22));--rtkc-hover:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));--rtkc-raised:var(--dsw-alias-bg-layer-2,#2c2c2e);--rtkc-chart-bar:var(--dsw-alias-state-business-primary,#3b6ef6);--rtkc-chart-line:var(--dsw-alias-state-warn-primary,#e08a2e);--rtkc-chart-text:var(--dsw-alias-label-tertiary,#9aa3b2);--rtkc-chart-grid:var(--dsw-alias-border-l2,#ffffff1f);--rtkc-chart-tooltip-bg:var(--dsw-alias-tooltip-bg,rgba(24,26,32,.94));--rtkc-chart-tooltip-text:var(--dsw-alias-tooltip-label,#f2f4f7)}",
  // 图表配色走 CSS 变量：ECharts 在 chunk 里，读不到本包的样式表，只能由入口在挂载时
  // 用 getComputedStyle 从这里取（见 `./insights-chart.ts` 的 paletteOf）。
  //
  // 轴文字与网格线**必须分主题**：上面 `:root` 那两个是浅色主题的取值（深灰字 + 浅灰线），
  // 直接用在深色卡片上就是「深灰字压在 #212123 上」，对比度不足 4.5:1，真机上看不清刻度。
  // 这样写在 body 上而不是只在 :root 改一次，是因为宿主的主题切换只改 body 的属性、不重渲染
  // 本组件——`useChart` 里那条 MutationObserver 观察到属性变化后，会重新读这里取色再 update。
  // 主图轴与饼图的取色都走宿主语义令牌（设计稿 renderMain/renderPie 的同一组）：
  // 轴字是 label-tertiary，网格是 border-l2，类目色是 state/chart-*，切主题时宿主改
  // body 上的这几枚，`useChart` 的 MutationObserver 会重新读一遍。
  ".rtkc-page{display:flex;flex-direction:column;gap:var(--rtkc-gap);padding:4px 0 12px}",
  // 洞察页是主面板里的一整页，而宿主给它的容器**自己不滚**：ui-layout 的 `.centerCol`
  // 声明 `overflow:hidden`（AppFrame.module.css），中间也没有任何带滚动能力的包装层——
  // 官方两个一级页（插件页、任务页）都是页面自己开 `overflow-y:auto` 才滚得动。
  // 缺了这一条的症状是「数据一多，下半页连同表格直接看不见，也没有滚动条」。
  //
  // 用 `[data-panel]` 限定：设置卡外壳 `RtkSection` 也复用 `.rtkc-page`，而那一层的滚动
  // 由宿主设置页容器负责；在这里统一加 `flex:1` 会让卡片在设置页里被拉满整屏。
  // `scrollbar-gutter:stable` 是为了内容增长时不左右跳（官方任务页同款）。
  //
  // 那三个 `--dsh-scrollbar-*` 是宿主 ui-theme `styles/scrollbar.css` 读的几何量：默认 5px 宽、
  // 0px 边框，在深色卡片面上几乎看不出有滚动条。官方任务页（`TaskManagerPage.module.css` 的
  // `.pageScroll`）也是 9px + 2px 内缩，这里跟它对齐：拇指实际 5px、离边 2px，才看得出「还能往下滚」。
  // 配色用 l2 一对——本页的底色是卡片面，l1 那对是给基础面的。
  ".rtkc-page[data-panel]{flex:1 1 auto;min-height:0;box-sizing:border-box;overflow-y:auto;overflow-x:hidden;scrollbar-gutter:stable;padding:0;--dsh-scrollbar-width:9px;--dsh-scrollbar-thumb-border:2px;--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2)}",
  // 内容列：设计稿 D 定 860px 内容宽（页头、工具栏、KPI、图与表同列）。列自身留 24px
  // 横向内边距，所以外层限宽按 860 + 48 算；否则卡片只剩 812px，比设计稿窄一档。
  ".rtkc-column{width:100%;max-width:908px;box-sizing:border-box;margin:0 auto;display:flex;flex-direction:column;gap:14px;padding:12px 24px;container-type:inline-size}",
  // 设计稿 D 的六格 KPI 下限是 118px（`.insights .kpi-grid`）：860 内容宽刚好六列。
  // 用容器查询而不是视口查询：侧栏收起后视口没变、内容列却从 730 变成 860，六格必须跟着变。
  ".rtkc-column .dsu-kpiGrid{grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:10px}",
  "@container (max-width:760px){.rtkc-column .dsu-kpiGrid{grid-template-columns:repeat(3,minmax(0,1fr))}}",
  "@container (max-width:520px){.rtkc-column .dsu-kpiGrid{grid-template-columns:repeat(2,minmax(0,1fr))}}",
  // 页头与控件的节奏照设计稿：头部下 18px、工具栏下 16px（列 gap 14 补差值）。
  ".rtkc-page-head{display:flex;align-items:center;gap:14px;margin-bottom:4px}",
  ".rtkc-page-actions{margin-left:auto;display:flex;align-items:center;gap:10px}",
  ".rtkc-page-titlewrap{display:flex;align-items:center;gap:14px;min-width:0}",
  ".rtkc-page-badge{width:38px;height:38px;border-radius:10px;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent);color:var(--dsw-alias-state-business-primary)}",
  ".rtkc-cliRow{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}",
  ".rtkc-cliPath{min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:var(--dsw-alias-label-tertiary,inherit)}",
  ".rtkc-page-titles{display:flex;flex-direction:column;min-width:0}",
  ".rtkc-page-title{font-size:18px;font-weight:650;margin:0;line-height:1.4}",
  ".rtkc-page-sub{margin:1px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary,inherit);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}",
  ".rtkc-updated{font-size:12px;color:var(--dsw-alias-label-tertiary,inherit);white-space:nowrap}",
  // 刷新按钮照设计稿 D 的 `.btn btn-secondary btn-sm`：28px 高、常驻 0.5px 描边，
  // 页头右侧要能一眼看出这是可点的动作，而不是一行灰字。
  ".rtkc-refresh{font:inherit;font-size:12px;box-sizing:border-box;height:28px;line-height:1;padding:0 10px;border-radius:6px;border:.5px solid var(--rtkc-line);background:var(--rtkc-surface);color:var(--dsw-alias-label-secondary,inherit);cursor:pointer;transition:background .12s,border-color .12s,color .12s}",
  ".rtkc-refresh:hover:not(:disabled){background:var(--rtkc-hover);border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.42));color:var(--dsw-alias-label-primary,inherit)}",
  ".rtkc-refresh:disabled{opacity:.55;cursor:default}",
  // 控件区：上行形态（换页签换的是**整种数据**）、下行时间（换的是同一种数据的一段）。
  // 两行之间留 12px、组内 8px：页签与时间栏不是同一级控件，挤成一行时用户会以为切页签
  // 也会换时间范围（真机反馈原话就是「时间作为筛选条件需单独设计位置」）。
  ".rtkc-page-controls{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px;margin-bottom:2px}",
  ".rtkc-controls{display:flex;flex-wrap:wrap;align-items:center;gap:8px}",
  // 时间栏：一组「标签 + 两个下拉」，自己一块浅底，与页签在视觉上分成两件不同的事。
  // 标签与下拉之间 8px、下拉之间 8px，两侧内边距不对称（左 10 右 6）——右边紧贴下拉的
  // 圆角，留同样的 10px 会让整块看起来右侧空了一块。
  ".rtkc-timebar{display:flex;flex-wrap:wrap;align-items:center;flex:0 0 auto;gap:8px}",
  ".rtkc-timebar-label{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}",
  // 时间栏下拉：外观照设计稿 `.select .input`——appearance:none 去掉系统白箭头，
  // 自绘右侧 8px 折角；28px 高、14px 字、min-width 96px，底色取宿主输入框的 bg-layer-3。
  // 每一块都是卡片：深色主题下只靠间距分块，信息一多就糊成一片。
  // 内边距照设计稿 chart-card 的 16px 18px。
  ".rtkc-card{padding:16px 18px;border-radius:12px;border:.5px solid var(--rtkc-line);background:var(--rtkc-surface)}",
  ".rtkc-block{margin:0}",
  ".rtkc-subtitle{font-size:14px;font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-label-primary,inherit);margin:0 0 10px}",
  // KPI：数字大、标签小，卡片之间 10px。hover 时描边亮一档，让人知道这块是可以停下来看的。
  ".rtkc-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(104px,1fr));gap:10px}",
  ".rtkc-kpi{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:9px;background:var(--rtkc-tile);border:1px solid var(--rtkc-line);transition:border-color .12s,transform .12s}",
  ".rtkc-kpi:hover{border-color:var(--dsw-alias-border-l3,rgba(127,127,127,.42))}",
  ".rtkc-kpi-label{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}",
  ".rtkc-kpi-value{font-size:17px;line-height:1.25;font-weight:600;font-variant-numeric:tabular-nums}",
  // ---- 数字滚动（只在前三格次数上播一次）----
  // 纯 CSS：注册一个整数型自定义属性让浏览器能对它插值，再用 `counter()` 把它画成文本。
  // 没有 JS 定时器、没有逐帧 setState —— 动画不占主线程。
  // 三条一起才成立：
  // ① `font-size:0` 让元素自身文本不可见（否则浏览器画的是最终值，动画看起来没发生）；
  // ② `counter-reset` 把计数器绑到那个自定义属性上，`::after` 用 `counter()` 画出来；
  // ③ `content: counter(x) / ""` —— 斜杠后是替代文本，写空串表示「它是装饰、别再念一遍」，
  //    否则读屏会把同一个数字念两次。
  // 减少动效时**不能删掉动画**：起手的 0 是靠 keyframes 给的，删了动画就只剩
  // `initial-value:0`，数字会永远停在 0。把时长压到 1ms 等价于「直接给终值」。
  // 洞察页主图 220px（设计稿 D 的标准档；设置卡是 `.rtkc-card-chart` 的 162px 紧凑档）。
  ".rtkc-chart{width:100%;height:220px}",
  // 图头与图例：标题左、图例右；色块 8px。柱子那枚始终在场，折线那枚只在 combo 时补上。
  ".rtkc-chart-head{display:flex;align-items:center;gap:12px;margin-bottom:10px}",
  ".rtkc-chart-head .rtkc-subtitle{margin:0}",
  ".rtkc-chart-legend{margin-left:auto;display:flex;gap:14px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}",
  ".rtkc-chart-legend span{display:flex;align-items:center;gap:6px}",
  ".rtkc-chart-legend i{width:8px;height:8px;border-radius:2px;display:inline-block;background:var(--rtkc-chart-bar)}",
  // 设置卡里的那张小图（`.rtkc-card-chart`）是 162px 紧凑档：洞察页的 220px 到了卡片里
  // 会顶掉字段节奏。ECharts 的 `grid` 上下各留边给刻度与轴标签，64px 时绘图区只剩约 10px
  // ——真机上表现为「一条横线 + 两个看不见的柱」，看着像图坏了。
  ".rtkc-card-chart{width:100%;height:162px;margin:10px 0 2px}",
  // 语义色点：成功绿 / 跳过黄 / 失败红。语义色在浅色主题下压暗一档（见下方覆盖）。
  // 「最近一次」整行按结局染色：7px 的圆点在一屏数字里太轻，一眼扫过去分不出上一次是成功
  // 还是跳过。左边一条 2px 竖线 + 一层极淡底色，颜色与文字同时在场（不靠颜色单独表意——
  // 色弱用户读到的仍是那行「已跳过 · git status · too-small」）。
  ".rtkc-recent{display:flex;align-items:center;gap:10px;margin:0;padding:10px 14px;border-radius:8px;border-left:4px solid transparent;background:var(--rtkc-tile);font-size:14px;line-height:1.5}",
  '.rtkc-recent[data-tone="ok"]{border-left-color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent)}',
  '.rtkc-recent[data-tone="skip"]{border-left-color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 9%,transparent)}',
  '.rtkc-recent[data-tone="fail"]{border-left-color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}',
  // 「最近一次」条内的语气标签：随结局染色（设计稿 .why 的 .w-tone）。
  ".rtkc-whyTone{flex:none;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,inherit);white-space:nowrap}",
  '.rtkc-recent[data-tone="ok"] .rtkc-whyTone{color:var(--dsw-alias-state-success-primary)}',
  '.rtkc-recent[data-tone="skip"] .rtkc-whyTone{color:var(--dsw-alias-state-warn-primary)}',
  '.rtkc-recent[data-tone="fail"] .rtkc-whyTone{color:var(--dsw-alias-state-error-primary)}',
  // 明细区两张表卡之间的间距：rtkc-block 把 section 的 margin 清零后它们原本是贴死的。
  // 表区相对上一块的设计稿节奏是 26px（列 gap 14 补 12）。
  ".rtkc-tables{display:flex;flex-direction:column;gap:14px;margin-top:12px}",
  // 设计稿 D 的「构成与排名：图 + 全量表」是独立分组标题，位于命令族表之后。
  ".rtkc-groupHead{margin-top:10px}",
  ".rtkc-groupHead .rtkc-subtitle{margin:0}",
  ".rtkc-navCount{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-secondary,inherit);font-variant-numeric:tabular-nums;white-space:nowrap}",
  ".rtkc-panelSection{display:flex;flex-direction:column;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary,inherit)}",
  ".rtkc-panelSection strong{color:var(--dsw-alias-label-primary,inherit);font-variant-numeric:tabular-nums;font-weight:600}",
  ".rtkc-tableFoot{display:flex;align-items:center;gap:10px;flex-wrap:wrap}",
  ".rtkc-expand{appearance:none;border:0;background:transparent;color:var(--dsw-alias-state-business-primary);font:inherit;font-size:12px;padding:0;cursor:pointer}",
  ".rtkc-expand:hover{text-decoration:underline}",
  ".rtkc-expand:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:2px}",
  // 跳过原因构成：实心饼 + 右侧图例（前 6 大 + 其余）。饼 240px，图例限高 240 内部滚动。
  ".rtkc-pieEchartWrap{position:relative;width:100%;min-width:0}",
  ".rtkc-pieEchart{width:100%;height:320px}",
  // 图 + 全量表：details 收起时卡内只留图形，展开后给精确值与全量行（表内 300px 滚动）。
  ".rtkc-card-head{display:flex;align-items:center;gap:12px;margin-bottom:10px}",
  ".rtkc-card-head .rtkc-subtitle{margin:0}",
  ".rtkc-total{margin-left:auto;font-size:12px;color:var(--dsw-alias-label-tertiary,inherit);font-variant-numeric:tabular-nums}",
  ".rtkc-details{border-top:1px solid var(--rtkc-line);margin-top:12px;padding-top:8px}",
  ".rtkc-details summary{font-size:12px;color:var(--dsw-alias-label-secondary,inherit);cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:6px;padding:4px 0;border-radius:4px}",
  ".rtkc-details summary::-webkit-details-marker{display:none}",
  '.rtkc-details summary::before{content:"▸";color:var(--dsw-alias-label-tertiary,inherit);font-size:10px}',
  '.rtkc-details[open] summary::before{content:"▾"}',
  ".rtkc-details summary:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}",
  ".rtkc-details[open] summary{margin-bottom:8px}",
  ".rtkc-details .dsu-tblWrap{border:0;border-top:.5px solid var(--rtkc-line);border-radius:0;max-height:300px;overflow:auto}",
  // 排名比较：12px 圆角轨道、业务色填充、值右对齐；列表全量降序、限高 420px 内部滚动。
  ".rtkc-hbars{display:flex;flex-direction:column;gap:10px;max-height:420px;overflow-y:auto;margin:2px 0 0}",
  ".rtkc-hbar{display:grid;grid-template-columns:minmax(0,220px) 1fr 56px;gap:12px;align-items:center;font-size:12px}",
  ".rtkc-hbName{color:var(--dsw-alias-label-secondary,inherit);font-family:var(--dsw-font-mono,monospace);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
  ".rtkc-hbTrack{height:12px;border-radius:999px;background:var(--rtkc-hover);overflow:hidden}",
  ".rtkc-hbFill{display:block;height:100%;border-radius:999px;background:var(--rtkc-chart-bar)}",
  ".rtkc-hbVal{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,inherit)}",
  // 明细表照设计稿 .tbl：正文 14px、格 10px 12px、表头/表脚用卡片内层底 `--tile`。
  // shared 的 DataTable 默认 12px（设置卡那一档），洞察页是阅读面，字号大一档。
  ".rtkc-page[data-panel] .dsu-tbl{font-size:14px}",
  // 表头一律单行：命令族表五列里「次数」只有两字，允许折行会变成「次/数」两行，
  // 既抬高表头又打断对齐。设计稿的表头都是单行。
  // 背景必须是**不透底**的卡片色叠 tile：只写 `background:var(--rtkc-tile)`（5% 白）
  // 在 sticky 表头下会透出滚动到下面的行，看起来像两行字压在一起。
  ".rtkc-page[data-panel] .dsu-tbl th{white-space:nowrap;padding:8px 12px;background-color:var(--rtkc-surface);background-image:linear-gradient(var(--rtkc-tile),var(--rtkc-tile))}",
  ".rtkc-page[data-panel] .dsu-tbl td{padding:10px 12px}",
  ".rtkc-page[data-panel] .dsu-tblSticky td:first-child{background:var(--rtkc-surface)}",
  ".rtkc-page[data-panel] .dsu-tblSticky th:first-child{background-color:var(--rtkc-surface);background-image:linear-gradient(var(--rtkc-tile),var(--rtkc-tile))}",
  ".rtkc-page[data-panel] .dsu-tblFoot{font-size:12px;padding:8px 12px;background:var(--rtkc-tile);color:var(--dsw-alias-label-tertiary,inherit)}",

  // 建议区相对上一块的设计稿节奏是 22px（列 gap 14 补 8）；卡内条目纵向 8px 一档
  // （设计稿的建议列就是 gap:8px 的纵向排布），小标题的下距交给 gap 统一管。
  ".rtkc-suggest{margin-top:8px;display:flex;flex-direction:column;gap:8px;align-items:stretch}",
  ".rtkc-suggest .rtkc-subtitle{margin:0}",
  // 建议条目：一行一张安静的小卡，底色只比页面高半档；语气色只落在 3px 左边线和图标上。
  // 5 条建议若每条都铺整块 callout 底色，蓝/琥珀会变成五条「警报」，反而看不出哪条更急。
  ".rtkc-suggestItem{--rtkc-suggest-tone:var(--dsw-alias-state-business-primary);width:100%}",
  '.rtkc-suggestItem[data-tone="warn"]{--rtkc-suggest-tone:var(--dsw-alias-state-warn-primary)}',
  '.rtkc-suggestItem[data-tone="muted"]{--rtkc-suggest-tone:var(--dsw-alias-label-tertiary)}',
  ".rtkc-suggestItem .dsu-callout{width:100%;box-sizing:border-box;background:var(--rtkc-tile);border:.5px solid var(--rtkc-line);border-left:3px solid var(--rtkc-suggest-tone);border-radius:8px;padding:9px 12px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary,inherit)}",
  '.rtkc-suggestItem[data-tone="muted"] .dsu-callout{color:var(--dsw-alias-label-secondary,inherit)}',
  // 建议条目还有自己的 muted 档（启用但未命中），所以图标按 --rtkc-suggest-tone 收一次；
  // 普通 Callout（图表稀疏提示等）直接用 shared 的语义色，不再在本页叠一层兜底。
  ".rtkc-page[data-panel] .rtkc-suggestItem .dsu-calloutIcon{width:16px;height:16px;border-radius:999px;background:color-mix(in srgb,var(--rtkc-suggest-tone) 16%,transparent);color:var(--rtkc-suggest-tone);margin-top:2px}",
  // 页级空窗：设计稿 D 的页级接管用 36px 纵向内边距（与块级的 26px 区分开）。
  ".rtkc-emptyPage .dsu-empty{padding:36px 26px}",
  // 表格：表头小一号大写、行 hover 提亮、首列吃余宽、数值列带量条。
  //
  // 数值格：细量条 + 数字**同一行**并排。量条压在数字上方时行高会被撑到 60px。
  // 建议：卡片式，左边框按严重度换色（warn 用跳过黄，不用失败红——它是建议，不是错误）。
  ".rtkc-footnote{margin:8px 0 0;color:var(--dsw-alias-label-tertiary,inherit);font-size:12px;line-height:1.7}",
  // 浅色主题下的语义色：深色值在浅底上偏荧光，压暗一档才看得清又不刺眼。
  // 判据必须跟着宿主的 `body[data-ds-dark-theme]`（真机 body 上只有这一个属性，
  // 没有 `data-theme`），写成 `[data-theme="light"]` 会永不匹配、浅色下仍是深色那套。
].join("\n");
