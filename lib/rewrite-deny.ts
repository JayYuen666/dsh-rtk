/**
 * rtk rewrite 显式 deny 且没有可展示原因时的宿主审批边界。
 *
 * rtk 1.4.0 的 `Deny` 退出码固定为 2，且可能不输出可展示的 deny 原因；`RTK_REWRITE_HOST`
 * 只能放宽无规则命中的默认 Ask，不能把显式 deny 改成 allow。这里不把 rc=2 当成普通的
 * 「没有改写」：有说明时直接返回该说明，无说明时只允许宿主审批服务给出一次性授权。
 */

export type RtkDenyApprovalOutcome = "allowed-once" | "rejected" | "cancelled" | "unavailable";

export type RtkDenyDecision =
  | { readonly allowed: true; readonly outcome: "allowed-once" }
  | {
      readonly allowed: false;
      readonly outcome: Exclude<RtkDenyApprovalOutcome, "allowed-once">;
    };

export interface RtkDenyApprovalRequest {
  readonly agent: unknown;
  readonly toolName: string;
  readonly callId: string;
  readonly reason: string;
  readonly signal?: AbortSignal;
}

interface RtkApprovalService {
  readonly request: (request: RtkDenyApprovalRequest) => Promise<unknown>;
}

export interface RequestRtkDenyApprovalOptions {
  readonly approval: unknown;
  readonly agent: unknown;
  readonly toolName: string;
  readonly callId: string;
  readonly reason: string;
  readonly signal?: AbortSignal;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAgentLike(value: unknown): value is { readonly id: string } {
  return isRecord(value) && typeof value["id"] === "string";
}

function isApprovalService(value: unknown): value is RtkApprovalService {
  return isRecord(value) && typeof value["request"] === "function";
}

/**
 * 请求一次宿主审批。审批服务缺席、agent 缺失、审批抛出或返回未知结果时都失败关闭。
 */
export async function requestRtkDenyApproval(
  options: RequestRtkDenyApprovalOptions,
): Promise<RtkDenyDecision> {
  if (!isAgentLike(options.agent) || !isApprovalService(options.approval)) {
    return { allowed: false, outcome: "unavailable" };
  }

  let outcome: unknown;
  try {
    outcome = await options.approval.request({
      agent: options.agent,
      toolName: options.toolName,
      callId: options.callId,
      reason: options.reason,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
  } catch {
    // 审批服务在非开放 turn 等场景会拒绝审计写入；没有拿到有效决定时不能执行原命令。
    return { allowed: false, outcome: "unavailable" };
  }

  if (outcome === "allowed-once") {
    return { allowed: true, outcome };
  }
  if (outcome === "rejected" || outcome === "cancelled") {
    return { allowed: false, outcome };
  }
  return { allowed: false, outcome: "unavailable" };
}

/** 构造模型可见的拒绝结果；审批结果与 rtk 说明都保留在同一行。 */
export class RtkRewriteDeniedError extends Error {
  public readonly code = "RTK_REWRITE_DENIED";

  public constructor(message: string) {
    super(message);
    this.name = "RtkRewriteDeniedError";
  }
}
