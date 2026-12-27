/**
 * 本地 head+tail 窗口：把没有对应过滤器的长日志压成头 N 行和尾 M 行。
 *
 * `rtk pipe` 的过滤器表只覆盖特定命令；`cat`、`journalctl`、`docker logs`、`ps` 等目标
 * 可能没有专用过滤器。`rtk read` 的默认级别不保证产生明显压缩，实际效果还取决于级别、
 * 窗口参数和输出形态，因此本包保留独立的日志窗口路径。
 *
 * 日志目标按命令语义区分：
 *   · `journalctl`、`dmesg`、`docker logs`、`kubectl logs`、`ps` 的输出形态由命令本身决定；
 *   · `cat`、`tail`、`head`、`less`、`more`、`zcat` 等读取调用者指定的文件，需要结合操作数
 *     扩展名判断。源码、文档和配置被窗口截断后，模型无法依据片段还原完整结构。
 *
 * 窗口会删除中间行，因此调用方只在原文能够写入 spill 并提供取回路径时采用有损结果；
 * 无法落盘时放弃窗口，保持原始输出。
 *
 * 默认保留行数与 rtk cap 方法的头尾预算一致，使 hook 清理和本地窗口的展示口径保持统一。
 *
 * 复合命令按段判断；`splitCommand` 无法安全拆分时，退回按整条命令判断。这样可避免把
 * `cd X && cat Y` 仅因首词是 `cd` 而漏掉日志段，也避免把阅读材料误送入折叠清理链。
 */
import { splitCommand } from "./command-segments.ts";

/** 默认保留的头部行数。与 rtk `cap` 的 `HEAD_LINES` 同值。 */
export const DEFAULT_WINDOW_HEAD_LINES = 50;

/** 默认保留的尾部行数。与 rtk `cap` 的 `TAIL_LINES` 同值。 */
export const DEFAULT_WINDOW_TAIL_LINES = 200;

/**
 * 日志类文件的扩展名白名单；未列出的源码、文档、配置和报告扩展名不按日志窗口处理。
 *
 * `.txt` 不列入白名单，因为该扩展名同时可能用于需要逐字阅读的报告或正文；按扩展名直接
 * 截断会改变模型对完整内容的判断。压缩后缀（`.gz`、`.zst` 等）和轮转编号（`.1`）可以叠加。
 */
const LOG_EXTENSION =
  /\.(?:log|out|err|jsonl|ndjson|trace|dump)(?:\.\d+)?(?:\.(?:gz|zst|bz2|xz|zip))*(?:\.\d+)?$/iu;

/**
 * **自身输出就是日志/进程清单**的命令：输出形态由命令决定，与操作数无关。
 *
 * 这一段不带目标判据是对的——`journalctl` 读的就是 journal、`ps` 列的就是进程，
 * 没有「同一个命令这次读日志下次读源码」的歧义。
 */
const SELF_LOG_COMMANDS: readonly RegExp[] = [
  /^(?:journalctl|dmesg)(?:\s|$)/u,
  /^docker\s+logs(?:\s|$)/u,
  /^kubectl\s+logs(?:\s|$)/u,
  /^ps(?:\s|$)/u,
];

/**
 * 带文件操作数的读取或浏览命令。输出形态取决于具体文件，需要按操作数扩展名判断，
 * 不能只根据命令名把源码和文档归入日志窗口。
 */
const FILE_READ_COMMANDS: readonly RegExp[] = [
  /^(?:tail|head|less|more|zcat|zless|zmore)(?:\s|$)/u,
  /^cat(?:\s|$)/u,
];

/** 词的分隔符：空白与 shell 的管道/重定向符。 */
const WORD_SEP = /[\s|<>;&]+/u;

/**
 * 把一条命令拆成**段**：复合命令（`cd /tmp && cat build.log`）里每一段都是独立的输出来源。
 *
 * 拆不开的（命令替换 `$(...)`、真重定向 `>file`、后台执行 `&`）退回**整条当一段**——
 * `splitCommand` 对这些形状返回 `undefined`，那本来就是「插件证明不了拆开之后语义没变」
 * 的三类；判据在这里也不该比它更敢猜。
 * @param command - 模型给的原始命令
 * @returns 至少一段；空命令给 `[""]`
 */
function segmentsOf(command: string): readonly string[] {
  const parts = splitCommand(command);
  return parts === undefined ? [command] : parts.map((part) => part.text.trim());
}

/** 单段的日志判定：自带日志语义的命令命中，读文件的命令按操作数扩展名判。 */
function isLogSegment(segment: string): boolean {
  if (SELF_LOG_COMMANDS.some((pattern) => pattern.test(segment))) {
    return true;
  }
  if (!FILE_READ_COMMANDS.some((pattern) => pattern.test(segment))) {
    return false;
  }
  // 取**操作数**里的扩展名，跳过以 `-` 开头的选项：`cat -n build.log`、
  // `cat build.log | head` 都该命中，`cat src/app.ts` 不该。
  const operands = segment.split(WORD_SEP).slice(1);
  return operands.some((word) => !word.startsWith("-") && LOG_EXTENSION.test(word));
}

/** 单段的阅读材料判定：读文件的命令 + 一个日志扩展名都没有。 */
function isReadingSegment(segment: string): boolean {
  if (!FILE_READ_COMMANDS.some((pattern) => pattern.test(segment))) {
    return false;
  }
  const operands = segment.split(WORD_SEP).slice(1);
  return !operands.some((word) => !word.startsWith("-") && LOG_EXTENSION.test(word));
}

/**
 * 判断命令是否包含日志类目标。复合命令逐段判断；任一段命中日志语义或日志扩展名时返回 true。
 * @param command - 模型给出的原始命令（不带前缀层的改写）
 * @returns 任一段是日志类目标时为 true
 */
export function isLogTarget(command: string): boolean {
  return segmentsOf(command).some((segment) => isLogSegment(segment));
}

/**
 * 判断命令是否读取需要逐字阅读的源码、文档、配置或报告。
 *
 * 窗口只处理日志；重复行折叠链也应避开阅读材料。连续相同行折叠适合部分日志，但可能删除
 * 正文、表格或配置中的有效重复结构。读取文件的命令没有命中日志扩展名时，应被视为阅读材料。
 *
 * 复合命令逐段判断：存在日志段时按日志目标处理；没有日志段且任一段是文件读取命令时，
 * 按阅读材料处理。
 * @param command - 模型给出的原始命令（不带前缀层的改写）
 * @returns 是阅读材料时为 true
 */
export function isReadingTarget(command: string): boolean {
  const segments = segmentsOf(command);
  // 有日志段时让给日志：两条路的方向相反，同时成立会让同一份输出去向不明。
  if (segments.some((segment) => isLogSegment(segment))) {
    return false;
  }
  return segments.some((segment) => isReadingSegment(segment));
}

/** 一次窗口化的结果。 */
export interface WindowedOutput {
  /** 头 + 省略标记 + 尾。 */
  readonly text: string;
  /** 省掉的行数（写进省略标记，也用于收益记账）。 */
  readonly omitted: number;
}

/**
 * 把长文本截成头 `headLines` + 尾 `tailLines`，中间换成一行省略标记。
 *
 * `undefined` 表示「不该窗口」（总行数不超过头尾之和、或入参不合法）：让调用方按原样继续，
 * 而不是返回一份和输入等长的「窗口」。上界判在这里是因为只有这里知道总行数。
 * @param text - 完整正文
 * @param headLines - 头部保留行数
 * @param tailLines - 尾部保留行数
 * @returns 窗口化结果，或 undefined
 */
export function windowOf(
  text: string,
  headLines: number,
  tailLines: number,
): WindowedOutput | undefined {
  // 单出口：三种「不动手」的理由（入参不合法、够不到阈值）都要交回 `undefined`，
  // 而 `consistent-return` 不接受「有的分支返回值、有的分支空手回」。
  let windowed: WindowedOutput | undefined;
  const usable = headLines >= 0 && tailLines >= 0 && headLines + tailLines > 0;
  if (usable) {
    const endsWithNewline = text.endsWith("\n");
    const all = endsWithNewline ? text.slice(0, -1).split("\n") : text.split("\n");
    const total = all.length;
    if (total > headLines + tailLines) {
      const kept = [
        ...all.slice(0, headLines),
        // 标记刻意用 rtk 自己的那一族写法（`[+56 lines omitted]`，语出 `smart_truncate`）：
        // `lib/guard.ts` 的 `LISTING_COLLAPSE` 正是按这族形状认「这里被砍掉了一段」，
        // 换一种写法就会让护栏看不见这次丢失，窗口变成一条绕过护栏的静默截断。
        `[+${String(total - headLines - tailLines)} lines omitted]`,
        ...(tailLines === 0 ? [] : all.slice(total - tailLines)),
      ];
      windowed = {
        text: kept.join("\n") + (endsWithNewline ? "\n" : ""),
        omitted: total - headLines - tailLines,
      };
    }
  }
  return windowed;
}
