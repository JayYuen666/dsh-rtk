// host 产物新鲜度夹具：比较磁盘产物与当前构建函数的内存输出，并提供包名和包根。
// 用例注册保留在 build-host.test.ts；共享夹具不自行注册 it，避免测试结构规则作用于夹具文件。
//
// mtime 会受克隆、touch 等操作影响，因此使用内容指纹。构建函数返回单文件正文时直接比较；
// 返回“绝对路径到正文”的 Map 时，将文件按相对路径排序后比较摘要。
// 多产物入口可通过 builder 和 artifact 指定不同导出与产物路径。
// 构建需要保持确定性；若构建输出包含时间戳、随机数等非确定内容，应先提供稳定的规范化输出。

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** build-host.mjs 的导出返回形状：单文件正文，或「写到磁盘绝对路径 → 正文」的产物清单。 */
type BuiltArtifacts = string | Map<string, string>;

/** 指纹门禁的两份产物 + 包名与包根（消息里标身份与修复命令，两侧同源）。 */
export interface HostFreshnessEvidence {
  readonly pkgName: string;
  readonly pkgDir: string;
  readonly onDisk: string;
  readonly built: string;
}

/** 门禁认哪条导出、比哪个产物（缺省 buildHost() 与包根 host.js）。 */
export interface HostFreshnessOptions {
  /** build-host.mjs 里的具名导出（danger-guard 的设置半是 buildSettings）。 */
  readonly builder?: string;
  /** 包根下的产物文件（danger-guard 的设置半是 settings.js）。 */
  readonly artifact?: string;
}

const DEFAULT_BUILDER = "buildHost";
const DEFAULT_ARTIFACT = "host.js";

/** 磁盘上没有这份产物时的占位正文：让门禁红在比对里，而不是红在 ENOENT 的栈里。 */
const ABSENT = "[产物缺失：运行 node build-host.mjs]";

/**
 * 读一份文本产物；不存在时交回缺失占位。
 * @param file - 绝对路径
 * @returns 正文，或 ABSENT
 */
function readText(file: string): string {
  if (existsSync(file)) {
    return readFileSync(file, "utf8");
  }
  return ABSENT;
}

/**
 * 一份正文的字节身份。
 * @param text - 产物正文
 * @returns sha256 十六进制
 */
function digestOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * 读取 package.json 顶层 name；缺失或不是非空字符串时抛出包含包目录的错误。
 * 不使用文本正则提取，避免命中嵌套对象中的同名键。
 * @param pkgDir - 包根绝对路径
 * @returns package.json 的 name
 */
function packageNameOf(pkgDir: string): string {
  const manifest = JSON.parse(readText(path.resolve(pkgDir, "package.json"))) as { name?: unknown };
  const { name } = manifest;
  if (typeof name !== "string" || name === "") {
    throw new Error(`[${pkgDir}] package.json 的 name 缺失或不是字符串，新鲜度门禁无从标身份`);
  }
  return name;
}

/**
 * 将多产物清单转换为按路径排序的“相对路径 + 正文摘要”文本。
 *
 * 清单键必须是绝对路径；相对路径会受运行进程 cwd 影响，导致读取位置和相对化结果不稳定。
 * 当前只比较构建函数声明的产物，不枚举磁盘上的残留文件。
 * 路径分隔符统一为 POSIX 形式，排序也基于归一化路径，避免平台差异造成误报。
 * @param pkgDir - 包根绝对路径
 * @param pkgName - 包名，用于错误信息
 * @param files - 构建函数返回的绝对路径到正文映射
 * @param fromDisk - 是否从磁盘读取正文
 * @returns 两侧可逐字节比较的清单文本
 */
function manifestOf(
  pkgDir: string,
  pkgName: string,
  files: Map<string, string>,
  fromDisk: boolean,
): string {
  const rows: string[] = [];
  for (const [file, code] of files.entries()) {
    if (!path.isAbsolute(file)) {
      throw new TypeError(`[${pkgName}] 产物清单的键不是绝对路径：${file}`);
    }
    const identity = fromDisk ? digestOf(readText(file)) : digestOf(code);
    const relative = path.relative(pkgDir, file).split(path.sep).join("/");
    rows.push(`${relative}\t${identity}`);
  }
  return `${rows.toSorted((left, right) => left.localeCompare(right)).join("\n")}\n`;
}

/**
 * 取指纹门禁证据：磁盘 host 产物与当期内存构建产物（构建只在内存里跑，不写到磁盘）。
 * @param testFileUrl - 调用方用例文件的 import.meta.url
 * @param options - 指认 builder / artifact（缺省 buildHost() vs 包根 host.js）
 * @returns 两份产物文本 + 包名与包根
 */
export async function hostFreshnessEvidence(
  testFileUrl: string,
  options: HostFreshnessOptions = {},
): Promise<HostFreshnessEvidence> {
  const testDir = path.dirname(fileURLToPath(testFileUrl));
  const pkgDir = path.resolve(testDir, "..");
  const builder = options.builder ?? DEFAULT_BUILDER;
  const artifact = options.artifact ?? DEFAULT_ARTIFACT;
  const pkgName = packageNameOf(pkgDir);
  // 动态导入的 .mjs 模块类型不明确；先在调用处收窄，再等待导入结果。
  // 模块加载和构建失败分别包装上下文，便于区分产物过期与构建本身失败。
  let mod: Record<string, (() => Promise<BuiltArtifacts>) | undefined>;
  try {
    mod = (await import(pathToFileURL(path.resolve(pkgDir, "build-host.mjs")).href)) as Record<
      string,
      (() => Promise<BuiltArtifacts>) | undefined
    >;
  } catch (error: unknown) {
    throw new Error(
      `[${pkgName}] 无法载入 ${path.resolve(pkgDir, "build-host.mjs")}：门禁要对它做内存构建`,
      { cause: error },
    );
  }
  const build = mod[builder];
  if (typeof build !== "function") {
    throw new TypeError(
      `[${pkgName}] build-host.mjs 没有可调用导出 ${builder}：门禁的 builder 选项必须指它真实导出的名字。`,
    );
  }
  let built: BuiltArtifacts;
  try {
    built = await build();
  } catch (error: unknown) {
    throw new Error(
      `[${pkgName}] build-host.mjs 的 ${builder}() 构建失败：先让构建本身过，再谈产物新鲜度`,
      { cause: error },
    );
  }
  if (typeof built === "string") {
    return { pkgName, pkgDir, onDisk: readText(path.resolve(pkgDir, artifact)), built };
  }
  // .mjs 导入结果缺少静态类型，运行期返回非预期形状时先校验并给出包含包名、builder 的错误。
  const shape: unknown = built;
  if (!(shape instanceof Map)) {
    throw new TypeError(
      `[${pkgName}] build-host.mjs 的 ${builder}() 返回值既不是字符串也不是「路径→正文」的 Map：门禁无法比对。`,
    );
  }
  return {
    pkgName,
    pkgDir,
    onDisk: manifestOf(pkgDir, pkgName, built, true),
    built: manifestOf(pkgDir, pkgName, built, false),
  };
}
