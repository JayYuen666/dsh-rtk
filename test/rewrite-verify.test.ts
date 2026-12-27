// lib/rewrite-verify.ts 测试 P1 至 P4 后置校验；每条拒绝原因均有对应断言。
//
// rtk 退出码只表示是否存在等价改写，不能证明改写保留了原命令的执行语义。
// 包装器内部插入 rtk，或把脚本运行入口塌缩为具体工具命令，都可能改变实际执行的程序。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { verifyRewrite } from "../lib/rewrite-verify.ts";

/** 拒绝原因：P1。 */
const NOT_PREFIXED = "not-rtk-prefixed";
/** 拒绝原因：P3（只许剥前缀）。 */
const NOT_A_SUFFIX = "not-a-suffix";

/** 被复用最多的那几条命令/原因：一处改名，全部断言跟着走。 */
const CARGO_TEST = "cargo test";
const UV_RUN_CARGO_TEST = "uv run cargo test";
const RTK_CARGO_TEST = "rtk cargo test";
/** 复合命令的两侧样例：多段校验那几条用例反复用同一对，抽出来免得撞 no-duplicate-string。 */
const CD_CARGO = "cd /tmp && cargo test";
const CD_RTK_CARGO = "cd /tmp && rtk cargo test";
const SCRIPT_STRIPPED = "script-runner-stripped";

describe("P1 必须以 rtk 开头（或前置透明包装器）", () => {
  it("会改执行语义的 wrapper 中间插 rtk 则拒", () => {
    // `uv run cargo test` 被改写为 `uv run rtk cargo test` 时，包装器的执行语义无法由插件确认，因此拒绝。
    assert.equal(verifyRewrite(UV_RUN_CARGO_TEST, "uv run rtk cargo test"), NOT_PREFIXED);
    assert.equal(verifyRewrite("timeout 5 cargo test", "timeout 5 rtk cargo test"), NOT_PREFIXED);
    assert.equal(verifyRewrite("nice -n 5 cargo test", "nice -n 5 rtk cargo test"), NOT_PREFIXED);
    assert.equal(verifyRewrite("sudo cargo test", "sudo rtk cargo test"), NOT_PREFIXED);
    assert.equal(verifyRewrite("xargs cargo test", "xargs rtk cargo test"), NOT_PREFIXED);
  });

  it("透明包装器（env/command/time/nohup、赋值）中间插 rtk 放行（P1-4）", () => {
    // 透明环境变量包装器位于实际 rtk 命令之前时，属于当前允许的前缀形态。
    // 该校验约束的是命令段结构和脚本入口，不把退出码或输出不变作为推断前提。
    assert.equal(verifyRewrite("env FOO=1 cargo test", "env FOO=1 rtk cargo test"), undefined);
    assert.equal(verifyRewrite("FOO=1 cargo test", "FOO=1 rtk cargo test"), undefined);
    assert.equal(verifyRewrite("command cargo test", "command rtk cargo test"), undefined);
    assert.equal(verifyRewrite("time cargo test", "time rtk cargo test"), undefined);
    assert.equal(verifyRewrite("nohup cargo test", "nohup rtk cargo test"), undefined);
  });

  it("链式命令按段校验：只前插了 rtk 的那一段通过，其余段必须原样", () => {
    // 复合命令按段校验：只允许承载输出的命令段发生前缀改写，其余段和分隔符序列保持不变。
    // 每个命令段还需分别通过 P1 至 P4 校验。
    assert.equal(verifyRewrite(CD_CARGO, CD_RTK_CARGO), undefined);
    // 动到没被改写的那一段 → 拒（点名第几段）。
    assert.equal(
      verifyRewrite(CD_CARGO, "cd /other && rtk cargo test"),
      "segment 0: not-rtk-prefixed",
    );
    // 换掉分隔符 → 拒（连接语义变了）。
    assert.equal(verifyRewrite(CD_CARGO, "cd /tmp ; rtk cargo test"), "separator-changed");
    // 段数变了（多一段 / 少一段）→ 拒。
    assert.equal(verifyRewrite(CD_CARGO, RTK_CARGO_TEST), "not-segmentable");
    assert.equal(verifyRewrite(CD_CARGO, `${CD_RTK_CARGO} && rtk ls`), "not-segmentable");
  });

  it("段本身已经是 rtk 形态时不再接受二次前插", () => {
    // 整条命令的首词可能是复合命令的第一段，不能据此识别后续段是否已是 rtk 形态。
    // 已带 rtk 前缀的命令再次前插会形成重复前缀，由段级判据拒绝。
    assert.equal(
      verifyRewrite("cd a && rtk cargo test", "cd a && rtk rtk cargo test"),
      "segment 1: already-rtk",
    );
    assert.equal(verifyRewrite(RTK_CARGO_TEST, `rtk ${RTK_CARGO_TEST}`), "already-rtk");
  });

  it("每一段都必须自己通过 P1~P4", () => {
    // 第二段被塌缩成非前插形态（`npm run lint` → `lint`）→ 拒，且点名段号。
    assert.equal(
      verifyRewrite("cd a && npm run lint", "cd a && rtk lint"),
      "segment 1: script-runner-stripped",
    );
    // 第一段被前插 rtk、第二段原样：合法。
    assert.equal(
      verifyRewrite("cargo test && echo done", "rtk cargo test && echo done"),
      undefined,
    );
    // 管道同形。
    assert.equal(verifyRewrite("cargo test | tail -5", "rtk cargo test | tail -5"), undefined);
    // 改写结果改变工具名或参数结构时，即使文本仍有部分重合，也应按非纯前缀改写拒绝。
    assert.equal(
      verifyRewrite("cargo test | cat f", "rtk cargo test | rtk read f"),
      "segment 1: not-a-suffix",
    );
    // 第二段纯前插同样合法（`tail -5` → `rtk tail -5` 只是多了前缀，语义没被换掉）。
    assert.equal(verifyRewrite("cargo test | tail -5", "rtk cargo test | rtk tail -5"), undefined);
  });

  it("rtk 开头通过 P1", () => {
    assert.equal(verifyRewrite(CARGO_TEST, RTK_CARGO_TEST), undefined);
  });
});

describe("P2 rest 非空", () => {
  it("只有 rtk 或 rtk 后纯空白则拒", () => {
    assert.equal(verifyRewrite(CARGO_TEST, "rtk "), "empty-rest");
    assert.equal(verifyRewrite(CARGO_TEST, "rtk    "), "empty-rest");
  });
});

describe("P3 只许剥前缀", () => {
  it("剥 wrapper 通过", () => {
    assert.equal(verifyRewrite("python -m pytest -q", "rtk pytest -q"), undefined);
    assert.equal(verifyRewrite("python3 -m pytest", "rtk pytest"), undefined);
    assert.equal(verifyRewrite("npx tsc --noEmit", "rtk tsc --noEmit"), undefined);
    assert.equal(verifyRewrite("bundle exec rspec", "rtk rspec"), undefined);
    assert.equal(verifyRewrite("cargo build", "rtk cargo build"), undefined);
    // 前插 pnpm：剥掉的前缀为空串，P4 不适用。
    assert.equal(verifyRewrite("pnpm run build", "rtk pnpm run build"), undefined);
  });

  it("增删参数则拒", () => {
    assert.equal(verifyRewrite("cat f", "rtk read f"), NOT_A_SUFFIX);
    assert.equal(verifyRewrite("head -3 f", "rtk read f --head-lines 3"), NOT_A_SUFFIX);
    assert.equal(verifyRewrite("tail -3 f", "rtk read f --tail-lines 3"), NOT_A_SUFFIX);
    assert.equal(
      verifyRewrite("eslint src --format json", "rtk lint src --format json"),
      NOT_A_SUFFIX,
    );
    assert.equal(verifyRewrite("biome check .", "rtk lint check ."), NOT_A_SUFFIX);
  });

  it("改写把尾部参数删掉时拒（判据必须是后缀，不是包含）", () => {
    // 后缀匹配需要保留完整参数边界；宽泛的包含判断可能放行删除尾部参数后的命令。
    assert.equal(verifyRewrite("cargo build extra", "rtk build"), NOT_A_SUFFIX);
  });

  it("词边界：工具名被换掉、参数逐字符相同则拒", () => {
    // 参数未变但工具名发生变化时，仍需通过词边界和后缀结构判断；仅比较参数文本不能识别工具名替换。
    assert.equal(verifyRewrite("eslint src", "rtk lint src"), NOT_A_SUFFIX);
  });

  it("词边界反例：前缀确实以空白结尾则放行", () => {
    // `pnpm exec` 作为透明执行前缀被移除时，后续工具名和参数应保持不变。
    assert.equal(verifyRewrite("pnpm exec tsc --noEmit", "rtk tsc --noEmit"), undefined);
  });

  it("原命令前导空白被容忍", () => {
    assert.equal(verifyRewrite("   cargo test", RTK_CARGO_TEST), undefined);
  });
});

describe("P4 被剥前缀不得含脚本运行词", () => {
  it("npm run 脚本被塌缩则拒（最危险的官方坏改写）", () => {
    // 脚本运行入口被替换为具体工具命令后，原脚本可能不再执行；退出码不能证明原脚本成功。
    assert.equal(verifyRewrite("npm run lint", "rtk lint"), SCRIPT_STRIPPED);
    assert.equal(verifyRewrite("pnpm run test", "rtk test"), SCRIPT_STRIPPED);
    assert.equal(verifyRewrite("yarn run-script build", "rtk build"), SCRIPT_STRIPPED);
    assert.equal(verifyRewrite("bun run dev", "rtk dev"), SCRIPT_STRIPPED);
  });

  it("白名单 wrapper 含 run 词时放行（uv run）", () => {
    assert.equal(verifyRewrite(UV_RUN_CARGO_TEST, RTK_CARGO_TEST), undefined);
  });

  it("白名单不影响不含 run 词的具名 wrapper（bin/）", () => {
    // 不含脚本运行词的具名包装器不应被脚本入口规则拒绝；该用例独立覆盖包装器放行条件。
    assert.equal(verifyRewrite("bin/rspec spec", "rtk rspec spec"), undefined);
  });

  it("前插式改写没有剥前缀则放行", () => {
    assert.equal(verifyRewrite("npm run build", "rtk npm run build"), undefined);
  });
});

describe("判据次序", () => {
  it("P1 先于 P3（不前缀就绝不看后缀）", () => {
    assert.equal(verifyRewrite(UV_RUN_CARGO_TEST, "rtk uv run cargo test "), undefined);
  });

  it("空改写走 P1（缺尾随空白就不是 rtk 前缀）", () => {
    assert.equal(verifyRewrite("x", "rtk"), NOT_PREFIXED);
  });
});
