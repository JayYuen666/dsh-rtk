/**
 * 账本位置 + 注入：**只统计 dsh 宿主里发生的事**，因此账本落在 dsh 自己的目录下。
 *
 * 位置是 `$DSH_HOME/rtk/history.db`（默认 `~/.dsh/rtk/history.db`），解析走官方
 * `@deepseek-ai/dsh-home-paths` 的 `resolveDshHome()`：宿主怎么认自己的家目录，插件就怎么认，
 * 两边不会各算一份（显式配置 > `$DSH_HOME` > `~/.dsh`，空白串当未设）。
 *
 * 不共用 rtk 全局账本的原因是统计边界不同：用户终端中的 rtk 命令与 dsh 会话内的 bash 调用、
 * 改写尝试和覆盖率来自不同执行上下文。将 dsh 会话的账本隔离在 `$DSH_HOME/rtk/history.db`，
 * 可避免把两类数据混成同一个口径。
 *
 * `RTK_DB_PATH` 用于指定 rtk 记账数据库；本模块为 dsh 会话中实际执行的 rtk 命令注入该路径。
 * 因此插件页面不统计用户终端中的 rtk 调用，这是刻意的会话边界。
 */
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";

import { resolveDshHome } from "@deepseek-ai/dsh-home-paths";

import { hasRtkFront, isTransparentPrefix, rtkFrontOf } from "./command-family.ts";
import { splitCommand } from "./command-segments.ts";

/** 本插件账本的文件名。与 rtk 的 `HISTORY_DB` 同名，因为它就是同一个程序写的同一个 schema。 */
const HISTORY_DB = "history.db";

/** rtk recall 库文件名；与 history.db 同目录，便于统一管理 dsh 会话的数据边界。 */
const RECALL_DB = "recall.db";

/** dsh 家里放 rtk 账本的子目录（`$DSH_HOME/rtk/`）。 */
const LEDGER_DIR = "rtk";

/**
 * `rtk recall` 子命令名（后接空白或结束，避免把 `recallx` 当成 recall）。
 *
 * rtk 全局选项可位于子命令前；`-v`、`-vv`、`--verbose`、`--skip-env` 和选项终止符 `--`
 * 都可能出现在 `recall` 之前。解析时跳过这些前置 token，避免把带全局选项的 recall 调用
 * 误判为其他子命令。
 */
const RECALL_SUBCOMMAND = /^(?:(?:-v+|--verbose|--skip-env|--)\s+)*recall(?:\s|$)/u;

/**
 * 账本位置。
 *
 * 两个文件同目录（`path.dirname(historyDb)`），所以目录不必再存一份——多一个来源就多一处与
 * 库文件不同步的可能。沙箱登记要的就是目录，调用点自己取一次即可。
 */
export interface RtkPaths {
  /**
   * `history.db`；插件的 `dsh_*` 表也在这个文件里。
   *
   * dsh 宿主必须给出非空值（`resolveLedgerPaths()` 总是给）；空串只是测试/显式禁用哨兵，
   * 到 `withRecallDbEnv` 那一层会连同 recall 注入一起跳过，绝不出现只注入 `RTK_RECALL_DB`
   * 的半状态——1.3.0 的 `recall_events` 会因此落回用户全局 tracking 库。
   */
  readonly historyDb: string;
  /**
   * `recall.db`：rtk 保存被折叠中段的取回数据库，输出中可能出现 `[+N hidden: rtk recall <hash>]`。
   * 它属于取回通道而非统计聚合；显式指定到 dsh 数据目录，可避免 rtk 使用用户级默认数据位置。
   */
  readonly recallDb: string;
}

/**
 * 解析账本位置。
 *
 * 装配期调一次就够：`DSH_HOME` 是进程级输入，解析它不该进每次工具调用的热路径。
 * @param env - 环境变量表（只读 `DSH_HOME`，测试注入用）
 * @returns 两个库文件的路径
 */
export function resolveLedgerPaths(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RtkPaths {
  const dir = path.join(resolveDshHome(undefined, env), LEDGER_DIR);
  return { historyDb: path.join(dir, HISTORY_DB), recallDb: path.join(dir, RECALL_DB) };
}

/**
 * 解析符号链接得到物理路径。
 *
 * 沙箱登记可写根时会比较路径的物理形式；在临时目录等路径存在符号链接的系统上，传入路径和
 * realpath 结果可能不同。目录尚不存在或解析失败时返回原路径，由沙箱登记层处理。
 * @param dir - 候选目录
 * @returns 物理路径；无法解析时返回原路径
 */
export function physicalDirOf(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return dir;
  }
}

/** 单引号包裹一个 shell 字面量（值里带单引号时按 POSIX 的 `'\''` 收口）。 */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * 给每段 `rtk …` 前面挂上两个库路径，把它的记账与 recall 都引到 dsh 自己的目录里。
 *
 * `RTK_DB_PATH` 管 `commands` 表（记账），`RTK_RECALL_DB` 管 `recall.db`（被折叠中段的取回
 * 通道）。两个必须一起注入：**只给前者时 rtk 仍会把折叠内容写进用户的全局 recall 库**——
 * 实测在干净 `HOME` 下跑一次 `rtk ls -la`（目录 300 个文件）就会建出
 * `~/Library/Application Support/rtk/recall.db` 并写一行，而那正是本插件要走的那条路径。
 *
 * 只给识别为 rtk 执行入口的命令段注入环境变量，其他段、分隔符和原始文本保持不变。
 * 复合命令无法安全拆分（例如引号不配对或包含真实重定向）时整条原样返回，避免在无法确认
 * 命令结构时改变 shell 语义。
 * @param command - `rtk rewrite` 交出来的命令
 * @param paths - 两个库路径；`historyDb` 为空串表示本次装配不碰账本（两个都不注入）
 * @returns 要真正执行的命令
 */
export function withRtkLedgerEnv(command: string, paths: RtkPaths): string {
  if (paths.historyDb === "") {
    return command;
  }
  const segments = splitCommand(command);
  if (segments === undefined) {
    return command;
  }
  const prefix = `RTK_DB_PATH=${shellQuote(paths.historyDb)} RTK_RECALL_DB=${shellQuote(paths.recallDb)}`;
  return segments
    .map((segment) => {
      // 分隔符必须原样带上：只回 `segment.text` 会把第二段起的分隔符吃掉
      // （`cd x && ls` 会拼成 `cd x ls`），那是把命令改成了另一个东西。
      // `env FOO=1 rtk …` 也算：rtk 1.2.1 会把 wrapper 留在外面、只改里面那段，
      // 这时不注入就等于让那一次调用落回用户的全局账本。`hasRtkFront` 只认透明前缀，
      // `sudo` / `uv run` / `timeout` 这些不注入——它们改变的执行语义不该被这里一并接受。
      const isRtk = hasRtkFront(segment.text);
      return isRtk ? `${segment.sep}${prefix} ${segment.text}` : `${segment.sep}${segment.text}`;
    })
    .join("");
}

/**
 * 这一段是不是真正落到 `rtk recall` 的调用。
 *
 * `rtkFrontOf` 只剥透明前缀（环境变量赋值、`env` / `command` / `time` / `nohup`），
 * 与 `withRtkLedgerEnv` 的 `hasRtkFront` 同一口径；`sudo rtk recall` 这种会改变执行
 * 语义的 wrapper 不认，宁可让用户自己带 `RTK_RECALL_DB`。`rtk` 本身按可执行文件识别，
 * 因此绝对路径、Windows `.exe` 与 `rtk -v recall` 这类全局选项前缀也能落到这里。
 * @param segment - 一段命令原文
 * @returns 是 `rtk recall` 就 `true`
 */
function isRtkRecallSegment(segment: string): boolean {
  const front = rtkFrontOf(segment);
  if (front === undefined || !isTransparentPrefix(front.prefix)) {
    return false;
  }
  return RECALL_SUBCOMMAND.test(front.rest);
}

/**
 * 给 pass-through 的 `rtk recall` 段注入取回库与 tracking 库路径。
 *
 * 为什么单独一条而不是复用 `withRtkLedgerEnv`：`rtk recall` 需要 `RTK_RECALL_DB` 取回
 * 被折叠的中段，1.3.0 起还会把每次取回作为 `recall_events` 记进 `RTK_DB_PATH` 指向的
 * tracking 库；但这两个变量只应作用于**这一段**，不能把同一条复合命令里的 `rtk gain` 等
 * 其它段引到 dsh 账本。其它段逐字不动。
 *
 * 与 `withRtkLedgerEnv` 一样，拆不开的命令整条原样返回；**两个库路径必须成对**：
 * 1.3.0 的 `recall_events` 要写进 `RTK_DB_PATH` 指向的 tracking 库，只给 `RTK_RECALL_DB`
 * 会让取回记录落回用户的全局库，和不注入 tracking 路径不是同一个语义。dsh 宿主由
 * `resolveLedgerPaths()` 保证 `historyDb` 非空；空串只保留给测试/显式禁用，此时整段原样返回。
 * @param command - 要被原样执行的命令
 * @param paths - 两个库路径
 * @returns 注入后的命令
 */
export function withRecallDbEnv(command: string, paths: RtkPaths): string {
  if (paths.historyDb === "" || paths.recallDb === "") {
    return command;
  }
  const segments = splitCommand(command);
  if (segments === undefined) {
    return command;
  }
  const prefix = `RTK_DB_PATH=${shellQuote(paths.historyDb)} RTK_RECALL_DB=${shellQuote(paths.recallDb)}`;
  return segments
    .map((segment) => {
      const isRecall = isRtkRecallSegment(segment.text);
      return isRecall ? `${segment.sep}${prefix} ${segment.text}` : `${segment.sep}${segment.text}`;
    })
    .join("");
}

/**
 * `rtk hook` 这条链要用的三处位置。
 *
 * 为什么它们不像 `RtkPaths` 那样只是两个库文件：`rtk hook` 除了写账本，还要
 * ① 读一份 pipeline 配置（`RTK_CONFIG_DIR`）、② 写两个**只认平台数据目录**的状态文件
 * （`pipeline-status.json` / `pipeline.log`，不认 `RTK_CONFIG_DIR`）。三处都落在
 * `$DSH_HOME/rtk/` 下面——那是同一个「插件碰过的每份 rtk 数据都在 dsh 家里」的口径。
 */
export interface HookPaths {
  /** pipeline 配置目录（`RTK_CONFIG_DIR`）。里面只有本包生成的那一份 `pipeline.toml`。 */
  readonly configDir: string;
  /**
   * 子进程的 HOME、USERPROFILE 以及 Windows 的 APPDATA、LOCALAPPDATA。
   *
   * rtk hook 可能读写平台用户数据目录；将这些变量指向插件管理的目录，可避免其状态或日志
   * 影响用户全局 rtk 数据。Windows 的已知文件夹解析是否完全受这些环境变量控制尚未验证，
   * 因此不能把该隔离描述为所有 Windows 版本上的绝对保证。
   */
  readonly home: string;
  /**
   * `hook.db`：`rtk hook` 每次都会往 `commands` 表写一行（`original_cmd` 形如 `Bash pnpm`）。
   *
   * 单独一个库、不并进 `history.db`：`commands` 是 Insights「按命令」表的输入，混进
   * `Bash pnpm` 这类不是用户命令的行之后，那张表会同时出现真命令与清洗流水。
   */
  readonly dbPath: string;
}

/** 解析 `rtk hook` 的三处位置（与账本同一个根：`$DSH_HOME/rtk/`）。 */
export function resolveHookPaths(
  env: Readonly<Record<string, string | undefined>> = process.env,
): HookPaths {
  const dir = path.join(resolveDshHome(undefined, env), LEDGER_DIR);
  return {
    configDir: path.join(dir, "config"),
    home: path.join(dir, "home"),
    dbPath: path.join(dir, "hook.db"),
  };
}

/**
 * 写好 pipeline 配置并交回可用的配置目录。
 *
 * 每次装配都重新生成配置；该文件由插件维护，手动修改会被下一次装配覆盖。目录创建或文件写入
 * 失败时返回 `undefined`，调用方据此不启用 hook 配置路径，而不是把配置缺失误报为压缩无收益。
 * @param paths - 三处位置
 * @param toml - 配置正文（`lib/rtk-hook.ts` 的 `pipelineToml()`）
 * @returns 建好并写好的配置目录，或 `undefined`
 */
export function prepareHookConfig(paths: HookPaths, toml: string): string | undefined {
  let ready: string | undefined;
  try {
    mkdirSync(paths.configDir, { recursive: true, mode: 0o700 });
    mkdirSync(paths.home, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(paths.configDir, "pipeline.toml"), toml, { mode: 0o600 });
    ready = paths.configDir;
  } catch {
    return undefined as string | undefined;
  }
  return ready;
}

/**
 * 抹掉两个 DB 变量，交给 `rtk rewrite` 的子进程。
 *
 * 改写阶段不继承父 shell 中的数据库路径变量；实际记账路径由执行阶段的 `withRtkLedgerEnv`
 * 按命令段注入。这样改写结果不受调用方残留的 `RTK_DB_PATH` 影响。
 *
 * 环境值使用 `undefined` 作为 tombstone，而不是仅从对象中删键；宿主合并父进程环境时，
 * 显式覆盖为 `undefined` 才能清除继承值。
 *
 * `DSH_RTK_DB_PATH` 是已废弃的旧变量名；继续清除可避免旧版本配置或用户手动导出的值影响
 * 当前子进程。`RTK_RECALL_DB` 同样清除，因为 rewrite 和 pipe 调用通过 `RTK_RECALL=0`
 * 关闭 recall 写入，残留路径不应改变这些调用的行为。
 * @param env - 装配层造的 env
 * @returns 抹过的副本（入参不被写）
 */
export function withoutRtkDbEnv(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return {
    ...env,
    RTK_DB_PATH: undefined,
    DSH_RTK_DB_PATH: undefined,
    RTK_RECALL_DB: undefined,
  };
}
