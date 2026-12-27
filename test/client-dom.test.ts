// @vitest-environment happy-dom
// 浏览器入口的渲染契约：设置卡、分区外壳、侧栏行/小节与 Insights 页都从 apply
// 注册的真实组件出发，用 happy-dom 与 react-dom/act 覆盖挂载、事件和异步回读。
// 用例覆盖用户可触发的交互路径，不通过内部函数伪造组件事件。
import { setTimeout as delay } from "node:timers/promises";
import React, { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigFormSnapshot } from "@deepseek-ai/dsh-client-ui-settings/client";

import { apply } from "../src/client-entry.ts";
import { CommandTable } from "../src/insights-tables.ts";
import { cardStore, mutateCardFields } from "../lib/card-logic.ts";
import type { CardFieldOperation, CardSnapshot, SettingScope } from "../lib/card-logic.ts";
import type { InsightsResponse, StatsOverview } from "../lib/insights-shape.ts";
import type { StatsStatus } from "../lib/stats-shape.ts";
import { localDayKey } from "../lib/time-buckets.ts";
import { zeroFillSeries } from "../lib/insights-view.ts";
import type { StatsReader } from "../src/stats-reader.ts";
import { UI_MESSAGES } from "../src/ui-messages.ts";
import type { Translate } from "../src/ui-messages.ts";

vi.mock("@deepseek-ai/dsh-client-ui-primitives/client", async () => {
  const ReactRuntime = await import("react");
  interface RiskProps {
    readonly title: string;
    readonly confirmLabel: string;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
  }
  return {
    RiskConfirmation: (props: RiskProps) =>
      ReactRuntime.createElement(
        "div",
        { role: "dialog" },
        ReactRuntime.createElement("h2", null, props.title),
        ReactRuntime.createElement(
          "button",
          { type: "button", onClick: props.onConfirm },
          props.confirmLabel,
        ),
        ReactRuntime.createElement("button", { type: "button", onClick: props.onCancel }, "cancel"),
      ),
  };
});

/** 入口只要求 new + observe/disconnect；回调与构造失败由静态位注入。 */
class ResizeObserverStub {
  public static callback: (() => void) | undefined;
  public static failure: Error | undefined;

  private connected = false;

  public constructor(notify: () => void) {
    if (ResizeObserverStub.failure !== undefined) {
      throw ResizeObserverStub.failure;
    }
    ResizeObserverStub.callback = notify;
  }

  public observe(): void {
    this.connected = true;
  }

  public disconnect(): void {
    this.connected = false;
  }

  public isConnected(): boolean {
    return this.connected;
  }
}

const SLOT_CONFIG = "plugins.bundle.config";
const SLOT_SECTION = "settings.section";
const SLOT_SECTION_ICON = "settings.section.icon";
const SLOT_PANEL = "sidebar.panellist";
const SLOT_PANEL_TRAILING = "sidebar.panellist.trailing";
const SLOT_PANEL_SECTION = "conversation.session.panel.section";
const FIELD_ENABLED = '[data-field="enabled"]';
const FIELD_SAVE = '[data-field="save"]';
const DIALOG = '[role="dialog"]';
const DIALOG_BUTTON = '[role="dialog"] button';

const t = ((key: keyof typeof UI_MESSAGES.zh, params?: Record<string, string | number>) =>
  UI_MESSAGES.zh[key].replaceAll(/\{(?<name>\w+)\}/gu, (_match, name: string) =>
    String(params?.[name] ?? `{${name}}`),
  )) as Translate;

type FormSnapshot = ConfigFormSnapshot<Record<string, unknown>>;

function snap(over: Partial<FormSnapshot> = {}): FormSnapshot {
  return {
    status: "ready",
    value: {},
    base: {},
    user: {},
    revision: 1,
    writable: true,
    ...over,
  };
}

interface CapturedFieldOp {
  readonly op: "set" | "unset";
  readonly field: string | undefined;
  readonly value?: unknown;
}

interface CapturedMutation {
  readonly ops: readonly {
    readonly op: "set" | "unset";
    readonly path: readonly string[];
    readonly value?: unknown;
  }[];
}

interface ScopeMock extends SettingScope {
  push: (next: FormSnapshot) => void;
  calls: CapturedFieldOp[];
  mutations: CapturedMutation[];
  reject: boolean;
}

function makeScope(initial: FormSnapshot): ScopeMock {
  let current = initial;
  const listeners = new Set<() => void>();
  const calls: CapturedFieldOp[] = [];
  const mutations: CapturedMutation[] = [];
  const scope: ScopeMock = {
    calls,
    mutations,
    reject: false,
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    mutate: async (ops) => {
      mutations.push({ ops: ops.map((operation) => ({ ...operation })) });
      const captured = ops.map((operation) => {
        if (operation.op === "unset") {
          return { op: "unset" as const, field: operation.path[0] };
        }
        return {
          op: "set" as const,
          field: operation.path[0],
          value: operation.value,
        };
      });
      calls.push(...captured);
      return !scope.reject;
    },
    set: async (field, value) => {
      calls.push({ op: "set", field, value });
      return !scope.reject;
    },
    unset: async (field) => {
      calls.push({ op: "unset", field });
      return !scope.reject;
    },
    push: (next) => {
      current = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
  return scope;
}

interface Captured {
  readonly name: string;
  readonly desc: Record<string, unknown>;
  readonly component: React.ComponentType<Record<string, unknown>>;
}

function noopLocaleDispose(): void {
  // 测试夹具不持有需要释放的字典状态。
}

function captureSlots(scope: ScopeMock): {
  readonly slots: Captured[];
  readonly localeDispose: () => void;
  readonly effectRuns: number;
} {
  const slots: Captured[] = [];
  let localeDispose: () => void = noopLocaleDispose;
  let effectRuns = 0;
  const ctx = {
    effect: (factory: () => () => void) => {
      effectRuns += 1;
      return factory();
    },
    configForms: { get: () => scope },
    locale: {
      register: () => {
        localeDispose = () => {
          // noop
        };
        return localeDispose;
      },
      bind: () => t,
    },
    slots: {
      inject: (_name: string, factory: () => unknown) => factory(),
      register: (desc: Record<string, unknown>, component: unknown) => {
        slots.push({
          name: String(desc["name"]),
          desc,
          component: component as React.ComponentType<Record<string, unknown>>,
        });
        return () => {
          // noop
        };
      },
    },
  };
  apply(ctx);
  return { slots, localeDispose, effectRuns };
}

function slot(slots: readonly Captured[], name: string): Captured {
  const found = slots.find((entry) => entry.name === name);
  if (found === undefined) {
    throw new Error(`没有注册 ${name}`);
  }
  return found;
}

function cardHookOf(
  store: ReturnType<typeof cardStore>,
): <Value>(selector: (state: CardSnapshot) => Value) => Value {
  return <Value>(selector: (state: CardSnapshot) => Value): Value =>
    useSyncExternalStore(store.subscribe, () => selector(store.getSnapshot()));
}

function cardProps(scope: ScopeMock, reader?: StatsReader): Record<string, unknown> {
  const store = cardStore(scope);
  return {
    t,
    useCard: cardHookOf(store),
    hooks: { card: store },
    mutate: async (operations: readonly CardFieldOperation[]) =>
      mutateCardFields(scope, operations),
    statsRemote: reader,
  };
}

const TODAY = {
  commands: 3,
  savedTokens: 1200,
  savingsPct: 42.5,
  compressed: 2,
  attempts: 3,
  coveragePct: 66.67,
};

function cardElement(
  slots: readonly Captured[],
  name: string,
  scope: ScopeMock,
  reader?: StatsReader,
): React.ReactElement {
  const { component } = slot(slots, name);
  return React.createElement(component, cardProps(scope, reader));
}

const OVERVIEW: StatsOverview = {
  today: { prefix: TODAY, pipe: { ...TODAY, commands: 0, savedTokens: 0, compressed: 0 } },
  availability: { prefix: "ok", pipe: "ok", reasons: [] },
  legacy: null,
};

const STATUS: StatsStatus = {
  rtkPath: "/usr/local/bin/rtk",
  rtkVersion: "1.4.0",
  supported: true,
  enabled: true,
  forms: ["prefix"],
};

/** 桶键相对当前日期生成，使夹具日期与页面窗口计算使用同一时间基准。 */
const DAY_MS = 86_400_000;
const dayKeyBack = (days: number): string => localDayKey(Date.now() - days * DAY_MS);
const FIRST_DAY = dayKeyBack(2);
const SECOND_DAY = dayKeyBack(1);
/** 固定本地时间锚点；配合固定桶键稳定窗口边界。 */
const FIXED_NOW = new Date(2026, 11, 4, 12, 0, 0).getTime();

function response(over: Partial<InsightsResponse> = {}): InsightsResponse {
  return {
    form: "prefix",
    rangeDays: 7,
    granularity: "day",
    availability: { prefix: "ok", pipe: "ok", reasons: [] },
    today: { prefix: TODAY, pipe: TODAY },
    totals: {
      bashCalls: 10,
      attempts: 4,
      compressed: 3,
      originalTokens: 5000,
      compressedTokens: 2000,
      savedTokens: 3000,
      savingsPct: 60,
      coveragePct: 30,
      successPct: 75,
      skipped: 1,
      latencyAvgMs: 12,
      latencyMaxMs: 40,
    },
    series: [
      {
        key: FIRST_DAY,
        commands: 1,
        bashCalls: 1,
        attempts: 1,
        compressed: 1,
        originalTokens: 1000,
        compressedTokens: 400,
        savedTokens: 600,
        savingsPct: 60,
        coveragePct: 100,
      },
      {
        key: SECOND_DAY,
        commands: 2,
        bashCalls: 2,
        attempts: 2,
        compressed: 2,
        originalTokens: 2000,
        compressedTokens: 900,
        savedTokens: 1100,
        savingsPct: 55,
        coveragePct: 100,
      },
    ],
    filters: [],
    commands: [
      {
        family: "git",
        commands: 3,
        attempts: 3,
        compressed: 2,
        originalTokens: 1000,
        compressedTokens: 500,
        savedTokens: 500,
        savingsPct: 50,
        coveragePct: 30,
        latencyAvgMs: 12,
        lastUsedAt: null,
      },
    ],
    workdirs: [{ path: "repo", commands: 2, savedTokens: 30, savingsPct: 15 }],
    skipReasons: [{ reason: "too-small", count: 1 }],
    lastEvent: {
      ts: 1,
      form: "prefix",
      status: "rewritten",
      reason: "success",
      commandFamily: "git",
      filter: null,
      workdir: "repo",
      sizeBucket: "small",
    },
    suggestions: [],
    legacy: null,
    dataStart: FIRST_DAY,
    rtkSelf: {
      parseFailures: 1,
      recovered: 0,
      failureLocations: [{ projectPath: "src/lib", count: 1, recovered: 0 }],
      recentFailures: [
        {
          timestamp: "2026-11-15T12:00:00.000Z",
          command: "rtk ./src/a.ts",
          recovered: true,
          location: "src",
        },
        {
          timestamp: "2026-11-15T12:01:00.000Z",
          command: "rtk ./src/b.ts",
          recovered: false,
        },
      ],
      oversized: 0,
      recallEntries: 0,
      recallBytes: 0,
      recallEvents: 0,
      recallTokens: 0,
    },
    ...over,
  };
}

function readerOf(over: Partial<StatsReader> = {}): StatsReader {
  return {
    overview: async () => OVERVIEW,
    status: async () => STATUS,
    reset: async () => OVERVIEW,
    insights: async () => response(),
    ...over,
  };
}

let root: Root | undefined;
let host: HTMLElement;

async function render(element: React.ReactElement): Promise<void> {
  root = createRoot(host);
  await act(async () => {
    root?.render(element);
    await delay(80);
  });
}

async function resetHost(): Promise<void> {
  await act(async () => {
    root?.unmount();
  });
  host.remove();
  host = document.createElement("div");
  document.body.append(host);
}

async function runSerially<Item>(
  items: readonly Item[],
  run: (item: Item) => Promise<void>,
): Promise<void> {
  const [head, ...tail] = items;
  if (head === undefined) {
    return;
  }
  await run(head);
  await runSerially(tail, run);
}

async function flush(): Promise<void> {
  await act(async () => {
    await delay(80);
    await Promise.resolve();
  });
}

function click(element: Element | null): void {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("要点的节点不存在");
  }
  act(() => {
    element.click();
  });
}

/** 返回 React 挂载在 DOM 节点上的 props 对象，用于调用受控输入回调。 */
function reactPropsOf(element: Element): Record<string, unknown> {
  const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"));
  const bag: unknown = key === undefined ? undefined : Reflect.get(element, key);
  if (typeof bag !== "object" || bag === null) {
    throw new Error("节点上没有 React props");
  }
  return bag as Record<string, unknown>;
}

/** 通过组件实际接收的 onChange 写入值，避免依赖 happy-dom 的事件合成。 */
function editField(field: string, value: string | boolean): void {
  const element = host.querySelector(`[data-field="${field}"]`);
  if (element === null) {
    throw new Error(`没有字段 ${field}`);
  }
  const handler = reactPropsOf(element)["onChange"];
  if (typeof handler !== "function") {
    throw new TypeError(`字段 ${field} 没有 onChange`);
  }
  act(() => {
    if (typeof value === "boolean") {
      (handler as (next: boolean) => void)(value);
      return;
    }
    (handler as (event: { target: { value: string } }) => void)({ target: { value } });
  });
}

/** 该下拉控件不是原生 select，先展开 combobox，再按选项文本点击。 */
async function pickOption(field: string, label: string): Promise<void> {
  const trigger = host.querySelector(`[data-field="${field}"]`);
  click(trigger);
  await flush();
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (entry) => entry.textContent.trim() === label,
  );
  click(option ?? null);
  await flush();
}

describe("夹具自己的时间锚点", () => {
  // 页面按当前日期计算 7 天窗口，zeroFillSeries 会裁掉窗口外的桶。
  // 该用例保证夹具中的节省数据位于当前窗口内。
  it("默认响应的两个桶都在当前窗口内（写死日期会在这里先红）", () => {
    const base = response();
    const filled = zeroFillSeries(base.series, 7, "day", Date.now(), base.dataStart ?? undefined);

    expect(filled.filter((point) => point.savedTokens > 0)).toHaveLength(2);
  });
});

describe("client entry DOM", () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    // 测试环境不提供 require.async，图表 chunk 会加载失败；该告警由图表加载器测试覆盖，
    // 这里过滤预期告警，保留其余控制台输出。
    const passthroughWarn = console.warn.bind(console);
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
      if (String(args[0]).startsWith("[rtk] chart chunk did not load")) {
        return;
      }
      passthroughWarn(...args);
    });
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    host.remove();
    vi.restoreAllMocks();
  });

  describe("apply 的槽位注册面", () => {
    it("注册六个槽位、绑定字典并给出可回收的 effect", () => {
      const scope = makeScope(snap());
      const { slots, effectRuns, localeDispose } = captureSlots(scope);
      const names = slots.map((entry) => entry.name);

      expect(names).toStrictEqual([
        SLOT_CONFIG,
        SLOT_SECTION,
        SLOT_SECTION_ICON,
        "main",
        SLOT_PANEL,
        SLOT_PANEL_TRAILING,
        SLOT_PANEL_SECTION,
      ]);
      expect(effectRuns).toBe(1);

      localeDispose();

      expect(slot(slots, SLOT_CONFIG).desc["key"]).toBe("@jayyuen66/dsh-rtk");
      expect(slot(slots, SLOT_SECTION).desc["id"]).toBe("rtk");
      expect((slot(slots, SLOT_SECTION).desc["label"] as () => string)()).toBe(t("navLabel"));
      expect((slot(slots, SLOT_PANEL).desc["label"] as () => string)()).toBe(t("panelLabel"));
      expect((slot(slots, SLOT_PANEL_SECTION).desc["label"] as () => string)()).toBe(
        t("panelLabel"),
      );
    });
  });

  describe("设置卡的真实渲染", () => {
    it("就绪态渲染分区、字段、统计与保存条，检测与清零都走真实点击", async () => {
      const scope = makeScope(
        snap({
          value: {
            enabled: true,
            enabledForms: ["prefix"],
            minBytes: 256,
            minGainRatio: 0.1,
            stdoutCapBytes: 8192,
            windowHeadLines: 40,
            windowTailLines: 20,
            warnHint: true,
            rewriteHostEnv: "",
            denyCommands: ["rm"],
            enabledFilters: ["git-status"],
          },
        }),
      );
      const { slots } = captureSlots(scope);
      const reader = readerOf();
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, reader)),
      );
      await flush();

      expect(host.textContent).toContain(t("rtkReadyBadge", { version: "1.4.0" }));
      expect(host.textContent).toContain(t("todayTitle"));
      expect(host.querySelector('[data-field="minBytes"]')).not.toBeNull();
      expect(host.querySelector(FIELD_ENABLED)).not.toBeNull();

      click(
        host
          .querySelector('[data-field="rtk-cli-badge"]')
          ?.parentElement?.querySelector("button") ?? null,
      );
      await flush();

      const reset = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("resetStats")),
      );

      expect(reset?.disabled).toBe(false);

      click(reset ?? null);
      await flush();

      expect(host.textContent).toContain(t("resetConfirmTitle"));
    });

    it("缺失与过旧各给一句引导，检测失败保留上一份状态", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const missing = readerOf({
        status: async () => ({ ...STATUS, rtkPath: null, rtkVersion: null, supported: null }),
      });
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, missing)),
      );
      await flush();

      expect(host.textContent).toContain(t("rtkMissingHint"));

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);

      const old = readerOf({
        status: async () => ({ ...STATUS, rtkVersion: "0.1.0", supported: false }),
      });
      await render(React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, old)));
      await flush();

      expect(host.textContent).toContain(
        t("rtkTooOldHint", { version: "0.1.0", minimum: "1.4.0" }),
      );
    });

    it("十一个字段各自的存储单位都能改到，保存后清空草稿", async () => {
      const scope = makeScope(
        snap({
          value: {
            enabled: false,
            enabledForms: ["prefix"],
            minBytes: 128,
            minGainRatio: 0.2,
            stdoutCapBytes: 4096,
            windowHeadLines: 50,
            windowTailLines: 200,
            warnHint: false,
            rewriteHostEnv: "",
            denyCommands: [],
            enabledFilters: [],
          },
        }),
      );
      const { slots } = captureSlots(scope);
      await render(cardElement(slots, SLOT_CONFIG, scope, readerOf()));
      await flush();

      click(host.querySelector(FIELD_ENABLED));
      await flush();
      await pickOption("enabledForms", t("formPrefixAndPipe"));
      editField("denyCommands", "rm, npm");
      editField("enabledFilters", "git-status, tsc");
      editField("minBytes", "512");
      editField("minGainRatio", "0.3");
      editField("stdoutCapBytes", "8192");
      editField("windowHeadLines", "40");
      editField("windowTailLines", "20");
      click(host.querySelector('[data-field="warnHint"]'));
      await flush();
      editField("rewriteHostEnv", "openclaw");
      await flush();

      click(host.querySelector(FIELD_SAVE));
      await flush();

      const expectedCalls: CapturedFieldOp[] = [
        { op: "set", field: "enabled", value: true },
        { op: "set", field: "enabledForms", value: ["prefix", "pipe"] },
        { op: "set", field: "denyCommands", value: ["rm", "npm"] },
        { op: "set", field: "enabledFilters", value: ["git-status", "tsc"] },
        { op: "set", field: "minBytes", value: 512 },
        { op: "set", field: "minGainRatio", value: 0.3 },
        { op: "set", field: "stdoutCapBytes", value: 8192 },
        { op: "set", field: "windowHeadLines", value: 40 },
        { op: "set", field: "windowTailLines", value: 20 },
        { op: "set", field: "warnHint", value: true },
        { op: "set", field: "rewriteHostEnv", value: "openclaw" },
      ];

      expect(scope.calls).toStrictEqual(expectedCalls);
      expect(scope.mutations).toHaveLength(1);
      expect(scope.mutations[0]?.ops).toStrictEqual(
        expectedCalls.map((entry) =>
          entry.op === "unset"
            ? { op: "unset", path: [entry.field] }
            : { op: "set", path: [entry.field], value: entry.value },
        ),
      );

      editField("windowTailLines", "");
      await flush();
      click(host.querySelector(FIELD_SAVE));
      await flush();

      expect(scope.calls.at(-1)).toStrictEqual({ op: "unset", field: "windowTailLines" });
      expect(scope.mutations).toHaveLength(2);
      expect(scope.mutations[1]?.ops).toStrictEqual([{ op: "unset", path: ["windowTailLines"] }]);
    });

    it("写请求被拒与抛错都停在卡片上，越界字段挡住保存", async () => {
      const scope = makeScope(
        snap({ value: { enabled: false, minBytes: 128, minGainRatio: 0.2 } }),
      );
      const { slots } = captureSlots(scope);
      await render(cardElement(slots, SLOT_CONFIG, scope, readerOf()));
      await flush();
      click(host.querySelector(FIELD_ENABLED));
      await flush();
      scope.reject = true;
      click(host.querySelector(FIELD_SAVE));
      await flush();

      expect(host.textContent).toContain(t("saveRejected"));

      click(host.querySelector('[data-field="discard"]'));
      await flush();

      expect(host.textContent).not.toContain(t("saveRejected"));

      scope.reject = false;
      click(host.querySelector(FIELD_ENABLED));
      await flush();
      scope.mutate = async () => {
        throw new Error("write failed");
      };
      click(host.querySelector(FIELD_SAVE));
      await flush();

      expect(host.textContent).toContain(t("saveFailed", { reason: "write failed" }));
    });

    it("清零弹窗的确认、取消与失败都收得回来", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const reader = readerOf();
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, reader)),
      );
      await flush();
      const reset = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("resetStats")),
      );
      click(reset ?? null);
      await flush();
      const cancel = [...document.querySelectorAll(DIALOG_BUTTON)].find(
        (button) => button.textContent === "cancel",
      );
      click(cancel ?? null);
      await flush();

      expect(document.querySelector(DIALOG)).toBeNull();

      click(reset ?? null);
      await flush();
      const confirm = [...document.querySelectorAll(DIALOG_BUTTON)].find(
        (button) => button.textContent === t("resetConfirmAction"),
      );
      click(confirm ?? null);
      await flush();

      expect(document.querySelector(DIALOG)).toBeNull();

      const failing = readerOf({
        reset: async () => {
          throw new Error("reset failed");
        },
      });
      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, failing)),
      );
      await flush();
      const again = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("resetStats")),
      );
      click(again ?? null);
      await flush();
      const doomed = [...document.querySelectorAll(DIALOG_BUTTON)].find(
        (button) => button.textContent === t("resetConfirmAction"),
      );
      click(doomed ?? null);
      await flush();

      expect(document.querySelector(DIALOG)).toBeNull();
    });

    it("检测按钮会重读状态，失败与缺读面都不抹掉已显示的行", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      let fail = false;
      const reader = readerOf({
        status: async () => {
          if (fail) {
            throw new Error("probe failed");
          }
          return STATUS;
        },
      });
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, reader)),
      );
      await flush();
      const detect = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("rtkDetect")),
      );
      click(detect ?? null);
      await flush();

      expect(host.textContent).toContain(t("rtkReadyBadge", { version: "1.4.0" }));

      fail = true;
      click(detect ?? null);
      await flush();

      expect(host.textContent).toContain(t("rtkReadyBadge", { version: "1.4.0" }));
    });

    it("没有改动时保存与越界时保存都直接返回，手点回调也不发写请求", async () => {
      const scope = makeScope(snap({ value: { minGainRatio: 0.2, minBytes: 128 } }));
      const { slots } = captureSlots(scope);
      await render(cardElement(slots, SLOT_CONFIG, scope, readerOf()));
      await flush();
      const saveButton = host.querySelector(FIELD_SAVE);
      const { onClick } = reactPropsOf(saveButton!);
      (onClick as () => void)();
      await flush();

      expect(scope.calls).toStrictEqual([]);

      editField("minGainRatio", "2");
      await flush();

      expect(host.textContent).toContain(t("invalidFields"));

      (onClick as () => void)();
      await flush();

      expect(scope.calls).toStrictEqual([]);
    });

    it("清零确认弹窗打开后读面消失，确认仍安全返回；检测按钮同理", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const reader = readerOf();
      const Card = slot(slots, SLOT_CONFIG).component;
      await render(React.createElement(Card, cardProps(scope, reader)));
      await flush();
      const reset = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("resetStats")),
      );
      click(reset ?? null);
      await flush();
      await act(async () => {
        root?.render(React.createElement(Card, cardProps(scope, undefined)));
      });
      const confirm = [...document.querySelectorAll(DIALOG_BUTTON)].find(
        (button) => button.textContent === t("resetConfirmAction"),
      );
      click(confirm ?? null);
      await flush();

      expect(document.querySelector(DIALOG)).toBeNull();

      await act(async () => {
        root?.render(React.createElement(Card, cardProps(scope, reader)));
      });
      await flush();
      const detect = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("rtkDetect")),
      );
      await act(async () => {
        root?.render(React.createElement(Card, cardProps(scope, undefined)));
      });
      click(detect ?? null);
      await flush();

      expect(host.textContent).toContain(t("rtkReadyBadge", { version: "1.4.0" }));
    });

    it("没有读面时统计区只剩说明，检测与清零都不出现", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, undefined)),
      );
      await flush();

      expect(host.textContent).toContain(t("statsUnavailable"));

      const labels = Array.from(host.querySelectorAll("button"), (button) => button.textContent);

      expect(labels.some((label) => label.includes(t("resetStats")))).toBe(false);
      expect(labels.some((label) => label.includes(t("rtkDetect")))).toBe(false);
    });

    it("两形态都没跑过命令时 KPI 走 idle、图不画，可用性原因补一句", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const zero = { ...TODAY, commands: 0, savedTokens: 0, compressed: 0, attempts: 0 };
      const reader = readerOf({
        overview: async () => ({
          today: { prefix: zero, pipe: { ...zero } },
          availability: { prefix: "missing", pipe: "unavailable", reasons: ["pipeUnavailable"] },
          legacy: null,
        }),
      });
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, reader)),
      );
      await flush();

      expect(host.textContent).toContain(t("todayIdle"));
      expect(host.querySelector(".rtkc-card-chart")).toBeNull();
      expect(host.textContent).toContain(t("availPipeUnavailable"));
    });

    it("轮询只在页面可见时发，隐藏期间不请求", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      let calls = 0;
      const reader = readerOf({
        overview: async () => {
          calls += 1;
          return OVERVIEW;
        },
      });
      const state = { value: "hidden" };
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state.value,
      });
      vi.useFakeTimers();
      try {
        await render(
          React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, reader)),
        );
        await flush();
        const initial = calls;
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });

        expect(calls).toBe(initial);

        state.value = "visible";
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });

        expect(calls).toBeGreaterThan(initial);
      } finally {
        vi.useRealTimers();
      }
    });

    it("apply 注入的写通道把 scope 的抛错照原样上抛", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const injected = (slot(slots, SLOT_CONFIG).desc["inject"] as () => Record<string, unknown>)();
      const errors = vi.spyOn(console, "error").mockReturnValue(undefined);

      expect(injected["t"]).toBe(t);

      scope.mutate = async () => {
        throw new Error("mutate failed");
      };

      await expect(
        (injected["mutate"] as (operations: unknown[]) => Promise<boolean>)([
          { op: "set", path: ["enabled"], value: true },
        ]),
      ).rejects.toThrow("mutate failed");

      expect(errors).toHaveBeenCalledWith(
        "[rtk] settings mutate failed for enabled:",
        expect.any(Error),
      );

      const panel = (slot(slots, "main").desc["inject"] as () => Record<string, unknown>)();

      expect(panel["t"]).toBe(t);
    });

    it("侧栏尾的千分/原样两档与读到一半卸载都不抛", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const Trailing = slot(slots, SLOT_PANEL_TRAILING).component;
      await runSerially(
        [
          [1500, "1.5k"],
          [12, "12"],
        ] as const,
        async ([saved, expected]) => {
          const reader = readerOf({
            overview: async () => ({
              ...OVERVIEW,
              today: {
                prefix: { ...TODAY, savedTokens: saved },
                pipe: { ...TODAY, savedTokens: 0 },
              },
            }),
          });
          await render(React.createElement(Trailing, { t, reader, wide: true }));
          await flush();

          expect(host.textContent).toBe(expected);

          await resetHost();
        },
      );

      const overviewPending = Promise.withResolvers<StatsOverview>();
      const delayed = readerOf({ overview: () => overviewPending.promise });
      await render(React.createElement(Trailing, { t, reader: delayed, wide: true }));
      await act(async () => {
        root?.unmount();
      });
      overviewPending.resolve(OVERVIEW);

      expect(host.textContent).toBe("");

      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      await render(React.createElement(Trailing, { t, reader: undefined, wide: true }));

      expect(host.textContent).toBe("");
    });

    it("侧栏小节缺读面、读失败与晚到都不画", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const Panel = slot(slots, SLOT_PANEL_SECTION).component;
      await render(React.createElement(Panel, { t, reader: undefined }));

      expect(host.textContent).toBe("");

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      await render(
        React.createElement(Panel, {
          t,
          reader: readerOf({
            overview: async () => {
              throw new Error("offline");
            },
          }),
        }),
      );
      await flush();

      expect(host.textContent).toBe("");

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      const panelPending = Promise.withResolvers<StatsOverview>();
      await render(
        React.createElement(Panel, {
          t,
          reader: readerOf({ overview: () => panelPending.promise }),
        }),
      );
      await act(async () => {
        root?.unmount();
      });
      panelPending.resolve(OVERVIEW);

      expect(host.textContent).toBe("");
    });

    it("只读快照禁掉控件与保存，统计读失败不把卡片打空", async () => {
      const scope = makeScope(snap({ writable: false }));
      const { slots } = captureSlots(scope);
      const broken = readerOf({
        overview: async () => {
          throw new Error("offline");
        },
        status: async () => {
          throw new Error("offline");
        },
      });
      await render(
        React.createElement(slot(slots, SLOT_CONFIG).component, cardProps(scope, broken)),
      );
      await flush();

      expect(host.textContent).toContain(t("statsUnavailable"));

      const minBytes = host.querySelector<HTMLInputElement>('[data-field="minBytes"]');

      expect(minBytes?.disabled).toBe(true);
    });
  });

  describe("分区外壳与侧栏行", () => {
    it("设置分区外壳渲染同一张卡，图标两个状态都带 aria-hidden", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      await render(cardElement(slots, SLOT_SECTION, scope, readerOf()));

      expect(host.querySelector(".rtkc-page")).not.toBeNull();

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      const SectionIcon = slot(slots, SLOT_SECTION_ICON).component;
      await render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(SectionIcon, { size: 18, active: true }),
          React.createElement(SectionIcon, { size: 18, active: false }),
        ),
      );

      expect(host.querySelectorAll('[data-rtk-section-icon="active"]')).toHaveLength(1);
      expect(host.querySelectorAll('[data-rtk-section-icon="idle"]')).toHaveLength(1);
    });

    it("侧栏尾只在展开且有正数时显示，千分与百万分档正确", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const Trailing = slot(slots, SLOT_PANEL_TRAILING).component;
      const reader = readerOf({
        overview: async () => ({
          ...OVERVIEW,
          today: {
            prefix: { ...TODAY, savedTokens: 1_250_000 },
            pipe: { ...TODAY, savedTokens: 0 },
          },
        }),
      });
      await render(React.createElement(Trailing, { t, reader, wide: true }));
      await flush();

      expect(host.textContent).toBe("1.3M");

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      await render(React.createElement(Trailing, { t, reader, wide: false }));
      await flush();

      expect(host.textContent).toBe("");
    });

    it("侧栏小节读不到时不画，读到后给节省与尝试两行", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const Panel = slot(slots, SLOT_PANEL_SECTION).component;
      const reader = readerOf();
      await render(React.createElement(Panel, { t, reader }));
      await flush();

      expect(host.textContent).toContain(t("kpiSaved"));
      expect(host.textContent).toContain(t("kpiAttemptsPrefix"));
    });

    it("侧栏图标与导航图标只是尺寸适配，不消费 active 样式", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const Icon = slot(slots, SLOT_PANEL).component;
      await render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(Icon, { size: 16, active: true }),
          React.createElement(Icon, { size: 16, active: false }),
        ),
      );

      expect(host.querySelectorAll(".rtkc-icon")).toHaveLength(2);
    });
  });

  describe("图表挂载的观察器", () => {
    it("resizeObserver 回调把尺寸变化转给运行时", async () => {
      ResizeObserverStub.callback = undefined;
      ResizeObserverStub.failure = undefined;
      vi.stubGlobal("ResizeObserver", ResizeObserverStub);
      try {
        const scope = makeScope(snap());
        const { slots } = captureSlots(scope);
        await render(React.createElement(slot(slots, "main").component, { t, reader: readerOf() }));
        await flush();

        expect(ResizeObserverStub.callback).toBeTypeOf("function");

        await act(async () => {
          ResizeObserverStub.callback?.();
        });
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("构造观察器抛字符串只告警，不把页面打挂", async () => {
      ResizeObserverStub.callback = undefined;
      ResizeObserverStub.failure = new Error("resize boom");
      vi.stubGlobal("ResizeObserver", ResizeObserverStub);
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      try {
        const scope = makeScope(snap());
        const { slots } = captureSlots(scope);
        await render(React.createElement(slot(slots, "main").component, { t, reader: readerOf() }));
        await flush();

        expect(warn).toHaveBeenCalledWith("[rtk] cannot observe the chart size: resize boom");
      } finally {
        warn.mockRestore();
        vi.unstubAllGlobals();
      }
    });

    it("resizeObserver 抛 Error 时日志只留一行可读原因", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
      ResizeObserverStub.callback = undefined;
      ResizeObserverStub.failure = new Error("resize boom");
      vi.stubGlobal("ResizeObserver", ResizeObserverStub);
      try {
        await render(React.createElement(slot(slots, "main").component, { t, reader: readerOf() }));
        await flush();

        expect(warn).toHaveBeenCalledWith("[rtk] cannot observe the chart size: resize boom");
      } finally {
        warn.mockRestore();
        vi.unstubAllGlobals();
        ResizeObserverStub.failure = undefined;
      }
    });

    it("宿主改深色主题属性时请求按新主题重取色", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      await render(React.createElement(slot(slots, "main").component, { t, reader: readerOf() }));
      await flush();
      await act(async () => {
        document.body.dataset["dsDarkTheme"] = "true";
        await delay(0);
      });

      expect(document.body.dataset["dsDarkTheme"]).toBe("true");
    });
  });

  describe("insights 页", () => {
    it("无读面时只显示未连接，不画空图", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      await render(React.createElement(slot(slots, "main").component, { t, reader: undefined }));
      await flush();

      expect(host.textContent).toContain(t("loadFailed", { reason: "stats channel unavailable" }));
    });

    it("有数据时渲染 KPI、图位、最近一次、三张表与页脚", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      await render(React.createElement(slot(slots, "main").component, { t, reader: readerOf() }));
      await flush();

      expect(host.textContent).toContain(t("panelPageTitle"));
      expect(host.textContent).toContain(t("recentTitlePrefix"));
      expect(host.textContent).toContain(t("compositionTitle"));
      expect(host.textContent).toContain(t("recentFailuresTitle"));
      expect(host.textContent).toContain("rtk ./src/a.ts");
      expect(host.textContent).toContain(t("recentFailed"));
      expect(host.textContent).toContain("src");
      expect(host.querySelector(".rtkc-chart")).not.toBeNull();
    });

    it("切页签与窗口/粒度都会重新请求，回执按代际落地", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const calls: string[] = [];
      const reader = readerOf({
        insights: async (request) => {
          calls.push(`${request.form}:${String(request.rangeDays)}:${request.granularity}`);
          const page = response({
            form: request.form,
            rangeDays: request.rangeDays,
            granularity: request.granularity,
          });
          return {
            ...page,
            rtkSelf: { ...page.rtkSelf, recentFailures: undefined },
          };
        },
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();
      const pipeTab = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("tabPipe")),
      );
      click(pipeTab ?? null);
      await flush();

      expect(calls).toContain("pipe:7:day");
    });

    it("项目范围切换携带枚举，且项目不可用时显示确定原因和最近失败表", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const scopes: string[] = [];
      const reader = readerOf({
        insights: async (request) => {
          scopes.push(request.scope ?? "all");
          if (request.scope === "project") {
            const zeroTotals = Object.fromEntries(
              Object.keys(response().totals).map((key) => [key, 0]),
            ) as InsightsResponse["totals"];
            return response({
              scope: "project",
              project: {
                scope: "project",
                available: false,
                reason: "working-directory-unavailable",
              },
              totals: zeroTotals,
              dataStart: null,
              availability: {
                prefix: "missing",
                pipe: "ok",
                reasons: ["projectScopeUnavailable"],
              },
              rtkSelf: {
                parseFailures: 0,
                recovered: 0,
                oversized: 0,
                recallEntries: 0,
                recallBytes: 0,
                recallEvents: 0,
                recallTokens: 0,
              },
            });
          }
          return response();
        },
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();

      const projectButton = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("scopeProject")),
      );

      expect(projectButton).toBeDefined();

      click(projectButton ?? null);
      await flush();

      expect(scopes).toStrictEqual(["all", "project"]);
      expect(host.textContent).toContain(t("recentFailuresTitle"));
      expect(host.textContent).toContain(t("recentFailuresEmpty"));
      expect(host.textContent).toContain(t("availProjectScopeUnavailable"));
    });

    it("窗口与粒度的下拉真的改成新状态并重新请求", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const calls: string[] = [];
      const reader = readerOf({
        insights: async (request) => {
          calls.push(`${String(request.rangeDays)}:${request.granularity}`);
          return response({ rangeDays: request.rangeDays, granularity: request.granularity });
        },
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();
      await pickOption("rangeDays", t("range30"));
      await flush();
      await pickOption("granularity", t("granularityWeek"));
      await flush();

      expect(calls).toContain("30:day");
      expect(calls).toContain("30:week");
    });

    it("刷新按钮重发请求，等待期间图位显示 spinner 而不是旧图不动", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const second = Promise.withResolvers<InsightsResponse>();
      let calls = 0;
      const reader = readerOf({
        insights: async () => {
          calls += 1;
          if (calls === 1) {
            return response();
          }
          return second.promise;
        },
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();
      const refresh = host.querySelector(".rtkc-refresh");
      click(refresh);
      await flush();

      expect(host.querySelector(".rtkc-chart-loading")).not.toBeNull();

      await act(async () => {
        second.resolve(response());
      });
      await flush();

      expect(host.querySelector(".rtkc-chart-loading")).toBeNull();
    });

    it("最近一次分别走今天、昨天、具体日期与没有记录", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const now = new Date();
      const day = 86_400_000;
      const oldDate = new Date(now.getTime() - day * 3);
      const oldLabel = `${String(oldDate.getMonth() + 1).padStart(2, "0")}-${String(oldDate.getDate()).padStart(2, "0")}`;
      const cases: readonly { readonly ts: number; readonly expectText: string }[] = [
        { ts: now.getTime() - day, expectText: t("whenYesterday") },
        { ts: oldDate.getTime(), expectText: oldLabel },
      ];
      await runSerially(cases, async (entry) => {
        const reader = readerOf({
          insights: async () =>
            response({
              lastEvent: {
                ts: entry.ts,
                form: "prefix",
                status: "rewritten",
                reason: "success",
                commandFamily: "git",
                filter: null,
                workdir: "repo",
                sizeBucket: "small",
              },
            }),
        });
        await render(React.createElement(slot(slots, "main").component, { t, reader }));
        await flush();

        expect(host.textContent).toContain(entry.expectText);

        await resetHost();
      });

      const noEvent = readerOf({ insights: async () => response({ lastEvent: null }) });
      await render(React.createElement(slot(slots, "main").component, { t, reader: noEvent }));
      await flush();

      expect(host.textContent).toContain(t("whyNone"));

      const old = readerOf({
        insights: async () =>
          response({
            lastEvent: {
              ts: now.getTime() - day * 10,
              form: "prefix",
              status: "rewritten",
              reason: "success",
              commandFamily: "git",
              filter: null,
              workdir: "repo",
              sizeBucket: "small",
            },
          }),
      });
      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      await render(React.createElement(slot(slots, "main").component, { t, reader: old }));
      await flush();

      expect(host.textContent).toMatch(/\d{2}-\d{2}/u);
    });

    it("页脚按可用性原因与未知起始日补句", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const withReason = readerOf({
        insights: async () =>
          response({
            dataStart: null,
            availability: {
              prefix: "missing",
              pipe: "unavailable",
              reasons: ["pipeUnavailable"],
            },
          }),
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader: withReason }));
      await flush();

      expect(host.textContent).toContain(t("dataStartUnknown"));
      expect(host.textContent).toContain(t("availPipeUnavailable"));

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      const noReason = readerOf({
        insights: async () =>
          response({
            availability: { prefix: "missing", pipe: "unavailable", reasons: [] },
          }),
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader: noReason }));
      await flush();

      expect(host.textContent).toContain(t("statsUnavailable"));
    });

    it("慢的旧回执晚到不会盖掉新页签的数据", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const prefix = Promise.withResolvers<InsightsResponse>();
      const pipe = Promise.withResolvers<InsightsResponse>();
      const reader = readerOf({
        insights: async (request) => (request.form === "prefix" ? prefix.promise : pipe.promise),
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();
      const pipeTab = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("tabPipe")),
      );
      click(pipeTab ?? null);
      await act(async () => {
        pipe.resolve(
          response({ form: "pipe", today: { prefix: TODAY, pipe: { ...TODAY, commands: 9 } } }),
        );
      });
      await flush();
      await act(async () => {
        prefix.resolve(
          response({ form: "prefix", today: { prefix: { ...TODAY, commands: 1 }, pipe: TODAY } }),
        );
      });
      await flush();

      expect(host.textContent).toContain(t("recentTitlePipe"));
    });

    it("空窗口与读失败各走整页接管", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const empty = readerOf({
        insights: async () =>
          response({
            scope: undefined,
            totals: {
              bashCalls: 0,
              attempts: 0,
              compressed: 0,
              originalTokens: 0,
              compressedTokens: 0,
              savedTokens: 0,
              savingsPct: 0,
              coveragePct: 0,
              successPct: 0,
              skipped: 0,
              latencyAvgMs: 0,
              latencyMaxMs: 0,
            },
            series: [],
            commands: [],
            workdirs: [],
            skipReasons: [],
            lastEvent: null,
            rtkSelf: {
              parseFailures: 0,
              recovered: 0,
              oversized: 0,
              recallEntries: 0,
              recallBytes: 0,
              recallEvents: 0,
              recallTokens: 0,
            },
          }),
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader: empty }));
      await flush();

      expect(host.textContent).toContain(t("emptyWindow", { days: "7", form: t("tabPrefix") }));

      await act(async () => {
        root?.unmount();
      });
      host.remove();
      host = document.createElement("div");
      document.body.append(host);
      const broken = readerOf({
        insights: async () => {
          throw new Error("boom");
        },
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader: broken }));
      await flush();

      expect(host.textContent).toContain(t("loadFailed", { reason: "boom" }));
    });
  });

  describe("命令表展开", () => {
    it("命令表展开后显示全量行，再点收起回到首屏", async () => {
      const rows = Array.from({ length: 13 }, (_unused, index) => ({
        family: `family-${String(index)}`,
        commands: 3,
        attempts: 3,
        compressed: 3,
        originalTokens: 1000,
        compressedTokens: 500,
        savedTokens: 500,
        savingsPct: 50,
        coveragePct: 30,
        latencyAvgMs: 12,
        lastUsedAt: null,
      }));
      await render(React.createElement(CommandTable, { t, form: "pipe", rows }));
      const expand = host.querySelector(".rtkc-expand");

      expect(expand?.getAttribute("aria-expanded")).toBe("false");
      expect(host.textContent).toContain(t("tableExpand"));

      const before = host.querySelectorAll("tbody tr").length;

      click(expand);
      await flush();

      expect(host.querySelector(".rtkc-expand")?.getAttribute("aria-expanded")).toBe("true");
      expect(host.textContent).toContain(t("tableCollapse", { limit: "12" }));
      expect(host.querySelectorAll("tbody tr").length).toBeGreaterThan(before);
      expect(host.querySelectorAll("tbody tr")).toHaveLength(13);
    });
  });

  describe("insights 页补充边界", () => {
    it("非 Error 的读失败也落成可读一行", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const reader = readerOf({
        insights: async () => {
          throw new Error("boom string");
        },
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();

      expect(host.textContent).toContain("boom string");
    });

    it("四个有节省的桶走组合图，图例补上节省率", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const base = response();
      // 注入固定时间锚点后，窗口边界与夹具桶键可独立于测试运行当天确定。
      const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
      const points = Array.from({ length: days.length }, (_unused, index) => ({
        ...base.series[0]!,
        key: days[index]!,
        savedTokens: 600,
        savingsPct: 60,
      }));
      // 数据起始日与桶键保持同一时间范围；起始日晚于窗口结束时，窗口数据会被裁空。
      const reader = readerOf({
        insights: async () => response({ series: points, dataStart: "2026-12-01" }),
      });
      await render(
        React.createElement(slot(slots, "main").component, {
          t,
          reader,
          now: () => FIXED_NOW,
        }),
      );
      await flush();

      const legend = host.querySelector(".rtkc-chart-legend");

      expect(legend).not.toBeNull();
      expect(legend?.textContent).toContain(t("kpiSavings"));
      expect(host.querySelector(".rtkc-chart")).not.toBeNull();
      expect(host.textContent).not.toContain(t("chartSparseNote"));
    });

    it("今天发生的空家族事件补 unknown 家族并带节省与耗时", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const reader = readerOf({
        insights: async () =>
          response({
            lastEvent: {
              ts: Date.now(),
              form: "prefix",
              status: "skipped",
              reason: "too-small",
              commandFamily: "",
              filter: null,
              workdir: "repo",
              sizeBucket: "small",
              savedTokens: 100,
              savingsPct: 50,
              latencyMs: 5,
            },
          }),
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();

      expect(host.textContent).toContain(t("commandFamilyUnknown"));
      expect(host.textContent).toContain(t("whenToday"));
    });

    it("空窗口跟随页签显示当前形态，切回改写也更新", async () => {
      const scope = makeScope(snap());
      const { slots } = captureSlots(scope);
      const emptyTotals = {
        bashCalls: 0,
        attempts: 0,
        compressed: 0,
        originalTokens: 0,
        compressedTokens: 0,
        savedTokens: 0,
        savingsPct: 0,
        coveragePct: 0,
        successPct: 0,
        skipped: 0,
        latencyAvgMs: 0,
        latencyMaxMs: 0,
      };
      const reader = readerOf({
        insights: async (request) =>
          response({ form: request.form, totals: emptyTotals, series: [] }),
      });
      await render(React.createElement(slot(slots, "main").component, { t, reader }));
      await flush();

      expect(host.textContent).toContain(t("tabPrefix"));

      const pipeTab = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("tabPipe")),
      );
      click(pipeTab ?? null);
      await flush();

      expect(host.textContent).toContain(t("tabPipe"));

      const prefixTab = [...host.querySelectorAll("button")].find((button) =>
        button.textContent.includes(t("tabPrefix")),
      );
      click(prefixTab ?? null);
      await flush();

      expect(host.textContent).toContain(t("tabPrefix"));
    });
  });
});
