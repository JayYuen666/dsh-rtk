import { statSync } from "node:fs";
import path from "node:path";

// 拆分器住在 node-free 的 `lib/command-segments.ts`（理由见那个文件开头）：本文件要判可执行位，
// 而客户端侧的 `lib/command-filter.ts` 也要拆段判表，若从这里取就会把 `node:fs` 拖进 client 产物。
// 各调用点（`output-window` / `command-family` / `rewrite-verify` / `rtk-paths` / `rewrite-gate` 与测试）
// 直接从那个模块取，不再从这里转出——转出会撞 `unicorn(prefer-export-from)`，而真正的判据是
// 「谁需要拆段就从 node-free 的那个模块取」。
import { splitCommand } from "./command-segments.ts";

/** 结构性拒绝的四种形态；`rewrite-gate` 把它们折进 `RewriteSkipReason`。 */
export type StructuralReject = "empty-command" | "compound" | "detail-flag" | "already-rtk";

// 详情意图 flag：带这些参数的命令需要保留完整测试输出；改写或过滤可能隐藏测试标记与断言差异，
// 因此由本包提前拒绝 prefix 改写。
//
// 两条边界都要：`-v` 前面得是空白（否则 `--version` 的第二个 `-` 会让它命中），
// 后面也得是空白或行尾（否则 `-vx` 这种组合短选项会被误判成详情意图）。
//
// `--reporter` / `--tb` 带取值，**值不加空格直接跟在 `=` 后面**（`--reporter=json`、
// `--tb=long` 是这两个 flag 的常规写法）。把它们写成 `--reporter=` 再要求尾随空白的形态，
// 两条最常见的形式反而漏判。所以用 `(?:=\S*)?` 吃掉取值，再落到词边界。
const DETAIL_FLAG =
  /(?:^|\s)(?:-v|-vv|-vvv|--verbose|--nocapture|--collect-only|--reporter(?:=\S*)?|--tb(?:=\S*)?|--capture=no|-s|-rA)(?:\s|$)/u;

// 词边界必须有：`rtkx` 是另一个程序，把它当成已改写会白白放过一次改写机会。
const RTK_PREFIX = /^rtk(?:\s|$)/u;

/**
 * 四道结构性不变式，按「空 → 已 rtk → 详情 → 拆不开」的次序判，先命中先返回。
 *
 * **`compound` 的语义变了**：从「含分隔符就拒」收窄成「拆不成若干独立段才拒」。可拆的复合命令
 * （`cd X && cargo test`、`cargo test | tail -5`）交给 rtk 逐段改写，再由 `lib/rewrite-verify.ts`
 * 逐段核对——那边拒的是「某一段被改成了非前插形态」，比整条拒精确得多。拆不开的（反引号、
 * `$(...)`、重定向、后台 `&`、引号不配对）仍然整条原样执行。
 *
 * 单出口写法：这个工作区的 `consistent-return` 带 `treatUndefinedAsUnspecified: true`，
 * 函数里一旦出现 `return undefined;`，其余分支的返回值就被判成不一致。
 */
export function structuralReject(command: string): StructuralReject | undefined {
  const trimmed = command.trimStart();
  const segments = splitCommand(command);
  let reject: StructuralReject | undefined;
  if (trimmed.trimEnd() === "") {
    reject = "empty-command";
  } else if (RTK_PREFIX.test(trimmed)) {
    reject = "already-rtk";
  } else if (DETAIL_FLAG.test(command)) {
    reject = "detail-flag";
  } else if (segments === undefined || segments.some((segment) => segment.text.trim() === "")) {
    // 空段（`cd x &&` / `&& cargo test`）与拆不开的构造同样整条放行：前者是 shell 自己的语法错，
    // 后者拆开之后插件无法证明语义没变。
    reject = "compound";
  }
  return reject;
}

/** pipe 层认得的那两条：用户要细节、以及输出已经被 rtk 压过一遍。 */
export type PipeStructuralReject = "detail-flag" | "already-rtk";

/**
 * pipe 层的结构性拒绝：`structuralReject` 的一个真子集，只留对「结果侧压缩」有意义的两条。
 *
 * 为什么不是直接复用 `structuralReject`：`compound` 在前缀层必须拒（`cd /tmp && cargo test`
 * 只改后半句会改语义），但 **pipe 不执行命令、只看输出**——`cd /tmp && cargo test` 的输出去压
 * 一压完全安全，按 `compound` 拒掉等于白丢一档收益。
 *
 * 留下这两条的理由各自独立：
 *   · `detail-flag`——用户明确要看细节（`--nocapture` / `-vv` / `--tb=long`），**任何压缩都是背叛**。
 *     实测 rtk 的 cargo-test filter 会把 189B 里那行 `DEBUG-VISIBLE-MARKER` 连同整段 stdout 压成
 *     37B 的 `cargo test: 1 passed`，标记出现 0 次。前缀层已按这条拒改写，pipe 层也必须拒。
 *   · `already-rtk`——命令本身就以 `rtk ` 开头，输出**已经被 rtk 压过一遍**。再喂给 pipe 就是
 *     「压两次比压一次更坏」：实测 938B → `rtk cargo test` 545B → 再喂 `rtk pipe -f cargo-test`
 *     97B，`panicked at` 与 `left:/right:` 全丢（§4.1 去重护栏的同源理由）。
 */
export function pipeStructuralReject(command: string): PipeStructuralReject | undefined {
  const trimmed = command.trimStart();
  let reject: PipeStructuralReject | undefined;
  if (RTK_PREFIX.test(trimmed)) {
    reject = "already-rtk";
  } else if (DETAIL_FLAG.test(command)) {
    reject = "detail-flag";
  }
  return reject;
}

/**
 * mode 里有没有任何一个执行位（owner / group / other 任一枚）。
 *
 * 用整除取余而不是 `mode & 0o111`：本仓基线禁位运算（`eslint(no-bitwise)`），而这一判的语义
 * 值得逐位写清楚——权限三元组每组的 4/2/1 里只有 1 是「执行」，所以三组各自的低位只要有一个
 * 是 1 就算可执行。
 */
function hasExecBit(mode: number): boolean {
  const permission = mode % 0o1000;
  const owner = Math.floor(permission / 0o100) % 2;
  const group = Math.floor(permission / 0o010) % 2;
  const other = permission % 2;
  return owner + group + other > 0;
}

/**
 * 「这个文件算不算可执行」——平台语义在这里分叉，所以单独抽出来。
 *
 *   · POSIX 检查 mode 中的执行位，不使用 `accessSync(X_OK)`：目录也可能具备搜索位，且
 *     `access` 会引入当前进程 uid 等运行环境因素；mode 位表达的是文件自身权限。
 *   · Windows 不依赖 POSIX 执行位，采用“扩展名匹配且路径是文件”的平台约定。
 *
 * 平台策略通过参数注入，可在任意宿主系统上测试对应分支，不需要按当前操作系统跳过用例。
 */
export function executableOf(platform: NodeJS.Platform): (full: string) => boolean {
  if (platform === "win32") {
    return (full) => {
      try {
        return statSync(full).isFile();
      } catch {
        return false;
      }
    };
  }
  return (full) => {
    try {
      const info = statSync(full);
      return info.isFile() && hasExecBit(info.mode);
    } catch {
      return false;
    }
  };
}

/**
 * 在 PATH 上查找可执行文件；找不到时返回 `undefined`，由调用方决定是否安装 prefix 层。
 *
 * 查找同时要求路径是普通文件并满足对应平台的可执行判定，避免把同名目录识别为二进制。
 * 若只检查权限或扩展名，装配可能把目录当成 rtk；后续子进程失败会走原样执行路径，状态和
 * 版本探测也无法准确报告原因。
 *
 * `platform` 用于选择候选后缀，`executable` 用于判断当前文件系统上的可执行性，二者回答的问题
 * 不同。缺省可执行判定在模块加载时绑定宿主平台；测试可注入平台和文件系统判断，覆盖各分支。
 */
const HOST_EXECUTABLE: (full: string) => boolean = executableOf(process.platform);

export function findOnPath(
  bin: string,
  platform: NodeJS.Platform = process.platform,
  executable: (full: string) => boolean = HOST_EXECUTABLE,
): string | undefined {
  const dirs = (process.env["PATH"] ?? "").split(path.delimiter).filter((each) => each !== "");
  // Windows 的 PATHEXT 常见三档一并在候选里试（`.exe`/`.cmd`，最后一档是裸名）；
  // POSIX 只看名字本身。
  const exts = platform === "win32" ? [".exe", ".cmd", ""] : [""];
  let found: string | undefined;
  for (const dir of dirs) {
    for (const ext of exts) {
      if (found !== undefined) {
        break;
      }
      const full = path.join(dir, bin + ext);
      if (executable(full)) {
        found = full;
      }
    }
  }
  return found;
}
