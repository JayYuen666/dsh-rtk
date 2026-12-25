# dsh-rtk

![能力地图：两种形态、清洗管线、取回通道、洞察页、私有账本与设置卡六个能力面。](images/capability-map.zh.svg)

![六阶段管线：改写、执行、过滤、紧凑、统计；处处 fail-open，虚线落回原始输出基线。](images/rewrite-flow.zh.svg)

![设置卡十一项与四个重启值：形态、拒绝前缀、filter 白名单、字节与收益阈值、窗口头尾、提示开关、宿主环境变量；下方为装配时读取的四项。](images/settings-card.zh.svg)

![rtk 洞察页把 prefix 与 pipe 分开统计；右侧为 history.db、recall.db、pipeline.toml、hook.db 与清零边界；下方是沙箱三档。](images/insights-ledger.zh.svg)

## 洞察项目范围与路径隐私

洞察请求的 `scope` 只接受 `all` 或 `project`，默认 `all`；客户端不能提交任意项目路径。项目根在宿主侧从 `workingDirectory.defaultDirectory` 取得，并通过 `realpath` 规范化符号链接；服务缺席或值为空时回退 `process.cwd()`，规范化失败时保留原始路径（与上游 `canonicalize().unwrap_or(cwd)` 一致）。工作目录服务抛错、最终值为空或不是字符串时，项目请求返回空的项目级数据和 `working-directory-unavailable` 原因，不回退全局数据。远程洞察方法没有会话或 agent 上下文，当前使用宿主默认工作目录，不按远程调用所属会话精确解析。

项目作用域过滤 rtk 账本中的 `commands.project_path` 与 `parse_failures.project_path`：当前目录使用精确匹配，子路径同时覆盖 POSIX `/` 和 Windows `\` 分隔形式；GLOB 通配符按字面量转义。旧库缺少 `project_path` 列时，项目作用域的对应聚合为空，不把缺列作为非 schema 读取异常。插件自有的 `dsh_*` 日聚合表没有项目维度，压缩形态和这些表的 KPI、原因计数、建议仍使用全局口径；要支持按项目拆分需要另做幂等迁移、历史回填和查询改造。

最近失败最多 10 条，按时间倒序，字段为时间、命令、恢复状态和位置；恢复状态来自 `fallback_succeeded`。上游没有退出码字段，因此不返回退出码，也不返回可能携带路径的原始错误消息。时间展示截到分钟，命令展示截到 40 个字符。

响应不包含项目根绝对路径、家目录或未脱敏命令。项目作用域中的账本路径相对项目根展示，根目录为 `.`，项目外路径为 `<other-project>`；全部项目作用域保留末两级路径，主目录下只有一级的目录显示为 `<home>/<工程名>`。命令中的项目根替换为 `.`，主目录、`$HOME`、`~`、引号内绝对路径、外部绝对路径和 Windows 盘符路径替换为 `<home>` 或 `<path>`。项目名只取末级目录名，项目根本身仅用于服务端 SQL 过滤和脱敏。

问题与 PR：https://github.com/JayYuen666/dsh-rtk/issues
