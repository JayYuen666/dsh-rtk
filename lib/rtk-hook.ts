/**
 * 使用 rtk 的 pipeline 引擎清理输出，行级截断仍由本包的头尾窗口负责。
 *
 * 本地窗口按行数处理，不识别 ANSI 转义、回车刷新的进度条或连续重复的警告；这些形状由
 * rtk hook 的 `ansi`、`progress`、`dedup` 等方法处理。`rtk pipe` 使用内置过滤器，不读取
 * 本包生成的 pipeline 配置。
 *
 * 装配 rtk hook 载荷时需要遵守以下协议：
 *
 * 1. `tool_name` 使用 `Bash`；小写名称可能无法命中 rtk 的 shell 工具规则。
 * 2. `extends` 位于 `[pipeline]` 段并与 `schema_version = 1` 一起写入；配置解析错误可能只出现在
 *    `pipeline-status.json`，进程退出码仍可能为 0。
 * 3. 本包显式声明 `[[hook.after_tool.shell]]` 规则，避免只继承默认链时因工具条件或最小字节数
 *    不满足而没有输出。链中不加入 `cap`：行级省略统一由本地窗口处理，避免两套截断数量和
 *    省略标记相互冲突。
 *
 * rtk hook 还会写入自身的状态和日志目录。为避免污染或清理用户全局配置，子进程的
 * `HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA` 指向插件管理的目录。Windows 上的实际
 * 目录解析仍需以 rtk 的 Known Folder 行为为准；当前代码不能证明这些环境变量在所有 Windows
 * 版本上都能覆盖全部数据路径。
 */

/**
 * 链的内容：只做「同一份信息的更短写法」，**不含 `cap`** 与任何会丢内容的方法。
 *
 * `progress` 与 `base64-elide` 在 rtk 自己的 `MethodInfo` 里标了 `lossy`（前者丢掉
 * 进度条的中间帧、后者把长 base64 换成长度注记），其余两个是无损变换。要它们是因为
 * 这两类内容在本包窗口里占着大量行数却零信息量。
 *
 * **刻意排除 `base64-elide`**（它也在 rtk 的 `term` 出厂链里）：它的 `recovery` 是
 * `Recovery::None`，长 base64 换成长度注记之后**再也取不回原文**。实测把它从链里去掉，
 * 792 行构建日志的压缩结果**逐字节相同**（两种配置都是 23,288 B）——它省下的那点空间
 * 换的是不可逆的损失。
 */
// 取一层对象字段经 shared 的正主（isFieldBag/fieldOf 此前是本文件私有副本，逐字同构）。
import { fieldOf } from "@jayyuen66/dsh-plugin-shared/tool";

const HOOK_CHAIN: readonly string[] = ["ansi", "progress", "dedup"];

/**
 * 写进 `RTK_CONFIG_DIR` 的那份 `pipeline.toml`。
 *
 * 本包在调用 hook 前已按自己的字节阈值筛选，因此 hook 链的 `min_size` 使用 256，
 * 避免重复设置更高的最小字节门槛，使较小但具有重复结构的输出无法进入清理链。
 * @returns 配置文件正文
 */
export function pipelineToml(): string {
  const use = HOOK_CHAIN.map((each) => `"${each}"`).join(", ");
  return [
    "# 由 dsh-rtk 生成；改动会在下一次调用时被覆盖。",
    "# 目的只有一个：让 rtk 的 pipeline 引擎做 ANSI / 进度条 / 相邻重复的清理，切段交给插件。",
    "schema_version = 1",
    "",
    "[pipeline]",
    'extends = "rtk:posthook"',
    "",
    "[guards]",
    "never_worse = true",
    "min_size = 256",
    "",
    "[[hook.after_tool.shell]]",
    'name = "dsh-clean"',
    "when = { is_rtk_command = false, bytes_gte = 256 }",
    `use = [${use}]`,
    "",
  ].join("\n");
}

/** `rtk hook` 要求的最小载荷（字段名与 `src/hooks/posthook.rs` 逐字对齐）。 */
export interface HookPayloadInput {
  readonly command: string;
  readonly stdout: string;
}

/**
 * 这条子进程的环境：三处隔离 + 关遥测。
 *
 * 逐项的理由：
 * - `RTK_CONFIG_DIR` 指向插件管理的配置目录，使 hook 链使用本包生成的配置，而不是用户全局配置；
 *   调用方需先确保配置目录和文件已经生成。
 * - `RTK_DB_PATH` → 单独一个 `hook.db`：`rtk hook` 每次都往 `commands` 写一行
 *   （`original_cmd` 形如 `Bash pnpm`）。并进主账本会让 Insights 的「按命令」表混进不是
 *   用户命令的行。
 * - `RTK_RECALL_DB` → 与 C 形态同一个 `recall.db`：`progress` 那一步标了 `recovery: Recall`，
 *   指针必须有个活着的库可指。用 dsh 自己那份，页脚那句「被折叠的输出另存了 N 条」因此
 *   把两条路径都算进去。
 * - `HOME`、`USERPROFILE`、`APPDATA`、`LOCALAPPDATA` 指向插件管理的 home 目录，避免 hook
 *   状态或日志写入用户全局目录。Windows 的已知文件夹解析是否完全受这些变量控制尚未验证。
 * - `RTK_TELEMETRY_DISABLED`：与另外两条子进程同一口径。
 * @param input - 三处位置
 * @returns 直接交给 `spawn({env})` 的表
 */
export function hookEnvOf(input: {
  readonly configDir: string;
  readonly home: string;
  readonly dbPath: string;
  readonly recallDb: string;
}): Record<string, string> {
  return {
    RTK_CONFIG_DIR: input.configDir,
    RTK_DB_PATH: input.dbPath,
    RTK_RECALL_DB: input.recallDb,
    HOME: input.home,
    USERPROFILE: input.home,
    APPDATA: input.home,
    LOCALAPPDATA: input.home,
    RTK_TELEMETRY_DISABLED: "1",
  };
}

/**
 * 拼 PostToolUse 载荷。
 *
 * `tool_name` 写死 `Bash`：见模块头第 1 条。`tool_response` 只给 `stdout`/`stderr`/
 * `interrupted`/`isImage` 四位——`process_shell` 只读这四个。
 * @param input - 命令与要清洗的正文
 * @returns JSON 字符串
 */
export function buildHookPayload(input: HookPayloadInput): string {
  return JSON.stringify({
    hook_event_name: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command: input.command },
    tool_response: { stdout: input.stdout, stderr: "", interrupted: false, isImage: false },
  });
}

/** 按三级路径取 `stdout`；只认非空字符串。 */
function stdoutOf(parsed: unknown): string | undefined {
  const specific = fieldOf(parsed, "hookSpecificOutput");
  const updated = fieldOf(specific, "updatedToolOutput");
  const stdout = fieldOf(updated, "stdout");
  return typeof stdout === "string" && stdout !== "" ? stdout : undefined;
}

/**
 * 从 `rtk hook` 的 stdout 里取回清洗后的正文。
 *
 * 三种「不该当成成功」的形状一起给 `undefined`：什么都不发（`never_worse` 判无收益、
 * `min_size` 没过、或 `is_rtk_command` 挡住了）、发出来的不是 JSON（OSS 版没有引擎）、
 * JSON 里没有 `hookSpecificOutput.updatedToolOutput.stdout`。
 * @param raw - 子进程 stdout 原文
 * @returns 清洗后的正文，或 `undefined`（调用方回落到本地窗口）
 */
export function parseHookOutput(raw: string): string | undefined {
  let stdout: string | undefined;
  const trimmed = raw.trim();
  if (trimmed !== "") {
    try {
      stdout = stdoutOf(JSON.parse(trimmed));
    } catch {
      return undefined as string | undefined;
    }
  }
  return stdout;
}
