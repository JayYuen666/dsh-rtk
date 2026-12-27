/**
 * rtk 二进制版本的三段解析与支持面判定。
 *
 * 本模块**不 spawn**：读取版本号的动作由调用方注入（`probeRtkVersion`），
 * 这样单测不必起子进程，装配层也能自己决定用 `ctx.subprocess` 还是别的通道。
 *
 * 版本门是运行期门禁，不只是设置卡状态：`supported === false` 时，prefix 改写和 pipe 压缩
 * 都会停止，避免旧版 rtk 缺少当前依赖的子命令、过滤器或账本字段时只完成部分处理。
 * 每次执行时重新读取当前版本判定，使运行期间的二进制替换或探测结果变化能够生效。
 */

import { versionAtLeast as sharedVersionAtLeast } from "@jayyuen66/dsh-plugin-shared/tool";

/** 三段版本号。 */
export interface RtkVersion {
  major: number;
  minor: number;
  patch: number;
}

/** 给设置卡与日志看的规范形态。 */
export function formatRtkVersion(version: RtkVersion): string {
  return `${String(version.major)}.${String(version.minor)}.${String(version.patch)}`;
}

/**
 * 支持面的下限。rtk 1.4.0 是 floor，CI 精确钉住这一档。
 *
 * 1.4.0 的账本 schema 是 5（`ParseFailuresProject`，含 `parse_failures.project_path`），
 * 并继续提供 `recall_events`。低于 1.4.0 时两层保持停手，而不是带着未验证行为工作。
 *
 * 下限以三个数值分量声明，展示字符串由 `formatRtkVersion` 生成，避免字符串解析失败分支和
 * 两份版本常量不一致。
 */
const MIN_SUPPORTED: RtkVersion = { major: 1, minor: 4, patch: 0 };

/** 下限的字符串形态（设置卡与报错文案引用它）。 */
export const MIN_RTK_VERSION = formatRtkVersion(MIN_SUPPORTED);

// 只认三段数字：`rtk 1.2.0`、`1.2.0`、`rtk version 1.2.0 (abc123)` 都能解析出同一组数。
// 预发布后缀（`1.2.0-rc.1`）刻意不看——rtk 的 CLI 面在 rc 与正式版之间没有差异，
// 而把 rc 判成「不支持」会让开发机上唯一能用的那个二进制被拒。
const VERSION_RE = /(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)/u;

// 上界只防「把一串数字当版本」这种输入：超过安全整数会让 Number 失真，
// 而真实版本号的三段不可能接近这个量级。
const MAX_COMPONENT = 999_999;

/** 把版本输出中的捕获组转换为三段数字；缺少分量或数值超出安全整数范围时返回 undefined。 */
function componentsOf(raw: string): RtkVersion | undefined {
  const parts = VERSION_RE.exec(raw)?.groups;
  const candidate =
    parts === undefined
      ? undefined
      : {
          major: Number(parts["major"]),
          minor: Number(parts["minor"]),
          patch: Number(parts["patch"]),
        };
  const inRange =
    candidate !== undefined &&
    [candidate.major, candidate.minor, candidate.patch].every(
      (each) => Number.isSafeInteger(each) && each >= 0 && each <= MAX_COMPONENT,
    );
  return inRange ? candidate : undefined;
}

/** 从任意含版本号的文本里解析出三段版本；读不出或分量溢出时 undefined。 */
export function parseRtkVersion(raw: string): RtkVersion | undefined {
  return componentsOf(raw);
}

/** 三段比较的实现在 shared（`versionAtLeast`）；本仓保留语义化导出名。 */
export function isRtkVersionSupported(version: RtkVersion): boolean {
  return sharedVersionAtLeast(version, MIN_SUPPORTED);
}

/** 一次探测的结果：原始回执 + 解析 + 是否达下限。 */
export interface RtkProbe {
  raw: string;
  version: RtkVersion;
  supported: boolean;
}

/** 改写缓存使用的二进制标识；探测未完成或路径缺失时保留空段，避免与旧版本结果混用。 */
export function rtkBinaryFingerprint(
  rtkPath: string | undefined,
  probe: { readonly raw: string } | undefined,
): string {
  return `${rtkPath ?? ""}\u0000${probe?.raw ?? ""}`;
}

/**
 * 装配期探测。三种失败一律 undefined，且**都不抛**：装配路径上一个探测失败不该
 * 让插件起不来。`supported: false` 与 `undefined` 的差别是「读到了但太旧」与
 * 「根本没读到」——设置卡要说清是哪一种。
 */
export async function probeRtkVersion(
  readVersion: () => Promise<string | undefined>,
): Promise<RtkProbe | undefined> {
  // 探测异常与无法解析的版本都按未探测到处理；外层统一返回，避免探测失败影响插件装配。
  let raw: string | undefined;
  try {
    raw = await readVersion();
  } catch {
    // gates-allow: 探测失败的三种成因（二进制不在、超时、非零退出）在设置卡上是同一句话：没读到。
    // raw 保持 undefined，与「输出里没有版本号」同档处理。
  }
  const version = raw === undefined ? undefined : componentsOf(raw);
  return raw === undefined || version === undefined
    ? undefined
    : { raw, version, supported: isRtkVersionSupported(version) };
}
