import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { RtkRewriteDeniedError, requestRtkDenyApproval } from "../lib/rewrite-deny.ts";

const ALLOWED_ONCE = "allowed-once";
const agent = { id: "agent-1" };
const request = {
  agent,
  toolName: "bash",
  callId: "call-1",
  reason: "rtk denied",
};

interface ApprovalFake {
  readonly calls: unknown[];
  readonly request: (input: unknown) => Promise<unknown>;
}

function approvalService(result: unknown, threw = false): ApprovalFake {
  const calls: unknown[] = [];
  return {
    calls,
    request: async (input: unknown) => {
      calls.push(input);
      if (threw) {
        throw new Error("approval unavailable");
      }
      return result;
    },
  };
}

describe("requestRtkDenyApproval", () => {
  it("只接受 allowed-once，并原样传递审批请求", async () => {
    const service = approvalService(ALLOWED_ONCE);
    const decision = await requestRtkDenyApproval({
      ...request,
      approval: service,
    });

    assert.deepEqual(decision, { allowed: true, outcome: "allowed-once" });
    assert.deepEqual(service.calls, [
      {
        agent,
        toolName: "bash",
        callId: "call-1",
        reason: "rtk denied",
      },
    ]);
  });

  it.each(["rejected", "cancelled"] as const)("把 %s 收成拒绝", async (outcome) => {
    const decision = await requestRtkDenyApproval({
      ...request,
      approval: approvalService(outcome),
    });
    assert.deepEqual(decision, { allowed: false, outcome });
  });

  it("未知结果和审批异常都按 unavailable 失败关闭", async () => {
    const unknown = await requestRtkDenyApproval({
      ...request,
      approval: approvalService("maybe"),
    });
    const threw = await requestRtkDenyApproval({
      ...request,
      approval: approvalService(ALLOWED_ONCE, true),
    });

    assert.deepEqual(unknown, { allowed: false, outcome: "unavailable" });
    assert.deepEqual(threw, { allowed: false, outcome: "unavailable" });
  });

  it("审批服务或 agent 缺失时不调用审批并返回 unavailable", async () => {
    const missingService = await requestRtkDenyApproval({
      ...request,
      approval: undefined,
    });
    const missingAgent = await requestRtkDenyApproval({
      ...request,
      agent: undefined,
      approval: approvalService(ALLOWED_ONCE),
    });

    assert.deepEqual(missingService, { allowed: false, outcome: "unavailable" });
    assert.deepEqual(missingAgent, { allowed: false, outcome: "unavailable" });
  });

  it("拒绝错误携带稳定错误码", () => {
    const error = new RtkRewriteDeniedError("blocked");
    assert.equal(error.code, "RTK_REWRITE_DENIED");
    assert.equal(error.name, "RtkRewriteDeniedError");
    assert.equal(error.message, "blocked");
  });
});
