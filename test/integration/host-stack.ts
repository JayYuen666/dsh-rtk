// 集成测试台架只脚本化进程执行边界，其余使用真实 Cordis、SystemPrompt、ToolRuntime、
// 原生执行器、tool-bash 和 agent 作用域；工具调用经过 ctx.tools.execute 完整流水线。
// ShellExecutor 将测试回执转换为 ShellRunResult，并记录 tool-bash 传入的命令。
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Context as CordisContext } from "@deepseek-ai/cordis";
import { createScope } from "@deepseek-ai/dsh-scope";
import type { ScopeKey } from "@deepseek-ai/dsh-scope";
import { ShellExecutor } from "@deepseek-ai/dsh-shell";
import type {
  ShellExecRequest,
  ShellExecSpec,
  ShellExecution,
  ShellRunResult,
} from "@deepseek-ai/dsh-shell";
import { apply as applyShellEnv, inject as shellEnvInject } from "@deepseek-ai/dsh-shell-env";
import { apply as applyToolBash, inject as toolBashInject } from "@deepseek-ai/dsh-tool-bash";
import {
  apply as applyNativeExecutor,
  inject as nativeExecutorInject,
} from "@deepseek-ai/dsh-tool-registry-native";
import { LocalSpillStore } from "@deepseek-ai/dsh-spill-local";
import { ToolRuntime } from "@deepseek-ai/dsh-tools";
import type { ToolDefinition, ToolHostTarget, ToolRegistry } from "@deepseek-ai/dsh-tools";
import { SystemPrompt } from "@deepseek-ai/dsh-system-prompt";

import { isRecord } from "@jayyuen66/dsh-plugin-shared/tool";

import type {
  HookEnv,
  HostContext,
  PipeDeps,
  PrefixContext,
  PrefixDeps,
  PrefixOptions,
  SubprocessFace,
} from "../../host.ts";
import { installPostExecuteListener, installPrefixShadow } from "../../host.ts";
import type { RewrittenCalls } from "../../lib/dedup.ts";
import { createRewrittenCalls } from "../../lib/dedup.ts";
import type { PipeRecord, PrefixRecord } from "../../lib/insights-shape.ts";
import type { PrefixMountState } from "../../lib/prefix-health.ts";
import type { Messages } from "../../lib/messages.ts";
import { MESSAGES } from "../../lib/messages.ts";
import { createRewriteCache } from "../../lib/rewrite-cache.ts";
import type { RtkDenyApprovalRequest } from "../../lib/rewrite-deny.ts";

/** 假 rtk 的一条回执：进程产出的原文与退出码。 */
export interface FakeReply {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr?: string;
  /** 真起进程时要等这么久才吐出回执（模拟冷启动）。 */
  readonly delayMs?: number;
}

/** 脚本化 shell 的记账面：received 是真 tool-bash 递进来的命令原文。 */
export interface FakeBash {
  readonly definition: Record<string, unknown>;
  readonly received: string[];
}

/** 一份已装进 PATH 的假 rtk：subprocess 是同一份剧本的内存答案，给不走真进程的用例用。 */
export interface FakeRtk {
  readonly dir: string;
  spawned: () => number;
  restore: () => void;
  readonly subprocess: SubprocessFace;
}

/** 一个 agent 作用域里看到的遮蔽体。execute 与宿主同形：(args, exec)。 */
export interface ShadedTool {
  execute: (args: unknown, exec: unknown) => Promise<unknown>;
}

/** 假 rtk 的进程脚本：按 plan.json 里的计数器取剧本，最后一条可重复。 */
const FAKE_RTK_SCRIPT = [
  "#!/usr/bin/env node",
  'const { readFileSync, writeFileSync } = require("node:fs");',
  'const { join } = require("node:path");',
  'const plan = JSON.parse(readFileSync(join(__dirname, "plan.json"), "utf8"));',
  "const index = Math.min(plan.counter, plan.replies.length - 1);",
  "plan.counter += 1;",
  'writeFileSync(join(__dirname, "plan.json"), JSON.stringify(plan), "utf8");',
  "const reply = plan.replies[index];",
  "setTimeout(() => {",
  "  if (reply.stdout.length > 0) { process.stdout.write(reply.stdout); }",
  "  if ((reply.stderr || '').length > 0) { process.stderr.write(reply.stderr); }",
  "  process.exit(reply.exitCode);",
  "}, reply.delayMs || 0);",
].join("\n");

const AGENT_CREATED = "agent/created";
const POST_EXECUTE_EVENT = "tools/post-execute";

/** 模块级「当前那份假 rtk」：startPrefixHost 不显式给 subprocess 时就复用它。 */
let activeFakeRtk: FakeRtk | undefined;

/** 装一份假 rtk 到 PATH 前端，同时给出一份同剧本的内存子进程面。 */
export function installFakeRtk(
  cleanups: readonly string[],
  replies: readonly FakeReply[],
): FakeRtk {
  const dir = mkdtempSync(path.join(tmpdir(), "rtk-bin-"));
  (cleanups as string[]).push(dir);
  writeFileSync(path.join(dir, "rtk"), FAKE_RTK_SCRIPT, "utf8");
  if (process.platform !== "win32") {
    // POSIX 探测要求可执行位和 shebang；缺少时夹具可能无法被找到，测试会依赖外部 rtk。
    chmodSync(path.join(dir, "rtk"), 0o755);
  }
  writeFileSync(path.join(dir, "plan.json"), JSON.stringify({ replies, counter: 0 }), "utf8");
  if (process.platform === "win32") {
    writeFileSync(
      path.join(dir, "rtk.cmd"),
      ["@echo off", 'node "%~dp0rtk" %*', ""].join("\r\n"),
      "utf8",
    );
  }
  const savedPath = process.env["PATH"];
  process.env["PATH"] = `${dir}${savedPath === undefined ? "" : `${path.delimiter}${savedPath}`}`;
  let spawned = 0;
  const subprocess: SubprocessFace = {
    spawn(spec): never {
      const index = Math.min(spawned, replies.length - 1);
      const reply = replies[index]!;
      spawned += 1;
      const { promise, resolve } = Promise.withResolvers<{
        readonly exitCode: number | null;
        readonly signal: string | null;
      }>();
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (exitCode: number | null, signal: string | null): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        resolve({ exitCode, signal });
      };
      const emit = (): void => {
        finish(reply.exitCode, null);
      };
      if (reply.delayMs === undefined || reply.delayMs <= 0) {
        emit();
      } else {
        timer = setTimeout(emit, reply.delayMs);
      }
      const { signal } = spec;
      if (signal?.aborted === true) {
        finish(null, "SIGTERM");
      } else {
        signal?.addEventListener(
          "abort",
          () => {
            finish(null, "SIGTERM");
          },
          { once: true },
        );
      }
      return {
        done: promise,
        collected: {
          stdout: { readFrom: (): { text: string } => ({ text: reply.stdout }) },
          stderr: {
            readFrom: (): { text: string } => ({ text: reply.stderr ?? "" }),
          },
        },
        terminate: (): void => {
          finish(null, "SIGTERM");
        },
      } as never;
    },
  };
  const fake: FakeRtk = {
    dir,
    spawned: (): number => spawned,
    restore: (): void => {
      activeFakeRtk = undefined;
      if (savedPath === undefined) {
        delete process.env["PATH"];
      } else {
        process.env["PATH"] = savedPath;
      }
    },
    subprocess,
  };
  activeFakeRtk = fake;
  return fake;
}

/** 一次 spawn 的记账（不含 stdout：这一层只验 argv/cwd/env）。 */
interface RecordedSpawn {
  readonly cwd: string;
  readonly argv: readonly string[];
  readonly env: Record<string, string | undefined>;
}

/** 真起子进程的子进程面：假 rtk 脚本、真 rtk 二进制都走这条。 */
export function fakeSubprocess(): SubprocessFace {
  return {
    spawn(spec): never {
      const child = spawn(spec.argv[0]!, spec.argv.slice(1), {
        cwd: spec.cwd,
        env: { ...process.env, ...spec.env },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      let aborted = false;
      const { promise, resolve, reject } = Promise.withResolvers<{
        readonly exitCode: number | null;
        readonly signal: string | null;
      }>();
      child.on("error", reject);
      spec.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          child.kill("SIGTERM");
        },
        { once: true },
      );
      child.on("close", (exitCode, signal) => {
        resolve({ exitCode, signal: aborted ? "SIGTERM" : signal });
      });
      return {
        done: promise,
        collected: { stdout: { readFrom: (): { text: string } => ({ text: stdout }) } },
        terminate: (): void => {
          child.kill();
        },
      } as never;
    },
  };
}

/** 只记账、不执行：给「命令跑在哪、带了什么 env」这类判据用。 */
export function recordingSubprocess(): SubprocessFace & {
  readonly calls: readonly RecordedSpawn[];
} {
  const calls: RecordedSpawn[] = [];
  return {
    calls,
    spawn(spec): never {
      const env: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(spec.env ?? {})) {
        if (value !== undefined) {
          env[key] = value;
        }
      }
      calls.push({ cwd: spec.cwd, argv: [...spec.argv], env });
      const { promise, resolve } = Promise.withResolvers<{
        readonly exitCode: number | null;
        readonly signal: string | null;
      }>();
      resolve({ exitCode: 1, signal: null });
      return {
        done: promise,
        collected: { stdout: { readFrom: (): { text: string } => ({ text: "" }) } },
        terminate: (): void => {
          // 记账桩不起进程。
        },
      } as never;
    },
  };
}

// ----------------------------------------------------------------------------
// 真实 rtk CLI 回路：环境变量控制，默认 `auto`（装了就真跑，没装就跳过）。
// ----------------------------------------------------------------------------

/** 真实 CLI 回路的开关变量。`real` = 必须有真 rtk（缺了当场红）；`fake` = 一律用假 rtk。 */
export const RTK_TEST_MODE_ENV = "DSH_RTK_TEST_MODE";

export type RtkTestMode = "real" | "fake" | "auto";

/** 读取测试模式；缺省或非法值按 auto 处理，real 模式要求 PATH 上存在 rtk。 */
export function rtkTestMode(env: NodeJS.ProcessEnv = process.env): RtkTestMode {
  const raw = (env[RTK_TEST_MODE_ENV] ?? "").trim().toLowerCase();
  return raw === "real" || raw === "fake" ? raw : "auto";
}

/**
 * 本机 PATH 上那支真 rtk 的自述版本；没有就 undefined（探针自己就起一次真进程）。
 *
 * 同时监听 error、close 和超时，避免二进制缺失或无响应时探针悬挂并阻塞测试收集。
 */
export async function probeRealRtk(): Promise<string | undefined> {
  const { promise, resolve } = Promise.withResolvers<string | undefined>();
  const child = spawn("rtk", ["--version"], { stdio: ["ignore", "pipe", "ignore"] });
  let stdout = "";
  const timer = setTimeout(() => {
    child.kill("SIGTERM");
    resolve(undefined);
  }, 5000);
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.on("error", () => {
    clearTimeout(timer);
    resolve(undefined);
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    resolve(code === 0 && stdout.trim() !== "" ? stdout.trim() : undefined);
  });
  return promise;
}

/** 真子进程面：真起 `rtk`，把 stdout/stderr 收进 `collected`（形状照官方 SubprocessHandle）。 */
export function realSubprocess(): SubprocessFace & { readonly spawns: readonly RecordedSpawn[] } {
  const spawns: RecordedSpawn[] = [];
  return {
    spawns,
    spawn(spec): never {
      const env: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(spec.env ?? {})) {
        if (value !== undefined) {
          env[key] = value;
        }
      }
      spawns.push({ cwd: spec.cwd, argv: [...spec.argv], env });
      const child = spawn(spec.argv[0]!, spec.argv.slice(1), {
        cwd: spec.cwd,
        env: { ...process.env, ...spec.env },
        stdio: ["pipe", "pipe", "pipe"],
      });
      const stream = spec.stdio.stdin;
      child.stdin.end(typeof stream === "object" && "data" in stream ? stream.data : undefined);
      child.stdin.on("error", () => {
        // 子进程可能不读 stdin 就退出（EPIPE）；判据看 done 与 stdout，不看这条流。
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      let aborted = false;
      const { promise, resolve, reject } = Promise.withResolvers<{
        readonly exitCode: number | null;
        readonly signal: string | null;
      }>();
      child.on("error", reject);
      spec.signal?.addEventListener(
        "abort",
        () => {
          aborted = true;
          child.kill("SIGTERM");
        },
        { once: true },
      );
      child.on("close", (exitCode, signal) => {
        resolve({ exitCode, signal: aborted ? "SIGTERM" : signal });
      });
      return {
        done: promise,
        collected: {
          stdout: {
            readFrom: (): { text: string; lossy: boolean; truncated: boolean } => ({
              text: stdout,
              lossy: false,
              truncated: false,
            }),
          },
          stderr: {
            readFrom: (): { text: string; lossy: boolean; truncated: boolean } => ({
              text: stderr,
              lossy: false,
              truncated: false,
            }),
          },
        },
        terminate: (): void => {
          child.kill();
        },
      } as never;
    },
  };
}

/** 临时目录的去重账本：每个用例组各自推自己的目录，组结束时一次清掉。 */
export function makeCleanups(): {
  readonly dirs: string[];
  push: (dir: string) => void;
  drain: () => void;
} {
  const dirs: string[] = [];
  return {
    dirs,
    push: (dir: string) => {
      dirs.push(dir);
    },
    drain: () => {
      for (const dir of dirs) {
        rmSync(dir, { recursive: true, force: true });
      }
      dirs.length = 0;
    },
  };
}

/** 脚本化 shell 的配置：用例给的那份 legacy 回执与一个「命令已到达」的观察钩子。 */
interface ScriptedShellConfig {
  readonly reply?: ((command: string) => unknown) | undefined;
  readonly onExecute?: ((command: string) => void) | undefined;
}

/** 一条命令的脚本化结果（官方 ShellRunResult 之外只需要这三样）。 */
interface ScriptedOutcome {
  readonly exitCode: number;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * 脚本化 ShellExecutor 用于模拟进程执行边界。
 *
 * tool-bash 的参数和输出仍经过真实流水线校验与渲染；插件返回值不符合官方形状时会产生错误结果。
 */
export class ScriptedShell extends ShellExecutor {
  public readonly received: string[] = [];
  /**
   * 使用公开字段保存回调；Cordis 服务代理转发方法调用时，私有字段的类身份可能不一致。
   */
  public readonly replyOf: (command: string) => unknown;
  public readonly observed: ((command: string) => void) | undefined;

  public constructor(ctx: CordisContext, config: ScriptedShellConfig = {}) {
    super(ctx);
    this.replyOf = config.reply ?? ((): undefined => undefined);
    this.observed = config.onExecute;
  }

  /** 把用例给的 legacy 回执（{kind:'foreground', exitCode, stdout:{text}}）折成官方结果。 */
  public outcomeOf(command: string): ScriptedOutcome {
    const reply = this.replyOf(command);
    const record = isRecord(reply) ? reply : {};
    const stdoutOf = record["stdout"];
    const stderrOf = record["stderr"];
    const stdout =
      isRecord(stdoutOf) && typeof stdoutOf["text"] === "string" ? stdoutOf["text"] : "";
    const stderr =
      isRecord(stderrOf) && typeof stderrOf["text"] === "string" ? stderrOf["text"] : "";
    const exitCode = typeof record["exitCode"] === "number" ? record["exitCode"] : 0;
    return { exitCode, signal: null, stdout, stderr };
  }

  // oxlint-disable-next-line eslint/class-methods-use-this -- resolve 只读进程事实，不持实例状态；静态化会破覆写契约
  public override resolve(request: ShellExecRequest): ShellExecSpec {
    return {
      command: request.command,
      workdir: request.workdir ?? process.cwd(),
      timeoutMs: request.timeoutMs ?? 20_000,
      onExpiry: request.onExpiry ?? "none",
      stdoutMaxBytes: request.stdoutMaxBytes ?? 64_000,
      sandboxPolicy: request.sandboxPolicy,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      ...(request.stdin === undefined ? {} : { stdin: request.stdin }),
      ...(request.env === undefined ? {} : { env: request.env }),
      ...(request.dshEnv === undefined ? {} : { dshEnv: request.dshEnv }),
    };
  }

  public override async execute(spec: ShellExecSpec): Promise<ShellExecution> {
    this.received.push(spec.command);
    this.observed?.(spec.command);
    const outcome = this.outcomeOf(spec.command);
    const stdout = { text: outcome.stdout, truncated: false };
    const stderr = { text: outcome.stderr, truncated: false };
    const run: ShellRunResult = {
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      timedOut: false,
      aborted: false,
      timeoutMs: spec.timeoutMs,
      stdout,
      stderr,
    };
    // type-escape: 假 ShellExecution 只实现流水线真读到的几位，官方接口还要求一整套卷宗方法
    return {
      status: "completed",
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      done: Promise.resolve(),
      observed: {
        stdout: { readFrom: () => ({ text: outcome.stdout, lossy: false }) },
        stderr: { readFrom: () => ({ text: outcome.stderr, lossy: false }) },
      },
      readOutput: () => ({ stdout, stderr }),
      kill: (): boolean => false,
      result: async (): Promise<ShellRunResult> => run,
    } as unknown as ShellExecution;
  }
}

/** 会话头里的 cwd（真实宿主一定带着它；是 `workingDirectory.ensure` 的兜底读数）。 */
function sessionCwdOf(agent: unknown): string | undefined {
  const session = isRecord(agent) ? agent["session"] : undefined;
  const header = isRecord(session) ? session["header"] : undefined;
  const cwd = isRecord(header) ? header["cwd"] : undefined;
  return typeof cwd === "string" ? cwd : undefined;
}

/** 真 agent 的最省形状判据，与 `host.ts` 的 `isAgent`（对象 + 字符串 id）同口径。 */
function isAgentLike(value: unknown): boolean {
  return isRecord(value) && typeof value["id"] === "string";
}

/** 把用例给的 legacy 回执（`{kind:'foreground', exitCode, stdout:{text}}`）当结构化值用。 */
function asReceipt(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return value;
  }
  return typeof value === "string"
    ? { kind: "foreground", exitCode: 0, stdout: { text: value } }
    : {};
}

/**
 * 给只带 `command` 的调用补一份 `description`。
 *
 * 真 tool-bash 的作者面参数表要求 description 非空（模型调用时必然带）；夹具里那些只给 command
 * 的用例在这里补一份同形的建模事实，否则真参数校验会先把调用判成 isError。
 */
function prepareArgs(args: unknown): unknown {
  if (!isRecord(args) || typeof args["command"] !== "string") {
    return args ?? {};
  }
  if (typeof args["description"] === "string") {
    return args;
  }
  return { ...args, description: "fixture bash call" };
}

/**
 * 临时把宿主交来的会话头 cwd 盖到本 agent 的 header 上，跑完还原。
 *
 * scope key 就是这同一个对象（`createScope` 按引用认作用域），所以不能换新对象；而
 * `tool-bash` 的 cwd 取自 `workingDirectory.ensure(exec.agent)`，与插件那条同源。
 */
async function withSessionCwd<Result>(
  agent: Record<string, unknown>,
  cwd: string | undefined,
  action: () => Promise<Result>,
): Promise<Result> {
  const session = isRecord(agent["session"]) ? agent["session"] : undefined;
  const header =
    session !== undefined && isRecord(session["header"]) ? session["header"] : undefined;
  if (cwd === undefined || header === undefined) {
    return action();
  }
  const previous = header["cwd"];
  header["cwd"] = cwd;
  try {
    return await action();
  } finally {
    header["cwd"] = previous;
  }
}

/** 根 registry 尚未 include 其他源时返回空结果；保留空函数体以满足测试类型和 lint 规则。 */
const noTool = (): undefined => {
  /* 空 root：include 之前没有可读的条目 */
};

/**
 * 把根注册表的每个条目绑定到 `target()` 指出的执行主机。
 *
 * 与官方 hosts.spec.ts 的 BindingRegistry 同形：`origin` 指回原定义，`resolveHost` 由宿主
 * 在执行前调用；`target` 回 undefined 时与没有 host registry 的结果一致。
 */
function bindingRegistry(target: () => ToolHostTarget | undefined): ToolRegistry {
  const bound = new WeakMap<ToolDefinition, ToolDefinition>();
  let roots: Pick<ToolRegistry, "get" | "getAll"> = { get: noTool, getAll: () => [] };
  const wrap = (definition: ToolDefinition): ToolDefinition => {
    let wrapped = bound.get(definition);
    if (wrapped === undefined) {
      wrapped = { ...definition, origin: definition, resolveHost: () => target() };
      bound.set(definition, wrapped);
    }
    return wrapped;
  };
  return {
    register(): () => void {
      throw new Error("a host registry has no tools of its own");
    },
    include(source: Pick<ToolRegistry, "get" | "getAll">): () => void {
      roots = source;
      return () => {
        roots = { get: noTool, getAll: () => [] };
      };
    },
    get(name: string, scope?: ScopeKey): ToolDefinition | undefined {
      const definition = roots.get(name, scope);
      return definition && wrap(definition);
    },
    getAll(scope?: ScopeKey): readonly ToolDefinition[] {
      return roots.getAll(scope).map((definition) => wrap(definition));
    },
  };
}

/** 真外壳装配的输入：子进程面、工作目录答案、命令剧本。 */
interface ShellRigOptions {
  readonly subprocess: SubprocessFace;
  readonly ensure: (agent?: unknown) => Promise<string>;
  readonly reply: (command: string) => unknown;
  readonly onExecute?: ((command: string) => void) | undefined;
  readonly sandboxPolicy?: unknown;
  /** 给定时装一层 host registry：每次调用都把目标主机交给 `exec.host`。 */
  readonly hostTarget?: (() => ToolHostTarget | undefined) | undefined;
}

/** 真外壳装配的产物：根上下文、带 inject 的子上下文、脚本化 shell。 */
interface ShellRig {
  readonly root: CordisContext;
  readonly inner: CordisContext;
  readonly shell: { readonly received: string[] };
}

/**
 * 装配 tool-bash 所需的最小真实服务集合。
 *
 * 缺少 shell、shellEnv 或会话投影等依赖时，tool-bash 或 SystemPrompt 无法完成初始化。
 */
async function mountShellRig(options: ShellRigOptions): Promise<ShellRig> {
  const root = new CordisContext();
  // 提供 SystemPrompt 初始化所需的会话投影注册面；投影本身的行为由宿主测试覆盖。
  root.provide("sessionProjections", {
    register: (): (() => void) => () => {
      void 0;
    },
  });
  await root.plugin(SystemPrompt);
  await root.plugin(ToolRuntime);
  if (options.hostTarget !== undefined) {
    root.tools.setHosts(bindingRegistry(options.hostTarget));
  }
  await root.plugin({ inject: nativeExecutorInject, apply: applyNativeExecutor });
  await root.plugin({ inject: shellEnvInject, apply: applyShellEnv });
  root.provide("subprocess", options.subprocess);
  root.provide("workingDirectory", {
    ensure: (agent?: unknown): Promise<string> => options.ensure(agent),
    get: (): string => process.cwd(),
    change: async (): Promise<string> => process.cwd(),
  });
  if (options.sandboxPolicy !== undefined) {
    root.provide("sandboxPolicy", options.sandboxPolicy);
  }
  await root.plugin(
    ScriptedShell,
    options.onExecute === undefined
      ? { reply: options.reply }
      : { reply: options.reply, onExecute: options.onExecute },
  );
  const shell = root.get("shell");
  if (shell === undefined) {
    throw new Error("真装配没有装上 shell 服务");
  }
  await root.plugin({ inject: toolBashInject, apply: applyToolBash });
  const innerRef: { current?: CordisContext | undefined } = {};
  await root.plugin(
    Object.assign(
      (ctx: CordisContext, _config: unknown) => {
        innerRef.current = ctx;
      },
      { inject: ["tools", "subprocess", "workingDirectory", "shellEnv"] },
    ) as never,
    {} as never,
  );
  const inner = innerRef.current;
  if (inner === undefined) {
    throw new Error("真装配没有造出带 inject 的子上下文");
  }
  // type-escape: shell 是测试挂上去的 ScriptedShell，官方 shell 接口没有 received 这个诊断字段
  return { root, inner, shell: shell as unknown as { readonly received: string[] } };
}

/** startPrefixHost 的配置项；各字段语义见对应 JSDoc。 */
interface PrefixHostOverrides {
  /** 插件自身的 options；与本层开关重名时后者优先（supported / forms）。 */
  readonly options?: Partial<PrefixOptions> | undefined;
  /** 命令 → legacy 回执。默认 {`kind:'foreground'`, exitCode 0, stdout 'ok'}。 */
  readonly reply?: ((command: string) => unknown) | undefined;
  /** 子进程面；缺省复用 installFakeRtk 那份，再缺省用真 spawn。 */
  readonly subprocess?: SubprocessFace | undefined;
  /** workingDirectory.ensure 的答案；缺省 process.cwd()。 */
  readonly ensure?: (() => Promise<string>) | undefined;
  /** 每次命令到达 shell 时先调一次（记账先于转调）。 */
  readonly onExecute?: ((command: string) => void) | undefined;
  /** 该 profile 的 bash 定义：null = 没装；对象 = 用它替代全局那份。 */
  readonly bash?: unknown;
  /** PTC 根暴露的 run_code 定义；缺省表示这个根没有它。 */
  readonly runCode?: unknown;
  /** 该 profile 的 pwsh 定义（Windows 形状：tool-bash disabled、只有 pwsh）。 */
  readonly pwsh?: unknown;
  readonly log?: ((line: string) => void) | undefined;
  readonly warn?: ((line: string) => void) | undefined;
  /** 装配瞬间就存在的 agent（走真 agent/created 之前的那条 readLiveAgents 路）。 */
  readonly liveAgentIds?: readonly string[] | undefined;
  /** agents.list 的回答（形状不保证，给非数组用）。 */
  readonly listedAgents?: readonly unknown[] | undefined;
  /** 连数组都不保证的服务面替身：原样交给插件，验它的守卫。 */
  readonly agentsListReply?: unknown;
  /** bash 只在 agent 作用域注册（全局视图取不到）。 */
  readonly bashNeedsScope?: boolean | undefined;
  readonly sandboxPolicy?: unknown;
  /** 统计收件箱；缺省记进 prefixRecords。 */
  readonly insights?: PrefixDeps["insights"] | undefined;
  /** 给定时装一层 host registry：每次调用都把目标主机交给 `exec.host`。 */
  readonly hostTarget?: (() => ToolHostTarget | undefined) | undefined;
  /** rtk 无说明 deny 时的审批服务结果；缺省为没有审批服务（失败关闭）。 */
  readonly approvalOutcome?:
    | "allowed-once"
    | "rejected"
    | "cancelled"
    | "unavailable"
    | ((request: RtkDenyApprovalRequest) => Promise<unknown>);
  /** 模拟宿主读取审批服务本身抛错；插件应按审批不可用失败关闭。 */
  readonly approvalGetterThrows?: boolean | undefined;
  /** 模拟宿主上下文没有 `get` 方法；插件应按审批不可用失败关闭。 */
  readonly approvalGetterMissing?: boolean | undefined;
}

/** 半栈对外的那一份：fake 是记账面，withAgent 是「真 agent 作用域里的遮蔽体」。 */
export interface PrefixHost {
  readonly fake: FakeBash;
  readonly installed: boolean;
  readonly deps: PrefixDeps;
  /** 遮蔽层安装记录（`PrefixDeps.health` 的同一份引用）；用例用它断言两条失败路径都置位。 */
  readonly health: PrefixMountState;
  readonly subprocess: SubprocessFace;
  readonly registrations: readonly { readonly agentId: string; readonly definition: ShadedTool }[];
  withAgent: (id?: string, toolName?: string) => ShadedTool;
  readonly prefixRecords: readonly PrefixRecord[];
  readonly approvalRequests: readonly RtkDenyApprovalRequest[];
  disposeFiber: () => Promise<void>;
  visibleShadows: () => readonly ShadedTool[];
}

/**
 * prefix 集成台架使用真实上下文、tool-bash 和 agent 作用域；工具调用经过
 * ctx.tools.execute 完整流水线，exec 与执行结果由宿主提供。
 */
export async function startPrefixHost(overrides: PrefixHostOverrides = {}): Promise<PrefixHost> {
  const subprocess = overrides.subprocess ?? activeFakeRtk?.subprocess ?? fakeSubprocess();
  /**
   * 会话工作目录的答案：真 agent 形状问用例给的 `ensure`（缺省读会话头、再缺省 process.cwd()），
   * 非 agent 形状退到会话头——与 `lib/rewrite-gate.ts` 的 `resolveWorkdir` 两级同源，这样插件算出来
   * 的 cwd 与 `tool-bash` 实际跑命令的那个目录一致。
   */
  const ensure = (agent?: unknown): Promise<string> => {
    if (isAgentLike(agent) && overrides.ensure !== undefined) {
      return overrides.ensure();
    }
    return Promise.resolve(sessionCwdOf(agent) ?? process.cwd());
  };
  const reply =
    overrides.reply ??
    ((): unknown => ({ kind: "foreground", exitCode: 0, stdout: { text: "ok" } }));
  const rig = await mountShellRig({
    subprocess,
    ensure,
    reply,
    ...(overrides.onExecute === undefined ? {} : { onExecute: overrides.onExecute }),
    ...(overrides.sandboxPolicy === undefined ? {} : { sandboxPolicy: overrides.sandboxPolicy }),
    ...(overrides.hostTarget === undefined ? {} : { hostTarget: overrides.hostTarget }),
  });
  const prefixRecords: PrefixRecord[] = [];
  const approvalRequests: RtkDenyApprovalRequest[] = [];
  if (overrides.approvalOutcome !== undefined) {
    const answer = overrides.approvalOutcome;
    rig.root.provide("approval", {
      request: async (request: RtkDenyApprovalRequest): Promise<unknown> => {
        approvalRequests.push(request);
        return typeof answer === "function" ? answer(request) : answer;
      },
    });
  }
  const scopes: { dispose?: () => Promise<void>; rawDispose: () => void | Promise<void> }[] = [];
  const scopesById = new Map<
    string,
    { ctx: CordisContext; rawDispose: () => void | Promise<void> }
  >();
  const agentsById = new Map<string, Record<string, unknown>>();
  const makeAgent = (id: string): Record<string, unknown> => {
    const key: Record<string, unknown> = { id };
    const scope = createScope(rig.inner, key);
    key["ctx"] = scope.ctx;
    key["session"] = { id: `sess-${id}`, header: { cwd: process.cwd() } };
    agentsById.set(id, key);
    scopesById.set(id, { ctx: scope.ctx, rawDispose: scope.rawDispose });
    scopes.push({ rawDispose: scope.rawDispose });
    return key;
  };
  const liveAgents = (overrides.liveAgentIds ?? []).map((id) => makeAgent(id));
  /** 插件读到的那份 `agents.list()`：用例可以整表替换（形状不保证的那几条靠它）。 */
  const listedForPlugin: readonly unknown[] = overrides.listedAgents ?? liveAgents;
  rig.root.provide("agents", {
    list: (): unknown => overrides.agentsListReply ?? listedForPlugin,
  });
  const messages: Messages = {
    ...MESSAGES.zh,
    cargoTestWarnHint: "cargo build / cargo check",
    spillSummary: "",
    spillLocation: "{path} {hint}",
    spillRelaxed: "{omitted} {path} {hint}",
    spillCapped: "{cap} {omitted} {path} {hint}",
    usageSummary: "",
    skillDescription: "",
    skillPointer: "",
    usageText: "",
  };
  const deps: PrefixDeps = {
    messages: (): Messages => messages,
    rewriteCache: createRewriteCache(16),
    rewrittenCalls: createRewrittenCalls(16),
    health: { installed: false, failed: false },
    insights: overrides.insights ?? {
      recordPrefix: (input: PrefixRecord) => {
        prefixRecords.push(input);
      },
    },
  };
  // type-escape: 逐字段装访问器的完整 options 再叠用例覆盖，Partial 叠加那一步与完整面不同源
  const pluginOptions = {
    enabled: (): boolean => true,
    forms: (): readonly string[] => ["prefix"],
    log: overrides.log,
    warn: overrides.warn,
    supported: (): boolean => true,
    denyCommands: (): readonly string[] => [],
    rewriteTimeoutMs: 5000,
    warnHint: (): boolean => true,
    rewriteHostEnv: (): string => "",
    ledgerPaths: { historyDb: "", recallDb: "" },
    ...overrides.options,
  } as unknown as PrefixOptions;
  const getTool = (name: string, scope?: unknown): unknown =>
    // type-escape: tools.get 在真 registry 上是泛型方法，这里只按 name 与 scope 两位调用，签名面收窄
    (rig.inner.tools.get as unknown as (toolName: string, toolScope?: unknown) => unknown)(
      name,
      scope,
    );
  const toolsGet = (name: string, scope?: unknown): unknown => {
    if (name === "run_code") {
      return overrides.runCode;
    }
    if (name === "pwsh") {
      if (overrides.pwsh === null) {
        return getTool("__rtk:no-pwsh", scope);
      }
      // 已注册的遮蔽工具优先于测试基线；否则装载自检会把基线误判为未安装遮蔽层。
      return getTool(name, scope) ?? overrides.pwsh;
    }
    if (name !== "bash") {
      return getTool(name, scope);
    }
    // 显式 null 和仅在 agent 作用域注册两种缺失形态，都通过不存在的工具名查询表达。
    if (overrides.bash === null || (overrides.bashNeedsScope === true && scope === undefined)) {
      return getTool("__rtk:no-bash", scope);
    }
    return overrides.bash ?? getTool(name, scope);
  };
  const baseline = toolsGet("bash");
  const baselineOf = (name: string): unknown => toolsGet(name);
  const registrations: { readonly agentId: string; readonly definition: ShadedTool }[] = [];
  const listenerNames: string[] = [];
  let agentCreated: ((payload: { agent: unknown }) => void) | undefined;
  const facadeOf = (child: CordisContext): PrefixContext =>
    // type-escape: facade 替身只实现遮蔽层真读到的成员，PrefixContext 的完整面（effect/fiber 的泛型签名）与替身不同源
    ({
      tools: { get: toolsGet },
      subprocess,
      workingDirectory: {
        ensure,
        get: (): string => process.cwd(),
        change: (): Promise<string> => Promise.resolve(process.cwd()),
      },
      get:
        overrides.approvalGetterMissing === true
          ? (undefined as never)
          : (name: string): unknown => {
              if (name === "approval" && overrides.approvalGetterThrows === true) {
                throw new Error("approval service unavailable");
              }
              return rig.root.get(name);
            },
      on: (name: string, listener: never): void => {
        listenerNames.push(name);
        if (name === AGENT_CREATED) {
          agentCreated = listener as (payload: { agent: unknown }) => void;
        }
        child.on(name as never, listener);
      },
      effect: ((execute: () => unknown, label?: string) =>
        child.effect(execute as never, label)) as never,
      fiber: child.fiber,
      logger: undefined,
    }) as unknown as PrefixContext;
  // type-escape: rig.inner.plugin 的返回是 cordis 的 fiber 句柄，测试只要 dispose 与 thenable 两位
  const prefixFiber = rig.inner.plugin(
    Object.assign(
      (child: CordisContext) => {
        installPrefixShadow(facadeOf(child), pluginOptions, deps);
      },
      { inject: ["tools", "subprocess", "workingDirectory", "shellEnv"] },
    ) as never,
    {} as never,
  ) as unknown as { dispose: () => Promise<void> } & PromiseLike<unknown>;
  // 等待依赖注入和插件装配完成，避免在监听器注册前读取装配状态。
  await prefixFiber;
  // 装配期为已有 agent 补装遮蔽层时不经过 withAgent，因此通过工具引用变化记录注册结果。
  for (const listed of liveAgents) {
    if (isRecord(listed) && typeof listed["id"] === "string") {
      const { id } = listed;
      const tool = toolsGet("bash", listed);
      if (
        tool !== undefined &&
        tool !== baseline &&
        !registrations.some((entry) => entry.agentId === id)
      ) {
        // type-escape: tool 来自真 registry 的运行期记录，注册账里只需要它是 ShadedTool
        registrations.push({ agentId: id, definition: tool as unknown as ShadedTool });
      }
    }
  }
  const executeBatch = async (
    input: unknown,
  ): Promise<{
    readonly results: readonly {
      readonly result: { readonly isError: boolean; readonly value?: unknown };
    }[];
  }> =>
    // 本条须保持「理由紧邻断言上一行」的排版：oxfmt 会把括号内的注释上提到左括号同一行，
    // 那时理由不再与断言相邻，逃逸门复红；同理也不能把理由写成与代码同行的注释，oxlint 的
    // no-inline-comments 会判红。下面这行 oxfmt-ignore 只锁这一处的排版。
    // oxfmt-ignore
    (
      // type-escape: tools.execute 在官方类型上是带重载的批量入口，这里按单个 input 布防
      rig.inner.tools.execute as unknown as (input: unknown) => Promise<{
        readonly results: readonly {
          readonly result: { readonly isError: boolean; readonly value?: unknown };
        }[];
      }>
    )(input);
  const runThroughPipeline = async (
    agent: Record<string, unknown>,
    args: unknown,
    exec: unknown,
  ): Promise<unknown> => {
    const extra = isRecord(exec) ? exec : {};
    const callId = typeof extra["callId"] === "string" ? extra["callId"] : "call-x";
    const name = typeof extra["name"] === "string" ? extra["name"] : "bash";
    const signal =
      extra["signal"] instanceof AbortSignal ? extra["signal"] : new AbortController().signal;
    const incoming = isRecord(exec) && isRecord(exec["agent"]) ? exec["agent"] : undefined;
    const batch = await withSessionCwd(agent, sessionCwdOf(incoming), async () =>
      executeBatch({
        calls: [
          { type: "tool-call", id: callId, name, arguments: JSON.stringify(prepareArgs(args)) },
        ],
        signal,
        agent,
      }),
    );
    const [first] = batch.results;
    if (first === undefined) {
      throw new Error("真流水线没有交回结果");
    }
    return first.result.isError ? first.result : first.result.value;
  };
  const withAgent = (id = "s1", toolName = "bash"): ShadedTool => {
    const agent = agentsById.get(id) ?? makeAgent(id);
    const scope = scopesById.get(id);
    const before = toolsGet(toolName, agent);
    if (scope === undefined) {
      throw new Error("真装配没有为 agent 留下作用域");
    }
    // type-escape: scope.ctx.emit 的官方签名是 cordis 事件系统的重载面，这里只按 name 与 payload 两位调用
    (scope.ctx.emit as unknown as (name: string, payload: unknown) => void)(AGENT_CREATED, {
      agent,
    });
    let resolved = toolsGet(toolName, agent);
    if (resolved === before && before === baselineOf(toolName)) {
      // 事件派发后若门禁仍未允许注册，直接调用 agent 创建监听作为测试兜底；
      // 未完成遮蔽时应表现为工具缺失，而不是继续执行原生 bash。
      agentCreated?.({ agent });
      resolved = toolsGet(toolName, agent);
    }
    // 以装配前工具引用为基线判断遮蔽是否生效；插件让路时也会保留同一引用。
    if (resolved === undefined || resolved === baselineOf(toolName)) {
      throw new Error("遮蔽层没有注册任何工具体");
    }
    const tool = resolved as ShadedTool & Record<string, unknown>;
    if (!registrations.some((entry) => entry.agentId === id)) {
      registrations.push({ agentId: id, definition: tool });
    }
    // 返回宿主注册工具的完整字段视图；执行入口仍经过真实工具流水线。
    return {
      ...tool,
      execute: (args: unknown, exec: unknown): Promise<unknown> =>
        runThroughPipeline(agent, args, exec),
    };
  };
  let disposed = false;
  const disposeFiber = async (): Promise<void> => {
    if (disposed) {
      return;
    }
    disposed = true;
    await prefixFiber.dispose();
    await Promise.all(
      scopes.map(async (scope) => {
        await scope.rawDispose();
      }),
    );
    await rig.root.fiber.dispose();
  };
  return {
    fake: { definition: baseline as Record<string, unknown>, received: rig.shell.received },
    installed: listenerNames.includes(AGENT_CREATED),
    deps,
    health: deps.health,
    subprocess,
    registrations,
    withAgent,
    prefixRecords,
    approvalRequests,
    disposeFiber,
    visibleShadows: (): readonly ShadedTool[] => registrations.map((entry) => entry.definition),
  };
}

/** 假 spill 存储：记下写进来的原文，回一句固定取回提示（形状与已发布的 dsh-spill-local 同）。 */
export interface SpillStoreStub {
  readonly saved?: readonly string[];
  saveText: (input: unknown) => Promise<{
    readonly locator: string;
    readonly bytes: number;
    readonly retrievalHint: string;
  }>;
}

/** 造一份 spill 存储替身：记下原文，回固定取回句（locator/bytes/retrievalHint 三件与官方同形）。 */
export function spillStub(): SpillStoreStub {
  const saved: string[] = [];
  return {
    saved,
    saveText: (input: unknown) => {
      const { content } = input as { content?: unknown };
      const text = typeof content === "string" ? content : "";
      saved.push(text);
      return Promise.resolve({
        locator: `/tmp/dsh-spill/stub/result-${String(saved.length)}.txt`,
        bytes: Buffer.byteLength(text, "utf8"),
        retrievalHint: "Use read with offset/limit, or grep this path to search within it.",
      });
    },
  };
}

/** startPipeHost 的开关。pipe 是假 rtk pipe 的回执；其余几项分别关掉/打开某一条判据。 */
export interface PipeHostOptions {
  readonly warns?: string[];
  readonly infos?: string[];
  readonly pipe?: { readonly exitCode: number; readonly stdout: string };
  /** 覆盖 pipe/hook 的子进程面：传 `realSubprocess()` 就让真 `rtk` 去跑（真实 CLI 回路靠这一位）。 */
  readonly subprocess?: SubprocessFace;
  readonly forms?: () => readonly string[];
  readonly enabled?: () => boolean;
  readonly supported?: () => boolean | undefined;
  readonly throwInListener?: boolean;
  readonly filters?: readonly string[];
  readonly minBytes?: () => number;
  readonly minGainRatio?: () => number;
  readonly stdoutCapBytes?: () => number;
  /** pipe/hook 子进程超时；脚本化回执使用较短超时，真实 CLI 回路需要更长时间。 */
  readonly pipeTimeoutMs?: number;
  readonly windowHeadLines?: () => number;
  readonly windowTailLines?: () => number;
  readonly hook?: () => HookEnv | undefined;
  readonly hookReply?: string;
  readonly filtersOf?: () => readonly string[];
  readonly spillStore?: SpillStoreStub;
  /** 传这个目录就让官方 LocalSpillStore 真落盘（不传则 spill 面缺席）。 */
  readonly spillRoot?: string;
  readonly log?: (line: string) => void;
  readonly messages?: () => Messages;
  readonly insights?: PipeDeps["insights"];
  /** 给定时装一层 host registry：每次调用都把目标主机交给 `exec.host`。 */
  readonly hostTarget?: (() => ToolHostTarget | undefined) | undefined;
}

/** 单次调用的形状开关：模拟「结果不是本插件产出的」那几种情况。 */
export interface PipeRunOverrides {
  readonly isError?: boolean;
  readonly name?: string;
  readonly args?: unknown;
  readonly callId?: string;
  readonly command?: string;
  readonly cwd?: string;
  readonly truncated?: boolean;
  readonly spillPath?: string;
  readonly agent?: unknown;
  readonly next?: () => unknown;
  readonly bareString?: boolean;
}

export type PipeInvokeOverrides = PipeRunOverrides & {
  readonly execOverrides?: Record<string, unknown>;
};

export interface PipeHost {
  run: (
    value: unknown,
    over?: PipeRunOverrides,
  ) => Promise<{
    readonly decision: unknown;
    readonly stdin: string;
    readonly piped: number;
    readonly cwd: string;
  }>;
  invokePostExecute: (
    value: unknown,
    over?: PipeInvokeOverrides,
  ) => Promise<{
    readonly decision: unknown;
    readonly exec: unknown;
    readonly stdin: string;
    readonly piped: number;
    readonly cwd: string;
  }>;
  readonly rewrittenCalls: RewrittenCalls;
  readonly pipeRecords: readonly PipeRecord[];
  hookCalls: () => number;
  hookStdin: () => string;
  hookEnv: () => Record<string, string | undefined>;
  dispose: () => void;
}

/** B 形态的真装配：只挂流水线需要的三位，工具由夹具定义（它模拟的是「别的工具产出的结果」）。 */
interface PipeRig {
  readonly inner: CordisContext;
  execute: (input: unknown) => Promise<unknown>;
  dispose: () => Promise<void>;
}

async function mountPipeRig(
  subprocess: SubprocessFace,
  defineFixture: (name: string) => Record<string, unknown>,
  hostTarget?: () => ToolHostTarget | undefined,
): Promise<PipeRig> {
  const root = new CordisContext();
  root.provide("sessionProjections", {
    register: (): (() => void) => () => {
      void 0;
    },
  });
  await root.plugin(SystemPrompt);
  await root.plugin(ToolRuntime);
  await root.plugin({ inject: nativeExecutorInject, apply: applyNativeExecutor });
  root.provide("subprocess", subprocess);
  root.provide("workingDirectory", {
    ensure: async (): Promise<string> => process.cwd(),
    get: (): string => process.cwd(),
    change: async (): Promise<string> => process.cwd(),
  });
  const innerRef: { current?: CordisContext | undefined } = {};
  await root.plugin(
    Object.assign(
      (ctx: CordisContext, _config: unknown) => {
        innerRef.current = ctx;
      },
      { inject: ["tools", "subprocess", "workingDirectory"] },
    ) as never,
    {} as never,
  );
  const inner = innerRef.current;
  if (inner === undefined) {
    throw new Error("真装配没有造出带 inject 的子上下文");
  }
  if (hostTarget !== undefined) {
    inner.tools.setHosts(bindingRegistry(hostTarget));
  }
  for (const name of ["bash", "read"]) {
    inner.tools.register(defineFixture(name) as never);
  }
  const { tools } = inner;
  const execute = async (input: unknown): Promise<unknown> =>
    // type-escape: execute 按单个 input 调用，泛型返回面在测试里用不上
    (tools.execute as unknown as (input: unknown) => Promise<unknown>)(input);
  return {
    inner,
    execute,
    dispose: async (): Promise<void> => {
      await root.fiber.dispose();
    },
  };
}

/** 真流水线下的 B 形态台架：工具走官方执行链，post-execute 由真 waterfall 派发。 */
export function startPipeHost(options: PipeHostOptions = {}): PipeHost {
  const pipe = options.pipe ?? { exitCode: 0, stdout: "" };
  let stdin = "";
  let piped = 0;
  let spawnCwd = "";
  let pluginPostExecute:
    | ((exec: unknown, result: unknown, next: () => Promise<unknown>) => Promise<unknown>)
    | undefined;
  let hookStdout = "";
  let hookCalls = 0;
  let hookEnv: Record<string, string | undefined> = {};
  /** 记录 pipe/hook 调用次数、标准输入、cwd 和子进程参数。 */
  const observed = (inner2: SubprocessFace): SubprocessFace => ({
    spawn(spec): never {
      const isHook = spec.argv[1] === "hook";
      if (isHook) {
        hookCalls += 1;
        hookEnv = spec.env ?? {};
      } else {
        piped += 1;
        spawnCwd = spec.cwd;
      }
      const stream = spec.stdio.stdin;
      const written = typeof stream === "object" && "data" in stream ? stream.data : "";
      if (isHook) {
        hookStdout = written;
      } else {
        stdin = written;
      }
      return inner2.spawn(spec) as never;
    },
  });
  /** 假 rtk：按 `pipe` / `hookReply` 回执，不真起进程。 */
  const scriptedSubprocess: SubprocessFace = {
    spawn(spec): never {
      const isHook = spec.argv[1] === "hook";
      const { promise, resolve } = Promise.withResolvers<{
        readonly exitCode: number | null;
        readonly signal: string | null;
      }>();
      resolve({ exitCode: isHook ? 0 : pipe.exitCode, signal: null });
      const text = isHook ? (options.hookReply ?? "") : pipe.stdout;
      return {
        done: promise,
        collected: { stdout: { readFrom: (): { text: string } => ({ text }) } },
        terminate: (): void => {
          // 假 pipe 不真的起进程。
        },
      } as never;
    },
  };
  const subprocess = observed(options.subprocess ?? scriptedSubprocess);
  const rewrittenCalls = createRewrittenCalls(16);
  const pipeRecords: PipeRecord[] = [];
  const pipeInsights: PipeDeps["insights"] = options.insights ?? {
    recordPipe: (input: PipeRecord) => {
      pipeRecords.push(input);
    },
  };
  const defaultMessages: Messages = {
    ...MESSAGES.zh,
    cargoTestWarnHint: "",
    spillSummary: "压缩前的完整输出已另存为文件",
    spillLocation: "压缩前的完整输出已存为 {path}。{hint}",
    spillRelaxed: "这一段删掉了 {omitted}；完整原文在 {path}。{hint}",
    spillCapped:
      "[rtk] 正文超过 {cap} 字节、已省掉 {omitted}（只留尾部）；完整原文在 {path}。{hint}",
    usageSummary: "",
    skillDescription: "",
    skillPointer: "",
    usageText: "",
  };
  const deps: PipeDeps = {
    messages: options.messages ?? ((): Messages => defaultMessages),
    rewrittenCalls,
    tokensOf: (text: string): number => Math.ceil(Buffer.byteLength(text, "utf8") / 4),
    fs: { readFile: (target: string) => readFile(target, "utf8") },
    log: {
      info: (...line: unknown[]): void => {
        options.infos?.push(line.map(String).join(" "));
      },
      warn: (...line: unknown[]): void => {
        options.warns?.push(line.map(String).join(" "));
      },
    },
    insights: pipeInsights,
  };
  // 测试工具按当前脚本返回结果；抛出异常用于构造工具错误结果。
  const script: { value: unknown; fail: boolean } = { value: undefined, fail: false };
  const defineFixture = (name: string): Record<string, unknown> => ({
    name,
    description: `fixture ${name}`,
    host: "bound",
    parameters: { type: "object", properties: {}, additionalProperties: true },
    output: {
      schema: {},
      render: (): { readonly type: "text"; readonly text: string }[] => [
        { type: "text", text: "fixture" },
      ],
    },
    execute: async (): Promise<unknown> => {
      if (script.fail) {
        throw new Error("fixture-result-error");
      }
      return script.value;
    },
  });
  let captured: unknown;
  let capturedCallId = "";
  let downstreamNext: (() => unknown) | undefined;
  let executeTool: ((input: unknown) => Promise<unknown>) | undefined;
  let disposeRig: (() => Promise<void>) | undefined;
  const ready = (async (): Promise<void> => {
    const rig = await mountPipeRig(subprocess, defineFixture, options.hostTarget);
    executeTool = (input: unknown): Promise<unknown> => rig.execute(input);
    disposeRig = (): Promise<void> => rig.dispose();
    // 观察者必须在插件之前注册：waterfall 先注册者在外层，才能看到插件最终交回的那一份。
    rig.inner.on(POST_EXECUTE_EVENT, (async (
      exec: unknown,
      _result: unknown,
      next: () => Promise<unknown>,
    ): Promise<unknown> => {
      // oxlint-disable-next-line node/callback-return -- async 监听器必须把 next() 的决定原样交回
      const decision = await next();
      if (isRecord(exec) && exec["callId"] === capturedCallId) {
        captured = decision;
      }
      return decision;
    }) as never);
    const spillStore =
      options.spillStore ??
      (options.spillRoot === undefined
        ? undefined
        : new LocalSpillStore(rig.inner, { root: options.spillRoot }));
    installPostExecuteListener(
      // type-escape: 监听器装配只吃 tools/subprocess/workingDirectory/get/on，HostContext 的其余成员不在这条路径上
      {
        tools: { get: (): undefined => undefined },
        subprocess,
        workingDirectory: { ensure: (): Promise<string> => Promise.resolve(process.cwd()) },
        get: (name: string): unknown => (name === "spillStore" ? spillStore : undefined),
        on: (name: never, listener: never): void => {
          if (name === POST_EXECUTE_EVENT && pluginPostExecute === undefined) {
            pluginPostExecute = listener as typeof pluginPostExecute;
          }
          rig.inner.on(name, listener);
        },
      } as unknown as HostContext,
      {
        enabled: options.enabled ?? ((): boolean => true),
        forms: options.forms ?? (() => ["pipe"]),
        log: options.log,
        supported: options.supported ?? ((): boolean | undefined => true),
        enabledFilters: () => options.filtersOf?.() ?? options.filters ?? ["cargo-test", "pytest"],
        minBytes: () => options.minBytes?.() ?? 16,
        minGainRatio: () => options.minGainRatio?.() ?? 0.95,
        stdoutCapBytes: (): number => {
          if (options.throwInListener === true) {
            throw new Error("stub-listener-boom");
          }
          return options.stdoutCapBytes?.() ?? 64_000;
        },
        windowHeadLines: () => options.windowHeadLines?.() ?? 50,
        windowTailLines: () => options.windowTailLines?.() ?? 200,
        pipeTimeoutMs: options.pipeTimeoutMs ?? 300,
        hook: () => options.hook?.(),
      },
      deps,
    );
    rig.inner.on(POST_EXECUTE_EVENT, (async (
      _exec: unknown,
      _result: unknown,
      next: () => Promise<unknown>,
    ): Promise<unknown> => {
      if (downstreamNext === undefined) {
        return next();
      }
      return downstreamNext();
    }) as never);
  })();
  const prepareExecution = (
    value: unknown,
    over: PipeRunOverrides = {},
  ): {
    readonly callId: string;
    readonly execAgent: Record<string, unknown> | undefined;
    readonly args: unknown;
  } => {
    const bare = over.bareString === true && typeof value === "string";
    const base = bare ? {} : asReceipt(value);
    const original = isRecord(base["stdout"]) ? base["stdout"] : {};
    const stdout: Record<string, unknown> = { ...original };
    if (over.truncated !== undefined) {
      stdout["truncated"] = over.truncated;
    }
    if (over.spillPath !== undefined) {
      stdout["spillPath"] = over.spillPath;
    }
    script.value = bare ? value : { ...base, stdout };
    script.fail = over.isError === true;
    const agent: Record<string, unknown> | undefined =
      over.agent === null
        ? undefined
        : ((over.agent as Record<string, unknown> | undefined) ?? { id: "s1" });
    // 构造仅有 session.header.cwd、没有 agent id 的执行上下文，覆盖工作目录的会话头回退路径。
    const execAgent: Record<string, unknown> | undefined =
      over.cwd === undefined ? agent : { ...agent, session: { header: { cwd: over.cwd } } };
    captured = undefined;
    capturedCallId = over.callId ?? "call-x";
    downstreamNext = over.next;
    const args: unknown =
      over.args === null ? {} : (over.args ?? { command: over.command ?? "cargo test" });
    return { callId: capturedCallId, execAgent, args };
  };
  const run = async (
    value: unknown,
    over: PipeRunOverrides = {},
  ): Promise<{
    readonly decision: unknown;
    readonly stdin: string;
    readonly piped: number;
    readonly cwd: string;
  }> => {
    await ready;
    if (executeTool === undefined) {
      throw new Error("真流水线未装配完成");
    }
    const { callId, execAgent, args } = prepareExecution(value, over);
    await executeTool({
      calls: [
        {
          type: "tool-call",
          id: callId,
          name: over.name ?? "bash",
          arguments: JSON.stringify(args),
        },
      ],
      signal: new AbortController().signal,
      ...(execAgent === undefined ? {} : { agent: execAgent }),
    });
    return { decision: captured, stdin, piped, cwd: spawnCwd };
  };
  const invokePostExecute = async (
    value: unknown,
    over: PipeInvokeOverrides = {},
  ): Promise<{
    readonly decision: unknown;
    readonly exec: unknown;
    readonly stdin: string;
    readonly piped: number;
    readonly cwd: string;
  }> => {
    await ready;
    if (pluginPostExecute === undefined) {
      throw new Error("post-execute 监听器未装配完成");
    }
    const { callId, execAgent, args } = prepareExecution(value, over);
    stdin = "";
    piped = 0;
    const exec = {
      callId,
      name: over.name ?? "bash",
      arguments: args,
      signal: new AbortController().signal,
      ...(execAgent === undefined ? {} : { agent: execAgent }),
      ...over.execOverrides,
    };
    const toolResult = { isError: false, value: script.value };
    const decision = await pluginPostExecute(exec, toolResult, async () => ({
      kind: "accept" as const,
    }));
    return { decision, exec, stdin, piped, cwd: spawnCwd };
  };
  return {
    run,
    invokePostExecute,
    rewrittenCalls,
    pipeRecords,
    hookCalls: (): number => hookCalls,
    hookStdin: (): string => hookStdout,
    hookEnv: (): Record<string, string | undefined> => hookEnv,
    dispose: (): void => {
      void (async (): Promise<void> => {
        await ready;
        await disposeRig?.();
      })();
    },
  };
}
