// lib/skill.ts 测试文案透传、注册失败降级和 effect 撤销绑定。
//
// skill 服务缺失或宿主注册抛错时，注册流程返回 false，不向调用方抛出异常。成功路径需要断言
// 传给宿主的内容、source 默认值以及 effect 中绑定的撤销函数。
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { registerUsageSkill, SKILL_NAME, USAGE_ORDER, USAGE_SECTION } from "../lib/skill.ts";

/** 假的 skill 服务：记下每次 register 的入参与交回的 disposer。 */
interface SkillCall {
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly source: string;
}

function registryStub(): {
  readonly ctx: { get: (name: string) => unknown };
  readonly calls: SkillCall[];
  readonly disposed: (() => void)[];
  readonly effects: string[];
} {
  const calls: SkillCall[] = [];
  const disposed: (() => void)[] = [];
  const effects: string[] = [];
  const skills = {
    register: (skill: SkillCall): (() => void) => {
      calls.push(skill);
      const dispose = (): void => {
        disposed.push(dispose);
      };
      return dispose;
    },
  };
  return {
    ctx: {
      get: (name: string): unknown => (name === "skills" ? skills : undefined),
      effect: (execute: () => () => void, label?: string): unknown => {
        effects.push(label ?? "");
        // 注册时只执行注册函数；disposer 的调用时机由插件生命周期决定。
        execute();
        return () => {
          // noop
        };
      },
    } as { get: (name: string) => unknown },
    calls,
    disposed,
    effects,
  };
}

describe("registerUsageSkill", () => {
  it("把 name/description/content 原样交给宿主，source 缺省 runtime", () => {
    const stub = registryStub();
    const ok = registerUsageSkill(stub.ctx, "正文全文", "目录里那行说明");
    assert.equal(ok, true);
    assert.equal(stub.calls.length, 1);
    assert.deepEqual(stub.calls[0], {
      name: SKILL_NAME,
      description: "目录里那行说明",
      content: "正文全文",
      source: "runtime",
    });
  });

  it("skill 服务缺席时回 false 且不抛（精简 profile 照常装配）", () => {
    const ctx = { get: (): unknown => undefined };
    assert.equal(registerUsageSkill(ctx, "正文", "说明"), false);
  });

  it("正文为空时不注册（注册一枚空 skill 只会给目录添一条点开什么都没有的条目）", () => {
    const stub = registryStub();
    assert.equal(registerUsageSkill(stub.ctx, "", "说明"), false);
    assert.deepEqual(stub.calls, []);
  });

  it("宿主 register 抛错时回 false，不把异常穿给 apply", () => {
    const ctx = {
      get: (): unknown => ({
        register: (): never => {
          throw new Error("duplicate skill");
        },
      }),
    };
    assert.equal(registerUsageSkill(ctx, "正文", "说明"), false);
  });

  it("撤销权交给调用方 effect，label 里带 skill 名", () => {
    const stub = registryStub();
    registerUsageSkill(stub.ctx, "正文", "说明");
    assert.equal(stub.effects.length, 1);
    const [label] = stub.effects;
    assert.ok(label?.includes(SKILL_NAME) === true, String(label));
  });

  it("段名与 order 是分开的两个常量：1565 让本段落在三个兄弟插件之后、jobs 说明之前", () => {
    // 值写死在这里而不是从实现取：order 是「与本插件无关的排版位」，改了要有人显式说一声。
    assert.equal(USAGE_ORDER, 1565);
    assert.notEqual(USAGE_SECTION, SKILL_NAME, "段名与 skill 名是两件事，别绑在一起");
  });
});
