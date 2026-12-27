// lib/rewrite-gate.ts 单测：拒绝来源（结构 / 用户 / 内建表）+ workdir 三级真源。
//
// 拒绝层是「改写前」唯一的闸门：它先回答「这条命令该不该交给 rtk」，答案是否就原样执行。
// 判据次序有意义——结构判据不读盘，用户表是显式意图，内建表是证据表。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import path from "node:path";
import { resolveWorkdir, shouldSkipRewrite } from "../lib/rewrite-gate.ts";

/** 门禁的固定参数；用例只覆盖自己关心的那一位。 */
const BASE = { denyCommands: [] as readonly string[] };

/** 被大量复用的命令串与原因串：一处改名，全部断言跟着走。 */
const CARGO_TEST = "cargo test";
const DENY_TABLE = "deny-table";
/** 复合命令的两段样例：后半段命中拒绝表那一组反复用同一串。 */
const CD_PREFIX = "cd x && ";
const VITEST_RUN = "vitest run";
const GH_PR_VIEW = "gh pr view";
const HEADER_CWD = "/from/header";
/** ensure 的固定回答：多处用例共用一份，避免同一字面量散落多处被 no-duplicate-string 判红。 */
const FROM_ENSURE = "/from/ensure";

/** 回固定回答的 `ensure` 替身。 */
async function fromEnsure(): Promise<string> {
  return FROM_ENSURE;
}

/** 造一个带 `session.header.cwd` 的假 exec；`cwd` 故意收 unknown，以覆盖脏值。 */
function headerExec(cwd: unknown): { agent: unknown } {
  return { agent: { session: { header: { cwd } } } };
}

/** 简化调用：把 over 叠到 BASE 上。 */
function gate(command: string, over: Partial<typeof BASE> = {}): string | undefined {
  return shouldSkipRewrite(command, { ...BASE, ...over });
}

describe("结构判据", () => {
  it("空命令", () => {
    assert.equal(gate("   "), "empty-command");
  });

  it("已 rtk", () => {
    assert.equal(gate("rtk cargo test"), "already-rtk");
  });

  it("复合命令：可拆的放行、拆不开的拒", () => {
    // 可逐段拆分的交给 rtk 逐段改写（见 prefix-safety 的 splitCommand）。
    assert.equal(gate("cd /tmp && cargo test"), undefined);
    assert.equal(gate("cargo test | tee log"), undefined);
    // 拆不开的仍然整条拒：重定向 / 命令替换 / 后台。
    assert.equal(gate("cargo test > o.txt"), "compound");
    assert.equal(gate("echo $(cargo test)"), "compound");
    assert.equal(gate("cargo test &"), "compound");
  });

  it("复合命令：有一段能改就整条交出去（不能改的段由还原步骤收回原文）", () => {
    // 默认口径：这些命令族属于允许前缀改写的范围；本用例用 gate 返回 undefined 固定该口径。
    assert.equal(gate(`${CD_PREFIX}git diff`), undefined);
    assert.equal(gate(`${CD_PREFIX}git log`), undefined);
    assert.equal(gate(`${CD_PREFIX}cargo clippy`), undefined);
    assert.equal(gate(`${CD_PREFIX}ls`), undefined);
    assert.equal(gate(`${CD_PREFIX}find . -name x`), undefined);
    assert.equal(gate(`${CD_PREFIX}cargo test`), undefined);
    assert.equal(gate(`${CD_PREFIX}cargo build`), undefined);
  });

  it("详情 flag", () => {
    assert.equal(gate("cargo test -- --nocapture"), "detail-flag");
    assert.equal(gate("pytest -vv --tb=long"), "detail-flag");
  });

  it("普通命令放行", () => {
    assert.equal(gate(CARGO_TEST), undefined);
    assert.equal(gate("python -m pytest -q"), undefined);
  });
});

describe("用户拒绝前缀", () => {
  it("首词命中即拒", () => {
    assert.equal(gate(GH_PR_VIEW, { denyCommands: ["gh"] }), "user-deny");
  });

  it("只比首词，不比子串", () => {
    assert.equal(gate("git status", { denyCommands: ["gh"] }), undefined);
    assert.equal(gate("ghost foo", { denyCommands: ["gh"] }), undefined);
  });

  it("空表不拒", () => {
    assert.equal(gate(GH_PR_VIEW, { denyCommands: [] }), undefined);
  });
});

describe("内建拒绝表（只留结论会变错的那条）", () => {
  it("rtk 支持的命令一律放行：输出变短是缩略该做的事", () => {
    // 这些命令属于允许改写的统计和日志场景。输出变短是压缩目标，不构成拒绝理由；
    // 只有改写可能改变命令语义、结论或必要参数时才进入结构、用户或内建拒绝表。
    const SUPPORTED = [
      "git log --oneline -20",
      "git log -p",
      "git diff",
      "git diff HEAD~1 -- src/a.ts",
      "git diff --stat",
      "git show HEAD",
      "git show abc1234",
      "git show HEAD:src/a.ts",
      "ls",
      "ls -la",
      "find . -name x.ts",
      "grep -rn boot src",
      "rg boot src",
      "cargo clippy --all-targets",
    ];
    for (const command of SUPPORTED) {
      assert.equal(gate(command), undefined, command);
    }
  });

  it("aws 拒（退出码换含义：命令不存在时 127 变 1）", () => {
    assert.equal(gate("aws s3 ls"), DENY_TABLE);
    assert.equal(gate("aws ec2 describe-instances"), DENY_TABLE);
  });

  it("只比首词：`aws` 的拒绝不外溢到别的程序", () => {
    assert.equal(gate("awscli foo"), undefined);
    assert.equal(gate("git aws"), undefined);
  });

  it("显式保留的放行", () => {
    const KEPT = [
      "cargo build",
      "cargo check",
      "cargo test",
      "pytest -q",
      "ctest",
      "go test ./...",
      "go build ./...",
      "tsc --noEmit",
      "mypy src",
      "ruff check .",
      "prettier --check .",
      "docker ps",
      "kubectl get pods",
      "gh pr view",
      "terraform plan",
      "make build",
      "pnpm run build",
    ];
    for (const command of KEPT) {
      assert.equal(gate(command), undefined, command);
    }
  });
});

describe("vitest 5 命令", () => {
  it("当前 rtk 支持下限为 1.4.0，Vitest 命令不按主版本跳过", () => {
    assert.equal(gate(VITEST_RUN), undefined);
    assert.equal(gate("npx vitest run"), undefined);
    assert.equal(gate("pnpm test"), undefined);
  });
});

describe("resolveWorkdir", () => {
  it("宿主 workingDirectory.ensure 优先", async () => {
    const resolved = await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure);
    assert.equal(resolved, FROM_ENSURE);
  });

  it("ensure 抛错退 header", async () => {
    const resolved = await resolveWorkdir(headerExec(HEADER_CWD), () => {
      throw new Error("no service");
    });
    assert.equal(resolved, HEADER_CWD);
  });

  it("ensure 返回空串退 header", async () => {
    const resolved = await resolveWorkdir(headerExec(HEADER_CWD), async () => "");
    assert.equal(resolved, HEADER_CWD);
  });

  it("header 缺席落 process.cwd", async () => {
    // 用 Map 未命中表示工作目录服务没有返回值，同时避开无意义的 undefined 字面量。
    const none = new Map<string, string>();
    const miss = async (): Promise<string | undefined> => none.get("absent");
    assert.equal(await resolveWorkdir({}, miss), process.cwd());
    assert.equal(await resolveWorkdir({ agent: {} }, miss), process.cwd());
    assert.equal(await resolveWorkdir(headerExec(""), miss), process.cwd());
    assert.equal(await resolveWorkdir(headerExec(42), miss), process.cwd());
  });

  it("中间层形状不对也落 process.cwd（session 不是对象）", async () => {
    // 覆盖 session、header 和 agent 为非对象或空值的脏输入；运行时输入类型是 unknown。
    const none = new Map<string, string>();
    const miss = async (): Promise<string | undefined> => none.get("absent");
    assert.equal(await resolveWorkdir({ agent: { session: null } }, miss), process.cwd());
    assert.equal(await resolveWorkdir({ agent: { session: "x" } }, miss), process.cwd());
    assert.equal(
      await resolveWorkdir({ agent: { session: { header: null } } }, miss),
      process.cwd(),
    );
    assert.equal(await resolveWorkdir({ agent: null }, miss), process.cwd());
  });

  it("agent 缺席不调 ensure", async () => {
    let called = false;
    await resolveWorkdir({}, async () => {
      called = true;
      return "/x";
    });
    assert.equal(called, false);
  });

  // 下面四条钉的是「模型按调用传的 workdir」这一位：宿主 `tool-bash` 的 `resolveWorkdir(modelWorkdir,
  // sessionCwd)` 就是三支（缺席回会话 cwd / 绝对原样 / 相对拼在后面），插件算 cwd 时必须同口径，
  // 否则 `rtk rewrite` 会按另一个目录读取规则与账本。
  it("模型传绝对 workdir 时原样采用（压过会话 cwd）", async () => {
    const fromModel = await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, "/abs/repo");
    assert.equal(fromModel, "/abs/repo");
  });

  it("模型传相对 workdir 时拼在会话 cwd 之后", async () => {
    const fromModel = await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, "sub/dir");
    // 相对路径中的原始分隔符保持不变；双斜杠用例用于区分字符串拼接与路径规范化。
    assert.equal(fromModel, `/from/ensure${path.sep}sub/dir`);
  });

  it("相对 workdir 是原样追加，不做分隔符归一化", async () => {
    // 插件拼接的工作目录必须与宿主进程实际使用的字符串一致。path.join 和 path.resolve
    // 会规范化重复分隔符，因此使用双斜杠和尾分隔符固定原样追加语义。
    const withDouble = await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, "sub//dir");
    assert.equal(withDouble, `/from/ensure${path.sep}sub//dir`);
    const withTrailing = await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, "sub/");
    assert.equal(withTrailing, `/from/ensure${path.sep}sub/`);
  });

  it("模型没传或传了脏值时回会话 cwd（不在 cwd 上猜）", async () => {
    assert.equal(await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, undefined), FROM_ENSURE);
    assert.equal(await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, ""), FROM_ENSURE);
    assert.equal(await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, 42), FROM_ENSURE);
    assert.equal(await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, null), FROM_ENSURE);
    assert.equal(
      await resolveWorkdir(headerExec(HEADER_CWD), fromEnsure, { dir: "x" }),
      FROM_ENSURE,
    );
  });

  it("会话 cwd 全缺时相对 workdir 拼在 process.cwd 上", async () => {
    const miss = new Map<string, string>();
    const empty = async (): Promise<string | undefined> => miss.get("absent");
    const resolved = await resolveWorkdir({}, empty, "sub");
    assert.equal(resolved, `${process.cwd()}${path.sep}sub`);
  });
});
