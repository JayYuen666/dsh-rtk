// test/readme-parity.test.ts 覆盖中英 README 的结构对等、宿主窗口、发布版本、
// PTC 与 pipe 说明，以及配置字段统计和设置表字段范围。
//
// 结构比较标题层级、语言链接和固定头部；数字比较将文档中的字段总数、默认值字段数、
// volatile 字段数和部署级字段数与运行期 Config schema 对照。
import { readFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { Config as configSchema } from "../host.ts";

const pkgDir = path.join(import.meta.dirname, "..");

/** 英文主份与中文份。 */
const DOC_EN = "README.md";
const DOC_ZH = "README.zh-CN.md";

/** 视觉头的固定骨架：居中 logo 块打头；包名落在 HTML h1 上——头部没有 ATX 标题可判。
 *  包名从 package.json 当场实测（去掉 `@scope/`）：写死一份就等于「重命名包时这一处不会红」。 */
const HEAD_FIRST_LINE = '<p align="center">';

const manifest = JSON.parse(await readFile(path.join(pkgDir, "package.json"), "utf8")) as {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly engines?: Record<string, unknown>;
};

const { name: pkgName } = manifest;

/** 宿主支持窗口的单一来源；README 的 badge 与两条策略句都必须从它派生。 */
const ENGINES_DSH = typeof manifest.engines?.["dsh"] === "string" ? manifest.engines["dsh"] : "";
const PKG_SHORT_NAME =
  typeof pkgName === "string" ? pkgName.replace(/^@(?<scope>[^/]+)\//u, "") : "";
const HEAD_H1 = `<h1 align="center">${PKG_SHORT_NAME}</h1>`;

/** 顶部互链：语言徽章各指向另一语言，读者在任何一侧都能跳过去。 */
const CROSS_LINKS: readonly (readonly [string, string])[] = [
  [DOC_EN, "./README.zh-CN.md"],
  [DOC_ZH, "./README.md"],
];

/**
 * 取一份 Markdown 的标题层级序列（只取 `#` 的个数，不取标题文本）。
 * @param text - 文档全文
 * @returns 层级序列，如 `["#", "###", "###"]`
 */
function headingLevels(text: string): string[] {
  const levels: string[] = [];
  let fence: string | null = null;
  for (const line of text.split("\n")) {
    const marker = /^ {0,3}(?<fence>`{3,}|~{3,})/u.exec(line)?.groups?.["fence"] ?? "";
    if (fence === null) {
      if (marker === "") {
        const hash = /^(?<hash>#{1,6}) /u.exec(line)?.groups?.["hash"];
        if (hash !== undefined) {
          levels.push(hash);
        }
      } else {
        fence = marker;
      }
    } else if (marker === fence) {
      // 围栏代码块中的注释和示例标题不计入 Markdown 标题序列。
    }
  }
  return levels;
}

/**
 * 读一份发布文档：读不到时报的是文档检查那句话，而不是一句没有路径信息的 ENOENT。
 * @param file - 包根下的文件名
 * @returns 文档全文
 */
async function readDoc(file: string): Promise<string> {
  try {
    return await readFile(path.join(pkgDir, file), "utf8");
  } catch (error: unknown) {
    throw new Error(`发布文档检查读不到 ${file}（包根 ${pkgDir}）`, { cause: error });
  }
}

/**
 * 头部界限按文档自身结构取：首个二级标题之前的那一段。
 * @param text - 文档全文
 * @returns 头部文本
 */
function headOf(text: string): string {
  const lines = text.split("\n");
  const end = lines.findIndex((line) => line.startsWith("## "));
  return lines.slice(0, end === -1 ? lines.length : end).join("\n");
}

/**
 * 导出 Config 的字段总数与 volatile 数（宿主 settings.describe() 投影的就是后者）。
 *
 * Config 的运行期内省面缺失时显式报错，避免把解析失败误报成字段数为零。
 * @returns 三个计数
 */
function schemaShape(): { total: number; defaulted: number; volatile: number } {
  // type-escape: dict 是 Schema 的运行期内省面，公开类型不声明；读不到时要报内省 API 变了，而不是数出 0 个字段
  const { dict }: { dict?: unknown } = configSchema as unknown as { dict?: unknown };
  if (typeof dict !== "object" || dict === null) {
    throw new TypeError(
      "Config 上没有可读的 dict 内省面（宿主换了 API？）：README 的数字对等门读不到字段。",
    );
  }
  const fields = Object.values(dict as Record<string, { meta?: Record<string, unknown> }>);
  return {
    total: fields.length,
    // 带默认值的字段按 meta.default 是否存在统计；没有静态默认值的字段不计入该数。
    defaulted: fields.filter((field) => field.meta?.["default"] !== undefined).length,
    volatile: fields.filter((field) => field.meta?.["volatile"] === true).length,
  };
}

/**
 * README 的宿主支持窗口与 package.json 的 engines.dsh 同源。
 *
 * README 的宿主窗口和 badge 需与 package.json 同源；版本范围变化时要同步两份文档。
 */
describe("两份 README 的宿主支持窗口与 manifest 同源", () => {
  it("badge 与两份文档的窗口声明都取自 engines.dsh", async () => {
    assert.match(ENGINES_DSH, /^\^/u, "package.json 缺 engines.dsh：README 窗口门失去基准");
    const arms = ENGINES_DSH.split("||").map((arm) => arm.trim());
    // 当前支持窗口是单条 caret 范围；若恢复为多段并集，badge 编码和文档策略需要重新定义。
    assert.equal(arms.length, 1, `engines.dsh 现在是单条线，实际 ${arms.join(" || ")}`);
    // shields.io 静态 badge 的编码：`^` 是 %5E，字面连字符写成 `--`。
    const badgeRange = encodeURIComponent(arms[0] ?? "").replaceAll("-", "--");
    const [english, chinese] = await Promise.all([readDoc(DOC_EN), readDoc(DOC_ZH)]);
    const docs: readonly (readonly [string, string])[] = [
      [DOC_EN, english],
      [DOC_ZH, chinese],
    ];
    for (const [name, text] of docs) {
      assert.ok(
        text.includes(`badge/dsh-${badgeRange}-658EFF`),
        `${name} 的 dsh badge 没跟上 engines.dsh`,
      );
      // 宿主窗口与 peer 范围的策略说明需要包含当前版本范围。
      assert.ok(
        text.split(ENGINES_DSH).length - 1 >= 2,
        `${name} 里 ${ENGINES_DSH} 应出现至少两次（宿主窗口与 peer 各一次）`,
      );
      const ranges = Array.from(text.matchAll(/\^0\.\d+\.\d+-[\dA-Za-z.-]+/gu), (hit) => hit[0]);
      assert.deepStrictEqual(
        new Set(ranges),
        new Set(arms),
        `${name} 里还留着 engines.dsh 之外的支持窗口`,
      );
    }
  });
});

/** 当前发布版本必须在 CHANGELOG 里有对应标题。 */
describe("发布说明覆盖当前发布版本", () => {
  it("顶部有与 package.json version 对应的二级标题", async () => {
    const version = typeof manifest.version === "string" ? manifest.version : "";
    assert.match(version, /^\d+\.\d+\.\d+/u, "package.json 缺 version");
    const changelog = await readDoc("CHANGELOG.md");
    assert.ok(
      changelog.split(/\r?\n/u).includes(`## ${version}`),
      `CHANGELOG.md 缺 ## ${version} 段落：发布物会带着上一版的说明出去`,
    );
  });
});

describe("中英 README 结构对等", () => {
  it("骨架、头部与互链三处都对得上", async () => {
    const [english, chinese] = await Promise.all([readDoc(DOC_EN), readDoc(DOC_ZH)]);
    const docs: readonly (readonly [string, string])[] = [
      [DOC_EN, english],
      [DOC_ZH, chinese],
    ];
    for (const [name, text] of docs) {
      const lines = text.split("\n");
      assert.equal(
        lines[0],
        HEAD_FIRST_LINE,
        `${name} 的首行该是居中 logo 块，与兄弟仓的视觉头一致`,
      );
      const head = headOf(text);
      assert.ok(head.includes(HEAD_H1), `${name} 头部缺包名 h1`);
      const cross = CROSS_LINKS.find(([doc]) => doc === name)?.[1];
      assert.ok(cross !== undefined, `${name} 该有一条互链判据`);
      assert.ok(head.includes(`href="${cross}"`), `${name} 顶部缺指向 ${cross} 的语言徽章`);
    }
    assert.deepStrictEqual(
      headingLevels(chinese),
      headingLevels(english),
      "中文份的标题骨架与英文份不一致：一侧加了节而另一侧没跟上",
    );
    assert.ok(headingLevels(english).length > 1, "两份文档至少各该有一节");
  });

  it("两份 README 都说明 PTC 根下降级与 pipe 可用", async () => {
    const [english, chinese] = await Promise.all([readDoc(DOC_EN), readDoc(DOC_ZH)]);
    for (const [name, text] of [
      [DOC_EN, english],
      [DOC_ZH, chinese],
    ] as const) {
      assert.match(text, /PTC/u, `${name} 没说明 PTC 根`);
      assert.match(text, /run_code/u, `${name} 没点明 PTC 根只暴露 run_code`);
      assert.match(text, /prefix/u, `${name} 没说明 prefix 降级`);
      assert.match(text, /pipe/u, `${name} 没说明 pipe 仍可用`);
    }
  });
});

/**
 * README 里那句配置表数字 = 导出 Config 的实际形状。
 *
 * 校验 README 配置统计与 Config schema 一致。
 * 文档措辞变化导致正则无法匹配时，测试会失败；修改统计句式时需要同步更新匹配规则。
 */
describe("两份文档声明的配置表数字与实际 schema 对齐", () => {
  it("字段总数、卡上 volatile 数、非 volatile 部署值数三处都对得上", async () => {
    const [english, chinese] = await Promise.all([readDoc(DOC_EN), readDoc(DOC_ZH)]);
    const shape = schemaShape();
    // 数值期望值独立维护，不从被测 schema 派生。
    assert.equal(
      shape.total,
      15,
      `Config 字段数变了：移除 rtk 1.4.0 不再需要的 vitest 主版本门后应为 15 项，实际 ${shape.total}`,
    );
    assert.equal(
      shape.volatile,
      11,
      `volatile 字段数变了：spec §2.8 的 ✓ 是 9 项 + 0.2.2 的日志窗口两枚 = 11，实际 ${shape.volatile}`,
    );
    assert.equal(
      shape.defaulted,
      shape.total - 1,
      "enabled 没有静态默认值（跟随 rtk 就绪状态）；其余 14 个字段都必须带内置默认值",
    );
    const claims: readonly {
      readonly label: string;
      readonly zh: RegExp;
      readonly en: RegExp;
      readonly actual: number;
    }[] = [
      {
        label: "字段总数",
        zh: /schema 共 (?<count>\d+) 个字段/u,
        en: /(?<count>\d+) fields/u,
        actual: shape.total,
      },
      {
        label: "带内置默认值的字段数",
        zh: /其中 (?<count>\d+) 个带内置默认值/u,
        en: /(?<count>\d+) of them carry built-in defaults/u,
        actual: shape.defaulted,
      },
      {
        label: "卡上 volatile 数",
        zh: /卡上那 (?<count>\d+) 枚/u,
        en: /(?<count>\d+) of them volatile/u,
        actual: shape.volatile,
      },
      {
        // 部署级字段数由字段总数和 volatile 数推导；文档中的对应数字参与交叉校验。
        label: "非 volatile 部署值数",
        zh: /非 volatile 部署值\*\*，共 (?<count>\d+) 枚/u,
        en: /\*\*non-volatile deployment values\*\*, (?<count>\d+) of them/u,
        actual: shape.total - shape.volatile,
      },
    ];
    for (const claim of claims) {
      for (const [name, text, pattern] of [
        [DOC_ZH, chinese, claim.zh],
        [DOC_EN, english, claim.en],
      ] as const) {
        const declared = pattern.exec(text)?.groups?.["count"];
        assert.ok(
          declared !== undefined,
          `${name} 里读不到「${claim.label}」那句（措辞改了就把正则一起改）`,
        );
        assert.equal(
          Number(declared),
          claim.actual,
          `${name} 声明的${claim.label}是 ${declared}，而 Config schema 实际是 ${claim.actual}`,
        );
      }
    }
  });

  it("readme 设置表只列四个非 volatile 部署值，不重复卡上字段", async () => {
    const deploymentFields = [
      "pipeTimeoutMs",
      "rewriteTimeoutMs",
      "rewriteCacheSize",
      "logFilterMode",
    ];
    // type-escape: README 设置表的字段数靠运行期 dict 数出来，公开类型面没有它
    const { dict } = configSchema as unknown as { dict: Record<string, unknown> };
    const volatileFields = Object.entries(dict)
      .filter(([, field]) => {
        const { meta } = field as { meta?: Record<string, unknown> };
        return meta?.["volatile"] === true;
      })
      .map(([name]) => name);
    const [english, chinese] = await Promise.all([readDoc(DOC_EN), readDoc(DOC_ZH)]);
    for (const [name, text] of [
      [DOC_EN, english],
      [DOC_ZH, chinese],
    ] as const) {
      for (const field of volatileFields) {
        assert.doesNotMatch(
          text,
          new RegExp(`^\\| \`${field}\` \\|`, "mu"),
          `${name} 仍在设置表里重复卡上字段 \`${field}\``,
        );
      }
      for (const field of deploymentFields) {
        assert.match(
          text,
          new RegExp(`^\\| \`${field}\` \\|`, "mu"),
          `${name} 的部署值表缺少 \`${field}\``,
        );
      }
    }
  });
});
