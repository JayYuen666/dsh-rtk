// test/schema-coverage.ts 是卡片字段覆盖门禁：volatile 设置字段应在客户端有绑定，
// 未绑定字段必须列入 allowUnbound 并提供理由。豁免项还需满足字段存在、当前未绑定、
// 不重复且理由非空。
//
// 用法在测试收集期调用：
//   await declareSchemaCoverage(import.meta.url)
//   await declareSchemaCoverage(import.meta.url, {
//     allowUnbound: [{ field: 'x', reason: '仅 CLI 侧使用，UI 无入口' }],
//   })
//
// 解析范围为全部 Schema.object 块的字段并集；字面量参数直接读取顶层键，标识符参数回溯到
// 最近的同名常量声明。字符串、模板串和注释不参与括号配对；无法解析的块作为问题报告。
//
// 绑定识别是宽松的文本启发式：注释、字符串和其他对象中的同名调用可能造成误判，
// 非标准组件写法也可能造成漏判。解析前移除注释但保留字符串；支持常见前端扩展名，
// 并排除测试文件和测试目录，避免断言调用被当作 UI 绑定。

import { it } from "vitest";
import assert from "node:assert/strict";
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface AllowUnbound {
  field: string;
  reason: string;
}

/** 字符串或注释的跨度：`end` 是它之后的下标，`quote` 是跨过之后所处的引号状态。 */
interface LiteralSpan {
  readonly end: number;
  readonly quote: string;
  readonly kind: "comment" | "string";
}

/** 行注释/块注释的收尾下标（找不到收尾就吃到文末）。 */
function commentEndAfter(text: string, index: number): number {
  const isLine = text.charAt(index + 1) === "/";
  const stop = isLine ? text.indexOf("\n", index) : text.indexOf("*/", index + 2);
  if (stop === -1) {
    return text.length;
  }
  return isLine ? stop : stop + 2;
}

const isQuoteChar = (char: string): boolean => char === '"' || char === "'" || char === "`";

/** 表达式起点的那几枚前字符：它们后面不可能接除法，只可能是正则字面量的开头。
 *  行首（前面没有非空白字符）也算——那是语句起点。 */
const REGEX_BEFORE = "([{,;:=!&|?+-*%~^<>";

/** 计算正则字面量结束位置；字符类中的斜杠不作为闭合符，转义字符整体跳过。跨行正则不在支持范围内。 */
function regexCloseAt(text: string, start: number): number {
  let inClass = false;
  let cursor = start;
  while (cursor < text.length) {
    const char = text.charAt(cursor);
    if (char === "\n" || char === "\r") {
      return -1;
    }
    if (char === "\\") {
      cursor += 2;
    } else {
      if (char === "[") {
        inClass = true;
      } else if (char === "]") {
        inClass = false;
      } else if (char === "/" && !inClass) {
        return cursor;
      }
      cursor += 1;
    }
  }
  return -1;
}

/** `index` 处若是正则字面量的开头，交回它之后的下标（含 flags）；不是正则时 -1。 */
function regexEndAfter(text: string, index: number): number {
  const close = regexCloseAt(text, index + 1);
  if (close === -1) {
    return -1;
  }
  let cursor = close + 1;
  while (/[a-z]/u.test(text.charAt(cursor))) {
    cursor += 1;
  }
  return cursor;
}

/** 前一枚非空白字符是否落在表达式起点（注释与正则的歧义就此判开）。 */
function startsRegexAt(text: string, index: number): boolean {
  let cursor = index - 1;
  while (cursor >= 0 && /\s/u.test(text.charAt(cursor))) {
    cursor -= 1;
  }
  return cursor < 0 || REGEX_BEFORE.includes(text.charAt(cursor));
}

/**
 * `index` 处若是字符串/注释/正则字面量的开头（或正处在字符串内部），交回它的跨度；否则 `null`。
 *
 * 三处文本扫描（取字段名、配括号、剥注释）都要认同一套字面量边界，抄三份就会三处不同步，
 * 所以只在这里定义一次。转义只认反斜杠。
 *
 * ⚠ 模板字符串按整段跳过，不跟踪插值表达式和嵌套模板。当前源码不使用嵌套模板；
 * 若出现不受支持的语法，字段解析失败会进入 unresolved，而不是静默跳过。
 */
function literalAt(text: string, index: number, quote: string): LiteralSpan | null {
  const char = text.charAt(index);
  let span: LiteralSpan | null = null;
  if (quote !== "") {
    const end = index + (char === "\\" ? 2 : 1);
    const nextQuote = char === "\\" || char !== quote ? quote : "";
    span = { end, quote: nextQuote, kind: "string" };
  } else if (char === "/" && (text.charAt(index + 1) === "/" || text.charAt(index + 1) === "*")) {
    span = { end: commentEndAfter(text, index), quote: "", kind: "comment" };
  } else if (char === "/" && startsRegexAt(text, index)) {
    const end = regexEndAfter(text, index);
    // 无法确定为正则时按普通字符处理，避免吞掉后续代码。
    span = end === -1 ? null : { end, quote: "", kind: "string" };
  } else if (isQuoteChar(char)) {
    span = { end: index + 1, quote: char, kind: "string" };
  }
  return span;
}

/** `index` 处的「顶层键」：词首的标识符且其后紧跟冒号。 */
function keyAt(block: string, index: number): { name: string; end: number } | null {
  const char = block.charAt(index);
  const prev = index === 0 ? "" : block.charAt(index - 1);
  const startsWord = /[A-Za-z_$]/u.test(char) && (prev === "" || /[\s,{[(]/u.test(prev));
  const name = startsWord ? (/^[A-Za-z_$][\w$]*/u.exec(block.slice(index))?.[0] ?? "") : "";
  const isKey =
    name !== "" &&
    block
      .slice(index + name.length)
      .trimStart()
      .startsWith(":");
  return isKey ? { name, end: index + name.length } : null;
}

/**
 * 按括号深度扫描对象字面量的顶层键；单行对象和不同缩进格式都能处理。
 * 字段值是标识符引用还是方法调用不影响字段名收集。
 */
function literalTopLevelKeys(block: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  for (let index = 0; index < block.length; index += 1) {
    const span = literalAt(block, index, quote);
    const char = block.charAt(index);
    const key = span === null && quote === "" && depth === 0 ? keyAt(block, index) : null;
    if (span !== null) {
      ({ quote } = span);
      index = span.end - 1;
    } else if (key !== null) {
      out.push(key.name);
      index = key.end - 1;
    } else if (char === "{" || char === "(" || char === "[") {
      depth += 1;
    } else if (char === "}" || char === ")" || char === "]") {
      depth -= 1;
    }
  }
  return out;
}

/** 配括号的行走状态。 */
interface BracketWalk {
  started: boolean;
  depth: number;
  out: string;
}

/** 非字面量位置的一步。交回 `true` 表示刚收到配平的右括号（区段到此结束）。 */
function bracketStep(
  state: BracketWalk,
  char: string,
  openChar: string,
  closeChar: string,
): boolean {
  if (!state.started) {
    state.started = char === openChar;
    state.depth = state.started ? 1 : 0;
    return false;
  }
  if (char === openChar) {
    state.depth += 1;
    state.out += char;
    return false;
  }
  if (char !== closeChar) {
    state.out += char;
    return false;
  }
  state.depth -= 1;
  if (state.depth === 0) {
    return true;
  }
  state.out += char;
  return false;
}

/**
 * 从 `open` 处的括号起取配对括号内的文本；没配对上时返回空串。
 *
 * 字符串、模板串和注释中的括号不参与配对，避免文本中的括号提前结束字段块。
，而部分截断不会报错。
 */
function sliceInside(text: string, open: number, openChar: string, closeChar: string): string {
  const state: BracketWalk = { started: false, depth: 0, out: "" };
  let quote = "";
  for (let index = open; index < text.length; index += 1) {
    const span = literalAt(text, index, quote);
    if (span !== null) {
      state.out += span.kind === "comment" ? "" : text.slice(index, span.end);
      ({ quote } = span);
      index = span.end - 1;
    } else if (bracketStep(state, text.charAt(index), openChar, closeChar)) {
      return state.out;
    }
  }
  return "";
}

/** 括号家族的两个便捷入口（花括号取对象字面量、圆括号取实参）。 */
const bracesAt = (text: string, open: number): string => sliceInside(text, open, "{", "}");
const parensAt = (text: string, open: number): string => sliceInside(text, open, "(", ")");

/** 标识符 → 正则源串里的安全写法（`$schema` 这类名字里的 `$` 不转义就是行尾锚点）。 */
function escapeForRegExp(literal: string): string {
  return literal.replaceAll(/[$()*+.?[\\\]^{|}]/gu, String.raw`\$&`);
}

/** 从 `from` 起第一处「赋值到一个对象字面量」的左花括号下标；找不到 -1。
 *  跳类型注解用这一条而不是 `[^=]+`：`Fields<T = string> = {` 里注解段自带一个 `=`，
 *  按「注解不含等号」匹配的写法会整条失配，回溯就此失败。 */
function assignedBraceAt(text: string, from: number): number {
  const assign = /[ \t\r\n]*=[ \t\r\n]*\{/u.exec(text.slice(from));
  return assign === null ? -1 : from + assign.index + assign[0].length - 1;
}

/**
 * `Schema.object(` 的实参 → 字段名；字面量直取顶层键，标识符回溯到同名 const 字面量。
 *
 * @param hostTs 剥过注释的 host 全文
 * @param argument `Schema.object(...)` 的实参文本
 * @param markerStart 本处 `Schema.object` 在 hostTs 里的下标；同名 const 出现多处时
 *        取**它之前最近**的那一条声明（取全文第一处会回溯到别的作用域的对象上，
 *        字段集悄悄变错而不报 unresolved）。
 */
function fieldsOfSchemaArgument(hostTs: string, argument: string, markerStart: number): string[] {
  const trimmed = argument.trim();
  if (trimmed.startsWith("{")) {
    // 使用配对括号提取实参；类型断言或 satisfies 等尾部语法不能被当作对象结束符。
    return literalTopLevelKeys(bracesAt(trimmed, 0));
  }
  const identifier = /^(?<name>[A-Za-z_$][\w$]*)$/u.exec(trimmed)?.groups?.["name"] ?? "";
  if (identifier === "") {
    return [];
  }
  const declaration = new RegExp(
    `(?:const|let|var)[ \\t\\r\\n]+${escapeForRegExp(identifier)}[ \\t\\r\\n]*[;:=\\]})\\[]`,
    "gu",
  );
  let open = -1;
  // 按源码顺序选择 marker 之前最后一个可解析的同名声明，以匹配词法绑定。
  for (const found of hostTs.matchAll(declaration)) {
    if (found.index >= markerStart) {
      break;
    }
    const candidate = assignedBraceAt(hostTs, found.index + found[0].length - 1);
    if (candidate !== -1) {
      open = candidate;
    }
  }
  if (open === -1) {
    return [];
  }
  return literalTopLevelKeys(bracesAt(hostTs, open));
}

/**
 * 去掉注释（块注释整段抹掉、行注释抹到行尾），保留字符串原样。
 *
 * 注释中的 Schema 调用和字段赋值不能作为解析或绑定结果；字符串需要保留，
 * 因为字段名和写入调用参数本身可能位于字符串字面量中。
 */
export function stripComments(src: string): string {
  let out = "";
  let quote = "";
  for (let index = 0; index < src.length; index += 1) {
    const span = literalAt(src, index, quote);
    if (span === null) {
      out += src.charAt(index);
    } else {
      out += span.kind === "comment" ? "" : src.slice(index, span.end);
      ({ quote } = span);
      index = span.end - 1;
    }
  }
  return out;
}

/** 字符串内容占据的下标区间（不含两侧引号）。注释已被 stripComments 抹掉，这里只剩串。 */
export function stringSpans(text: string): (readonly [number, number])[] {
  const spans: (readonly [number, number])[] = [];
  let quote = "";
  let start = -1;
  for (let index = 0; index < text.length; index += 1) {
    const span = literalAt(text, index, quote);
    if (span !== null) {
      if (quote === "" && span.quote !== "" && span.kind === "string") {
        start = index + 1;
      } else if (quote !== "" && span.quote === "" && span.kind === "string") {
        spans.push([start, index]);
        start = -1;
      }
      ({ quote } = span);
      index = span.end - 1;
    }
  }
  if (start !== -1) {
    // 未闭合字符串的剩余内容仍按字符串区间处理，避免把其中的代码当作语法扫描。
    spans.push([start, text.length]);
  }
  return spans;
}

/**
 * 从 host.ts 抽取**全部** `Schema.object(...)` 块内的字段名（并集）。
 * 解析不了的块不会静默跳过，由调用方把块首原文报成问题项。
 *
 * ⚠ Schema.object marker 只在字符串之外识别；字符串中的方法名说明不能作为真实块起点。
 */
export function hostSchemaFields(source: string): { fields: string[]; unresolved: string[] } {
  const hostTs = stripComments(source);
  const marker = "Schema.object(";
  const spans = stringSpans(hostTs);
  const insideString = (at: number): boolean => spans.some(([from, to]) => at >= from && at < to);
  /** 从 `from` 起第一处落在字符串之外的 marker；没有则 -1。
   *  串里那一处不算，但也不能就此停止扫描：从它的下一枚字符继续，别把同一处再读一遍。 */
  const nextMarker = (from: number): number => {
    let cursor = from;
    for (;;) {
      const at = hostTs.indexOf(marker, cursor);
      if (at === -1) {
        return -1;
      }
      if (!insideString(at)) {
        return at;
      }
      cursor = at + 1;
    }
  };
  const fields = new Set<string>();
  const unresolved: string[] = [];
  let start = nextMarker(0);
  while (start !== -1) {
    // marker 自带左括号，所以实参的起点就是它，不必再 indexOf 找"最近的一个左括号"。
    const open = start + marker.length - 1;
    const argument = parensAt(hostTs, open);
    const parsed = argument === "" ? [] : fieldsOfSchemaArgument(hostTs, argument, start);
    if (parsed.length === 0) {
      unresolved.push(
        argument === "" ? `${marker}… 的括号没有配对` : `${marker}${argument.trim().slice(0, 40)})`,
      );
    }
    for (const field of parsed) {
      fields.add(field);
    }
    start = nextMarker(start + marker.length);
  }
  return { fields: [...fields], unresolved };
}

/** 捕获组取值（严格模式下 matchAll 捕获为 `string | undefined`，这里统一处理为 string）。 */
function group(match: RegExpExecArray, index: number): string {
  return match[index] ?? "";
}

/** 扫描一个 client 源文件，收集作为「设置写入第一参」出现的字段名字面量。 */
export function boundFieldsIn(source: string): Set<string> {
  const src = stripComments(source);
  const out = new Set<string>();
  // 输入行组件的 field prop：field: 'x'
  for (const match of src.matchAll(/\bfield\s*:\s*["'](?<name>[A-Za-z_$][\w$]*)["']/gu)) {
    out.add(group(match, 1));
  }
  // 写入方法不限制 receiver 名称，以兼容不同客户端封装；误认的同名调用由字段交集和豁免规则约束。
  for (const match of src.matchAll(
    /\b(?:set|unset|fireAndForget|writeSet|commit)\s*\(\s*["'](?<name>[A-Za-z_$][\w$]*)["']/gu,
  )) {
    out.add(group(match, 1));
  }
  return out;
}

/** 卡片源码的扩展名白名单：组件可能是 .tsx，别只看 .ts。 */
const CLIENT_SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs"] as const;

/** 测试文件中的字段调用属于断言，不进入 UI 绑定集合。 */
const TEST_FILE_SHAPE = /(?:^|[/.])(?:test|spec)\.[jt]sx?$|__tests__/u;

/** 测试目录整棵排除；文件名规则无法覆盖名为 test、tests 或 spec 的目录。 */
const SKIP_DIR_NAMES = new Set(["node_modules", "test", "tests", "spec", "specs", "__tests__"]);

/**
 * 递归收集目录下所有卡片源文件文本。跳过 {@link SKIP_DIR_NAMES} 与软链（不跟随——
 * 目录自指的软链会让递归不收敛）；readdir 带 withFileTypes 一次拿到类型，不做会跟链的 stat。
 *
 * 文件读取失败时跳过该文件；目录不存在时返回空集合，其他目录枚举错误继续抛出，
 * 避免权限或资源错误导致扫描范围静默缩小。
 */
export async function walk(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const chunks = await Promise.all(
    entries
      .filter(
        (entry) =>
          !SKIP_DIR_NAMES.has(entry.name) &&
          !entry.isSymbolicLink() &&
          !TEST_FILE_SHAPE.test(entry.name),
      )
      .map(async (entry): Promise<string[]> => {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          return walk(fullPath);
        }
        if (CLIENT_SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
          try {
            return [await readFile(fullPath, "utf8")];
          } catch {
            return [];
          }
        }
        return [];
      }),
  );
  return chunks.flat();
}

/** client 侧实际绑定的字段名集合（只扫 `src/` 与 `lib/` 两棵树）。 */
async function clientBoundFields(pkgDir: string): Promise<Set<string>> {
  const out = new Set<string>();
  const sources = [
    ...(await walk(path.join(pkgDir, "src"))),
    ...(await walk(path.join(pkgDir, "lib"))),
  ];
  for (const src of sources) {
    for (const field of boundFieldsIn(src)) {
      out.add(field);
    }
  }
  return out;
}

/**
 * 声明「卡片字段覆盖 host schema」门禁。读不到 package.json / host.ts、解析不出块、
 * 豁免表挂名/拼错/缺理由，都进同一张问题清单，在用例里一次断言——空清单即通过。
 */
export async function declareSchemaCoverage(
  testFileUrl: string,
  opts: { allowUnbound?: AllowUnbound[] } = {},
): Promise<void> {
  const testDir = path.dirname(fileURLToPath(testFileUrl));
  const pkgDir = path.resolve(testDir, "..");
  const readOrProblem = async (name: string): Promise<string | null> => {
    try {
      return await readFile(path.resolve(pkgDir, name), "utf8");
    } catch {
      return null;
    }
  };
  const pkgJson = await readOrProblem("package.json");
  if (pkgJson === null) {
    throw new Error(
      `[schema-coverage] 读不到 ${pkgDir}/package.json：包目录推导错了，或测试文件不在包根的下一层`,
    );
  }
  const pkgName = /"name":\s*"(?<name>[^"]+)"/u.exec(pkgJson)?.groups?.["name"] ?? "unknown";
  const hostTs = await readOrProblem("host.ts");
  if (hostTs === null) {
    throw new Error(`[${pkgName}] 读不到 ${pkgDir}/host.ts：卡片字段覆盖门禁要求 host 与测试同仓`);
  }
  const { fields: hostFields, unresolved } = hostSchemaFields(hostTs);
  const bound = await clientBoundFields(pkgDir);
  const declared = opts.allowUnbound ?? [];
  const exemptions = new Map(declared.map((item) => [item.field, item.reason]));
  const problems: string[] = [];

  // 无法解析的 Schema.object 块单独报告，避免解析器变化被误认为没有配置字段。
  if (unresolved.length > 0) {
    problems.push(
      [
        `[${pkgName}] 以下 Schema.object 块的字段名解析不出来（改了解析器认得的写法）：`,
        ...unresolved.map((snippet) => `  ${snippet}`),
        `→ 让 test/schema-coverage.ts 的 fieldsOfSchemaArgument 认这种写法，别再靠"解析失败就跳过"。`,
      ].join("\n"),
    );
  }
  if (hostFields.length === 0) {
    problems.push(`[${pkgName}] host.ts 未找到 Schema.object 字段（解析失败或该包无设置）`);
  }
  const missing = hostFields.filter((field) => !bound.has(field));
  const unexempted = missing.filter((field) => !exemptions.has(field));
  if (unexempted.length > 0) {
    problems.push(
      `[${pkgName}] 以下 host 设置字段卡片未暴露：${unexempted.join(", ")}\n` +
        `host 字段全集：${hostFields.join(", ")}\n` +
        `卡片已绑定：${[...bound].join(", ")}\n` +
        `→ 补卡片控件；若确实不该有 UI 入口，在 declareSchemaCoverage 的 allowUnbound 里\n` +
        `  显式声明 { field, reason }（测试会校验被豁免项确实未绑定，防止挂名豁免）。`,
    );
  }
  // 重复豁免声明需要显式报告，避免后一条配置覆盖前一条理由。
  const duplicated = [
    ...new Set(
      declared
        .map((item) => item.field)
        .filter((field, index, all) => all.indexOf(field) !== index),
    ),
  ];
  if (duplicated.length > 0) {
    problems.push(
      `[${pkgName}] allowUnbound 有重复条目（后一条会覆盖前一条的理由）：${duplicated.join(", ")}`,
    );
  }
  // 已绑定字段的豁免属于过时配置，需要移除。
  const stale = [...exemptions].filter(([field]) => bound.has(field));
  if (stale.length > 0) {
    problems.push(
      `[${pkgName}] allowUnbound 已过时——这些字段其实已绑定，请删除豁免声明：${stale.map(([field, reason]) => `${field}（${reason}）`).join(", ")}`,
    );
  }
  // 豁免字段必须存在于 host schema，防止拼写错误或重命名后留下无效豁免。
  const unknownExemptions = [...exemptions.keys()].filter((field) => !hostFields.includes(field));
  if (unknownExemptions.length > 0) {
    problems.push(
      `[${pkgName}] allowUnbound 指向了 host schema 里不存在的字段（拼错或 host 侧已改名）：${unknownExemptions.join(", ")}`,
    );
  }
  // 豁免必须提供非空理由。
  const noReason = [...exemptions].filter(
    ([, reason]) => typeof reason !== "string" || reason.trim().length === 0,
  );
  if (noReason.length > 0) {
    problems.push(
      `[${pkgName}] allowUnbound 项缺少 reason：${noReason.map(([field]) => field).join(", ")}`,
    );
  }

  it(`${pkgName}: 卡片覆盖 host schema 全部字段（改 host 字段必须同步卡片或声明豁免）`, () => {
    assert.deepEqual(problems, []);
  });
}
