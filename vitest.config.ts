import path from "node:path";
import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";
import { parseAst } from "rolldown/parseAst";
import { viteDecorators } from "@jayyuen66/dsh-plugin-shared/lib/decorator-lowering";
import { definePackageConfig } from "@jayyuen66/dsh-plugin-shared/config/vitest.base";
import { gatewayRoundtripEnabled } from "./test/integration/gateway-enabled.ts";

// 公共配置（test.include / environment / testTimeout / provider / exclude / reporter /
// reportsDirectory / 覆盖率目标集与运行标记）在 shared/config/vitest.base.ts 唯一来源；这里只留本包差异。
const base = definePackageConfig({
  coverageInclude: [
    "host.ts",
    "lib/**/*.ts",
    // 以下只是强调项；全源码会由 shared 统一追加，src/client-entry.ts 与 Insights 页
    // 同样进目标集，必须由 DOM 渲染测试覆盖（不再靠 coverageInclude 排除浏览器入口）。
    "src/ui-messages.ts",
    "src/stats-reader.ts",
    "lib/card-logic.ts",
  ],
});

// ⚠ 装饰器预转换必须**合并**进去，而不是当成 `definePackageConfig` 的一个入参：那个工厂只读
// `coverageInclude` 与 `test` 两个键，多传的顶层键会被**静默丢掉**（实测过：传进去之后测试
// 依旧报 `SyntaxError: Invalid or unexpected token`）。
//
// 为什么非有它不可：官方 Typert Remote 只能用标准装饰器声明，而流水线的解析器（oxc）不降级
// 它 —— 少了这一步，`lib/stats-remote.ts` 连加载都过不去。
//
// tsc 入口在这里解析：shared 只收注入的入口（它是 provider，不替消费方解析 typescript）。
// tsc 入口先算成变量：一行里套四层调用会撞 `unicorn(max-nested-calls)`，而这几个调用
// 各自的语义（解析 manifest → 取目录 → 拼 bin/tsc）本来也值得分行写清。
const typescriptManifest = createRequire(import.meta.url).resolve("typescript/package.json");
const tscEntry = path.join(path.dirname(typescriptManifest), "bin", "tsc");

/** 装饰器门槛用的解析器：注入本仓的 rolldown parseAst（shared 不声明 rolldown 依赖）。 */
const parseSource = (code: string, id: string): ReturnType<typeof parseAst> =>
  parseAst(code, { lang: "ts" }, id);

// 能力门控只放在配置层：真 HTTP 网关回路的几个前置（PATH 上的 dsh 版本等于 engines.dsh 基线、
// 不在 CI、仓根 host.js 已构建、非 fake 模式）任一不成立时，本文件不被收集；
// 用例正文不再自报跳过。
// ⚠ `test` 必须**合并**进 base.test，不能整块覆盖：`{ ...base, test: {} }` 会把 base 里的
// coverage（provider / reporter / exclude / 运行标记）一起抹掉，vitest 退回自己的默认
// reporter 表——症状是 coverage/ 里只剩 clover.xml 与 html，coverage-summary.json 与运行标记
// 永不生成，而 coverage 门读的正是这两份。实测：整块覆盖后 --coverage 不再产出 coverage-summary.json。
const gatewayTest = gatewayRoundtripEnabled(import.meta.dirname)
  ? {}
  : { exclude: ["test/integration/http-gateway.test.ts"] };

export default defineConfig({
  ...base,
  plugins: [...(base.plugins ?? []), viteDecorators({ tscEntry, parseAst: parseSource })],
  test: { ...base.test, ...gatewayTest },
});
