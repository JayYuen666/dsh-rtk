// messages 测试覆盖中英文键集一致性、关键占位符、长度限制和不应由插件维护的提示键。
// 全文取回提示由宿主 SpillRef.retrievalHint 提供，插件不拼接不存在的宿主字段。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { messagesFor } from "@jayyuen66/dsh-plugin-shared/tool";
import { MESSAGES } from "../lib/messages.ts";

// 期望键集独立维护，不从 MESSAGES 派生；卡片文案由 src/ui-messages.ts 管理。
const KEYS = [
  "cargoTestWarnHint",
  "spillSummary",
  "spillLocation",
  "spillRelaxed",
  "spillCapped",
  // 常驻摘要每轮进入 systemPrompt；skill 正文注册为 rtk 技能。
  "usageSummary",
  "skillDescription",
  "skillPointer",
  "usageText",
  "rewriteDenyApprovalReason",
  "rewriteDenyByApproval",
  "rewriteDenyWithReason",
] as const;

describe("messages 两语字典同源", () => {
  it("zh/en 键集合相等", () => {
    assert.deepEqual(Object.keys(MESSAGES.zh).toSorted(), Object.keys(MESSAGES.en).toSorted());
  });

  it("每条文案都非空", () => {
    for (const locale of ["zh", "en"] as const) {
      for (const key of KEYS) {
        assert.ok(MESSAGES[locale][key].length > 0, `${locale}.${key} 是空串`);
      }
    }
  });
});

describe("messages 关键文案", () => {
  it("键集恰好是这几个宿主消息，不多带卡片文案", () => {
    assert.deepEqual(Object.keys(MESSAGES.zh).toSorted(), [...KEYS].toSorted());
    assert.deepEqual(Object.keys(MESSAGES.en).toSorted(), [...KEYS].toSorted());
  });

  it("warnHint 指向 cargo build", () => {
    assert.ok(messagesFor(MESSAGES, "en").cargoTestWarnHint.includes("cargo build"));
  });

  it("spillLocation 带 {path} 与 {hint} 两个占位符（少了 path 模型就找不到文件）", () => {
    for (const locale of ["zh", "en"] as const) {
      const text = messagesFor(MESSAGES, locale).spillLocation;
      assert.ok(text.includes("{path}"), `${locale} 少了 {path}`);
      assert.ok(text.includes("{hint}"), `${locale} 少了 {hint}`);
      assert.ok(!text.includes("{locator}"), `${locale} 用了不存在的占位符名`);
    }
  });

  it("deny 文案保留原因与审批结果占位符", () => {
    for (const locale of ["zh", "en"] as const) {
      assert.ok(MESSAGES[locale].rewriteDenyWithReason.includes("{reason}"));
      assert.ok(MESSAGES[locale].rewriteDenyByApproval.includes("{outcome}"));
      assert.ok(MESSAGES[locale].rewriteDenyApprovalReason.length > 0);
    }
  });

  it("spillSummary 不超过 120 字（宿主的 notice 形态上限）", () => {
    for (const locale of ["zh", "en"] as const) {
      assert.ok(messagesFor(MESSAGES, locale).spillSummary.length <= 120, locale);
    }
  });

  it("没有 retrievalHint 键（全文提示由 SpillRef 提供）", () => {
    assert.equal(Object.hasOwn(MESSAGES.zh, "retrievalHint"), false);
    assert.equal(Object.hasOwn(MESSAGES.en, "retrievalHint"), false);
  });
});
