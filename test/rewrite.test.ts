// lib/rewrite.ts 测试退出码协议、改写结论缓存和工作目录隔离。
//
// `rtk rewrite` 用退出码表达改写状态，用 stdout 承载改写命令。rc=2 且有说明时由
// attempt.message 携带；无说明时仍只记录 denied，是否放行由宿主审批边界决定。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { createRewriter } from "../lib/rewrite.ts";
import { createRewriteCache } from "../lib/rewrite-cache.ts";

/** 一个 `rtk rewrite` 的假回执；`undefined` = spawn 没起来，`Error` = spawn 抛错。 */
type FakeResult =
  | {
      exitCode: number | null;
      stdout: string;
      stderr?: string;
    }
  | undefined
  | Error;

// 三个高频字面量提到模块级：`sonarjs(no-duplicate-string)` 在第四次出现时判红。
const CARGO_TEST = "cargo test";
const CARGO_BUILD = "cargo build";
const REWRITTEN_CARGO_TEST = "rtk cargo test";

/** 造一条按序返回 `results` 的改写器；记录每次 spawn 收到的命令。 */
function harness(
  results: readonly FakeResult[],
  cwd = "/tmp/proj",
  binaryKey?: () => string,
): { calls: string[]; rewrite: (command: string) => Promise<unknown> } {
  const calls: string[] = [];
  let cursor = 0;
  const rewriter = createRewriter({
    cwd,
    binaryKey,
    runRewrite: async (command) => {
      calls.push(command);
      const next = results[cursor];
      cursor += 1;
      if (next instanceof Error) {
        throw next;
      }
      return next;
    },
    cache: createRewriteCache(8),
  });
  return {
    calls,
    rewrite: (command: string) => rewriter(command, new AbortController().signal),
  };
}

describe("退出码协议", () => {
  it("rc=3 改写（stdout 去尾空白）", async () => {
    const testHarness = harness([{ exitCode: 3, stdout: "rtk pytest -q" }]);
    assert.deepEqual(await testHarness.rewrite("python -m pytest -q"), {
      kind: "rewritten",
      command: "rtk pytest -q",
    });
  });

  it("rc=0 也是改写（用户 allow 规则时 rtk 回 0）", async () => {
    const testHarness = harness([{ exitCode: 0, stdout: "rtk cargo test\n" }]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "rewritten",
      command: REWRITTEN_CARGO_TEST,
    });
  });

  it("rc=1 无等价改写则原样", async () => {
    const testHarness = harness([{ exitCode: 1, stdout: "" }]);
    assert.deepEqual(await testHarness.rewrite("fd ."), {
      kind: "original",
      reason: "no-rewrite",
    });
  });

  it("rc=2 无说明时保留 denied 原因，放行决定交给审批层", async () => {
    const testHarness = harness([{ exitCode: 2, stdout: "", stderr: "" }]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "denied",
    });
  });

  it("rc=2 有 stderr 说明时携带 message，不把说明当改写命令", async () => {
    const testHarness = harness([
      { exitCode: 2, stdout: "", stderr: "denied by user rule: cargo test" },
    ]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "denied",
      message: "denied by user rule: cargo test",
    });
  });

  it("rc=2 只有 stdout 时也把非空 stdout 作为拒绝说明", async () => {
    const testHarness = harness([{ exitCode: 2, stdout: "explicit deny output", stderr: "  " }]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "denied",
      message: "explicit deny output",
    });
  });

  it("其它退出码则原样（原因带码）", async () => {
    const testHarness = harness([{ exitCode: 7, stdout: "junk" }]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "exit-7",
    });
  });

  it("stdout 空则原样（空串绝不是改写）", async () => {
    const testHarness = harness([
      { exitCode: 3, stdout: "" },
      { exitCode: 3, stdout: "   \n" },
    ]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "empty-stdout",
    });
    assert.deepEqual(await testHarness.rewrite(CARGO_BUILD), {
      kind: "original",
      reason: "empty-stdout",
    });
  });

  it("超时（没有退出码）则原样", async () => {
    const testHarness = harness([{ exitCode: null, stdout: "" }]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "timeout",
    });
  });

  it("spawn 失败（undefined / 抛错）则原样", async () => {
    const testHarness = harness([undefined, new Error("ENOENT")]);
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "original",
      reason: "spawn-failed",
    });
    assert.deepEqual(await testHarness.rewrite(CARGO_BUILD), {
      kind: "original",
      reason: "spawn-failed",
    });
  });
});

describe("缓存", () => {
  it("同一命令只 spawn 一次", async () => {
    const testHarness = harness([{ exitCode: 3, stdout: REWRITTEN_CARGO_TEST }]);
    await testHarness.rewrite(CARGO_TEST);
    await testHarness.rewrite(CARGO_TEST);
    assert.deepEqual(testHarness.calls, [CARGO_TEST]);
  });

  it("「原样」结论也缓存（坏命令不反复 spawn）", async () => {
    const testHarness = harness([{ exitCode: 1, stdout: "" }]);
    await testHarness.rewrite("fd .");
    await testHarness.rewrite("fd .");
    assert.equal(testHarness.calls.length, 1);
  });

  it("同一键的并发调用只执行一次改写", async () => {
    let calls = 0;
    let resolveRewrite: ((result: { exitCode: number; stdout: string }) => void) | undefined;
    // oxlint-disable-next-line promise/avoid-new -- 测试需要手动控制首个改写的完成时机。
    const pending = new Promise<{ exitCode: number | null; stdout: string }>((resolve) => {
      resolveRewrite = resolve;
    });
    const rewriter = createRewriter({
      cwd: "/tmp/proj",
      binaryKey: () => "rtk 1.4.0",
      runRewrite: async () => {
        calls += 1;
        return pending;
      },
      cache: createRewriteCache(8),
    });
    const { signal } = new AbortController();
    const first = rewriter(CARGO_TEST, signal);
    const second = rewriter(CARGO_TEST, signal);
    resolveRewrite?.({ exitCode: 3, stdout: REWRITTEN_CARGO_TEST });
    const [firstResult, secondResult] = await Promise.all([first, second]);

    assert.equal(calls, 1);
    assert.deepEqual(firstResult, { kind: "rewritten", command: REWRITTEN_CARGO_TEST });
    assert.deepEqual(secondResult, firstResult);
  });

  it("一个等待者取消时，不终止另一个等待者共享的改写", async () => {
    let calls = 0;
    let resolveRewrite: ((result: { exitCode: number | null; stdout: string }) => void) | undefined;
    const spawnSignals: AbortSignal[] = [];
    // oxlint-disable-next-line promise/avoid-new -- 测试需要手动控制首个改写的完成时机。
    const pending = new Promise<{ exitCode: number | null; stdout: string }>((resolve) => {
      resolveRewrite = resolve;
    });
    const rewriter = createRewriter({
      cwd: "/tmp/proj",
      binaryKey: () => "rtk 1.4.0",
      runRewrite: async (_command, signal) => {
        calls += 1;
        spawnSignals.push(signal);
        return pending;
      },
      cache: createRewriteCache(8),
    });
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = rewriter(CARGO_TEST, firstController.signal);
    const second = rewriter(CARGO_TEST, secondController.signal);

    firstController.abort();
    const firstResult = await first;
    assert.deepEqual(firstResult, { kind: "original", reason: "timeout" });
    assert.equal(calls, 1);
    assert.equal(spawnSignals[0]?.aborted, false);

    const alreadyAbortedController = new AbortController();
    alreadyAbortedController.abort();
    const alreadyAbortedResult = await rewriter(CARGO_TEST, alreadyAbortedController.signal);
    assert.deepEqual(alreadyAbortedResult, { kind: "original", reason: "timeout" });

    resolveRewrite?.({ exitCode: 3, stdout: REWRITTEN_CARGO_TEST });
    const secondResult = await second;
    assert.deepEqual(secondResult, {
      kind: "rewritten",
      command: REWRITTEN_CARGO_TEST,
    });
  });

  it("所有等待者取消后才终止共享改写", async () => {
    let resolveRewrite: ((result: { exitCode: number | null; stdout: string }) => void) | undefined;
    const spawnSignals: AbortSignal[] = [];
    // oxlint-disable-next-line promise/avoid-new -- 测试需要手动控制改写的完成时机。
    const pending = new Promise<{ exitCode: number | null; stdout: string }>((resolve) => {
      resolveRewrite = resolve;
    });
    const rewriter = createRewriter({
      cwd: "/tmp/proj",
      binaryKey: () => "rtk 1.4.0",
      runRewrite: async (_command, signal) => {
        spawnSignals.push(signal);
        return pending;
      },
      cache: createRewriteCache(8),
    });
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = rewriter(CARGO_TEST, firstController.signal);
    const second = rewriter(CARGO_TEST, secondController.signal);

    firstController.abort();
    secondController.abort();
    const [firstResult, secondResult] = await Promise.all([first, second]);

    assert.deepEqual(firstResult, { kind: "original", reason: "timeout" });
    assert.deepEqual(secondResult, { kind: "original", reason: "timeout" });
    assert.equal(spawnSignals[0]?.aborted, true);
    resolveRewrite?.({ exitCode: null, stdout: "" });
  });

  it("进入并发合并前已经取消的调用立即超时并终止新建的改写", async () => {
    const spawnSignals: AbortSignal[] = [];
    const rewriter = createRewriter({
      cwd: "/tmp/proj",
      binaryKey: () => "rtk 1.4.0",
      runRewrite: async (_command, signal) => {
        spawnSignals.push(signal);
        return { exitCode: null, stdout: "" };
      },
      cache: createRewriteCache(8),
    });
    const controller = new AbortController();
    controller.abort();

    const result = await rewriter(CARGO_TEST, controller.signal);

    assert.deepEqual(result, { kind: "original", reason: "timeout" });
    assert.equal(spawnSignals[0]?.aborted, true);
  });

  it("二进制标识变化后不复用旧缓存", async () => {
    const calls: string[] = [];
    const cache = createRewriteCache(8);
    const make = (version: string): ReturnType<typeof createRewriter> =>
      createRewriter({
        cwd: "/tmp/proj",
        binaryKey: () => version,
        runRewrite: async () => {
          calls.push(version);
          return { exitCode: 3, stdout: REWRITTEN_CARGO_TEST };
        },
        cache,
      });
    const firstVersion = make("rtk 1.3.0");
    const secondVersion = make("rtk 1.4.0");

    await firstVersion(CARGO_TEST, new AbortController().signal);
    await secondVersion(CARGO_TEST, new AbortController().signal);
    await firstVersion(CARGO_TEST, new AbortController().signal);

    assert.deepEqual(calls, ["rtk 1.3.0", "rtk 1.4.0"]);
  });

  it("超时与 spawn 失败不进缓存（属环境瞬时态）", async () => {
    // 超时和进程启动失败属于瞬时环境问题，不缓存为确定性改写结论，后续调用可以重试。
    const testHarness = harness([
      { exitCode: null, stdout: "" },
      { exitCode: 3, stdout: REWRITTEN_CARGO_TEST },
      new Error("boom"),
      { exitCode: 3, stdout: "rtk cargo build" },
    ]);
    assert.equal(((await testHarness.rewrite(CARGO_TEST)) as { kind: string }).kind, "original");
    assert.deepEqual(await testHarness.rewrite(CARGO_TEST), {
      kind: "rewritten",
      command: REWRITTEN_CARGO_TEST,
    });
    assert.equal(((await testHarness.rewrite(CARGO_BUILD)) as { kind: string }).kind, "original");
    assert.deepEqual(await testHarness.rewrite(CARGO_BUILD), {
      kind: "rewritten",
      command: "rtk cargo build",
    });
  });
});

describe("缓存 key 含 cwd", () => {
  it("同一条命令在两个仓各 spawn 一次，结论不互相污染", async () => {
    // 改写结果可能受当前工作目录中的配置影响，因此不同工作目录必须使用独立缓存条目。
    const cache = createRewriteCache(8);
    const calls: string[] = [];
    const make = (
      cwd: string,
      exitCode: number,
    ): ((command: string, signal: AbortSignal) => Promise<unknown>) =>
      createRewriter({
        cwd,
        runRewrite: async (command) => {
          calls.push(`${cwd}::${command}`);
          return exitCode === 3
            ? { exitCode, stdout: REWRITTEN_CARGO_TEST }
            : { exitCode, stdout: "" };
        },
        cache,
      });
    const denied = make("/tmp/proj", 2);
    const allowed = make("/tmp/other", 3);
    const { signal } = new AbortController();
    assert.deepEqual(await denied(CARGO_TEST, signal), {
      kind: "original",
      reason: "denied",
    });
    assert.deepEqual(await allowed(CARGO_TEST, signal), {
      kind: "rewritten",
      command: REWRITTEN_CARGO_TEST,
    });
    // 切回原工作目录后，应继续使用该目录对应的缓存结论。
    assert.deepEqual(await denied(CARGO_TEST, signal), {
      kind: "original",
      reason: "denied",
    });
    assert.equal(calls.length, 2);
  });
});
