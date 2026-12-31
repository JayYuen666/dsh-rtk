# dsh-rtk

![能力地图：两种形态、清洗管线、取回通道、洞察页、私有账本与设置卡六个能力面。](images/capability-map.zh.svg)

![六阶段管线：改写、执行、过滤、紧凑、统计；处处 fail-open，虚线落回原始输出基线。](images/rewrite-flow.zh.svg)

![设置卡十一项与四个重启值：形态、拒绝前缀、filter 白名单、字节与收益阈值、窗口头尾、提示开关、宿主环境变量；下方为装配时读取的四项。](images/settings-card.zh.svg)

![rtk 洞察页把 prefix 与 pipe 分开统计；右侧为 history.db、recall.db、pipeline.toml、hook.db 与清零边界；下方是沙箱三档。](images/insights-ledger.zh.svg)

## 洞察项目范围与路径隐私

洞察页不再提供项目范围切换，始终请求全局视图；请求 schema 仍为 API 兼容接受 `scope`。洞察请求的 `scope` 只接受 `all` 或 `project`，默认 `all`；客户端不能提交任意项目路径。项目根在宿主侧从 `workingDirectory.defaultDirectory` 取得，并通过 `realpath` 规范化符号链接；服务缺席或值为空时回退 `process.cwd()`，规范化失败时保留原始路径（与上游 `canonicalize().unwrap_or(cwd)` 一致）。工作目录服务抛错、最终值为空或不是字符串时，项目请求返回空的项目级数据和 `working-directory-unavailable` 原因，不回退全局数据。远程洞察方法没有会话或 agent 上下文，当前使用宿主默认工作目录，不按远程调用所属会话精确解析。

项目作用域过滤 rtk 账本中的 `commands.project_path`、`parse_failures.project_path` 与 `recall_events.project_path`：当前目录使用精确匹配，子路径同时覆盖 POSIX `/` 和 Windows `\` 分隔形式；GLOB 通配符按字面量转义。旧库缺少 `project_path` 列时，项目作用域的对应聚合为空，不把缺列作为非 schema 读取异常。插件自有的 `dsh_*` 日聚合表没有项目维度，压缩形态和这些表的 KPI、原因计数、建议仍使用全局口径；要支持按项目拆分需要另做幂等迁移、历史回填和查询改造。

最近失败最多 10 条，按时间倒序，字段为时间、命令、恢复状态和位置；恢复状态来自 `fallback_succeeded`。上游没有退出码字段，因此不返回退出码，也不返回可能携带路径的原始错误消息。时间展示截到分钟，命令展示截到 40 个字符。

响应不包含项目根绝对路径、家目录或未脱敏命令。项目作用域中的账本路径相对项目根展示，根目录为 `.`，项目外路径为 `<other-project>`；全部项目作用域保留末两级路径，主目录下只有一级的目录显示为 `<home>/<工程名>`。命令中的项目根替换为 `.`，主目录、`$HOME`、`~`、引号内绝对路径、外部绝对路径和 Windows 盘符路径替换为 `<home>` 或 `<path>`。项目名只取末级目录名，项目根本身仅用于服务端 SQL 过滤和脱敏。

取回页脚展示的是物理存储计数：`recall.entries` 是 `recall` 表的 `COUNT(*)`，`recall.bytes` 是主 `recall.db` 文件大小，不含 SQLite 的 `-wal`、`-shm` 侧车文件；这些数不是 rtk gain 节省量。计数反映读取时仍物理存在的行；rtk 的保留期和条目上限淘汰发生在写入路径，过期行可能要等下一次 rtk 写入触发淘汰。窗口内的 `recall_events` 是另一项事件指标。上游 `output_accounting` 只按项目过滤，本身不应用洞察页的时间范围，旧事件由保留清理删除；插件则刻意按所选 UI 区间过滤。`recall_stats.elisions`、`recall_stats.recalls` 和 `tee_reads` 不单独作为总览指标展示。`recall_stats.recalls` 统计每条已存正文首次成功的 SQLite 取回；重复执行 `rtk recall` 会继续写 `recall_events`。清零按 rtk 1.4.0 的 `gain --reset` 顺序执行：先清 tracking 表，再在 recall 库存在且对象齐全时清 `recall_stats`、`tee_reads` 并把 `recall.recalled` 归零。`recall` 正文行保留，已有取回指针仍可解析。插件不执行 rtk 的 recall schema 迁移；旧库缺少的表或列直接跳过，recall 重置失败只记录警告，不回滚已经提交的 tracking 清理。

## Pipe 最终可见面与记账

结构化前台 bash 回执标记 `stdout.truncated` 且存在 `stdout.spillPath` 时，插件会读取完整 stdout spill；但原始字节和 token 分母仍是模型实际看到的 shell 文本：stdout 尾部（含宿主截断提示）、`[stderr]` 段和退出标记。接受后的分子是帽体与恢复提示组合完成后的完整最终可见面：帽体 stdout、保留的宿主截断提示、stderr、退出标记，以及通过 `additionalContexts` 单独发送的 spill 取回消息。收益比较为严格小于（`finalBytes < originalBytes * minGainRatio`），恰好等于阈值仍记 `guard:low-gain`。

spill 取回消息是独立模型消息，不计入工具结果 stdout 的字节帽，但它的字节和 token 估算计入 `compressedBytes` 与 `compressedTokens`。token 分别估算最终工具文本和上下文消息；使用宿主 token meter 时，每条非 system 消息还包含正常消息开销。跳过的 pipe 事件保留原始可见面计数，压缩计数为 0。

宿主截断提示、stderr 和退出标记属于必须保留的固定尾部。若这些尾部的总字节超过配置的 stdout 帽，或加入插件生成的帽体/恢复提示后仍无法在不丢失固定尾部的情况下入帽，则按 `cap-overflow` 拒绝。缺少 spill 后端或会话、spill 写入失败、全文 spill 不可读，或帽体/恢复路径需要 locator 却没有取得时，同样失败关闭。内容分类护栏仍在 spill 恢复前执行；最终收益门在帽体、退出标记、stderr 和 spill 上下文都确定后判定。

问题与 PR：https://github.com/JayYuen666/dsh-rtk/issues
