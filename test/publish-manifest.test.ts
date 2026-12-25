// test/publish-manifest.test.ts —— 发布形态门禁：入口必须「与发布器无关」地可解析。
//
// 为什么值得一条测试：构建与单测都在源码侧跑绿，而真实故障发生在装出去之后。装出去之后有两类坑：
// 其一是入口指向没随包发出去的文件；其二是入口覆盖写在 `publishConfig` 里——pnpm 发布时把它合并到
// 顶层，npm 不合并（npm 打印 "Unknown publishConfig config main/exports" 并忽略），同一个仓库换个
// 发布器就发出一个 import 必失败的包。这里不模仿任何发布器的实现，而是把不变式钉成断言：
// **顶层入口自己就完整可解析，且 publishConfig 不再承载入口字段**，于是两套发布器语义的差恒为空。
//
// 第二组是宿主依赖的版本形状：它是「装得上但永远不生效」那一类失败的防线（宿主对字面版本的
// dsh 家族 peer 做确切版本强校验，不匹配就跳过整条 bundle，而 --dump-config 仍 exit 0）。
//
// 第三组是宿主依赖的可解析面：单仓安装只装本仓清单里那一棵，`autoInstallPeers: false` 也不补
// peer，于是上游 Node 侧静态 import 的包一旦没写进本仓清单，单测就在 import 处 MODULE_NOT_FOUND。
// 伞根工作区的 store 常把这类缺口遮住，判据因此取上游产物里的说明符，不取本地能否 require。
import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const pkgDir = path.join(import.meta.dirname, "..");

/** 宿主家族前缀：判据只覆盖这一族，第三方 lint 插件声明的 eslint peer 不在此列。 */
const HOST_SCOPE = "@deepseek-ai/";

/** 静态说明符。动态 import 多用于可选特性，载入时不解析，不计入。 */
const STATIC_SPECIFIER =
  /(?:\bfrom\s*|\brequire\s*\(\s*)(?<quote>["'])(?<specifier>@deepseek-ai\/[^"']+)\k<quote>/gu;

/** manifest 里本门禁读到的那几位。其余字段不声明：门禁不替发布器做校验。 */
interface Manifest {
  readonly name: string;
  readonly version: string;
  readonly main?: unknown;
  readonly exports?: Record<string, unknown>;
  readonly files?: unknown;
  readonly publishConfig?: Record<string, unknown>;
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<string, { readonly optional?: boolean }>;
  readonly engines?: Record<string, string>;
}

const manifest = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8")) as Manifest;

/** 已安装的上游清单。没装到本仓 node_modules 就返回 undefined：判据不去猜版本。 */
function installedManifest(name: string): Manifest | undefined {
  const file = path.join(pkgDir, "node_modules", name, "package.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Manifest) : undefined;
}

/** 上游包的 Node 侧产物文件。客户端 bundle 由宿主的模块表供给，不按 node 解析。 */
function runtimeBundles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...runtimeBundles(full));
    } else if (/\.(?:js|mjs|cjs)$/u.test(entry.name) && !/^client.*\.js$/u.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

/** 上游包静态 import 的宿主包名（去重，按出现顺序）。 */
function staticImports(name: string, upstream: Manifest): string[] {
  const entry = typeof upstream.main === "string" ? upstream.main : "index.js";
  const root = path.join(pkgDir, "node_modules", name, path.dirname(entry));
  if (!existsSync(root)) {
    return [];
  }
  const specifiers = new Set<string>();
  for (const file of runtimeBundles(root)) {
    for (const match of readFileSync(file, "utf8").matchAll(STATIC_SPECIFIER)) {
      const specifier = match.groups?.["specifier"];
      if (specifier !== undefined) {
        specifiers.add(specifier);
      }
    }
  }
  return [...specifiers];
}

/** 入口面：宿主按 `main` 载入 host.js，客户端按 `exports["./client"]` 载入 client.js。 */
const ENTRY_TARGETS = [manifest.main, manifest.exports?.["./client"]].filter(
  (value): value is string => typeof value === "string",
);

/** 产物后缀。只认 .js 会漏掉 tsc 读的那批声明文件。 */
const ARTIFACT_EXTENSIONS = [".js", ".mjs", ".cjs", ".d.ts", ".mts", ".cts"];

/** 该文件是否属于「随包发布的产物」。 */
function isArtifact(file: string): boolean {
  return ARTIFACT_EXTENSIONS.some((extension) => file.endsWith(extension));
}

/** 发布名单（`files` 的现量展开）。目录展开成「条目/相对路径」，与 npm 打包口径一致。 */
function shippedFiles(): Set<string> {
  const shipped = new Set<string>();
  const patterns: unknown = manifest.files;
  if (!Array.isArray(patterns)) {
    throw new TypeError("package.json 的 files 不是数组：发布面无从判定");
  }
  for (const pattern of patterns) {
    if (typeof pattern !== "string") {
      throw new TypeError("package.json 的 files 里有非字符串条目");
    }
    const full = path.join(pkgDir, pattern);
    if (!existsSync(full)) {
      // 只有产物缺失才是「先构建」；其余条目（目录、文档）不存在属发布配置写错。
      if (pattern.endsWith(".js")) {
        throw new Error(
          `files 的条目 ${pattern} 不在包根：先跑 node build-host.mjs / node build-client.mjs`,
        );
      }
    } else if (statSync(full).isDirectory()) {
      for (const name of readdirSync(full, { recursive: true }) as string[]) {
        shipped.add(`${pattern}/${name.split(path.sep).join("/")}`);
      }
    } else {
      shipped.add(pattern);
    }
  }
  return shipped;
}

describe("发布形态", () => {
  it("包内 chunk 必须随包发出（漏了它入口那句 require.async 就是 404）", () => {
    // 入口里那句 `require.async("./client.<name>.js")` 是运行期才发生的请求：漏在 `files`
    // 外面时，装得上、打开页面也正常，只有点开图表那一刻静默退化成「没有图表」——
    // 而 `files` 写没写全在别的门禁里没有症状。
    const shipped = shippedFiles();
    const chunks = readdirSync(pkgDir).filter(
      (file) => file.startsWith("client.") && file !== "client.js" && file.endsWith(".js"),
    );
    // 防空转：走查目录而不是写死文件名，本仓现在恰好一件 chunk。
    assert.ok(chunks.length > 0, "包根没有 client.<name>.js 产物：先跑 node build-client.mjs");
    for (const chunk of chunks) {
      assert.ok(shipped.has(chunk), `${chunk} 没进发布面：写进 package.json 的 files`);
    }
  });

  it("files 覆盖全部入口目标（换发布器也不会发出悬空入口）", () => {
    // 两个入口是这道门的前提：少一个就不存在「覆盖」这件事，而空数组断言恒成立。
    assert.ok(ENTRY_TARGETS.length >= 2, `入口面不该少于两个，实际 ${ENTRY_TARGETS.length}`);
    const shipped = shippedFiles();
    const missing = ENTRY_TARGETS.filter((target) => !shipped.has(target.replace(/^\.\//u, "")));
    assert.deepStrictEqual(missing, [], "这些入口文件没进发布面：写进 files，或改入口");
  });

  it("publishConfig 只留可见性与源", () => {
    const allowed = new Set(["access", "registry"]);
    const keys = Object.keys(manifest.publishConfig ?? {});
    // 防空转：一份没有 publishConfig 的 manifest 会让下面的循环什么都不看。
    assert.ok(keys.length > 0, "publishConfig 没了：发布可见性也就没有声明");
    for (const key of keys) {
      assert.ok(
        allowed.has(key),
        `publishConfig.${key} 会被 npm 忽略（npm 不合并 publishConfig，pnpm 合并）`,
      );
    }
  });

  it("包根的每一份 .md 都在发布名单里（npm 只自动带 README 与 LICENSE）", () => {
    // SECURITY.md 是仓库治理文件（GitHub 从仓库根读取），刻意不随包发布——npm 也不自动
    // 附带它，进 tarball 只会多一份冗余；哪天要随包发，写进 files 即可回到这条判据。
    const docs = readdirSync(pkgDir).filter(
      (name) => name.endsWith(".md") && name !== "SECURITY.md",
    );
    assert.ok(
      docs.length >= 3,
      `包根至少该有中英 README 与 CHANGELOG 三份 .md，实际 ${docs.length}`,
    );
    const shipped = shippedFiles();
    const missing = docs.filter((doc) => !shipped.has(doc));
    assert.deepStrictEqual(missing, [], "这些 .md 不随包发：写进 files，或确认它本就不该发");
  });

  it("产物没有本机指涉（绝对路径、pnpm store 布局）", () => {
    const artifacts = readdirSync(pkgDir).filter((file) => isArtifact(file));
    assert.ok(artifacts.length > 0, "至少要扫到一枚产物，否则这条是空转的");
    for (const file of artifacts) {
      const text = readFileSync(path.join(pkgDir, file), "utf8");
      assert.doesNotMatch(text, /\/(?:Users|home)\/[\w.-]+/u, `${file} 里有本机绝对路径`);
      assert.doesNotMatch(text, /\.pnpm[\\/]/u, `${file} 里有 pnpm store 布局`);
    }
  });
});

describe("宿主依赖的版本形状（升级防线）", () => {
  it("@deepseek-ai/* 一律不进 dependencies", () => {
    const leaked = Object.keys(manifest.dependencies ?? {}).filter((name) =>
      name.startsWith("@deepseek-ai/"),
    );
    assert.deepStrictEqual(leaked, [], "这些宿主包会随本包装进 profile，物化出第二份实例");
  });

  it("dependencies 只有 shared 与 zod 两枚（都写 catalog:）", () => {
    const deps = manifest.dependencies ?? {};
    assert.deepStrictEqual(Object.keys(deps).toSorted(), ["@jayyuen66/dsh-plugin-shared", "zod"]);
    for (const [name, range] of Object.entries(deps)) {
      assert.equal(range, "catalog:", name);
    }
  });

  it("devDependencies 里的 dsh-* 全部精确钉且同版本", () => {
    const dshDev = Object.entries(manifest.devDependencies ?? {}).filter(([name]) =>
      name.startsWith("@deepseek-ai/dsh"),
    );
    // 每一枚 `@deepseek-ai/dsh*`（cordis 与 schemastery 不以 dsh 开头，落不进这个过滤）。
    // 写成「至少九枚」而不是「等于九枚」：新增一枚宿主 devDependency 是正常演进，
    // 而少一枚意味着某个 `import type` 失去了版本约束。
    assert.ok(dshDev.length >= 9, `至少要钉住九枚 dsh-* 开发依赖，实际 ${dshDev.length}`);
    for (const [name, range] of dshDev) {
      assert.match(
        range,
        /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u,
        `${name} 不是精确钉：${range}（caret 会让单仓 CI 装到与本轮不同的宿主）`,
      );
    }
    const baseline = new Set(dshDev.map(([, range]) => range));
    assert.equal(baseline.size, 1, `dsh-* 开发依赖版本不一致：${[...baseline].join(", ")}`);
  });

  it("peerDependencies 里的 dsh 家族与 engines.dsh 写同一条范围", () => {
    const window = manifest.engines?.["dsh"];
    assert.ok(window !== undefined, "engines.dsh 缺失：支持窗口没有基准");
    assert.match(window, /^\^/u, "engines.dsh 必须是 caret 范围");
    const peers = manifest.peerDependencies ?? {};
    // 运行期入口没有静态导入裸 `@deepseek-ai/dsh` 或 `dsh-fs-patch`；二者只在宿主 profile 装配
    // 时由外部机制提供，因此不声明 npm peer。`engines.dsh` 仍是唯一的宿主窗口基准。
    assert.equal(peers["@deepseek-ai/dsh"], undefined);
    assert.equal(peers["@deepseek-ai/dsh-fs-patch"], undefined);
    // 只比 dsh 家族：@deepseek-ai/schemastery 也有 peer，但它是 ^3.20.0-alpha.1，按自己那条线走。
    // 按 `@deepseek-ai/` 前缀筛会把它误判成离群。
    const offPolicy = Object.entries(peers)
      .filter(([name, range]) => name.startsWith("@deepseek-ai/dsh") && range !== window)
      .map(([name]) => name);
    assert.deepStrictEqual(offPolicy, [], "这些 peer 与 engines.dsh 不是同一条范围");
  });

  it("浏览器模块表供应的 primitives 是可选 peer，构建钉版留在 devDependencies", () => {
    // 客户端入口值导入 `@deepseek-ai/dsh-client-ui-primitives/client`，宿主经冻结模块表供应，
    // 因此它是可选 peer：宿主在场时不物化第二份，单仓构建/类型检查仍由精确 dev 钉版支撑。
    // 范围必须与 engines.dsh 的 caret 窗口一致（上一条用例也会逐枚比较），这里独立钉住
    // optional 标记与 dev 精确版本，防止有人只加 peer 忘记 meta 或把构建版本改成范围。
    const name = "@deepseek-ai/dsh-client-ui-primitives";
    assert.equal(
      manifest.peerDependencies?.[name],
      "^0.4.0-alpha.1",
      "primitives peer 范围应对齐当前宿主线 caret",
    );
    assert.equal(
      manifest.peerDependenciesMeta?.[name]?.optional,
      true,
      "primitives 必须标记为 optional peer",
    );
    assert.equal(
      manifest.devDependencies?.[name],
      "0.4.0-alpha.1",
      "构建与类型检查使用的精确钉版应保持 0.4.0-alpha.1",
    );
  });

  it("宿主开发依赖在 Node 侧 import 的每个宿主包都写在本仓清单里", () => {
    // 缺口只在单仓安装里现形：伞根工作区的 store 装着兄弟仓带来的同名包，本地
    // node_modules 看上去齐备；单仓用 `--frozen-lockfile` 只装自己那一棵，而
    // `autoInstallPeers: false` 不会补 peer，于是缺口在 import 处变成 MODULE_NOT_FOUND。
    // 判据取「上游真的静态 import 了什么」，而不是「上游声明了哪些 peer」：peer 面含宿主
    // 装配期才用到的包，逐个要求声明会把本仓没用的包也拖进来。
    const declared = new Set([
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ]);
    const gaps: string[] = [];
    const hostDevDependencies = Object.keys(manifest.devDependencies ?? {}).filter((name) =>
      name.startsWith(HOST_SCOPE),
    );
    let inspected = 0;
    for (const name of hostDevDependencies) {
      const upstream = installedManifest(name);
      if (upstream !== undefined) {
        inspected += 1;
      }
      const own = new Set([
        ...Object.keys(upstream?.dependencies ?? {}),
        ...Object.keys(upstream?.optionalDependencies ?? {}),
      ]);
      for (const specifier of upstream === undefined ? [] : staticImports(name, upstream)) {
        const dependency = specifier.split("/").slice(0, 2).join("/");
        const declaredHere = dependency === name || own.has(dependency) || declared.has(dependency);
        if (!declaredHere) {
          gaps.push(`${name} → ${dependency}`);
        }
      }
    }
    assert.ok(inspected > 20, `只读到 ${inspected} 个宿主依赖：node_modules 不完整，判据空转`);
    assert.deepStrictEqual(
      gaps,
      [],
      "这些宿主包在上游被 Node 侧 import，本仓清单里没有：单仓安装会在 import 处失败",
    );
  });

  it("engines.node 取宿主支持范围", () => {
    assert.equal(manifest.engines?.["node"], "^24.22.3 || >=26.13.1");
  });

  it("exports 声明宿主与客户端真正会解析的那三个子路径", () => {
    const exportsMap = manifest.exports ?? {};
    for (const subpath of [".", "./client", "./package.json"]) {
      assert.ok(Object.hasOwn(exportsMap, subpath), `exports 缺 ${subpath}`);
    }
  });
});
