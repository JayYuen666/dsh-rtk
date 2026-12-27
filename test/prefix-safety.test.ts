// prefix-safety 测试覆盖复合命令、详情参数、递归与空命令等结构拒绝规则，
// 以及不同平台的 PATH 候选和可执行文件判定。
// win32 后缀分支通过 platform 参数注入；不可执行文件通过临时目录权限构造。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { splitCommand } from "../lib/command-segments.ts";
import {
  structuralReject,
  findOnPath,
  executableOf,
  pipeStructuralReject,
} from "../lib/prefix-safety.ts";

/** 两个原因串提到模块级：同一字面量在断言里出现多次，`sonarjs(no-duplicate-string)` 会判红。 */
const DETAIL_REJECT = "detail-flag";
const ALREADY_RTK = "already-rtk";

/** 造一个只含给定文件（名字 + 权限位）的临时目录，返回它的绝对路径。 */
function makeBinDir(files: { name: string; mode: number }[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "rtk-path-"));
  for (const file of files) {
    const full = path.join(dir, file.name);
    writeFileSync(full, "");
    chmodSync(full, file.mode);
  }
  return dir;
}

/** 模块加载时的宿主平台；缺省可执行策略固定使用该值，不随后续测试修改 process.platform。 */
const LOAD_TIME_PLATFORM: NodeJS.Platform = process.platform;

/** 在临时 PATH 上跑一段断言，跑完（含抛错）把 PATH 还原。 */
function withPath<Result>(dir: string, run: () => Result): Result {
  const savedPath = process.env["PATH"];
  process.env["PATH"] = dir;
  try {
    return run();
  } finally {
    process.env["PATH"] = savedPath;
  }
}

describe("structuralReject 复合命令", () => {
  it("可逐段拆分的复合命令放行（交给 rtk 逐段改写，方向修正）", () => {
    // 可拆分的复合命令逐段交给 rtk；承载输出的命令段被改写，其余段保持原样。
    // 逐段 deny、版本与改写结果校验由 rewrite-gate 和 rewrite-verify 负责。
    assert.equal(structuralReject("cd /tmp && cargo test"), undefined);
    assert.equal(structuralReject("cargo test; echo done"), undefined);
    assert.equal(structuralReject("cargo test | tee log"), undefined);
    assert.equal(structuralReject("cargo test\ncargo build"), undefined);
    assert.equal(structuralReject("cargo test 2>&1"), undefined);
  });

  it("拆不成独立段的构造仍拒（compound 的语义收窄到这一档）", () => {
    // 反引号 / 命令替换：改写其中一段等于改另一段的输入，边界不可证明。
    assert.equal(structuralReject("echo $(cargo test)"), "compound");
    assert.equal(structuralReject("echo `cargo test`"), "compound");
    // 重定向：写盘目标一变副作用就变了。
    assert.equal(structuralReject("cargo test > out.txt"), "compound");
    assert.equal(structuralReject("cargo test < in.txt"), "compound");
    assert.equal(structuralReject("cargo test &> out.txt"), "compound");
    // 后台执行与空段。
    assert.equal(structuralReject("cargo test &"), "compound");
    assert.equal(structuralReject("cd x &&"), "compound");
    assert.equal(structuralReject("&& cargo test"), "compound");
    // 引号不配对：连边界在哪都判不出来。
    assert.equal(structuralReject('cargo test "unterminated'), "compound");
  });

  it("双引号内的转义与命令替换", () => {
    // 双引号里 `\"` 是转义字符：`echo "a\"b && c"` 的 `&&` 仍在引号内。
    assert.equal(structuralReject(String.raw`echo "a\"b" && cargo test`), undefined);
    // 双引号里的 `$(...)` 与反引号仍然是命令替换：边界不可证明，整条拒。
    assert.equal(structuralReject('echo "start $(cargo test) end"'), "compound");
    assert.equal(structuralReject('echo "start `cargo test` end"'), "compound");
  });

  it("反斜杠转义的分隔符不是分隔符", () => {
    // `&&` 被转义之后是普通字符（`\&\&`），不该在这里切成两段。
    const ESCAPED = String.raw`echo a\&\&b && cargo test`;
    assert.equal(structuralReject(ESCAPED), undefined);
    assert.equal(splitCommand(ESCAPED)?.length, 2);
  });

  it("引号内的分隔符不算分隔符", () => {
    assert.equal(structuralReject('echo "a && b"'), undefined);
    assert.equal(structuralReject("echo 'a && b'"), undefined);
    assert.equal(structuralReject('cd "a b" && cargo test'), undefined);
  });

  it("普通命令放行", () => {
    assert.equal(structuralReject("cargo test"), undefined);
    assert.equal(structuralReject("python -m pytest -q"), undefined);
  });
});

describe("structuralReject 详情 flag", () => {
  // 这些参数会改变测试输出结构，属于结构拒绝范围；等号连接和空格分隔均纳入覆盖。
  const DETAIL_COMMANDS = [
    "cargo test -v",
    "cargo test -vv",
    "pytest --verbose",
    "cargo test -- --nocapture",
    "pytest --collect-only",
    "pytest --reporter=json",
    "pytest --tb=long",
    "pytest --capture=no",
    "vitest -s",
    "pytest -rA",
  ];

  it("逐条拒", () => {
    for (const command of DETAIL_COMMANDS) {
      assert.equal(structuralReject(command), DETAIL_REJECT, command);
    }
  });

  it("不在词边界的 -v 不算", () => {
    assert.equal(structuralReject("eslint --version"), undefined);
    assert.equal(structuralReject("cargo test -vx"), undefined);
  });
});

describe("structuralReject 防递归与空命令", () => {
  it("已 rtk 开头拒", () => {
    assert.equal(structuralReject("rtk cargo test"), ALREADY_RTK);
    assert.equal(structuralReject("  rtk vitest"), ALREADY_RTK);
  });

  it("空/纯空白拒", () => {
    assert.equal(structuralReject(""), "empty-command");
    assert.equal(structuralReject("   "), "empty-command");
  });

  it("rtkx 不算已 rtk", () => {
    assert.equal(structuralReject("rtkx foo"), undefined);
  });
});

describe("pipeStructuralReject", () => {
  it("详情 flag 与已 rtk 两条都拒", () => {
    assert.equal(pipeStructuralReject("cargo test -- --nocapture"), DETAIL_REJECT);
    assert.equal(pipeStructuralReject("pytest -vv"), DETAIL_REJECT);
    assert.equal(pipeStructuralReject("rtk cargo test"), ALREADY_RTK);
    assert.equal(pipeStructuralReject("  rtk vitest run"), ALREADY_RTK);
  });

  it("复合命令不拒：pipe 不执行命令，只处理输出", () => {
    // pipe 模式不启动原始命令，因此命令分隔和重定向不会改变待处理输出的来源。
    assert.equal(pipeStructuralReject("cd /tmp && cargo test"), undefined);
    assert.equal(pipeStructuralReject("cargo test | tee log"), undefined);
  });

  it("空命令不拒（交给 filter 查表判，这里不重复判）", () => {
    // 空输出不会命中过滤器；pipe 层不维护独立的空命令拒绝原因。
    assert.equal(pipeStructuralReject(""), undefined);
    assert.equal(pipeStructuralReject("   "), undefined);
  });

  it("普通命令放行", () => {
    assert.equal(pipeStructuralReject("cargo test"), undefined);
    assert.equal(pipeStructuralReject("pytest -q"), undefined);
  });
});

describe("findOnPath", () => {
  it("能找到当前测试运行时 node", () => {
    assert.ok(findOnPath("node") !== undefined);
  });

  it("不存在的 bin undefined", () => {
    assert.equal(findOnPath("definitely-not-a-rtk-binary-xyz"), undefined);
  });

  it("环境变量 PATH 为空 undefined", () => {
    withPath("", () => {
      assert.equal(findOnPath("node"), undefined);
    });
  });

  it("环境变量 PATH 整个缺席 undefined（不是空串那种）", () => {
    // 两级空值都要覆盖：`PATH` 未设置时读出来是 undefined，而 `?? ""` 那一格恰恰最容易写漏。
    const savedPath = process.env["PATH"];
    delete process.env["PATH"];
    try {
      assert.equal(findOnPath("node"), undefined);
    } finally {
      if (savedPath === undefined) {
        delete process.env["PATH"];
      } else {
        process.env["PATH"] = savedPath;
      }
    }
  });

  it("返回绝对路径", () => {
    const found = findOnPath("node");
    assert.ok(found !== undefined);
    assert.ok(path.isAbsolute(found));
  });

  // 可执行判定按平台区分：POSIX 检查执行位；win32 结合文件存在性、扩展名和 PATHEXT 候选。
  // 通过显式注入策略，同一测试进程可覆盖两类语义。
  it("同名文件没有可执行位时跳过（posix 档看 mode 位）", () => {
    // 显式传入 POSIX 策略，避免当前宿主平台使测试覆盖到另一套文件系统语义。
    const dir = makeBinDir([{ name: "fakebin", mode: 0o644 }]);
    try {
      withPath(dir, () => {
        assert.equal(findOnPath("fakebin", "linux", executableOf("linux")), undefined);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("win32 档不看执行位：文件存在即可（NTFS 没有 POSIX 执行位）", () => {
    // 显式传入 win32 策略；目标平台的候选命名与当前文件系统权限语义是两个独立参数。
    const dir = makeBinDir([{ name: "fakebin", mode: 0o644 }]);
    try {
      withPath(dir, () => {
        assert.equal(
          findOnPath("fakebin", "win32", executableOf("win32")),
          path.join(dir, "fakebin"),
        );
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("两条 policy 对不存在的路径都返回 false（statSync 抛错的兜底）", () => {
    // 路径不存在的兜底同时由两种平台策略执行，不依赖当前宿主的 PATH 或文件系统类型。
    const dir = mkdtempSync(path.join(tmpdir(), "rtk-missing-"));
    try {
      const missing = path.join(dir, "missing");
      assert.equal(executableOf("linux")(missing), false);
      assert.equal(executableOf("win32")(missing), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("缺省可执行策略钉在模块加载时的宿主上，不跟运行期改的平台值走", () => {
    // 缺省策略在模块加载时绑定宿主平台。process.platform 可被测试修改，因此不能在每次
    // findOnPath 调用时动态读取；期望值使用加载时平台生成，以兼容不同宿主 runner。
    const dir = makeBinDir([{ name: "fakebin", mode: 0o644 }]);
    const saved = process.platform;
    // 运行期切换为与加载时不同的平台，确保缺省绑定行为与动态读取实现可区分。
    const runtime: NodeJS.Platform = LOAD_TIME_PLATFORM === "win32" ? "linux" : "win32";
    try {
      Object.defineProperty(process, "platform", { value: runtime, configurable: true });
      const expected = executableOf(LOAD_TIME_PLATFORM)(path.join(dir, "fakebin"))
        ? path.join(dir, "fakebin")
        : undefined;
      withPath(dir, () => {
        assert.equal(
          findOnPath("fakebin"),
          expected,
          "缺省策略跟着运行期的 process.platform 走了：Windows runner 上 rtk 会被判成不可执行",
        );
      });
    } finally {
      Object.defineProperty(process, "platform", { value: saved, configurable: true });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // 同名目录不能作为可执行文件：X_OK 也允许目录通过，因此还必须检查 isFile。
  // 缺少文件类型判断会产生错误的 rtkPath 和版本探测结果，并使改写失败回退难以被发现。
  it("同名目录不算（目录也能过 X_OK，必须再判 isFile）", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rtk-path-"));
    try {
      mkdirSync(path.join(dir, "fakebin"), { recursive: true });
      withPath(dir, () => {
        assert.equal(findOnPath("fakebin"), undefined);
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("同一目录里既有同名目录又有可执行文件时，取文件那个", () => {
    // 「先命中目录就返回」与「跳过目录继续找」的区别：前者会让排在后面的真二进制永远找不到。
    const dir = makeBinDir([{ name: "fakebin", mode: 0o755 }]);
    try {
      // makeBinDir 写的 `fakebin` 是文件，占的正是同一个候选名；目录档另造一份在别的目录里，
      // 前一个 PATH 目录中是同名目录，后一个目录中是可执行文件。
      const shadowDir = mkdtempSync(path.join(tmpdir(), "rtk-path-dir-"));
      try {
        mkdirSync(path.join(shadowDir, "fakebin"), { recursive: true });
        withPath(`${shadowDir}${path.delimiter}${dir}`, () => {
          assert.equal(findOnPath("fakebin"), path.join(dir, "fakebin"));
        });
      } finally {
        rmSync(shadowDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("win32 平台按 .exe 后缀探测", () => {
    const dir = makeBinDir([{ name: "fakebin.exe", mode: 0o755 }]);
    try {
      withPath(dir, () => {
        assert.equal(findOnPath("fakebin", "win32"), path.join(dir, "fakebin.exe"));
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("win32 平台也接受裸名（PATHEXT 的最后一档）", () => {
    const dir = makeBinDir([{ name: "fakebin", mode: 0o755 }]);
    try {
      withPath(dir, () => {
        assert.equal(findOnPath("fakebin", "win32"), path.join(dir, "fakebin"));
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
