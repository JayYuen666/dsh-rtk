/**
 * 压缩结果的护栏：压完之后再过一道判据，防止「压是压了、信息没了」。
 *
 * 通用规则包括空输出、收益不足和伪造成功；分类专属规则包括 vcs 的 hash 守恒检查与
 * listing 的折叠检查。summary 的相邻重复行折叠和失败计数说明属于收尾处理。
 *
 * 字节比较统一使用 UTF-8 字节（`Buffer.byteLength`）：模型可见面包含中文测试名与 emoji，
 * `String.length` 会把多个 UTF-8 字节按一个字符计算，使收益判断失真。最终收益门在帽体、
 * 固定尾部和独立 spill 消息确定后执行；分类护栏可通过 `checkGain: false` 提前跳过收益规则。
 *
 * **设计教训（别再走回去）**：按负面词是否保留判断压缩是否成功，会误拒 cargo-test、pytest、
 * vitest 等失败输出的有效压缩。测试/lint 过滤器的目标是压掉细节、只留失败清单，按词表判断
 * 必然把合法压缩判成信息丢失。正确判据是比较失败计数与结构，而不是要求每个 `error` 词都保留。
 * 每类护栏都需要独立夹具和写死的期望值，逐类定型；不要用一个词表兜所有类别。
 */
import { classOf } from "./filter-class.ts";
import type { FilterClass } from "./filter-class.ts";

/**
 * 护栏结论；`ok: true` 时 `output` 是最终要替换进上下文的那一段。
 *
 * `recoverable: true` 只在被拒时出现，表示「这条拒的理由是信息有损，而原文可以落库取回」。
 * 调用方据此决定要不要落库后放行；放行那一步取收尾结果用 `keptOutputOf`（见它自己的注释）。
 */
export type GuardResult =
  | { ok: true; output: string }
  | { ok: false; reason: string; recoverable?: true };

/**
 * 「成功宣告」词表。输出里出现它们、而输入里含失败标记 —— 就是伪造成功。
 * prettier 的违例输出可能伴随成功文案；该规则是这类输出的安全网。
 * 它保留在 `PIPE_TABLE` 中，**这一条就是它的安全网**：
 * 违例输出里带 warn / issues found，于是整段压缩被判 `fabricated-success` 拒绝；输入本来就
 * 没有失败标记时压缩才放行。同一张表也兜其它工具的这一类缺陷。
 */
const SUCCESS_CLAIMS: readonly string[] = [
  "All files formatted correctly",
  "No issues found",
  "No errors found",
  "No tests collected",
  "compilation completed",
  ": 0 errors",
];

/** 输入里的失败标记。与 `SUCCESS_CLAIMS` 配对使用，两个条件都成立才判伪造。 */
const FAILURE_MARK =
  /error|FAIL|failed|panic|Traceback|AssertionError|denied|refused|not found|No such file|warn|issues found/u;

/**
 * listing 的折叠标记。**每条正对一个真实产出点**，不是同一句话的几种写法：
 *
 * | 标记 | 产出点 |
 * |---|---|
 * | `  +190` / `  +2` | `pipe -f find` 平铺文件（每目录 >10 文件）、`pipe -f grep` 单文件 >10 命中 |
 * | `+28 more dirs` | `pipe -f find` 目录数 > CAP_LIST；文件版是 `... +40 more files` |
 * | `... (150 more)` / `... (12 filtered)` / `... (9 more, 3 filtered)` | `rtk ls` 的 hidden_hint 三个臂 |
 * | `[+150 hidden: rtk recall <hash>]` | `rtk ls` 默认 env（SQLite 模式且 hidden_lines > 0） |
 * | `[+56 lines omitted]` | `pipe -f git-log` |
 * | `[9 more lines]` | `smart_truncate` |
 * | `[x200]` | `rtk hook` 的 `dedup` method（`engine/src/methods/dedup.rs`，连续 ≥3 行相同合并成一行 + 这个计数） |
 *
 * 一条正则覆盖不了它们：措辞、括号形态、有没有 recall 指针各不相同。曾经这里只有
 * `^\s*\+\d+(?:\s+more\S*)?$` 一条，于是大多数标记被静默放行——那等于「rtk 新换一种
 * 折叠写法，护栏就静默放行」。`… +50 more failures` 这类 pytest/vitest 摘要**不在**此列：
 * 它属 summary 类，走的是摘要行去重，不是 listing 折叠判据。
 */
const LISTING_COLLAPSE: readonly RegExp[] = [
  /^\s*\+\d+$/u,
  /^\s*\+\d+\s+more\s+(?:dirs|files)$/u,
  /^\s*\.{3}\s*\(\d+\s+more\)$/u,
  /^\s*\.{3}\s*\(\d+\s+filtered\)$/u,
  /^\s*\.{3}\s*\(\d+\s+more,\s*\d+\s+filtered\)$/u,
  /^\s*\[\+\d+\s+hidden: .*\]$/u,
  // tee 的两条取回提示（1.3.0 起 `pipe -f grep` 在 Windows 盘符路径上也会保留）：
  // 一条指向完整副本，一条指向尾部续读；出现它们说明正文被切过，必须落 spill 再放行。
  /^\s*\[full output: .*\]$/u,
  /^\s*\[see remaining: .*\]$/u,
  /^\s*\.{3}\s*\+\d+\s+more\s+files$/u,
  /^\s*\[\+\d+\s+lines?\s+omitted\]$/u,
  /^\s*\[\d+\s+more\s+lines\]$/u,
  // `dedup` 的计数标记。它**不是**省略：被折掉的 N 行与留下的那行完全相同，信息量是 1 行。
  // 但护栏不该知道这个区别——`[x200]` 出现就说明行数塌缩了，交给 spill 兜底才是同一条纪律。
  /^\s*\[x\d+\]$/u,
];

/** 行数塌缩的判据：输出非空行不到输入的 95%。95% 而非「一半」：条目类输出要么全留、
 * 要么显式折叠，掉 5% 就已经是丢条目了，而「掉一半」放过的量足够让一次 find 少掉半棵树。 */
const COLLAPSE_RATIO = 0.95;

/** 空命中时的兜底：`Set` 不接受 undefined，而 `match` 无命中返回 null。 */
const EMPTY_HASHES: readonly string[] = [];

/** 短 hash / 提交号。7 位起，避免把普通单词当 hash。 */
const HASH_RE = /\b[0-9a-f]{7,40}\b/gu;

/**
 * 行数塌缩判据的适用范围。
 *
 * `grep` / `rg` **刻意不在其中**：grep 的输出是 `[file] path (N):` 头 + 缩进的命中行，
 * 行数可能因文件名、行号和上下文而增加，套行数判据会误判 grep 输出丢失。
 * 它们只靠上面的标记正则。
 *
 * `fd` 也不在：`rtk pipe` 只认 `find` 这个名字（`filterOf` 把 fd 归到 find），写在这里也匹配不到。
 * `ls` 留着是因为 `rtk` 有它自己的 listing 过滤器，将来若进 `PIPE_TABLE` 就直接生效。
 * `log` 在：`rtk pipe -f log` 把整段日志收成 `Log Summary` + 三行计数，原始行全丢——
 * 与 listing 折叠同一件事，必须落 spill 后再放行。
 */
const LINE_COLLAPSE_FILTERS: ReadonlySet<string> = new Set([
  "find",
  "ls",
  "git-status",
  "log",
  "window",
  "hook",
]);

/** 行数塌缩的下限：少于这个行数的输出不值得按「塌缩」判。 */
const MIN_COLLAPSE_LINES = 20;

/** 输出里出现的全部 hash。 */
function hashSet(text: string): ReadonlySet<string> {
  return new Set(text.match(HASH_RE) ?? EMPTY_HASHES);
}

/**
 * rtk 的 `FAILURES (N):` 题头，N 是**输出行数**而不是失败测试数。
 *
 * rtk 的 cargo 失败解析会把失败块内的多个非空行计入题头计数，因此题头数字可能大于实际
 * 失败测试数。模型若把该数字读成失败测试总数，会误判测试结果；插件不替 rtk 改写计数，
 * 只在能够从原始失败块对账时补充说明。
 */
const FAILURES_HEADER = /^FAILURES \((?<count>\d+)\):$/mu;

/** cargo 的失败块头：`---- <测试名> stdout ----`。它的条数就是失败测试数。 */
const CARGO_FAILURE_BLOCK = /^---- .+ stdout ----$/gmu;

/** rtk 折叠掉后续失败块时留的标记。 */
const MORE_FAILURES = /^\s*… \+\d+ more failures$/mu;

/**
 * 在 `FAILURES (N):` 后面补一句对账，说清 N 是什么、以及真正的失败测试数。
 *
 * 只在**能对上账**的情况下补：输入里数出了失败块、且块数与 N 不等。数不出来（不是 cargo 的
 * 形状、或输入被别的工具改过）就原样放行——补一句「我不知道」比不补更吵。
 * @param input - 压缩前的原文（唯一可靠的事实来源）
 * @param output - 压缩后的正文
 * @returns 可能在题头后多一行说明的输出
 */
function clarifyFailureCount(input: string, output: string): string {
  const header = FAILURES_HEADER.exec(output);
  if (header === null) {
    return output;
  }
  const tests = input.match(CARGO_FAILURE_BLOCK)?.length ?? 0;
  if (tests === 0 || String(tests) === header.groups?.["count"]) {
    return output;
  }
  const truncated = MORE_FAILURES.test(output)
    ? ", and not every failing block is expanded below"
    : "";
  const note = `note: the count above counts output lines, not failing tests — this run has ${String(tests)} failing tests${truncated}.`;
  return output.replace(FAILURES_HEADER, `$&\n${note}`);
}

/** 只折**相邻**重复行：非相邻的 `a b a` 是有信息量的（顺序本身说明问题）。 */
function collapseAdjacentDuplicates(text: string): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (kept.at(-1) !== line) {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

/** 输出是否带折叠标记（任一折叠模式命中）。 */
function hasFoldMark(output: string): boolean {
  return output.split("\n").some((line) => LISTING_COLLAPSE.some((mark) => mark.test(line)));
}

/** **非空**行数：两侧都常带末尾换行与空段，按全部行数比会把差距算小、把真丢条目放过。 */
function nonEmptyLineCount(text: string): number {
  return text.split("\n").filter((line) => line.trim() !== "").length;
}

/** 路径类 listing 的行数塌缩：输入够长、输出非空行丢掉 5% 以上。 */
function collapsedLines(input: string, output: string): boolean {
  const before = nonEmptyLineCount(input);
  const after = nonEmptyLineCount(output);
  return before >= MIN_COLLAPSE_LINES && after < before * COLLAPSE_RATIO;
}

/** 收益不足：按 UTF-8 字节比。 */
function lowGain(input: string, output: string, minGainRatio: number): boolean {
  return Buffer.byteLength(output, "utf8") >= Buffer.byteLength(input, "utf8") * minGainRatio;
}

/** 伪造成功：输出宣称成功、而输入里确有失败痕迹。 */
function fabricatedSuccess(input: string, output: string): boolean {
  return SUCCESS_CLAIMS.some((claim) => output.includes(claim)) && FAILURE_MARK.test(input);
}

/** vcs 丢 hash：输入里的每个 hash 都必须在输出里还在。 */
function lostHash(input: string, output: string): boolean {
  const after = hashSet(output);
  return [...hashSet(input)].some((hash) => !after.has(hash));
}

/** listing 折叠：带标记，或路径类 listing 发生了行数塌缩。 */
function foldedEntries(filter: string, input: string, output: string): boolean {
  return (
    hasFoldMark(output) || (LINE_COLLAPSE_FILTERS.has(filter) && collapsedLines(input, output))
  );
}

/** 一道判据：条件成立时给出拒绝原因。表驱动是为了让次序显式、也让复杂度落在数据上。 */
interface GuardRule {
  readonly reason: string;
  readonly violated: (input: GuardInput, filterClass: FilterClass) => boolean;
  /**
   * 这条拒是不是「信息有损、但原文可取回」。
   *
   * 只有 `lost-hash` 与 `folded-entries` 是。它们拦的事实都是「压缩体里少了东西」，
   * 而少了的东西在原文里——原文一旦落进宿主的 spill 存储，模型一条 `read` 就能看全。
   * 另三道不是这个形状：`empty-output`（压成空等于没有结果）、`low-gain`（省得不够多，
   * 原文在不在都该拒）、`fabricated-success`（**原文本身就不支持那句成功宣告**，取回原文
   * 只会让模型看到矛盾的两个人说法），它们没有「取回就好」这一说。
   */
  readonly recoverable?: true;
}

/** 判据共用的输入面。 */
interface GuardInput {
  readonly filter: string;
  readonly input: string;
  readonly output: string;
  readonly minGainRatio: number;
}

// 次序即优先级：空输出最确定，收益不足次之，之后才是各分类专属判据。
// 「未登记类别」不在这张表里——它连分类都没有，要在求值前单独判。
const GUARD_RULES: readonly GuardRule[] = [
  { reason: "empty-output", violated: (now) => now.output === "" },
  { reason: "low-gain", violated: (now) => lowGain(now.input, now.output, now.minGainRatio) },
  { reason: "fabricated-success", violated: (now) => fabricatedSuccess(now.input, now.output) },
  {
    reason: "lost-hash",
    recoverable: true,
    violated: (now, filterClass) => filterClass === "vcs" && lostHash(now.input, now.output),
  },
  {
    reason: "folded-entries",
    recoverable: true,
    violated: (now, filterClass) =>
      filterClass === "listing" && foldedEntries(now.filter, now.input, now.output),
  },
];

/** 第一个被违反的判据；全部通过时 undefined。 */
function firstViolation(
  now: GuardInput,
  filterClass: FilterClass,
  rules: readonly GuardRule[],
): GuardRule | undefined {
  return rules.find((rule) => rule.violated(now, filterClass));
}

/**
 * 通过之后真正要交出去的那一段：summary 类做两步收尾，其余类原样。
 *
 * 单独导出是给「放宽放行」那条路用的：那一支已经知道判定会通过（能走到那儿，说明第一处
 * 违规是可被取回通道救回的分类规则，而其余规则的结论与第一次判定时逐条相同），若再返回一个
 * 联合类型，调用点就得写一个**永远走不到**的兜底分支——那既没人测得到，也说不清它想兜什么。
 */
export function keptOutputOf(options: {
  readonly filter: string;
  readonly input: string;
  readonly output: string;
}): string {
  return classOf(options.filter) === "summary"
    ? clarifyFailureCount(options.input, collapseAdjacentDuplicates(options.output))
    : options.output;
}

/**
 * 执行分类护栏；规则命中或分类缺失时拒绝，全部通过后按类别决定收尾处理。
 *
 * summary 类的收尾有两步：先折相邻重复行（rtk 会把 `test result:` 重复打），再给
 * `FAILURES (N):` 补一句对账（那个 N 是输出行数，不是失败测试数，见 `clarifyFailureCount`）。
 *
 * **这一层不判「原文能不能取回」**：它只回答「压成这样行不行」。`recoverable` 是给调用方的
 * 一个信号——这一拒的成因是「少了东西」，而少的东西在原文里。要不要靠落库放行，是调用方的
 * 事：本插件在 `acceptCompressed` 里先落库、拿到 locator 才放行，并把路径写进压缩体首行。
 * 护栏自己不去落库，是因为它没有 `ctx`、也不该有。
 *
 * 这道函数**不决定要不要放宽**：它只把「这一拒是有损可救的」标成 `recoverable`。放宽发生在
 * 调用方——先把原文落进 spill、拿到 locator，再用 `keptOutputOf` 取收尾后的那一段。
 */
export function guardCompressed(options: {
  readonly filter: string;
  readonly input: string;
  readonly output: string;
  readonly minGainRatio: number;
  /**
   * 是否执行收益阈值。结果层会在帽体、stderr、退出标记和 spill 附加消息都确定后，
   * 用最终模型可见面单独判定；分类护栏仍先在这里执行。
   */
  readonly checkGain?: boolean;
}): GuardResult {
  const filterClass = classOf(options.filter);
  const rules =
    options.checkGain === false
      ? GUARD_RULES.filter((rule) => rule.reason !== "low-gain")
      : GUARD_RULES;
  const violated =
    filterClass === undefined ? undefined : firstViolation(options, filterClass, rules);
  const keep = keptOutputOf(options);
  if (filterClass === undefined) {
    return { ok: false, reason: "unclassified" };
  }
  if (violated === undefined) {
    return { ok: true, output: keep };
  }
  return violated.recoverable === true
    ? { ok: false, reason: violated.reason, recoverable: true }
    : { ok: false, reason: violated.reason };
}
