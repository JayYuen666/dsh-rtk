// test/project-scope.test.ts —— 项目范围解析、路径收敛、命令脱敏与 SQLite 谓词。
//
// 这里只测纯函数；真实 SQLite 的项目过滤在 `rtk-ledger.test.ts` 用临时库覆盖。
// 脱敏断言不依赖被测实现输出的具体用户名，而是同时钉死“不出现真实主目录/绝对前缀”。
import { homedir } from "node:os";
import path from "node:path";

import { describe, it } from "vitest";
import assert from "node:assert/strict";

import {
  homeRelativeSuffix,
  normalizeScopePath,
  projectDisplayPath,
  projectPathFilter,
  RECENT_COMMAND_LIMIT,
  redactCommand,
  relativeProjectPath,
  resolveProjectScope,
  shortProjectPath,
  truncateCommand,
} from "../lib/project-scope.ts";

const HOME = homedir();
const POSIX_HOME = "/Users/alice";
const ROOT = "/Users/alice/dev/dsh-rtk";
const OTHER_PROJECT = "<other-project>";
const SIBLING_RELATIVE_PATH = "../sibling";
const WINDOWS_REPO = "C:/Users/alice/repo";
const UNC_REPO = "//server/share/repo";

describe("resolveProjectScope", () => {
  it("去除首尾空白并从末段取工程名", () => {
    assert.deepEqual(resolveProjectScope(`  ${ROOT}  `), {
      status: "ready",
      root: ROOT,
      name: "dsh-rtk",
    });
  });

  it("根目录和点目录的工程名使用稳定占位", () => {
    assert.equal(resolveProjectScope("/").status, "ready");
    assert.equal((resolveProjectScope("/") as { name: string }).name, "project");
    assert.equal((resolveProjectScope("..") as { name: string }).name, "project");
  });

  it.each([
    ["空字符串", ""],
    ["只有空白", "   "],
    ["undefined", undefined],
    ["null", null],
    ["数字", 42],
    ["对象", { directory: ROOT }],
  ])("%s 时返回确定的不可用原因", (_name, value) => {
    assert.deepEqual(resolveProjectScope(value), {
      status: "unavailable",
      reason: "working-directory-unavailable",
    });
  });
});

describe("relativeProjectPath", () => {
  it("项目根本身显示为点，嵌套路径相对根展示", () => {
    assert.equal(relativeProjectPath(ROOT, ROOT), ".");
    assert.equal(relativeProjectPath(`${ROOT}/src/lib/a.ts`, ROOT), "src/lib/a.ts");
  });

  it("兼容尾部斜杠和 Windows 分隔符", () => {
    assert.equal(relativeProjectPath(`${ROOT}/src/a.ts`, `${ROOT}/`), "src/a.ts");
    assert.equal(
      relativeProjectPath(String.raw`C:\dev\dsh-rtk\src\a.ts`, String.raw`C:\dev\dsh-rtk`),
      "src/a.ts",
    );
  });

  it("项目外的同级、上级和跨盘路径不回退为绝对路径或 .. 逃逸", () => {
    assert.equal(relativeProjectPath("/Users/alice/other", ROOT), OTHER_PROJECT);
    assert.equal(relativeProjectPath("/tmp/outside", ROOT), OTHER_PROJECT);
    assert.equal(relativeProjectPath(SIBLING_RELATIVE_PATH, ROOT), OTHER_PROJECT);
    assert.equal(relativeProjectPath("C:/other", "/root"), OTHER_PROJECT);
  });

  it("相对路径原样保留；空路径收敛为空串，由响应映射省略可选位置", () => {
    assert.equal(relativeProjectPath("src/a.ts", ROOT), "src/a.ts");
    assert.equal(relativeProjectPath("", ROOT), "");
    assert.equal(relativeProjectPath(null, ROOT), "");
    assert.equal(relativeProjectPath(undefined, ROOT), "");
    assert.equal(projectDisplayPath("", ROOT), "");
  });

  it("没有项目根时使用末两级展示，不输出完整绝对路径", () => {
    assert.equal(relativeProjectPath("/srv/web/src/a.ts"), "src/a.ts");
    assert.equal(relativeProjectPath(HOME), "<home>");
    assert.equal(relativeProjectPath(`${HOME}/dsh-rtk`), "<home>/dsh-rtk");
  });
});

describe("shortProjectPath", () => {
  it("最多保留末两级路径，根目录和空值使用占位", () => {
    assert.equal(shortProjectPath("/a/b/c/d"), "c/d");
    assert.equal(shortProjectPath("/srv/web"), "srv/web");
    assert.equal(shortProjectPath("/"), "<project>");
    assert.equal(shortProjectPath(""), "");
    assert.equal(shortProjectPath(null), "");
  });

  it("相对逃逸路径不保留上级目录", () => {
    assert.equal(shortProjectPath(SIBLING_RELATIVE_PATH), OTHER_PROJECT);
  });

  it("主目录本身和一级子目录不泄露用户名；更深路径保留末两级", () => {
    assert.equal(shortProjectPath(HOME), "<home>");
    assert.equal(shortProjectPath(`${HOME}/dsh-rtk`), "<home>/dsh-rtk");
    assert.equal(shortProjectPath(`${HOME}/dev/dsh-rtk`), "dev/dsh-rtk");
    assert.equal(shortProjectPath(`${HOME}\\dev\\dsh-rtk`), "dev/dsh-rtk");
  });
});

describe("redactCommand", () => {
  it("把当前项目绝对前缀收敛为相对路径", () => {
    assert.equal(redactCommand(`rtk inspect ${ROOT}/src/a.ts`, ROOT), "rtk inspect ./src/a.ts");
  });

  it("覆盖引号路径、等号赋值、命令起始和常见主目录变量", () => {
    const cases: readonly (readonly [string, string])[] = [
      [`cd "${ROOT}/src"`, `cd "./src"`],
      [`cd '${ROOT}/src'`, `cd './src'`],
      [`--config=${ROOT}/config.json`, "--config=./config.json"],
      [`${ROOT}/bin/rtk gain`, "./bin/rtk gain"],
      [`cd ${HOME}/private`, "cd <home>/private"],
      [`export DIR=$HOME/private`, "export DIR=<home>/private"],
      [`cd ~/private`, "cd <home>/private"],
      [`/opt/rtk/bin/rtk gain`, "<path> gain"],
      [`"/opt/rtk/bin/rtk" gain`, `"<path>" gain`],
      [`'/usr/local/bin/rtk'`, `'<path>'`],
      [`--root=/opt/rtk`, "--root=<path>"],
      [`cd "src/a.ts"`, `cd "src/a.ts"`],
      [`rtk /tmp/outside`, `rtk <path>`],
    ];
    for (const [input, expected] of cases) {
      assert.equal(redactCommand(input, ROOT), expected);
    }
    assert.equal(redactCommand("rtk /tmp/x", "/"), "rtk <path>");
  });

  it("不重写相对路径；空值返回空串", () => {
    assert.equal(redactCommand("rtk inspect src/a.ts", ROOT), "rtk inspect src/a.ts");
    assert.equal(redactCommand("../sibling/script.sh", ROOT), "../sibling/script.sh");
    assert.equal(redactCommand(null, ROOT), "");
    assert.equal(redactCommand(undefined, ROOT), "");
  });

  it("脱敏结果不包含真实主目录、项目绝对前缀或未脱敏的外部绝对路径", () => {
    const command = [
      `cd "${ROOT}/src"`,
      `rtk run --path=${HOME}/secret`,
      "/usr/local/bin/tool /etc/passwd",
    ].join(" && ");
    const redacted = redactCommand(command, ROOT);
    assert.ok(!redacted.includes(ROOT));
    assert.ok(!redacted.includes(HOME));
    assert.ok(!redacted.includes("/etc/passwd"));
    assert.ok(!/\/Users\/[^/\s"']+/u.test(redacted));
    assert.match(redacted, /<home>\/secret/u);
    assert.match(redacted, /<path>(?:\s|<)/u);
  });
});

describe("truncateCommand", () => {
  it(`按码点截到 ${RECENT_COMMAND_LIMIT} 个字符并加省略号`, () => {
    const exact = "a".repeat(RECENT_COMMAND_LIMIT);
    const longer = `${exact}b`;
    assert.equal(truncateCommand(exact), exact);
    assert.equal(truncateCommand(longer), `${exact}…`);
    assert.equal(truncateCommand("😀".repeat(50)), `${"😀".repeat(RECENT_COMMAND_LIMIT)}…`);
  });
});

describe("projectPathFilter", () => {
  it("空项目根返回 undefined；根目录规范化为 /", () => {
    assert.equal(projectPathFilter("project_path", undefined), undefined);
    assert.equal(projectPathFilter("project_path", ""), undefined);
    const root = projectPathFilter("project_path", "///");
    assert.ok(root);
    assert.equal(root.params[0], "/");
    assert.equal(root.params[2], "/*");
  });

  it("同时生成精确匹配和 POSIX/Windows 子路径 GLOB 前缀", () => {
    const windowsRoot = ROOT.replaceAll("/", "\\");
    const filter = projectPathFilter("project_path", `${ROOT}/`);
    assert.ok(filter);
    assert.equal(filter.clause.includes("project_path = ?"), true);
    assert.equal(filter.clause.includes("GLOB ?"), true);
    assert.equal(filter.clause.includes("ESCAPE"), false);
    assert.equal(filter.params.length, 6);
    assert.equal(filter.params[0], ROOT);
    assert.equal(filter.params[1], windowsRoot);
    assert.equal(filter.params[2], `${ROOT}/*`);
    assert.equal(filter.params[3], `${ROOT}\\*`);
    assert.equal(filter.params[4], `${windowsRoot}/*`);
    assert.equal(filter.params[5], `${windowsRoot}\\*`);
  });

  it("用字符类转义 GLOB 通配符和字符类", () => {
    const root = "/tmp/a*b?[c]";
    const filter = projectPathFilter("project_path", root);
    assert.ok(filter);
    assert.equal(filter.params[2], "/tmp/a[*]b[?][[]c[]]/*");
  });

  it("保留 Windows 盘符和反斜杠根路径", () => {
    const windowsRoot = String.raw`C:\Users\alice\repo`;
    const filter = projectPathFilter("project_path", windowsRoot);
    assert.ok(filter);
    assert.ok(filter.params.includes(windowsRoot));
    assert.ok(filter.params.some((value) => value.endsWith(String.raw`C:\Users\alice\repo\*`)));
    assert.ok(filter.params.some((value) => value.includes("C:/Users/alice/repo/*")));
  });
});

describe("路径边界", () => {
  it("path.posix 对 Windows 盘符的判断与插件收敛一致", () => {
    assert.equal(path.posix.isAbsolute("C:/repo"), false);
    assert.equal(relativeProjectPath("C:/repo/child", "C:/repo"), "child");
    assert.equal(relativeProjectPath("D:/other", "C:/repo"), OTHER_PROJECT);
  });
});

// 期望值按 Windows 路径语义独立写死：分隔符统一为 `/` 仅用于展示与匹配，
// 相对后缀保留子路径自身的大小写；项目外路径一律占位，不回退绝对路径。
describe("覆盖 Windows 反斜杠、盘符大小写、长路径与 UNC 归一化", () => {
  it("规范 POSIX 路径并保持非 Windows 标记", () => {
    assert.deepEqual(normalizeScopePath("/Users/Alice/repo"), {
      path: "/Users/Alice/repo",
      windows: false,
    });
  });

  it("反斜杠与混合分隔符统一为正斜杠，盘符路径识别为 Windows", () => {
    assert.equal(normalizeScopePath(String.raw`C:\Users\alice\repo`).path, WINDOWS_REPO);
    assert.equal(normalizeScopePath(String.raw`C:/Users\alice/repo`).path, WINDOWS_REPO);
    assert.equal(normalizeScopePath(String.raw`C:\Users\alice\repo`).windows, true);
  });

  it("保留盘符相对路径、裸 UNC 权威与当前目录的规范化结果", () => {
    assert.equal(normalizeScopePath("C:foo").path, "C:foo");
    assert.equal(normalizeScopePath("//server/share").path, "//server/share");
    assert.equal(normalizeScopePath(".").path, ".");
  });

  it("剥离 Windows 长路径前缀；UNC 长路径补回前导双分隔符", () => {
    assert.equal(normalizeScopePath(String.raw`\\?\C:\Users\alice\repo`).path, WINDOWS_REPO);
    assert.equal(normalizeScopePath(String.raw`\\?\UNC\server\share\repo`).path, UNC_REPO);
    assert.equal(normalizeScopePath(String.raw`\\server\share\repo`).path, UNC_REPO);
    assert.equal(normalizeScopePath(String.raw`\\?\UNC\server\share\repo`).windows, true);
  });

  it("解析 . 与 ..，且不把盘符后的目录段误当成 POSIX 根", () => {
    assert.equal(
      normalizeScopePath("C:/Users/alice/repo/./src/../a.ts").path,
      "C:/Users/alice/repo/a.ts",
    );
    assert.equal(normalizeScopePath("src/../a.ts").path, "a.ts");
    assert.equal(normalizeScopePath(SIBLING_RELATIVE_PATH).path, SIBLING_RELATIVE_PATH);
    assert.equal(normalizeScopePath("C:\\").path, "C:/");
  });

  it("忽略 Windows 盘符与目录大小写，后缀保留原始大小写", () => {
    assert.equal(
      relativeProjectPath(
        String.raw`C:\Users\Alice\Repo\Src\A.TS`,
        String.raw`c:\users\alice\repo`,
      ),
      "Src/A.TS",
    );
    assert.equal(
      relativeProjectPath("C:/Users/alice/repo/src/a.ts", "C:\\Users\\alice\\repo\\"),
      "src/a.ts",
    );
    assert.equal(relativeProjectPath(WINDOWS_REPO, WINDOWS_REPO), ".");
  });

  it("在 Windows 主目录形态下忽略大小写并返回相对段", () => {
    assert.deepEqual(homeRelativeSuffix("C:/Users/Alice/Repo/Src", "C:/Users/alice"), [
      "Repo",
      "Src",
    ]);
    assert.deepEqual(homeRelativeSuffix("C:/Users/Alice/Repo/Src", "C:/Users/alice/repo"), ["Src"]);
    assert.equal(homeRelativeSuffix("C:/Other/Repo", "C:/Users/alice"), null);
  });

  it("在 POSIX 主目录形态下按大小写敏感比较并覆盖短路径与不匹配", () => {
    assert.deepEqual(homeRelativeSuffix(`${POSIX_HOME}/dev/dsh-rtk`, POSIX_HOME), [
      "dev",
      "dsh-rtk",
    ]);
    assert.deepEqual(homeRelativeSuffix(POSIX_HOME, POSIX_HOME), []);
    assert.equal(homeRelativeSuffix(`${POSIX_HOME}/dev`, "/Users/bob"), null);
    assert.equal(homeRelativeSuffix("/srv", POSIX_HOME), null);
  });

  it("根或子路径带长路径前缀时仍能得到相对后缀", () => {
    assert.equal(
      relativeProjectPath(String.raw`\\?\C:\Users\alice\repo\src\a.ts`, WINDOWS_REPO),
      "src/a.ts",
    );
    assert.equal(
      relativeProjectPath(
        String.raw`C:\Users\alice\repo\src\a.ts`,
        String.raw`\\?\C:\Users\alice\repo`,
      ),
      "src/a.ts",
    );
  });

  it("保留 UNC 根与 UNC 子路径后缀（含混合分隔符）", () => {
    assert.equal(
      relativeProjectPath(String.raw`\\server\share\repo\src\a.ts`, UNC_REPO),
      "src/a.ts",
    );
    assert.equal(
      relativeProjectPath("//server/share/repo/src/a.ts", String.raw`\\server\share\repo`),
      "src/a.ts",
    );
    assert.equal(
      relativeProjectPath(
        String.raw`\\?\UNC\server\share\repo\src\a.ts`,
        String.raw`\\server\share\repo`,
      ),
      "src/a.ts",
    );
  });

  it("跨盘符、跨目录与上级逃逸都收敛为占位，不泄漏盘符或绝对路径", () => {
    const cases: readonly (readonly [string, string])[] = [
      [String.raw`D:\other\a.ts`, String.raw`C:\Users\alice\repo`],
      [String.raw`C:\Users\bob\repo\a.ts`, String.raw`C:\Users\alice\repo`],
      [String.raw`C:\Users\alice\other\a.ts`, String.raw`C:\Users\alice\repo`],
      ["../sibling/a.ts", WINDOWS_REPO],
    ];
    for (const [child, root] of cases) {
      const result = relativeProjectPath(child, root);
      assert.equal(result, OTHER_PROJECT);
      assert.ok(!result.includes("C:"), `占位结果泄漏盘符：${result}`);
      assert.ok(!result.includes("Users"), `占位结果泄漏目录：${result}`);
    }
  });

  it("根目录名不包含 Windows 盘符或长路径前缀", () => {
    assert.equal(
      (resolveProjectScope(String.raw`C:\Users\alice\repo`) as { name: string }).name,
      "repo",
    );
    assert.equal((resolveProjectScope("\\\\?\\C:\\") as { name: string }).name, "project");
  });

  it("无项目根时，深层 Windows 路径的末两级不含盘符", () => {
    assert.equal(shortProjectPath(String.raw`C:\Users\alice\dev\repo`), "dev/repo");
  });

  it("命令中的反斜杠项目前缀按分隔符和大小写收敛，保留相对后缀字节", () => {
    assert.equal(
      redactCommand(
        String.raw`rtk inspect C:\Users\alice\repo\src\a.ts`,
        String.raw`C:\Users\alice\repo`,
      ),
      String.raw`rtk inspect .\src\a.ts`,
    );
    assert.equal(
      redactCommand(String.raw`cd "C:\Users\Alice\Repo\src"`, "c:/users/alice/repo"),
      String.raw`cd ".\src"`,
    );
    // 混合分隔符：根用正斜杠，命令里的段间分隔是反斜杠。
    assert.equal(
      redactCommand(String.raw`cd C:\Users\alice\repo\src`, WINDOWS_REPO),
      String.raw`cd .\src`,
    );
    // 相对项目根同样只收敛根段，保留其后的相对路径。
    assert.equal(redactCommand("rtk run repo/src/a.ts", "repo"), "rtk run ./src/a.ts");
    // 裸盘符不是可安全收敛的目录前缀，命令保持原样。
    assert.equal(redactCommand("rtk C:foo", "C:"), "rtk C:foo");
  });

  it("长路径前缀与 UNC 项目根同样能从命令中收敛", () => {
    assert.equal(
      redactCommand(
        String.raw`rtk run \\?\C:\Users\alice\repo\bin\rtk`,
        String.raw`C:\Users\alice\repo`,
      ),
      String.raw`rtk run .\bin\rtk`,
    );
    assert.equal(
      redactCommand(
        String.raw`rtk inspect \\server\share\repo\src\a.ts`,
        String.raw`\\server\share\repo`,
      ),
      String.raw`rtk inspect .\src\a.ts`,
    );
  });

  it("项目外的 Windows 绝对路径整体脱敏为 <path>", () => {
    assert.equal(
      redactCommand(String.raw`rtk C:\Windows\system32\cmd.exe`, String.raw`C:\Users\alice\repo`),
      "rtk <path>",
    );
  });

  it("生成 GLOB 谓词时剥离长路径前缀，并为盘符大小写各生成精确与前缀模式", () => {
    const filter = projectPathFilter("project_path", String.raw`\\?\C:\Users\alice\repo`);
    assert.ok(filter);
    // 两种盘符大小写 ×（POSIX/反斜杠精确值 2 枚 + 两种分隔符 GLOB 4 枚）。
    assert.equal(filter.params.length, 12);
    assert.ok(filter.params.includes(String.raw`C:\Users\alice\repo`));
    assert.ok(filter.params.includes(String.raw`c:\Users\alice\repo`));
    assert.ok(filter.params.some((value) => value.endsWith(String.raw`C:\Users\alice\repo\*`)));
    assert.ok(filter.params.some((value) => value.endsWith(String.raw`c:\Users\alice\repo\*`)));
    assert.ok(
      filter.params.every((value) => !value.includes("?")),
      "长路径前缀的问号不应作为字面段残留在 GLOB 基串里",
    );
  });

  it("小写盘符根生成大写权威形式的精确值与 GLOB 参数", () => {
    const filter = projectPathFilter("project_path", "c:/Users/alice/repo");
    assert.ok(filter);
    assert.ok(filter.params.includes(String.raw`C:\Users\alice\repo`));
    assert.ok(filter.params.includes(String.raw`C:\Users\alice\repo\*`));
  });

  it("为 UNC 根生成正斜杠与反斜杠两套精确值和 GLOB 前缀", () => {
    const filter = projectPathFilter("project_path", String.raw`\\server\share\repo`);
    assert.ok(filter);
    assert.ok(filter.params.includes(String.raw`\\server\share\repo`));
    assert.ok(filter.params.includes(UNC_REPO));
    assert.ok(filter.params.some((value) => value.endsWith(String.raw`\\server\share\repo\*`)));
    assert.ok(filter.params.some((value) => value.endsWith("//server/share/repo/*")));
  });

  it("验证 POSIX 根保持六枚谓词，不做 Windows 盘符大小写枚举", () => {
    const filter = projectPathFilter("project_path", "/Users/alice/repo");
    assert.ok(filter);
    assert.equal(filter.params.length, 6);
    assert.deepEqual(filter.params.slice(0, 2), [
      "/Users/alice/repo",
      String.raw`\Users\alice\repo`,
    ]);
  });
});
