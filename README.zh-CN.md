<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/JayYuen666/dsh-rtk@main/icon.svg" width="96" height="96" alt="dsh-rtk logo" />
</p>

<h1 align="center">dsh-rtk</h1>

<p align="center"><em>在命令输出进入模型之前，用本机的 rtk CLI 压缩 bash/pwsh 结果：改写命令前缀、post-execute 的 pipe 兜底，以及一张报告省了多少的设置卡。</em></p>

<p align="center">
  <a href="https://www.npmjs.com/package/@jayyuen66/dsh-rtk"><img src="https://img.shields.io/npm/v/@jayyuen66/dsh-rtk?style=flat-square&logo=npm&logoColor=white" alt="npm version" /></a>
  <a href="https://www.npmjs.com/package/@jayyuen66/dsh-rtk"><img src="https://img.shields.io/npm/d18m/@jayyuen66/dsh-rtk?style=flat-square" alt="npm downloads (total)" /></a>
  <a href="https://github.com/JayYuen666/dsh-rtk/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JayYuen666/dsh-rtk/ci.yml?branch=main&style=flat-square&label=ci" alt="ci" /></a>
  <img src="https://img.shields.io/badge/license-MIT-4c1?style=flat-square" alt="MIT" />
  <img src="https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-4c1?style=flat-square&logo=nodedotjs&logoColor=white" alt="node" />
  <img src="https://img.shields.io/badge/dsh-%5E0.4.1--alpha.2-658EFF?style=flat-square" alt="dsh" />
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/powered_by_dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white" alt="powered by dsh" /></a>
</p>

<p align="center">
  <img src="https://skillicons.dev/icons?i=typescript,nodejs,react,vitest,githubactions" alt="tech stack" />
</p>

<p align="center">
  <a href="https://github.com/JayYuen666"><img src="https://img.shields.io/badge/GitHub-JayYuen666-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub" /></a>
  <a href="mailto:cqwkkj@gmail.com"><img src="https://img.shields.io/badge/Email-cqwkkj@gmail.com-EA4335?style=flat-square&logo=gmail&logoColor=white" alt="Email" /></a>
  <a href="https://twitter.com/JayYuen666"><img src="https://img.shields.io/badge/Twitter-X%2FJayYuen666-000000?style=flat-square&logo=x&logoColor=white" alt="Twitter/X" /></a>
  <a href="./README.md"><img src="https://img.shields.io/badge/lang-English-658EFF?style=flat-square" alt="English" /></a>
</p>

---

**一个把本机 `rtk` 二进制放到 shell 工具与模型之间的 [dsh](https://github.com/deepseek-ai/deepseek-harness) 插件。rtk 本身留在你的机器上；插件只负责调度它。**

## <img src="https://api.iconify.design/lucide/shield.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 它做什么

- **两种压缩形态；总开关跟随 rtk 就绪状态。** `prefix` 按 agent 遮蔽 `bash`、先过一遍 `rtk rewrite`；`pipe` 把已完成的 shell 结果喂给 `rtk pipe -f <filter>`，只替换模型可见的那段文本。未显式设置 `enabled` 时，检测到受支持的 rtk 才默认开启；`prefix` 是默认形态；`pipe` 改的是模型看到的输出，所以需要显式打开。
- **复合命令逐段改写。** `cd <仓库> && cargo test` 这种多仓开发时最常见的形状会被拆成独立段，只换掉承载输出的那一段（`cd <仓库> && rtk cargo test`）；拆不开的构造（命令替换、重定向、后台 `&`、引号不配对、shell 注释）仍然整条原样执行。
- **不值得压的一律不压。** 小于 `minBytes`（256）的输出、压缩率不足 `minGainRatio`（0.95）的改写，全部原样放行。pipe 的最终收益判定比较完整替换后模型实际看到的面：帽体 stdout、保留的宿主截断提示、stderr、退出标记，以及独立的 spill 取回消息；插件不报它没做到的节省。
- **失败用例保住原文。** 护栏会拒绝任何丢掉失败断言、file:line 或退出码 marker 的压缩——一条看不出为什么挂的失败比不压缩更糟。
- **失败数的题头会被点明。** rtk 的 `FAILURES (31):` 里那个 31 是**输出行数**，不是 31 个失败测试（15 个失败就会印成 31）。插件不去改它的数字，只在题头下补一句对账：说明这个数怎么算的、这次真的有几次失败、以及下面有没有折叠没展开。
- **处处 fail-open。** rtk 没装、rtk 太旧、改写会破坏语义、命令不适合改写：原命令照跑、原文照样送达、什么都不丢。
- **一张设置卡加一个洞察页。** 卡片留配置，顶部给一行今日摘要（按形态分开）与两柱图；完整的读数在左侧栏的 rtk 页——按形态、时间窗口、命令与工作目录查。数据走官方 Typert Remote 命名空间，不新建 HTTP 路由。

## <img src="https://api.iconify.design/lucide/package.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 安装

```sh
dsh plugin --profile web add @jayyuen66/dsh-rtk
```

撤除用 `dsh plugin --profile web remove @jayyuen66/dsh-rtk`。包在公共 npm 上，不需要凭据，也不需要 scoped registry 那行。

- **Node.js `^24.22.3 || >=26.13.1`**（24.x 线为 24.22.3 及以上，或 26.13.1 及以上；纯 ESM；`engines.node` 与宿主 Node 支持范围一致，宿主能否启动仍由宿主自己的 `engines.node` 决定）。
- **宿主 `dsh` 在 `^0.4.1-alpha.2` 这条线上。** 宿主只读 `engines.dsh`（`^0.4.1-alpha.2`）并**单独裁决**，预发布参与比较；窗口外的宿主需要风险授权 `dsh plugin --profile <p> allow-version <pkg>@<ver> --dsh-version <确切版本> --accept-risk`。支持窗口是滚动的：本包在发布时把窗口内的每个已发布宿主版本逐版取证，窗口滚动后重新取证，不把这一句里的版本号当长期承诺。
- **无状态 dsh 工具放 `dependencies`，共享实例宿主包留 `peerDependencies`，仅类型、测试或工具链需要的包留 `devDependencies`**（`test/publish-manifest.test.ts`）。无状态运行期工具为 `@deepseek-ai/schemastery`、`@deepseek-ai/dsh-typert-protocol`、`@deepseek-ai/dsh-home-paths`、`@deepseek-ai/dsh-output-retention` 与 `@deepseek-ai/dsh-util-values`，作为普通依赖安装；共享实例契约为 `@deepseek-ai/dsh-llm` 与 `@deepseek-ai/dsh-storage-domain`；裸 `@deepseek-ai/dsh` 不是运行期值导入，不列为 npm peer；`@deepseek-ai/dsh-fs-patch` 仍作为开发/测试依赖保留。浏览器模块表供应的冻结客户端模块 `@deepseek-ai/dsh-client-ui-primitives/client` 的精确构建版本留在 `devDependencies`，同时按同一 caret 窗口（`^0.4.1-alpha.2`）声明为**可选 peer**，客户端构建将其外置、由宿主供应冻结模块。`react` 与 `react-dom` 均为可选 peer：共享客户端 UI 与客户端集成测试会经 React DOM 渲染。产物由 `prepack` 重建，从不入库。
- **`PATH` 上要有 `rtk >= 1.4.0`。** 这是 npm 之外唯一的运行时依赖：macOS/Linux 用 `brew install rtk`，Windows 用 `winget install rtk-ai.rtk`。没有它插件照常装载，所有压缩路径 fail-open。CI 对 rtk 1.4.0 跑真实 CLI 回路。

## <img src="https://api.iconify.design/lucide/circle-check.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 验证它真的生效了

1. **层进了栈。** `dsh --profile web --dump-config` 末尾有 `# == @jayyuen66/dsh-rtk` 与 `- id: rtk`。这条命令是唯一被接受的判据，且**不是只读的**——层行要从 stdout 读，同时**另外**检查 stderr；`# == <层>` 与 `# == <层>, patched by <路径>` 两种形状都要认。
2. **rtk 被找到了。** 卡片的就绪行会写出解析到的二进制与它的版本。那里显示 `rtk not found` 说明宿主进程的 `PATH` 与你的 shell 不同。
3. **某条命令被压了。** `enabled: true` 且卡片计数为零时，让模型跑一次构建或测试套件：下一次卡片刷新里会出现那条调用与字节差。
4. **卡片画得出来。** 设置页会列出「rtk 输出压缩」（或它的英文标题）；改一个值 + **保存** 回 200 且脏态清空。

## <img src="https://api.iconify.design/lucide/circle-slash.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 它不提供什么

- **没有自己的 HTTP 路由。** 卡片的数据面是官方 Typert Remote 命名空间，经宿主 `/api` 网关；认证、Host/DNS 重绑定/Origin 判据、body 上限都由网关承担。
- **没有 CLI 子命令。** `dsh rtk …` 不存在。
- **不捆绑 rtk 代码。** 插件把 `rtk` 命令当子进程调用、消费它的 stdout。用的是 rtk 的 Apache-2.0 面；BUSL engine 里没有任何东西被链接或再分发。
- **不改写工具入参。** dsh 刻意禁止 `tools/pre-execute` 改写工具调用的参数（参数已经被记录与渲染）。所以 `prefix` 形态靠按 agent 遮蔽 `bash` 实现，而不是去改一次已发生的调用。
- 需要的服务面：`settings` / `tools` / `subprocess` / `workingDirectory`（都在 `inject` 里）。`spillStore`、`sandboxPolicy` 与 `storageDomain` 经 `ctx.get()` 现读，缺席时优雅降级——`storageDomain` 只用来读一次旧账本做迁移，没有它只是少一份历史计数。

## <img src="https://api.iconify.design/lucide/plug.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 在 dsh 里启用

- 组合包补丁含 `- id: dsh-plugin-shared` 供应行（必须保持开启，停用后卡片失去组件供应）与一条裸包名的 `- id: rtk` 条目。本包声明 `^0.3.12`；profile 的 `overrides` 不得钉得更低（shared `0.3.12` 是首个对齐宿主 `0.4.1-alpha.2` 线的版本）。本版从 `./client` 导入 `remoteServiceKey`，该导出自 shared `0.3.8` 起提供；shared `0.3.12` 对齐宿主 `0.4.1-alpha.2` 线，伞根 catalog 现为 `^0.3.12`。
- 缺少任何注入面会让 cordis 不激活该条目（`pending (waiting for service: …)`）；`settings` / `tools` / `subprocess` / `workingDirectory` 在 `inject` 里，`spillStore` / `sandboxPolicy` / `storageDomain` 经 `ctx.get()` 现读并优雅降级。
- 取值优先级：卡片运行值 > 注册行 `config:` > schema 默认。`enabled` 没有静态默认：未显式设置时跟随 rtk 就绪状态（缺失或过旧保持关闭，检测到受支持版本才默认开启），手动切换会固定选择；开关与形态选择都在下一次工具调用时生效。

## <img src="https://api.iconify.design/lucide/sliders-horizontal.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 两种形态

| | **prefix** | **pipe** |
| --- | --- | --- |
| 时机 | 命令执行之前 | shell 结果已存在之后 |
| 做法 | 按 agent 遮蔽 `bash`，问 `rtk rewrite`，跑改写后的形态 | 把捕获到的 stdout 喂给 `rtk pipe -f <filter>` |
| 模型看到什么 | 改写后命令的压缩输出 | 压缩输出，原始 marker 与退出码保持不变 |
| 失败形态 | 改写被拒 → 原命令执行 | filter 不可用 → 原文送达 |
| 复合命令 | 逐段改写：只换承载输出的那一段 | 整条命令的输出一起压 |
| 默认 | `enabled` 打开时启用 | 关闭——它改的是模型看到的输出，交给人显式打开 |

`prefix` 遮蔽 agent 真正暴露的那枚 shell（先 `bash`，没有则 `pwsh`；Windows 宿主常态是后者）。遮蔽装不上的原因（`rtk` 不在 `PATH`、没有 shell 工具、`enabledForms` 不含 `prefix`、注册被拒）会在默认日志级别播报一次；`tools/change` 后逐位复核，晚到的同名注册顶不掉它。PTC 根只暴露 `run_code`，因此经公开的 `getRegistration(name, scope)` 取得 preset 的原始 bash 注册（旧宿主回退到私有解析面）并保留 `pipe`；拿不到原始注册时回落到 `prefixPtc` 并保留 `pipe`。PTC 程序内的嵌套 `bash` 仍是独立工具调用，会经过同一条 `tools/post-execute` 瀑布；插件的 pipe 判定看内层工具名、命令、工作目录、agent 与结构化回执，不按 `rootCallId`、`parent` 或 `toolStep` 另设分支。

复合命令逐段改写：原命令与 rtk 产物的分隔符序列必须逐一相同，每段各自通过 P1~P4 校验（未动的段逐字符不变，动的段只允许多一个 <code>rtk </code>；`env` / `command` / `time` / `nohup` 与环境变量赋值可留在 `rtk` 之前，`sudo` / `uv run` / `timeout` / `nice` / `xargs` 这类改变退出码或输出语义的 wrapper 仍被拒绝）。不合形状一律执行原命令。

## <img src="https://api.iconify.design/lucide/message-square-text.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 模型看到什么说明

压了却不告诉模型，就是给它下套：中段被切掉的输出，看起来与「本来就短」的输出一模一样。所以插件装载时会注册两样东西。

**一段常驻摘要**（`rtk-usage`，order 1565）进 system prompt。它只带三条会改变判断的事实：操作数不带日志扩展名的读文件命令不被压（日志文件另有窗口）、被压掉的东西都取回得到、`rtk bypass <cmd>` 是唯一干净的保留写法。

**口径全文**——两档压缩各做什么、「一律不碰」的确切判据（`isReadingTarget`：读文件的命令 + 操作数不带日志扩展名）、四行取回标记、数据落在哪——注册成虚拟 skill `rtk`。它从会话第一步就出现在 skill 目录里，模型判断「这份输出是不是残件」时可按名加载（`skill({ name: "rtk" })`）。正文不会被默认塞进上下文：每轮付的只是常驻摘要那一小段与目录里的一行。

两者各自可选：`@deepseek-ai/dsh-skill` 与 `@deepseek-ai/dsh-system-prompt` 只进 `devDependencies`（运行期由宿主提供，因而不进 peer）。skill 服务没装载时只是少一份可加载的正文，常驻摘要照旧把规则说清。

## <img src="https://api.iconify.design/lucide/settings.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 设置项

设置项位于插件详情页的 **rtk** 卡片中。十个非总开关控件按用途分组，并自带一行跟随宿主语言的提示。`enabled` 开关没有行内提示；未显式设置时跟随 rtk 就绪状态，手动切换会固定选择。

配置 schema 共 15 个字段；其中 14 个带内置默认值，`enabled` 在显式设置前跟随 rtk 就绪状态。其中卡上那 11 枚是 volatile —— 设置卡写它们，下一次工具调用就生效，`enabledForms` 也在其中。剩下的**非 volatile 部署值**，共 4 枚，在装配时读一次，改完要重启。

| 键 | 默认值 | 作用 |
| --- | --- | --- |
| `pipeTimeoutMs` | `3000` | `rtk pipe` 的最长等待时间，单位为毫秒。 |
| `rewriteTimeoutMs` | `2000` | 一次改写的最长等待时间，单位为毫秒。 |
| `rewriteCacheSize` | `256` | 内存中保留的改写结果条数。 |
| `logFilterMode` | `'off'` | 装配时读取的日志过滤模式。 |

## <img src="https://api.iconify.design/lucide/chart-column.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 洞察页

左侧栏多一个 rtk 页。**两种形态分开报、不合并**：prefix 报「改写了几条命令、省下多少 token」，pipe 报「压了几次结果、省下多少」——它们不是同一个量，一个混合节省率既说不清改写也说不清压缩。

- **页签**：改写（prefix）/ 压缩（pipe）。
- **窗口与粒度**：7 / 30 / 90 天，日 / 周 / 月。窗口内的空桶补零，所以横轴是稳定的时间轴，不是「有数据的那些天」。
- **页面不提供项目范围切换**：插件自有的 `dsh_*` 日聚合表没有项目维度，洞察页始终请求全局视图。请求 schema 仍为 API 兼容接受 `scope: "all" | "project"`（默认 `all`），客户端不能传入任意路径。API 以项目范围请求时，项目根由宿主 `workingDirectory.defaultDirectory` 解析，并通过 `realpath` 规范化符号链接；该服务缺席或值为空时回退插件进程的 `process.cwd()`，规范化失败时保留原始路径。最终仍无法得到非空目录时，项目响应返回空的 `projects` 列表和 `project.reason: "working-directory-unavailable"`；可用性信息另有 `projectScopeUnavailable`，不回退为全部项目数据。远程洞察方法没有所属会话的 agent/session 上下文，因此这里使用宿主默认工作目录，而不是按每次远程调用的会话精确取目录。
- **KPI 行**：改写次数或压缩次数（按形态）、触发率（prefix 改写尝试数或 pipe filter 候选数 / 全部 bash 调用）、节省 token、节省率、平均耗时（改写相关或压缩相关命令）、跳过次数（已记录的 prefix 闸门跳过或 pipe 候选跳过；prefix 改写失败、超时和校验拒绝另有计数）。
- **组合图**：柱是每桶省下的 token，折线是节省率，双轴。**有节省的桶不足 3 个就退回柱状图，并明确说出来**——两个点连出来的线不是趋势，是误导。退柱时比率并没有丢：它在 KPI 行与明细表里，图下面那一行会指给读者看。
- **为什么这次没压**：最近一条事件 + 窗口内的原因 Top。
- **解析失败项目**：rtk 1.4.0 会记录 `parse_failures.project_path`；rtk 自账区按失败次数展示前五个项目位置及恢复次数。全部项目范围沿用既有展示；API 仍以 `scope: "project"` 请求时，当前项目范围只保留项目根内的相对位置，根目录显示为 `.`，项目外路径显示为 `<other-project>`。空路径不参与项目聚合；旧库缺少 `project_path` 列时，项目作用域的失败统计、位置和最近明细返回空集合，不把缺列当作读取异常。
- **最近失败明细**：prefix 形态展示时间、命令、恢复状态和位置，最多 10 条，与 `rtk gain --project` 的最近失败上限一致；命令按 40 个字符截断。时间取账本时间并截到分钟，恢复状态来自 `fallback_succeeded`。rtk 该明细没有退出码字段，因此页面不虚构退出码；可能携带路径的命令在返回前做收敛，不返回原始错误消息。
- **明细表**：prefix 按被改写的那几段折出的命令家族与工作目录，pipe 按 filter、命令家族与工作目录。复合命令只算真的被加过 `rtk` 的段——rtk 的账本本身就是一段一行，`cd x && rtk git diff && rtk cargo test` 落成 `git diff` 与 `cargo test` 两行，`cd x` 没有行。API 项目作用域按 rtk `commands.project_path` 过滤命令日聚合、命令族、工作目录、最早时间、最近命令和超限计数；`parse_failures.project_path` 与 `recall_events.project_path` 使用同一作用域。窗口、粒度与时间过滤规则不变。
- **建议区**：低收益 filter、已启用却从没命中、没启用但明显可压、低收益命令家族。
- **数据说明**：起始日，以及读不到账本时的具体原因（只读沙箱、库不存在、读坏了、形状不对）；agent 使用 PTC 根但没有可见的原始 `bash` 注册、改写已在设置里关掉、或开着却一次都没装上遮蔽体时也在这里分别说明。

图表用 [Apache ECharts](https://echarts.apache.org/) 6.1，**按需加载**：它不在入口 bundle 里，只有真的打开这一页才下载那份五十多万字节的图表代码（包内 chunk `client.insights-echarts.js`，宿主按 `require.async` 拉；切换页签不会重复下载）。设置卡那两柱图与它共用同一份。许可与版权声明在 `THIRD_PARTY_NOTICES.md`。

## <img src="https://api.iconify.design/lucide/lock.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 数据与隐私

- **命令文本只以 argv 的形式离开宿主进程，交给你自己那个 `rtk` 二进制。** 本插件不发起任何网络请求。
- **一份隔离账本，覆盖插件注入环境的 rtk 子进程。** 账本放在 dsh 自己的目录下：`$DSH_HOME/rtk/history.db`（默认 `~/.dsh/rtk/history.db`，`$DSH_HOME` 按宿主同一档解析）。插件给改写后的每个 `rtk` 段注入 `RTK_DB_PATH`，这些子进程的命令记录写入该账本。同一段前缀还带 `RTK_RECALL_DB`，指向 `$DSH_HOME/rtk/recall.db`：rtk 折叠长输出时把被省掉的中段存在这里，于是压缩行尾那串 `[+N hidden: rtk recall <hash>]` 指向的是 dsh 自己的库，而不是你终端在用的全局 `recall.db`（不给这个变量，rtk 会写进那份全局文件——实测干净 `HOME` 下跑一次 `rtk ls -la` 就会把它建出来）。裸 `rtk recall` 段即使没被改写、只是原样转调，也会补上这两个变量：取回指针能解析，rtk 1.4.0 也能把这次取回记进 dsh 自己的 `recall_events`。`rtk recall <hash>` 默认只回被省略的中段；要看整份输出加 `--full`，按行取用 `--from` / `--lines`，按正则筛用 `--grep`。洞察页脚会报出这个库存了多少条、占多少磁盘，以及窗口内量到的取回次数与 token。条目数是物理 `recall` 表的 `COUNT(*)`，字节数只取主库文件，不含 SQLite 的 `-wal`、`-shm` 侧车文件；这些是存储体检数，不是 rtk 的 `recall_stats` 报表。`recall_stats.elisions`、`recall_stats.recalls` 不会作为独立页脚指标展示；其中 `recall_stats.recalls` 统计每条已存正文首次成功的 SQLite 取回，而 `recall_events` 统计所选窗口内的取回事件。未进入插件改写或 `rtk recall` 透传路径的调用不会获得这些变量；用户终端里的 `rtk` 与 `rtk gain` 通常使用 rtk 默认库或插件之外配置的数据库，只有外部环境已经指向同一账本时才会写入这里。pipe 的压缩计数与两者的明细记在同一个库的 `dsh_*` 表里（SQLite，`node:sqlite`；打不开只丢统计，压缩照常），rtk 不认这些表、也从不会删它们；保留 90 天、没有 lifetime 累计。
- **插件自己的表与页面默认不存完整命令、参数或输出。** 通常只留命令家族（`cargo test`、`git status` 这种模板级名字）、工作目录、filter 名、原因与计数。账本里 rtk 那几张表存着 `original_cmd` 原文，插件只读它的命令家族；唯一例外是最近失败明细，只投影时间、恢复状态、相对位置和经过收敛的命令。当前项目根只用于 SQLite 过滤与命令脱敏，不进入响应；项目名只取末级目录名，不返回项目根绝对路径。全部项目范围的工作目录、最近事件和失败位置也会隐藏主目录与完整绝对路径，主目录下只有一级的工程显示为 `<home>/<工程名>`，更深路径只保留末两级。命令中的项目根替换为 `.`，主目录、`$HOME`、`~`、引号内绝对路径、外部绝对路径和 Windows 盘符路径替换为 `<home>` 或 `<path>`。
- **token 由宿主的 `tokenMeter` 估算**（服务缺席时按 `bytes / 4`，与 rtk 官方 `estimate_tokens_from_len` 同一口径）。pipe 的两端都量得到，所以它的节省量是实测；prefix 省下的是「原文 vs 改写后命令」在 rtk 那边记的账，插件只读账本、不自己估。成功 pipe 事件分别估算最终工具结果和每条独立 `additionalContexts` 消息；真实 meter 下每条消息还会带正常的消息开销。
- **沙箱三档行为不同。** `read-only` 下 prefix 的节省量读不到（账本写不进去，页面如实报「只读」，改写计数照常可见），pipe 统计照常；`workspace-write` 下插件把 `$DSH_HOME/rtk/` 登记成会话级可写根（登记的目录走物理路径，`/tmp` 这类符号链接也能落上），两面都正常；`danger-full-access` 没有额外限制。
- **「清零」要过一次二次确认，清的是 dsh 账本的两侧**：rtk 的 tracking 表（1.2.1 五张；1.3.0 起六张，含 `recall_events`，删法与 `rtk gain --reset` 同口径）和插件自己的 `dsh_*` 表。若 `$DSH_HOME/rtk/recall.db` 存在，还会按 rtk 1.4.0 的 `gain --reset` 清空 `recall_stats`、`tee_reads`，并把 `recall.recalled` 归零；`recall` 正文行保留，已有取回指针仍可解析。插件不执行 rtk 的 recall schema 迁移，旧库缺少计数器表或 `recalled` 列时跳过对应语句；recall 重置失败只记录警告，不回滚已经提交的 tracking 清理。只处理配置的 dsh 账本目录中的文件；**除非 `RTK_DB_PATH` 或 `RTK_RECALL_DB` 指向同一份数据库，否则你的全局 `rtk gain` 历史不受影响**，弹窗说明也按这个边界编写。旧的单份累计账本（宿主 storage domain 里的 `rtk_stats`）在第一次打开时一次性迁成快照，此后不再累加。
- **被压缩的原文可能落进宿主的 spill 区**——当它超过内联预算时，走的是宿主每个工具都在用的那套机制，同样的按会话分区。
- **截断输出按全文读取，收益判定与记账按最终模型可见面计算。** 结构化回执标记 `truncated=true` 且能读到 spill 全文时，rtk 的输入是完整原文。设 \(B_0\) 为原始可见字节：stdout 尾部及其宿主截断提示、`[stderr]` 段和退出标记；设 \(B_1\) 为接受替换后的字节：带帽体或放宽提示的 stdout、宿主截断提示、stderr 段、退出标记，加上通过 `additionalContexts` 附加的独立 spill 取回文本。只有 \(B_1 < B_0 \times \text{minGainRatio}\) 时才接受；恰好等于配置比例仍按 `guard:low-gain` 拒绝。`originalBytes` 与 `originalTokens` 始终对应 \(B_0\) 和它的 token 估算；成功事件的 `compressedBytes` 记 \(B_1\)，`compressedTokens` 为最终工具结果与 spill 上下文消息的 token 估算之和。跳过事件的 `compressedBytes`、`compressedTokens` 保持为 0。帽预算包含宿主截断提示、stderr 和退出标记；固定尾部本身超过 `stdoutCapBytes`，或加入提示行后的正文仍无法入帽时，以 `cap-overflow` 放弃，不截断 stderr 或退出标记。spill 取回消息是独立模型消息，不占工具结果 stdout 的字节帽，但计入 \(B_1\) 和 token 记账。缺少 spill 后端、会话身份、spill 写入失败、全文 spill 不可读，或帽体/恢复路径需要取回提示却没有 locator 时，按对应 spill 或 cap 原因失败关闭，不接受无法取回或反而放大可见面的结果。

## <img src="https://api.iconify.design/lucide/triangle-alert.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 已知边界

- **`rtk rewrite` 分不清某个 flag 是不是在要更多细节。** 它把 `cargo test -- --nocapture` 和 `pytest -vv` 跟安静形态一样改写，细节随后被压掉。插件拒绝改写任何带详情 flag 的命令；真压的时候，损失由护栏兜住，不由 rtk 兜。
- **`npm run <script>` 永不被改写。** rtk 把脚本名映射成工具名（`npm run lint` → `rtk lint`），那会跑 ESLint 而不是你的脚本。插件会丢掉任何「从原命令里拿掉了某个词」的改写。
- **listing 类命令会折叠。** `ls`、`find`、`grep`/`rg` 可能把长列表换成 `+N more` 标记；护栏识别这一族标记并拒绝压缩，所以折叠后的列表不会经本插件到达模型。
- **审批看到的是你请求的命令，不是改写后的命令。** 遮蔽层在 `execute` 里改 `args.command`，而 `execute` 跑在管线的 `tools/pre-execute` **之后**。所以通用命令审批（auto-review、danger-guard、Claude Code 风格的 hooks）求值的是冻结的原始参数（`cargo test`），实际跑的是改写形态（`rtk cargo test`）。沙箱升档审批在 `orig.execute` **之内**，原样保留——插件从不自己 spawn 命令。补在这道缝前面的安全边界包括：拒绝表（只剩 `aws` 一条——改写会让退出码变含义：命令不存在时原生 127、经 rtk 是 1）、P1~P4 改写校验（只允许剥前缀、不许丢脚本运行词），以及 rtk `rc=2` 的失败关闭处理。rtk 返回拒绝说明时，插件直接终止并展示该说明；没有说明时，只有宿主审批服务返回一次性 `allowed-once` 才继续原命令。拒绝、取消、审批不可用、审批服务或当前 agent 缺失、审批异常和未知结果都会终止原命令。`RTK_REWRITE_HOST` 只改变无规则命中时的默认 Ask 路径，不会放宽显式 deny。危险命令（`rm -rf`、`git push --force`）根本不在 rtk 的改写面里，因此原样执行、原样受审——danger-guard 没有被绕过。
- **过不了闸门的那一段被还原回去，其余段照样改写。** `cd x && aws s3 ls && cargo test` 会变成 `cd x && aws s3 ls && rtk cargo test`：rtk 会把每一段它认得的都加上前缀，所以插件把那几段原样放回，而不是整条交回。闸门按**段**判，因为 `cd x && git diff` 的首词是 `cd`——按整条判会让整张表失效。它不再做的事是「因为输出会变短就拒绝改写」：`git diff` / `git log` / `ls` / `find` / `grep` 现在照常改写，「输出变短」这个问题归压缩形态管。
- **`rtk pipe` 处理失败的 pytest 时保住用例名，但不一定保住断言正文。** 护栏检查「有没有成功声明」与「失败行还在不在」；一个两者都过、却仍然丢了细节的 filter 输出，是 filter 的已知边界，不是护栏的。本地 Vitest 文本路径直接删除通过行，并保留失败块与汇总；rtk 1.4.0 从报告文件读取 JSON 的能力是另一项上游改进（见上面的 `enabledFilters`）。
- **项目过滤只覆盖 rtk 账本，不覆盖插件自有日聚合表。** `commands`、`parse_failures` 与 `recall_events` 带 `project_path`，项目范围可在 SQLite 侧精确过滤；`dsh_*` 日聚合表没有工作目录或项目维度，因此压缩形态、插件自身的按日 KPI、原因计数和建议使用全局口径。洞察页因此不再提供项目范围切换，始终请求全局视图；请求 schema 仍为 API 兼容接受 `scope`。要让这些指标也按项目拆分，需要先做幂等 schema 迁移、历史回填和查询改造。远程洞察方法当前也拿不到具体会话，项目根取宿主默认工作目录；多会话并行且默认目录不等于当前会话目录时，结果可能不是触发请求的那个项目。
- **Windows 上 rtk 的 hook 状态目录只能尽力隔离。** 插件给 `rtk hook` 设了 `HOME` / `USERPROFILE` / `APPDATA` / `LOCALAPPDATA`，但 rtk 走 Known Folder API 解析数据目录，这几个变量可能不被读取；pipeline 配置仍由 `RTK_CONFIG_DIR` 钉住。状态文件的隔离尚未在 Windows 真机验证。

## <img src="https://api.iconify.design/lucide/wrench.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 开发

```sh
pnpm install --ignore-scripts
pnpm run check          # check:pre（门禁，只要源码）+ build + test + check:post（覆盖率、装配）
pnpm run check:ci  # 同一条链去掉末尾 check:post —— CI 跑的就是这条；装配证据要真起宿主（721M），由本地 record --live 现取现写
```

在伞工作区里跑 `pnpm --config.verify-deps-before-run=false run smoke dsh-rtk` 会把包装进沙箱 `DSH_HOME`；被接受的判据是 `--dump-config` 的层行。

CI 在 Linux / Windows 两平台对 rtk 1.4.0 各跑一遍真实 CLI 回路。集成测试在 `PATH` 上有 `rtk` 时会 spawn 真 CLI。设 `DSH_RTK_TEST_MODE=fake` 跳过这些回路，设 `real` 让缺 rtk 直接失败；缺省 `auto` 是装了就跑、没装就跳过。

## 反馈

欢迎提 issue 和 PR：[https://github.com/JayYuen666/dsh-rtk/issues](https://github.com/JayYuen666/dsh-rtk/issues)。

插件启动失败时，请附上 dsh 宿主版本、profile 安装形态和浏览器控制台原文。`missed the module table` 这一行尤其有用：它能直接说明 shared 客户端供应行有没有被物化。

## <img src="https://api.iconify.design/lucide/scale.svg?color=%23658EFF&height=22" height="22" width="22" align="absmiddle" alt="" /> 许可证

本插件 MIT。rtk 的命令行与命令过滤器是本插件使用的部分，为 Apache-2.0；见 `THIRD_PARTY_NOTICES.md`。
