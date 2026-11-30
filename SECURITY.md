# Security Policy / 安全策略

## Supported versions / 受支持的版本

Only the latest published version on npm receives security fixes; the host support window (`engines.dsh`) rolls with it. / 只有 npm 上的最新发布版会收到安全修复；`engines.dsh` 声明的宿主支持窗口随它滚动。

## Reporting a vulnerability / 报告漏洞

Please report security issues privately through GitHub's private vulnerability reporting for this repository (<https://github.com/JayYuen666/dsh-rtk/security/advisories/new>) — do **not** open a public issue with exploit details. / 安全问题请通过本仓库的 GitHub 私密漏洞上报提交（勿带利用细节开公开 issue）。

Include: the dsh host version, the surface involved (tool, remote namespace or Insights page), and a minimal reproduction. / 请附上：dsh 宿主版本、涉及的面（工具、Remote 命名空间或 Insights 页），以及最小复现。

## Scope / 范围

- The tool and remote surfaces (`rtkStats` namespace): what a card write may change, and what stats data feeds into model context.
- The client-side Insights page: untrusted data must not become executable content in the browser (ECharts options built from host data).
- Secrets exposure through logs, error text, or stats payloads.

## What is out of scope / 不在范围内

- Vulnerabilities in ECharts or other client libraries themselves — report upstream; this package pins versions and renders through their documented APIs.
- Host-side web gateway behavior (authentication, Origin checks, body limits): that is the host `/api` surface, not this plugin's.

## Hardening notes / 加固说明

Client code renders host-provided data only through component props and library options — never via `innerHTML` or inline script construction. A reproduction where stats content executes in the page is a high-priority report. / 客户端只经组件 props 与库选项渲染宿主数据——绝不用 `innerHTML` 或拼内联脚本。统计内容能在页面里执行的复现属高优先级报告。
