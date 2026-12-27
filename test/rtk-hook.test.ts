// lib/rtk-hook.ts 测试 Hook 配置、载荷形状、环境隔离和回执解析。
//
// 覆盖内容包括：pipeline 配置字段与内置规则、Bash 工具载荷字段、配置与数据库路径隔离，
// 以及无输出、非 JSON、字段缺失和空 stdout 等回执形态。
import { describe, it } from "vitest";
import assert from "node:assert/strict";

import { buildHookPayload, hookEnvOf, parseHookOutput, pipelineToml } from "../lib/rtk-hook.ts";

const BASH = "Bash";
const CARGO_BUILD = "cargo build";
const TWO_LINES = "line one\nline two";

describe("pipelineToml", () => {
  it("schema_version 在顶层、extends 在 [pipeline] 段下", () => {
    // 写顶层会被判 `E001 unknown section`，而 rc 仍是 0——诊断只落在 pipeline-status.json，
    // 会话里什么都看不到。所以这两行的位置是被测约定，不是风格。
    const toml = pipelineToml();
    const schemaAt = toml.indexOf("schema_version = 1");

    assert.notEqual(schemaAt, -1, "必须有 schema_version = 1");
    assert.ok(schemaAt < toml.indexOf("[pipeline]"), "schema_version 必须在任何段之前");
    assert.ok(
      toml.includes('[pipeline]\nextends = "rtk:posthook"'),
      "extends 必须在 [pipeline] 段下",
    );
  });

  it("自带一条 shell 规则，且 when 里排除 rtk 自己的命令", () => {
    // 内置规则显式排除 rtk 自身命令，避免对已经处理过的输出重复执行。
    const toml = pipelineToml();

    assert.ok(toml.includes("[[hook.after_tool.shell]]"), "必须自带 shell 规则");
    assert.ok(toml.includes('name = "dsh-clean"'), "规则名要具名：诊断与 gain 按它分账");
    assert.ok(toml.includes("is_rtk_command = false"), "必须排除 rtk 自己的命令");
  });

  it("链是 ansi + progress + dedup，且刻意不含 cap 与 base64-elide", () => {
    // cap：切段归本包的头尾窗口，两处都切会让省略量对不上、护栏还会看见两种省略标记。
    // base64-elide 会丢弃无法恢复的内容；当前 pipeline 不启用该处理，以保留原始文本。
    const toml = pipelineToml();
    const use = /use = \[(?<chain>.*)\]$/mu.exec(toml)?.groups?.["chain"] ?? "";

    assert.equal(use, '"ansi", "progress", "dedup"');
    assert.ok(!use.includes("cap"), "不该含 cap");
    assert.ok(!use.includes("base64-elide"), "不该含 base64-elide");
  });

  it("min_size 取 256 而不是出厂的 512", () => {
    // 插件前置字节阈值与 rtk pipeline 的 min_size 是两层独立门槛；较小的重复输出仍需能进入处理。
    assert.ok(pipelineToml().includes("min_size = 256"));
  });

  it("第一行写明是生成的：用户手改会在下一次调用被覆盖", () => {
    const first = pipelineToml().split("\n")[0] ?? "";

    assert.ok(first.includes("dsh-rtk"), "首行要标出来源");
    assert.ok(first.includes("覆盖"), "首行要写明改动会被覆盖");
  });
});

describe("buildHookPayload", () => {
  it("tool_name 是 Bash（小写会落到 Subject::Any，零输出）", () => {
    const payload = JSON.parse(buildHookPayload({ command: CARGO_BUILD, stdout: "x" })) as {
      readonly tool_name: string;
      readonly hook_event_name: string;
    };

    assert.equal(payload.tool_name, BASH);
    assert.equal(payload.hook_event_name, "PostToolUse");
  });

  it("命令与正文各就各位：tool_input.command / tool_response.stdout", () => {
    const payload = JSON.parse(buildHookPayload({ command: CARGO_BUILD, stdout: TWO_LINES })) as {
      readonly tool_input: { readonly command: string };
      readonly tool_response: { readonly stdout: string; readonly stderr: string };
    };

    assert.equal(payload.tool_input.command, CARGO_BUILD);
    assert.equal(payload.tool_response.stdout, TWO_LINES);
    // stderr 显式提供空字符串，使载荷字段完整，并明确当前 Hook 处理的是 stdout 正文。
    assert.equal(payload.tool_response.stderr, "");
  });

  it("中文与 emoji 原样进 JSON（不转义成 unicode 转义串）", () => {
    // JSON 序列化保留非 ASCII 字符；字节阈值按 UTF-8 字节计算，转义形式会改变载荷大小。
    const payload = buildHookPayload({ command: CARGO_BUILD, stdout: "构建失败 🚨" });

    assert.ok(payload.includes("构建失败 🚨"));
  });
});

describe("hookEnvOf", () => {
  const PATHS = {
    configDir: "/home/u/.dsh/rtk/config",
    home: "/home/u/.dsh/rtk/home",
    dbPath: "/home/u/.dsh/rtk/hook.db",
    recallDb: "/home/u/.dsh/rtk/recall.db",
  } as const;

  it("八个键各就各位", () => {
    assert.deepEqual(hookEnvOf(PATHS), {
      RTK_CONFIG_DIR: PATHS.configDir,
      RTK_DB_PATH: PATHS.dbPath,
      RTK_RECALL_DB: PATHS.recallDb,
      HOME: PATHS.home,
      USERPROFILE: PATHS.home,
      APPDATA: PATHS.home,
      LOCALAPPDATA: PATHS.home,
      RTK_TELEMETRY_DISABLED: "1",
    });
  });

  it("home / userprofile / appdata / localappdata 同值：POSIX 读 HOME，Windows 读另外三个", () => {
    const env = hookEnvOf(PATHS);

    assert.equal(env["HOME"], env["USERPROFILE"]);
    assert.equal(env["HOME"], env["APPDATA"]);
    assert.equal(env["HOME"], env["LOCALAPPDATA"]);
  });

  it("账本与取回库是两个不同的文件", () => {
    // 并进同一个会让 rtk 的 `commands` 表出现 `Bash cargo build` 这种不是用户命令的行，
    // Insights 的「按命令」表会把清洗流水算成命令。
    const env = hookEnvOf(PATHS);

    assert.notEqual(env["RTK_DB_PATH"], env["RTK_RECALL_DB"]);
  });

  it("不碰 PATH / 父进程变量：只交这八个键", () => {
    assert.equal(Object.keys(hookEnvOf(PATHS)).length, 8);
  });
});

/** 把一段清洗后的正文包成 `rtk hook claude` 的回执形状。 */
function wrapped(stdout: string): string {
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: { stdout } },
  });
}

describe("parseHookOutput", () => {
  const CLEANED = TWO_LINES;

  it("取回 updatedToolOutput.stdout", () => {
    assert.equal(parseHookOutput(wrapped(CLEANED)), CLEANED);
  });

  it("空 stdout 给 undefined：那是「没东西可改」，不是「压成了空」", () => {
    // 空 stdout 表示没有可替换内容，不能作为压缩成功结果返回，否则原输出可能被空内容覆盖。
    assert.equal(parseHookOutput(wrapped("")), undefined);
  });

  it("rtk 什么都不发（空串 / 纯空白）→ undefined", () => {
    assert.equal(parseHookOutput(""), undefined);
    assert.equal(parseHookOutput("  \n\t\n"), undefined);
  });

  it("不是 JSON（OSS 版没有引擎）→ undefined", () => {
    assert.equal(parseHookOutput("not json at all"), undefined);
  });

  it("JSON 但缺三级路径里的任何一级 → undefined", () => {
    for (const body of [
      {},
      { hookSpecificOutput: {} },
      { hookSpecificOutput: { updatedToolOutput: {} } },
      { hookSpecificOutput: { updatedToolOutput: { stdout: 42 } } },
    ]) {
      assert.equal(parseHookOutput(JSON.stringify(body)), undefined, JSON.stringify(body));
    }
  });

  it("数组不算对象（三层判空的守卫要挡住它）", () => {
    assert.equal(parseHookOutput(JSON.stringify([{ hookSpecificOutput: {} }])), undefined);
  });

  it("前后空白不影响解析（rtk 末尾带换行）", () => {
    assert.equal(parseHookOutput(`\n${wrapped(CLEANED)}\n`), CLEANED);
  });
});
