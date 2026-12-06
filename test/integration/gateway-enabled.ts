// test/integration/gateway-enabled.ts —— 真 HTTP 网关回路的收集条件。
//
// 平台/能力门控只放在配置层：条件不成立时由 vitest.config.ts 的 test.exclude
// 不收集 http-gateway.test.ts，用例正文里不再自报跳过。这里刻意**不** import
// ./host-stack.ts —— 它拖着真 Cordis/ToolRuntime/tool-bash 一整串宿主包，
// vitest.config.ts 在收集前载入本模块，会把配置求值拖进宿主装配。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const RTK_TEST_MODE_ENV = "DSH_RTK_TEST_MODE";

/**
 * 真网关回路的前置：非 fake 模式、不在 CI、仓根有 host.js，且 PATH 上的 dsh
 * 自述版本**就是本仓 `engines.dsh` 的开发基线**。任一条不成立就返回 false，
 * 由配置层排除该文件。
 *
 * 这里不能只判 `0.2.3`：alpha.3 的宿主能通过这条粗判，却在 `dsh plugin add`
 * 时按 `engines.dsh` 拒绝本仓（alpha.4 基线），测试只会得到一条安装失败。
 * 开发基线与 `engines.dsh` 同源读取，抬版本时两处一起动。
 */
export function gatewayRoundtripEnabled(repoRoot: string): boolean {
  if (process.env[RTK_TEST_MODE_ENV] === "fake") {
    return false;
  }
  if (process.env["CI"] !== undefined) {
    return false;
  }
  if (!existsSync(path.join(repoRoot, "host.js"))) {
    return false;
  }
  // oxlint-disable-next-line node/no-sync -- 收集期判据：vitest.config.ts 要在收集前同步决定 http-gateway.test.ts 收不收，异步探测接不上这个钩子
  const probe = spawnSync("dsh", ["--version"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (probe.status !== 0) {
    return false;
  }
  const engines = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
    engines?: { dsh?: string };
  };
  const baseline = engines.engines?.dsh?.replace(/^\^/u, "");
  return baseline !== undefined && probe.stdout.trim() === baseline;
}
