/**
 * `rtk rewrite` 的结论、退出码协议与编排。
 *
 * rtk rewrite 的退出码协议：
 *   0 / 3 → 存在等价改写，stdout 为改写后的命令
 *   1     → 没有等价改写，或对应规则被禁用
 *   2     → 显式 deny；若 rtk 给出说明，`message` 携带该说明，否则由宿主审批边界决定是否允许单次放行
 * 其余退出码以及超时、spawn 失败等异常均按原命令执行；改写是优化路径，不能改变命令的失败语义。
 *
 * 本模块不直接创建子进程或读取文件；`runRewrite` 由装配层注入，使协议、并发合并和缓存可以在
 * 不依赖本机 rtk 安装状态的测试中覆盖。
 */
import type { RewriteCache } from "./rewrite-cache.ts";

/** 一次改写的结论。`rewritten` 才允许换命令；`original` 一律原样执行，`reason` 只进日志/统计。 */
export type RewriteAttempt =
  | { readonly kind: "rewritten"; readonly command: string }
  | {
      readonly kind: "original";
      readonly reason: string;
      /** rtk 对拒绝给出的说明；只有确定性拒绝可能携带。 */
      readonly message?: string;
    };

/** `rtk rewrite` 进程回执里本层要的输出。 */
export interface RewriteRunResult {
  /** 进程退出码；`null` = 超时/被信号杀掉（宿主 subprocess 的约定）。 */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr?: string;
}

/** 编排所需的三件外部能力。 */
export interface RewriterDeps {
  /** 当前工作目录——它必须进缓存 key，理由见 `cacheKey`。 */
  readonly cwd: string;
  /** 真起一次 `rtk rewrite`；spawn 失败返回 undefined 或直接抛，两种都当作瞬时失败。 */
  readonly runRewrite: (
    command: string,
    signal: AbortSignal,
  ) => Promise<RewriteRunResult | undefined>;
  readonly cache: Pick<RewriteCache, "get" | "set">;
  /** 二进制路径、版本等会改变改写结果的标识；缺省时只按工作目录和命令缓存。 */
  readonly binaryKey?: (() => string) | undefined;
}

/** 有改写/无改写的退出码。只有这两个码的 stdout 才可能承载改写后的命令。 */
const REWRITE_EXIT_CODES: ReadonlySet<number> = new Set([0, 3]);

/**
 * 瞬时失败：环境抖动，不该把结论钉死在缓存里。
 *
 * 一次超时或 spawn 失败之后该命令在整个会话里都拿不到改写，是比「多 spawn 一次」更坏的取舍，
 * 所以这两条结论不写缓存，下次重试。`denied` / `no-rewrite` / `exit-N` 都是**确定性**结论
 * （同一目录、同一命令会得到同一答案），照常缓存。
 */
const SPAWN_FAILED = "spawn-failed";

const TRANSIENT_REASONS: ReadonlySet<string> = new Set(["timeout", SPAWN_FAILED]);

interface InFlightRewrite {
  readonly controller: AbortController;
  waiters: number;
  readonly promise: Promise<RewriteAttempt>;
}

function abortedAttempt(): RewriteAttempt {
  return { kind: "original", reason: "timeout" };
}

/**
 * 缓存 key = 二进制标识 + cwd + 命令。
 *
 * cwd 不可省：rtk 的权限检查、项目配置和工作目录解析都可能依赖当前目录；同一命令在不同项目
 * 目录下可能得到不同退出码或改写结果。缓存键包含 cwd，可避免不同项目之间复用结论。
 * 二进制标识不可省：升级或替换 rtk 后，旧版本的规则与输出协议可能不再适用。
 * 用 NUL 分隔：路径里可以有冒号（Windows 盘符、POSIX 文件名），NUL 不可能出现在路径或命令中。
 */
function cacheKey(cwd: string, command: string, binaryKey = ""): string {
  return binaryKey === "" ? `${cwd}\u0000${command}` : `${binaryKey}\u0000${cwd}\u0000${command}`;
}

/** 只由退出码决定的结论；`undefined` 表示「要看 stdout 才知道」。 */
function reasonFor(exitCode: number | null): string | undefined {
  let reason: string | undefined;
  if (exitCode === null) {
    reason = "timeout";
  } else if (exitCode === 1) {
    reason = "no-rewrite";
  } else if (exitCode === 2) {
    reason = "denied";
  } else if (!REWRITE_EXIT_CODES.has(exitCode)) {
    reason = `exit-${String(exitCode)}`;
  }
  return reason;
}

/** 把一次进程回执翻成结论。单出口：每个分支只赋值，末尾统一返回。 */
function interpret(result: RewriteRunResult | undefined): RewriteAttempt {
  let attempt: RewriteAttempt = { kind: "original", reason: SPAWN_FAILED };
  if (result !== undefined) {
    const command = result.stdout.trimEnd();
    const message = [result.stderr?.trim(), command]
      .filter((part): part is string => Boolean(part))
      .join("\n");
    const fixed = reasonFor(result.exitCode);
    if (fixed !== undefined) {
      attempt = {
        kind: "original",
        reason: fixed,
        ...(fixed === "denied" && message !== "" ? { message } : {}),
      };
    } else if (command === "") {
      // rc=0/3 但 stdout 是空的：协议被违反。空串绝不是改写结果——拿它去执行等于什么都不跑。
      attempt = { kind: "original", reason: "empty-stdout" };
    } else {
      attempt = { kind: "rewritten", command };
    }
  }
  return attempt;
}

/**
 * 造一个带缓存的改写器。返回的函数对同一条命令只 spawn 一次（除非上次是瞬时失败）。
 *
 * 缓存命中不消耗 signal：命中即返回，不等任何 I/O。
 */
export function createRewriter(
  deps: RewriterDeps,
): (command: string, signal: AbortSignal) => Promise<RewriteAttempt> {
  const inflight = new Map<string, InFlightRewrite>();
  return async (command, signal) => {
    const key = cacheKey(deps.cwd, command, deps.binaryKey?.() ?? "");
    const cached = deps.cache.get(key);
    if (cached !== undefined) {
      return cached;
    }

    let active = inflight.get(key);
    if (active === undefined) {
      const controller = new AbortController();
      active = {
        controller,
        waiters: 1,
        promise: (async () => {
          let fresh: RewriteAttempt;
          try {
            fresh = interpret(await deps.runRewrite(command, controller.signal));
          } catch {
            // gates-allow: 子进程没起来按 original 结果继续走缓存与统计，return 会跳过那段
            fresh = { kind: "original", reason: SPAWN_FAILED };
          }
          const transient = fresh.kind === "original" && TRANSIENT_REASONS.has(fresh.reason);
          if (!transient) {
            deps.cache.set(key, fresh);
          }
          inflight.delete(key);
          return fresh;
        })(),
      };
      inflight.set(key, active);
    } else {
      active.waiters += 1;
    }

    if (signal.aborted) {
      active.waiters -= 1;
      if (active.waiters === 0) {
        active.controller.abort();
      }
      return abortedAttempt();
    }

    const { promise: abortPromise, resolve: resolveAbort } =
      Promise.withResolvers<RewriteAttempt>();
    const onAbort = (): void => {
      resolveAbort(abortedAttempt());
    };
    signal.addEventListener("abort", onAbort, { once: true });

    try {
      return await Promise.race([active.promise, abortPromise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
      active.waiters -= 1;
      if (active.waiters === 0) {
        active.controller.abort();
      }
    }
  };
}
