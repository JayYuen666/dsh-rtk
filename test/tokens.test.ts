// lib/tokens.ts 测试宿主 tokenMeter 与 UTF-8 字节估算两条定价路径，以及服务晚到和无效对象处理。
//
// 定价错误不会抛出异常，只会改变统计数值，因此各分支使用独立的固定输入和期望值。
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { tokenPricerOf } from "../lib/tokens.ts";

/** 无效的 tokenMeter 服务：普通对象不能通过服务可用性判断。 */
const NO_METER: unknown = {};

/** 只记调用的 tokenMeter 替身：`estimateMessage` 回固定值，并把收到的消息原样留下。 */
function meterOf(price: number): {
  readonly service: { readonly estimateMessage: (message: unknown) => number };
  readonly calls: unknown[];
} {
  const calls: unknown[] = [];
  return {
    service: {
      estimateMessage: (message: unknown): number => {
        calls.push(message);
        return price;
      },
    },
    calls,
  };
}

describe("tokenPricerOf", () => {
  it("宿主 tokenMeter 在时用它定价，且把文本包成一条 user 消息", () => {
    const { service, calls } = meterOf(42);
    const price = tokenPricerOf({ get: (name) => (name === "tokenMeter" ? service : undefined) });
    assert.equal(price("hello"), 42);
    assert.equal(calls.length, 1);
    // estimateMessage 接收消息对象；角色和内容块错误不会触发类型异常，但会改变计价输入。
    assert.deepEqual(
      { role: (calls[0] as { role?: unknown }).role },
      { role: "user" },
      "必须包成 user 角色（system 走另一条计价分支）",
    );
    const { content } = calls[0] as { content?: readonly unknown[] };
    assert.deepEqual(content, [{ type: "text", text: "hello" }]);
  });

  it("服务不在时回退到字节密度：UTF-8 字节 / 4 向上取整", () => {
    const price = tokenPricerOf({ get: () => NO_METER });
    // 12 字节 → 3；与「字符数 / 4」在纯 ASCII 上同值，所以下面那格用非 ASCII 分开。
    assert.equal(price("hello world!"), 3);
  });

  it("回退口径按 UTF-8 字节而不是字符数（中文一字三字节）", () => {
    const price = tokenPricerOf({ get: () => NO_METER });
    // 「中文」= 6 字节 → ceil(6/4) = 2；若按字符数算则是 ceil(2/4) = 1。
    assert.equal(price("中文"), 2);
  });

  it("ctx 没有 get 这个面时也走回退，不抛错", () => {
    // HostContext 可以不提供 get 方法，此时使用字节估算回退。
    const price = tokenPricerOf({});
    assert.equal(price("abcd"), 1);
  });

  it("服务对象存在但没有 estimateMessage 时不算数，走回退", () => {
    // `hasMethods` 判的是「声明的方法都可调用」：一个普通对象不该冒充服务。
    const price = tokenPricerOf({ get: () => ({ estimateMessage: 1 }) });
    assert.equal(price("abcd"), 1);
  });

  it("每次调用都重新查服务：后挂上的 tokenMeter 立刻生效（不缓存口径）", () => {
    // 每次计价重新查询服务，使装配后注册的 tokenMeter 立即生效。
    // 初始对象表示服务尚未就绪，后续替换为可用实现。
    let service: unknown = NO_METER;
    const { service: meter } = meterOf(99);
    const price = tokenPricerOf({ get: (name) => (name === "tokenMeter" ? service : undefined) });
    assert.equal(price("abcd"), 1, "服务尚未挂上时按字节回退");
    service = meter;
    assert.equal(price("abcd"), 99, "挂上之后必须立刻改用它");
  });
});
