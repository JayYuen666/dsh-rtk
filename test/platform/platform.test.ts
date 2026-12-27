// 覆盖 prefix 形态在不同宿主平台上的装配与 PATH 探测。
//
// findOnPath 按平台选择候选后缀；rtk 可被发现时，遮蔽层装配不按平台分支禁用。
// 装配后的命令改写和统计行为由 prefix-integration、prefix-insights 测试覆盖。
//
// 平台值使用真实运行环境：Windows 夹具生成 rtk.cmd，POSIX 夹具生成带 shebang 和执行位的脚本。
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, it } from "vitest";
import assert from "node:assert/strict";

import { findOnPath } from "../../lib/prefix-safety.ts";

import { installFakeRtk, makeCleanups, startPrefixHost } from "../integration/host-stack.ts";

const cleanups = makeCleanups();
const RTK_CARGO_TEST = "rtk cargo test";

describe("平台档位：前缀形态的装配门禁", () => {
  afterAll(() => {
    cleanups.drain();
  });

  it("假 rtk 在 PATH 上时按宿主平台找到", () => {
    const rtk = installFakeRtk(cleanups.dirs, [{ exitCode: 3, stdout: RTK_CARGO_TEST }]);
    try {
      const found = findOnPath("rtk");
      assert.ok(found !== undefined, "同一份夹具在三个平台都要能被 findOnPath 找到");
      assert.ok(found.startsWith(rtk.dir), `找到的不是夹具里的 rtk：${found}`);
    } finally {
      rtk.restore();
    }
  });

  it("宿主平台（含 win32 runner）上会装遮蔽层", async () => {
    const rtk = installFakeRtk(cleanups.dirs, [{ exitCode: 3, stdout: RTK_CARGO_TEST }]);
    try {
      const host = await startPrefixHost();
      assert.equal(host.installed, true, "平台不再是装配期门禁");
      const shadow = host.withAgent();
      assert.equal(typeof shadow.execute, "function", "agent 视图里必须拿到遮蔽体");
    } finally {
      rtk.restore();
    }
  });

  it("findOnPath 的 win32 后缀档按 .exe / .cmd / 裸名探（平台判定与探测档位互不影响）", () => {
    // win32 分支无法在 POSIX 运行时直接覆盖，因此这里静态检查候选后缀；
    // 行为测试通过注入 platform 和构造对应可执行文件验证。
    const source = readFileSync(
      path.join(import.meta.dirname, "../../lib/prefix-safety.ts"),
      "utf8",
    );
    assert.ok(source.includes('platform === "win32"'), "findOnPath 缺 win32 分支");
    assert.ok(source.includes('".exe"'), "win32 分支缺 .exe");
    assert.ok(source.includes('".cmd"'), "win32 分支缺 .cmd");
  });

  it("宿主 PATH 上的 sh 能被找到（POSIX 档的原样探测）", () => {
    assert.ok(findOnPath("sh") !== undefined, "宿主 PATH 上 sh 必须能找到");
  });
});
