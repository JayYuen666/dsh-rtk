import { homedir } from "node:os";
import path from "node:path";

/** 洞察请求的项目范围。客户端只能传这两个枚举值，不能传任意路径。 */
export type InsightsScope = "all" | "project";

export interface ResolvedProjectScope {
  readonly root: string;
  readonly name: string;
}

export type ProjectScopeResolution =
  | { readonly status: "ready"; readonly root: string; readonly name: string }
  | {
      readonly status: "unavailable";
      readonly reason: "working-directory-unavailable";
    };

/** 宿主工作目录解析失败时的稳定原因。不携带路径或底层错误文本。 */
export const PROJECT_SCOPE_UNAVAILABLE_REASON = "working-directory-unavailable" as const;

/** 最近失败明细最多保留的条数，对齐 rtk gain 中最近 10 条的上限。 */
export const RECENT_FAILURE_LIMIT = 10;

/** 最近命令在页面上的最大字符数，对齐 rtk gain 的命令截断展示。 */
export const RECENT_COMMAND_LIMIT = 40;

const WINDOWS_DRIVE_PATTERN = /^[a-z]:[\\/]/iu;
const WINDOWS_DRIVE_PREFIX_PATTERN = /^[a-z]:/iu;
/** Windows 扩展长度前缀：本地 `\\?\` 与 UNC 长路径 `\\?\UNC\`。 */
const WINDOWS_EXTENDED_PREFIX_PATTERN = /^[\\/]{2}\?[\\/](?:UNC[\\/])?/iu;
const UNC_MARKER_PATTERN = /UNC[\\/]/iu;
const UNC_AUTHORITY_PATTERN = /^\/\/[^/]+\/[^/]+/u;
const REGEXP_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/gu;
const GLOB_SPECIAL_CHARACTERS = /[*?[\]]/gu;
const ENV_HOME_PATTERN = /\$HOME(?=[\\/\s"']|$)/gu;
const TILDE_PATH_PATTERN = /~(?=[\\/])/gu;
const QUOTED_ABSOLUTE_PATH_PATTERN = /(?<quote>["'])(?:\\.|(?!\k<quote>)[^\\])*\k<quote>/gu;
const UNQUOTED_PATH_TOKEN = "(?:[a-z]:[\\\\/]|/)[^\\s;|&<>()\\[\\]{}'\"`]+";

/** 项目外路径的稳定占位；不回退绝对路径，也不暴露盘符或主目录。 */
const OUTSIDE_PROJECT = "<other-project>";

/** 去掉 Windows 扩展长度前缀：本地 `\\?\C:\...` 与 UNC 形式 `\\?\UNC\server\share\...`。 */
function stripExtendedLengthPrefix(value: string): string {
  const match = WINDOWS_EXTENDED_PREFIX_PATTERN.exec(value);
  if (match === null) {
    return value;
  }
  const rest = value.slice(match[0].length);
  // UNC 长路径去掉 `\\?\UNC\` 后只剩 `server\share`，补回前导双分隔符，保住 UNC 权威段。
  return UNC_MARKER_PATTERN.test(match[0]) ? `\\\\${rest}` : rest;
}

function normalizePath(value: string): string {
  return stripExtendedLengthPrefix(value).replaceAll("\\", "/");
}

interface SplitPath {
  /** 权威前缀：POSIX 根 `/`、Windows 盘符 `C:` 或 UNC 权威 `//server/share`；相对路径为空串。 */
  readonly prefix: string;
  /** 盘符后或前导分隔符是否存在；`C:foo` 这类盘符相对路径为 false。 */
  readonly rooted: boolean;
  readonly segments: readonly string[];
}

/** 把统一为 `/` 的路径拆成权威前缀与目录段，UNC 前导双斜杠和盘符不会被普通 normalize 吞掉。 */
function splitPath(value: string): SplitPath {
  let body = value;
  let prefix = "";
  let rooted = false;

  const unc = UNC_AUTHORITY_PATTERN.exec(value);
  if (unc !== null) {
    const [authority] = unc;
    prefix = authority;
    body = value.slice(prefix.length);
    rooted = true;
  } else if (value.startsWith("/")) {
    prefix = "/";
    body = value.slice(1);
    rooted = true;
  } else {
    const drive = WINDOWS_DRIVE_PREFIX_PATTERN.exec(value);
    if (drive !== null) {
      const [drivePrefix] = drive;
      prefix = drivePrefix;
      body = value.slice(prefix.length);
      rooted = body.startsWith("/");
      if (rooted) {
        body = body.slice(1);
      }
    }
  }

  return {
    prefix,
    rooted,
    segments: body.split("/").filter((segment) => segment !== ""),
  };
}

/** 解析 `.` 与 `..`；绝对路径在根之上的 `..` 被忽略，相对路径保留逃逸段。 */
function resolveSegments(segments: readonly string[], rooted: boolean): string[] {
  const resolved: string[] = [];
  for (const segment of segments.filter((item) => item !== ".")) {
    if (segment === "..") {
      if (rooted) {
        resolved.pop();
      } else if (resolved.length === 0 || resolved.at(-1) === "..") {
        resolved.push("..");
      } else {
        resolved.pop();
      }
    } else {
      resolved.push(segment);
    }
  }
  return resolved;
}

function joinPath(prefix: string, rooted: boolean, segments: readonly string[]): string {
  if (prefix === "/") {
    return segments.length === 0 ? "/" : `/${segments.join("/")}`;
  }
  if (prefix.startsWith("//")) {
    return segments.length === 0 ? prefix : `${prefix}/${segments.join("/")}`;
  }
  if (prefix !== "") {
    return `${prefix}${rooted ? "/" : ""}${segments.join("/")}`;
  }
  return segments.join("/") || ".";
}

/** 规范化根目录：剥离长路径前缀、统一分隔符、解析 `.`/`..`，保留 UNC 与盘符权威。 */
function normalizeRoot(value: string): string {
  const normalized = normalizePath(value);
  if (normalized === "" || normalized === "/") {
    return "/";
  }
  const split = splitPath(normalized);
  return joinPath(split.prefix, split.rooted, resolveSegments(split.segments, split.rooted));
}

/** Windows 形态：盘符根、UNC 或带反斜杠的路径；POSIX 路径为 false。 */
function isWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE_PATTERN.test(value) || value.startsWith("//");
}

function isAbsoluteWindowsPath(value: string): boolean {
  return WINDOWS_DRIVE_PATTERN.test(value) || value.startsWith("//");
}

function isAbsolutePath(value: string): boolean {
  return path.isAbsolute(value) || isAbsoluteWindowsPath(value);
}

function escapesRoot(relative: string): boolean {
  return relative === ".." || relative.startsWith("../");
}

/** Windows 盘符或 UNC 权威（server/share）大小写不敏感；POSIX 根不参与该比较。 */
function sameWindowsAuthority(root: SplitPath, child: SplitPath): boolean {
  /* v8 ignore next -- 调用方只在 Windows 形态下比较权威段；盘符与 UNC 路径的权威前缀均非空。 */
  if (root.prefix === "" || child.prefix === "") {
    return false;
  }
  return root.prefix.toLowerCase() === child.prefix.toLowerCase();
}

function sameSegmentsCaseInsensitive(
  rootSegments: readonly string[],
  childSegments: readonly string[],
): boolean {
  const commonLength = Math.min(rootSegments.length, childSegments.length);
  for (let index = 0; index < commonLength; index += 1) {
    /* v8 ignore next -- 循环上界是两者长度的较小值，下标必然有效；空串仅为满足严格索引类型。 */
    if ((rootSegments[index] ?? "").toLowerCase() !== (childSegments[index] ?? "").toLowerCase()) {
      return false;
    }
  }
  return true;
}

function sameSegmentsExact(
  rootSegments: readonly string[],
  childSegments: readonly string[],
): boolean {
  const commonLength = Math.min(rootSegments.length, childSegments.length);
  for (let index = 0; index < commonLength; index += 1) {
    if (rootSegments[index] !== childSegments[index]) {
      return false;
    }
  }
  return true;
}

function relativeWindows(
  rootSplit: SplitPath,
  childSplit: SplitPath,
  rootSegments: readonly string[],
  childSegments: readonly string[],
): string {
  if (!sameWindowsAuthority(rootSplit, childSplit)) {
    return OUTSIDE_PROJECT;
  }
  // 子路径比根短（位于根之上）、解析后仍含 `..` 逃逸段，或任一级目录大小写不同，都按项目外处理。
  if (
    childSegments.length < rootSegments.length ||
    childSegments.includes("..") ||
    !sameSegmentsCaseInsensitive(rootSegments, childSegments)
  ) {
    return OUTSIDE_PROJECT;
  }
  const suffix = childSegments.slice(rootSegments.length);
  return suffix.length === 0 ? "." : suffix.join("/");
}

function relativeFromRoot(rootInput: string, pathInput: string): string {
  const rootValue = normalizeRoot(rootInput);
  const rawPathValue = normalizePath(pathInput);
  const pathSplit = splitPath(rawPathValue);

  // 相对路径先拼到根上；盘符相对路径（`C:foo`）不按进程 cwd 解析，直接按根拼接。
  const pathValue =
    !pathSplit.rooted && pathSplit.prefix === ""
      ? normalizeRoot(`${rootValue}/${rawPathValue}`)
      : normalizeRoot(rawPathValue);

  const rootSplit = splitPath(rootValue);
  const childSplit = splitPath(pathValue);
  const rootSegments = resolveSegments(rootSplit.segments, rootSplit.rooted);
  const childSegments = resolveSegments(childSplit.segments, childSplit.rooted);

  if (isWindowsPath(rootValue) || isWindowsPath(pathValue)) {
    return relativeWindows(rootSplit, childSplit, rootSegments, childSegments);
  }

  const relative = path.posix.relative(rootValue, pathValue);
  if (relative === "") {
    return ".";
  }
  if (relative.startsWith("/") || escapesRoot(relative) || isAbsoluteWindowsPath(relative)) {
    return OUTSIDE_PROJECT;
  }
  return relative;
}

function projectNameOf(root: string): string {
  const { segments } = splitPath(normalizeRoot(root));
  const name = segments.at(-1);
  if (name !== undefined && name !== "" && name !== "." && name !== "..") {
    return name;
  }
  return "project";
}

/** 供跨平台测试与调用方复用的规范化入口：统一分隔符、剥离扩展前缀并解析 `.`/`..`。 */
export function normalizeScopePath(value: string): {
  readonly path: string;
  readonly windows: boolean;
} {
  const normalized = normalizeRoot(value);
  return { path: normalized, windows: isWindowsPath(normalized) };
}

/** 把解析器返回的工作目录收成稳定的项目范围；空值、非字符串和异常都降级。 */
export function resolveProjectScope(value: unknown): ProjectScopeResolution {
  if (typeof value !== "string" || value.trim() === "") {
    return {
      status: "unavailable",
      reason: PROJECT_SCOPE_UNAVAILABLE_REASON,
    };
  }
  const root = value.trim();
  return { status: "ready", root, name: projectNameOf(root) };
}

/** 路径位于主目录之下时，返回去掉主目录前缀后的目录段；否则返回 null。 */
export function homeRelativeSuffix(
  normalized: string,
  homeInput?: string,
): readonly string[] | null {
  const home = normalizeRoot(homeInput ?? homedir());
  /* v8 ignore next -- 正常宿主环境的主目录非空；空主目录属于无法稳定构造的进程环境。 */
  if (home === "/") {
    return null;
  }
  const homeSplit = splitPath(home);
  const pathSplit = splitPath(normalized);
  const caseInsensitive = isWindowsPath(home) || isWindowsPath(normalized);
  const sameAuthority = caseInsensitive
    ? sameWindowsAuthority(homeSplit, pathSplit)
    : homeSplit.prefix === pathSplit.prefix;
  if (!sameAuthority) {
    return null;
  }

  const homeSegments = resolveSegments(homeSplit.segments, homeSplit.rooted);
  const pathSegments = resolveSegments(pathSplit.segments, pathSplit.rooted);
  if (pathSegments.length < homeSegments.length) {
    return null;
  }

  const sameSegments = caseInsensitive
    ? sameSegmentsCaseInsensitive(homeSegments, pathSegments)
    : sameSegmentsExact(homeSegments, pathSegments);
  if (!sameSegments) {
    return null;
  }
  return pathSegments.slice(homeSegments.length);
}

/**
 * 全部项目作用域的目录展示：只保留末两级路径，避免把用户主目录和完整绝对路径
 * 放进响应。主目录下的路径只保留末级工程名。
 */
export function shortProjectPath(projectPath: string | null | undefined): string {
  if (projectPath === null || projectPath === undefined || projectPath === "") {
    return "";
  }
  const normalized = normalizeRoot(projectPath);
  if (escapesRoot(normalized)) {
    return OUTSIDE_PROJECT;
  }

  const homeSuffix = homeRelativeSuffix(normalized);
  if (homeSuffix !== null) {
    if (homeSuffix.length === 0) {
      return "<home>";
    }
    // 只有一级目录时末两级会带上用户名；用占位符替换主目录。更深的路径只保留末两级，
    // 用户名已经落在被截掉的前段。
    if (homeSuffix.length === 1) {
      return `<home>/${homeSuffix.join("/")}`;
    }
  }

  const segments = normalized.split("/").filter((segment) => segment !== "");
  if (segments.length === 0) {
    return "<project>";
  }
  if (segments.length <= 2) {
    return segments.join("/");
  }
  return segments.slice(-2).join("/");
}

/**
 * 项目作用域内的展示位置：根目录显示为 `.`，嵌套路径转为相对路径；
 * 无法安全相对化的跨盘路径不回退绝对路径，统一显示占位符。空路径返回空串，
 * 由调用方决定是否省略可选位置字段。
 */
export function relativeProjectPath(projectPath: string | null | undefined, root?: string): string {
  let result = "";
  if (projectPath !== null && projectPath !== undefined && projectPath !== "") {
    if (root === undefined || root === "") {
      result = shortProjectPath(projectPath);
    } else {
      const normalizedRoot = normalizeRoot(root);
      const normalizedPath = normalizePath(projectPath);
      result = relativeFromRoot(normalizedRoot, normalizedPath);
    }
  }
  return result;
}

/** 项目作用域的工作目录展示：空路径回退为空字符串，不暴露绝对路径。 */
export function projectDisplayPath(projectPath: string | null | undefined, root?: string): string {
  return relativeProjectPath(projectPath, root);
}

function escapeRegExp(value: string): string {
  return value.replaceAll(REGEXP_SPECIAL_CHARACTERS, String.raw`\$&`);
}

function globLiteral(value: string): string {
  // SQLite GLOB 没有 ESCAPE 子句；把通配符包成只匹配自身的字符类。
  return value.replaceAll(GLOB_SPECIAL_CHARACTERS, (character) => `[${character}]`);
}

/**
 * 构造命令文本中的路径前缀正则：段间分隔符同时接受 `/` 与 `\`；Windows 根忽略盘符和
 * 目录大小写，并允许前缀带 `\\?\` 或 `\\?\UNC\` 长路径形式。只收敛匹配到的根前缀，
 * 不整体替换命令里的反斜杠转义或 shell 语法。
 */
function pathPrefixIntro(normalized: string, split: SplitPath, windows: boolean): string {
  if (windows) {
    if (normalized.startsWith("//")) {
      return String.raw`(?:[\\/]{2}\?[\\/]UNC[\\/]|[\\/]{2})`;
    }
    return String.raw`(?:[\\/]{2}\?[\\/])?`;
  }
  if (split.rooted) {
    return String.raw`[\\/]`;
  }
  return "";
}

function pathPrefixPattern(prefix: string): RegExp | undefined {
  const normalized = normalizeRoot(prefix);
  let pattern: RegExp | undefined;
  if (normalized !== "/" && normalized !== "") {
    const split = splitPath(normalized);
    // 只有盘符或 UNC 权威、没有目录段时不做前缀替换：裸 `C:` 不是可安全收敛的项目前缀。
    if (split.segments.length > 0) {
      const windows = isWindowsPath(normalized);
      const components = normalized.split("/").filter((segment) => segment !== "");
      const body = components.map((segment) => escapeRegExp(segment)).join(String.raw`[\\/]`);
      const intro = pathPrefixIntro(normalized, split, windows);
      pattern = new RegExp(`${intro}${body}(?=[\\\\/]|$)`, windows ? "gui" : "gu");
    }
  }
  return pattern;
}

function replaceRootPrefix(command: string, root: string): string {
  const pattern = pathPrefixPattern(root);
  if (pattern === undefined) {
    return command;
  }
  return command.replaceAll(pattern, ".");
}

function replaceHomePrefix(command: string): string {
  let result = command;
  const pattern = pathPrefixPattern(homedir());
  /* v8 ignore next -- 受支持宿主的主目录不是根目录，根目录不会生成命令前缀正则。 */
  if (pattern !== undefined) {
    result = result.replaceAll(pattern, "<home>");
  }
  return result.replaceAll(ENV_HOME_PATTERN, "<home>").replaceAll(TILDE_PATH_PATTERN, "<home>");
}

function replaceQuotedAbsolutePaths(command: string): string {
  return command.replaceAll(QUOTED_ABSOLUTE_PATH_PATTERN, (quoted) => {
    const inner = quoted.slice(1, -1);
    if (!isAbsolutePath(inner)) {
      return quoted;
    }
    return quoted.startsWith("'") ? "'<path>'" : '"<path>"';
  });
}

function replaceUnquotedAbsolutePaths(command: string): string {
  const pathPattern = new RegExp(
    `(?<=^|[\\s;|&<>()\\[\\]{}=])(?<!<home>)(?:${UNQUOTED_PATH_TOKEN})`,
    "giu",
  );
  return command.replaceAll(pathPattern, "<path>");
}

/**
 * 收敛命令原文中的路径：当前项目前缀保留相对后缀，主目录替换为 `<home>`，
 * 其它绝对路径替换为 `<path>`。相对路径和 shell 语法不做改写。
 */
export function redactCommand(command: string | null | undefined, root?: string): string {
  if (command === null || command === undefined) {
    return "";
  }
  let result = command;
  if (root !== undefined && root !== "") {
    result = replaceRootPrefix(result, root);
  }
  result = replaceHomePrefix(result);
  result = replaceQuotedAbsolutePaths(result);
  result = replaceUnquotedAbsolutePaths(result);
  return result;
}

/** 与 rtk gain 一致的 40 字符展示截断；按 Unicode 码点计数。 */
export function truncateCommand(command: string, limit = RECENT_COMMAND_LIMIT): string {
  // oxlint-disable-next-line unicorn/prefer-spread -- 按 Unicode 码点截断；展开字符串会触发另一条码点规则。
  const characters = Array.from(command);
  if (characters.length <= limit) {
    return command;
  }
  return `${characters.slice(0, limit).join("")}…`;
}

export interface ProjectPathFilter {
  readonly clause: string;
  readonly params: readonly string[];
}

interface ProjectPredicate {
  readonly clause: string;
  readonly param: string;
}

function exactProjectPredicate(column: string, value: string): ProjectPredicate {
  return { clause: `${column} = ?`, param: value };
}

function globProjectPredicate(
  column: string,
  base: string,
  separator: "/" | "\\",
): ProjectPredicate {
  const separatorPattern = base === "/" && separator === "/" ? "" : globLiteral(separator);
  return {
    clause: `${column} GLOB ?`,
    param: `${globLiteral(base)}${separatorPattern}*`,
  };
}

/**
 * Windows 盘符或 UNC 权威段（server/share）的另一种大小写形式。
 * 目录段的大小写不在这里枚举：SQLite 的 `=` 与 GLOB 都按字节区分大小写，要覆盖任意目录段
 * 大小写差异需要把列包成 `LOWER(column)` 或使用 NOCASE 排序规则，会改变索引使用方式。
 */
function flipWindowsAuthority(root: string): string {
  const drive = WINDOWS_DRIVE_PREFIX_PATTERN.exec(root);
  if (drive !== null) {
    const [drivePrefix] = drive;
    const letter = drivePrefix.charAt(0);
    const opposite = letter === letter.toUpperCase() ? letter.toLowerCase() : letter.toUpperCase();
    return `${opposite}${root.slice(1)}`;
  }
  const uncAuthority = UNC_AUTHORITY_PATTERN.exec(root);
  /* v8 ignore next -- 盘符分支已提前返回；调用方只对 Windows 形态取变体，剩余只可能是 UNC 权威。 */
  if (uncAuthority !== null) {
    const [authority] = uncAuthority;
    return `${authority.toLowerCase()}${root.slice(authority.length)}`;
  }
  /* v8 ignore next -- 同上：非 Windows 根不会进入本函数。 */
  return root;
}

function windowsAuthorityVariants(root: string): readonly string[] {
  if (!isWindowsPath(root)) {
    return [root];
  }
  const flipped = flipWindowsAuthority(root);
  return flipped === root ? [root] : [root, flipped];
}

/**
 * 生成与 rtk 一致的项目范围谓词：精确命中当前目录，或匹配其一级以上子路径。
 * 路径中的 GLOB 通配符用字符类转义；同时兼容 POSIX 与 Windows 分隔符、长路径前缀和盘符大小写。
 */
export function projectPathFilter(
  column: string,
  root: string | undefined,
): ProjectPathFilter | undefined {
  let result: ProjectPathFilter | undefined;
  if (root !== undefined && root !== "") {
    const canonicalRoot = normalizeRoot(root);
    const exactValues: string[] = [];
    const globBases: string[] = [];
    for (const variant of windowsAuthorityVariants(canonicalRoot)) {
      const windowsForm = variant.replaceAll("/", "\\");
      exactValues.push(variant, windowsForm);
      globBases.push(variant, windowsForm);
    }
    const predicates: ProjectPredicate[] = [
      ...exactValues
        .filter((value) => value !== "")
        .map((value) => exactProjectPredicate(column, value)),
      ...globBases.flatMap((base) =>
        (["/", "\\"] as const).map((separator) => globProjectPredicate(column, base, separator)),
      ),
    ];
    /* v8 ignore next -- normalizeRoot 会把空路径或纯分隔符规范化为根目录，非空 root 必有谓词。 */
    if (predicates.length > 0) {
      result = {
        clause: `(${predicates.map((predicate) => predicate.clause).join(" OR ")})`,
        params: predicates.map((predicate) => predicate.param),
      };
    }
  }
  return result;
}
