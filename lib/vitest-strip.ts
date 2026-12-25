/**
 * vitest 输出的「按行删通过测试」压缩。
 *
 * 为什么保留这一层：rtk 1.4.0 已能从 JSON 报告文件读取 Vitest 5 结果；这里不是旧版报告解析
 * 失败的兼容分支，而是插件侧稳定的文本压缩路径，只删除「通过」行，失败块、console 与汇总行
 * 原地不动。
 *
 * 这一层仍有独立价值：它不依赖 JSON 报告体积和写文件行为，能直接处理模型可见的终端文本；
 * 真实仓库的大 JSON 也不会因为输出管道截断而改变本模块的输入契约。
 * 实测（本仓 860 用例真实输出 4105 B）：删 73 行后 412 B（省 90%），
 * `Test Files 52 passed (52)` / `Tests 860 passed (860)` / `Duration` 全在。
 *
 * **只作用于 stdout 段**：失败证据（`⎯⎯ Failed Tests`、`FAIL  …`、`AssertionError:`、
 * `Expected/Received`、源码行号）实测全在 stderr 段，而调用方传进来的是 `extractBody` 切出来
 * 的正文，`\n[stderr]\n` 之后的段落根本不经过这里。
 *
 * **收益与拒绝不归这一层管**：值不值得替换由 `lib/guard.ts` 照常判（`vitest` 属 summary 类，
 * 走 `empty-output` / `low-gain` / `fabricated-success`）。一行都没删掉时输出与输入等长，
 * `low-gain` 自己会拒——这里不另立一道。
 */

/**
 * 文件级结果行：**恰好一个**前导空格 + 状态符 + 空格。
 *
 * 状态符取自 vitest 自己的常量（`dist/chunks/utils.*.js` 的 `F_CHECK`/`F_CROSS`/`F_DOWN`/
 * `F_TODO`/`F_RIGHT`/`F_POINTER`）。缩进两格以上的行是测试与套件级，不在此列。
 */
const FILE_RESULT = /^ [✓×❯↓□→] /u;

/** console 块头：`stdout | <file> > <test name>` / `stderr | ...`。块里是用户的原始输出。 */
const CONSOLE_HEADER = /^(?:stdout|stderr) \| /u;

/**
 * 汇总行与分隔线：出现即说明 console 块已结束（它们不会出现在 console 块内部）。
 *
 * 前导空格不是可选的：vitest 把这几行右对齐到 13 列（实测 ` Test Files  52 passed (52)`），
 * 少了这段匹配，console 块就永远结束不了——紧随其后的通过行会被当作用户输出留下，
 * 于是「一句 console 之后的所有通过行都不删」。
 */
const SUMMARY_LINE = /^ *(?:Test Files|Tests {2}|Start at|Duration|⎯)/u;

/**
 * 「通过」的行：缩进（任意层）+ `✓ `。
 *
 * 只看前缀、不看结尾时长：vitest 的通过行有两种写法——叶子测试带时长（`✓ name 12ms`）、套件
 * 与文件带计数（`✓ file (40 tests) 206ms` / `✓ suite (9)`）。只删前一种省一半：本仓实测
 * 4105→2823 B（31%），两种都删是 412 B（90%）。
 *
 * 这与 vitest 自己的 `--reporter=minimal` 同义：实测 850 通过 + 1 失败的夹具里，
 * `grep -v '^[ \t]*✓'` 与 `--reporter=minimal` 输出**逐字节相同**（836 B / 32 行）。
 */
const PASSING = /^[ \t]*✓ /u;

/** 一段变换的结果。 */
export interface StrippedOutput {
  readonly text: string;
  /** 删掉的行数。0 表示这份输出本来就没有通过行（收益判据会因此拒掉这次压缩）。 */
  readonly dropped: number;
}

/**
 * 删掉「通过」的行，保留失败块、console 块与汇总。
 *
 * console 块（`stdout | ...` 到下一个文件结果行/汇总行为止）整段不动：用户 `console.log` 打出
 * 来的东西可能恰好长得像通过行（实测夹具里 `   ✓ deployed in 42ms` 就是这样），删掉它等于删掉
 * 被测程序的输出。
 *
 * @param text - 原始 stdout（不含 stderr 段与退出 marker：那两段归 `stdout-extract`）
 * @returns 删完之后的一段；删空了就回空串，由护栏按 `empty-output` 拒
 */
export function stripPassingTests(text: string): StrippedOutput {
  const kept: string[] = [];
  let dropped = 0;
  let inConsole = false;
  for (const line of text.split("\n")) {
    if (CONSOLE_HEADER.test(line)) {
      inConsole = true;
    } else if (inConsole && (FILE_RESULT.test(line) || SUMMARY_LINE.test(line))) {
      inConsole = false;
    }
    if (!inConsole && PASSING.test(line)) {
      dropped += 1;
    } else {
      kept.push(line);
    }
  }
  return { text: kept.join("\n"), dropped };
}
