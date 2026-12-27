// lib/spill-read.ts 测试从工具回执的 spillPath 读取完整输出。
//
// 截断后的工具正文可能只保留尾部；存在 spill 文件时，压缩前需要读取文件中的完整内容。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { readSpillFullText } from "../lib/spill-read.ts";

const FULL_PATH = "/spill/full";
const MISSING_PATH = "/missing";

/** 只有 FULL_PATH 读得出来的假文件系统。 */
const fs = {
  readFile: async (path: string) => {
    if (path === FULL_PATH) {
      return "FULL TEXT";
    }
    throw new Error("ENOENT");
  },
};

describe("readSpillFullText", () => {
  it("有 spillPath 时读全文", async () => {
    const full = await readSpillFullText(
      { kind: "foreground", stdout: { spillPath: FULL_PATH } },
      fs,
    );

    assert.equal(full, "FULL TEXT");
  });

  it("没有 spillPath 时 undefined", async () => {
    assert.equal(await readSpillFullText({ kind: "foreground", stdout: {} }, fs), undefined);
  });

  it("读失败时 undefined（不抛）", async () => {
    assert.equal(
      await readSpillFullText({ kind: "foreground", stdout: { spillPath: MISSING_PATH } }, fs),
      undefined,
    );
  });

  it("裸字符串回执 undefined", async () => {
    assert.equal(await readSpillFullText("text", fs), undefined);
  });

  it("background 形状 undefined", async () => {
    assert.equal(await readSpillFullText({ kind: "background" }, fs), undefined);
  });

  it("stdout 不是对象时 undefined", async () => {
    assert.equal(await readSpillFullText({ kind: "foreground", stdout: "x" }, fs), undefined);
  });

  it("spillPath 不是字符串时 undefined", async () => {
    assert.equal(
      await readSpillFullText({ kind: "foreground", stdout: { spillPath: 42 } }, fs),
      undefined,
    );
  });

  it("超过 10MiB 时拒绝读入，避免读取过大的工具输出", async () => {
    const oversized = "x".repeat(10 * 1024 * 1024 + 1);
    const huge = { readFile: async () => oversized };

    assert.equal(
      await readSpillFullText({ kind: "foreground", stdout: { spillPath: FULL_PATH } }, huge),
      undefined,
    );
  });

  it("恰好 10MiB 时仍然读入（上限是「大于」才拒）", async () => {
    const exact = "x".repeat(10 * 1024 * 1024);
    const huge = { readFile: async () => exact };

    const full = await readSpillFullText(
      { kind: "foreground", stdout: { spillPath: FULL_PATH } },
      huge,
    );

    assert.equal(full?.length, exact.length);
  });
});
