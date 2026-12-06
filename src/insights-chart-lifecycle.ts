// 图表容器的生命周期：一个容器上「挂哪张图、什么时候换、什么时候拆」。
//
// 这个文件刻意不认识 React 与 DOM：容器只按调用方给的身份比较（泛型 Node），
// 挂载与取色都从依赖注入进来。这样并发规则可以在 Node 里用假节点、假句柄直接测，
// 不必把真正的 ECharts 与浏览器拖进单测。
//
// 三条规则：
//   1. 同一时刻只允许一趟挂载。后来者只把「想要什么」记下来，等这一趟落地再决定
//      接管还是拆掉。ECharts 对同一 DOM 的二次 init 返回同一个实例，两趟同时在飞时，
//      先落地的那趟一旦 dispose，会把后一趟刚拿到的图一起拆掉。
//   2. 任何 await 之后都重新读最新意图（节点、规格、主题），不回放排队时的快照。
//      主题切换与规格更新因此不会互相覆盖。
//   3. 结果只报给「当前仍然有效」的意图：容器换了、规格清空、组件卸载之后，
//      旧趟的失败不许把新图标成失败。
import type { ChartHandle, ChartInput } from "./insights-chart-spec.ts";

/** 生命周期引擎需要的宿主能力。`Node` 是容器身份，浏览器里就是 `HTMLElement`。 */
export interface ChartLifecycleDeps<Node> {
  /** 在容器上建图；失败时返回 undefined（加载失败与建图失败对外是同一件事）。 */
  readonly mount: (
    node: Node,
    spec: ChartInput,
    signal: AbortSignal,
  ) => Promise<ChartHandle | undefined>;
  /** 按当前主题给规格补色；同一份数据每次更新前都重新取，避免回放旧配色。 */
  readonly theme: (node: Node, spec: ChartInput) => ChartInput;
  /** 把「这一屏现在有没有图」告诉调用方；只在意图仍然有效时调用。 */
  readonly report: (failed: boolean) => void;
  readonly warn: (message: string, error?: unknown) => void;
}

/** 工厂族：柱图与组合图共用 `mountChart`，只有饼图走另一套。 */
type ChartFamily = "chart" | "pie";

interface ChartTask<Node> {
  readonly node: Node;
  readonly family: ChartFamily;
  readonly spec: ChartInput;
  /** 这一趟挂载的取消信号；共享的 chunk 加载不随它取消。 */
  readonly signal: AbortSignal;
  /** 取消这一趟；只作用于本次挂载。 */
  readonly cancel: () => void;
  readonly promise: Promise<ChartHandle | undefined>;
}

function familyOf(spec: ChartInput): ChartFamily {
  return spec.kind === "pie" ? "pie" : "chart";
}

/** 一趟挂载落地后的去向：接着画、到此为止，或按最新意图重来。 */
type SettleAction = "paint" | "stop" | "retry";

/** 一个容器上的图表运行时。方法都可在 React 的 ref / effect 里直接调用。 */
export interface ChartRuntime<Node> {
  readonly node: Node | undefined;
  readonly bind: (node: Node | null) => void;
  readonly setSpec: (spec: ChartInput | undefined) => void;
  readonly activate: () => void;
  readonly deactivate: () => void;
  readonly request: () => void;
  readonly resize: () => void;
  /** 打开/关闭 ECharts loading；句柄还没挂上时先记住，挂上那一刻再补。 */
  readonly setLoading: (loading: boolean) => void;
}

class ChartRuntimeImpl<Node> implements ChartRuntime<Node> {
  private readonly deps: ChartLifecycleDeps<Node>;

  private nodeValue: Node | undefined;

  private spec: ChartInput | undefined;

  private handle: ChartHandle | undefined;

  private handleFamily: ChartFamily | undefined;

  /** 当前是否要盖 loading。挂载是异步的，所以它可能先于句柄存在。 */
  private loading = false;

  private task: ChartTask<Node> | undefined;

  /** 组件的生命周期是否处于「在场」：StrictMode 重放会成对地 deactivate / activate。 */
  private active = false;

  /** pump 是否在跑；跑着的时候新请求只置 dirty，不另起一趟。 */
  private running = false;

  private dirty = false;

  /** 请求序号：一次 update 落地时用它判断「这期间有没有新请求」，避免同一帧重复 setOption。 */
  private version = 0;

  public constructor(deps: ChartLifecycleDeps<Node>, initialSpec: ChartInput | undefined) {
    this.deps = deps;
    this.spec = initialSpec;
  }

  public get node(): Node | undefined {
    return this.nodeValue;
  }

  public bind(next: Node | null): void {
    const normalized = next ?? undefined;
    if (this.nodeValue === normalized) {
      return;
    }
    this.nodeValue = normalized;
    // 容器换了，旧图不能留在旧节点上；在途的那一趟也失去归属，先 abort 再让新节点重挂。
    this.abortTask();
    this.disposeHandle();
    this.request();
  }

  public setSpec(spec: ChartInput | undefined): void {
    const changed = this.spec !== spec;
    this.spec = spec;
    if (changed) {
      // 规格换了，等 chunk 的那一趟即使落地也不再是当前意图；abort 让它别碰新容器。
      this.abortTask();
    }
    this.request();
  }

  public activate(): void {
    this.active = true;
    this.request();
  }

  public deactivate(): void {
    this.active = false;
    // 在途的那一趟先取消：等 chunk 的旧请求不可以在卸载后继续 init/画图。共享的 chunk
    // 加载本身不在这里取消——同一趟下载可能还有别的调用者在等。
    this.abortTask();
    this.disposeHandle();
    this.request();
  }

  public request(): void {
    this.version += 1;
    this.dirty = true;
    if (this.running) {
      return;
    }
    this.running = true;
    // 不在 ref / effect 的提交阶段同步跑：挂载要让出一帧，StrictMode 的
    // deactivate / activate 才能在真正的 init 之前落定。
    queueMicrotask(() => {
      void this.pump();
    });
  }

  public resize(): void {
    const { handle } = this;
    if (handle === undefined) {
      return;
    }
    try {
      handle.resize();
    } catch (error) {
      // gates-allow: 尺寸同步失败只告警；这一趟没有可返回的结果
      this.deps.warn("[rtk] cannot resize the chart", error);
    }
  }

  public setLoading(loading: boolean): void {
    if (this.loading === loading) {
      return;
    }
    this.loading = loading;
    this.syncLoading();
  }

  private syncLoading(): void {
    const { handle } = this;
    if (handle === undefined) {
      return;
    }
    try {
      if (this.loading) {
        handle.showLoading?.();
      } else {
        handle.hideLoading?.();
      }
    } catch (error) {
      // gates-allow: loading 遮罩切换失败只告警；这一趟没有可返回的结果
      this.deps.warn("[rtk] cannot toggle chart loading", error);
    }
  }

  /** 把结果报给调用方。所有调用点都已在 `active` 为真时才会走到这里。 */
  private report(failed: boolean): void {
    this.deps.report(failed);
  }

  /** 取消在途挂载；只 abort 本次挂载，不碰共享的 chunk 加载。 */
  private abortTask(): void {
    this.task?.cancel();
  }

  private disposeHandle(): void {
    const { handle } = this;
    this.handle = undefined;
    this.handleFamily = undefined;
    if (handle === undefined) {
      return;
    }
    this.disposeValue(handle);
  }

  /** 接管失败时也要把已经建出来的实例拆掉，否则 DOM 上的 `_echarts_instance_` 会留住它。 */
  private disposeValue(handle: ChartHandle | undefined): void {
    if (handle === undefined) {
      return;
    }
    try {
      handle.dispose();
    } catch (error) {
      // gates-allow: 卸载失败只告警；dispose 的调用方不等返回值
      this.deps.warn("[rtk] cannot dispose the chart", error);
    }
  }

  /** 挂载失败不向 pump 抛错：失败是「这一趟没成」，不是「运行时坏了」。 */
  private async mountSafely(
    node: Node,
    spec: ChartInput,
    signal: AbortSignal,
  ): Promise<ChartHandle | undefined> {
    let result: ChartHandle | undefined;
    try {
      result = await this.deps.mount(node, spec, signal);
    } catch (error) {
      this.deps.warn("[rtk] cannot attach the chart", error);
      return undefined as ChartHandle | undefined;
    }
    return result;
  }

  /**
   * 等一趟挂载落地，并判断它的结果还能不能用。
   *
   * 只有「未被取消 + 同一容器 + 仍要图 + 工厂族没变」才接管。族变了说明这张图已经过期，
   * 即使画出来了也要拆掉重挂（柱图与组合图同族，`mountChart.update` 支持两者切换）。
   */
  private async settleTask(task: ChartTask<Node>): Promise<SettleAction> {
    const mounted = await task.promise;
    // pump 是串行的：settle 拿到的永远是当前 task，不存在「等待期间被换掉」的第二趟。
    this.task = undefined;
    if (
      mounted !== undefined &&
      !task.signal.aborted &&
      this.active &&
      this.nodeValue === task.node &&
      this.spec !== undefined &&
      familyOf(this.spec) === task.family
    ) {
      this.disposeHandle();
      this.handle = mounted;
      this.handleFamily = task.family;
      this.syncLoading();
      return "paint";
    }

    this.disposeValue(mounted);
    if (!this.active) {
      return "stop";
    }
    if (this.spec === undefined) {
      this.report(false);
      return "stop";
    }
    if (this.nodeValue === undefined) {
      return "stop";
    }
    if (task.signal.aborted || this.nodeValue !== task.node || this.spec !== task.spec) {
      // 意图在挂载期间变了（卸载重绑、换规格、换容器）：下一轮按最新意图重来，
      // 旧趟的失败不报。abort 后 StrictMode 又 activate 回来也走这里。
      this.dirty = true;
      return "retry";
    }
    // 节点、规格都没变，是这一趟本身失败。报一次，等下一次显式请求再试。
    this.report(true);
    return "stop";
  }

  private async reconcile(): Promise<void> {
    const { task } = this;
    if (task === undefined) {
      this.paint();
      return;
    }
    const action = await this.settleTask(task);
    if (action === "paint") {
      this.paint();
    }
  }

  /** 按当前意图画：撤图、换类型重挂、首次挂载，或就地更新。 */
  private paint(): void {
    if (!this.active) {
      return;
    }
    const { nodeValue: node, spec } = this;
    if (spec === undefined) {
      this.disposeHandle();
      this.report(false);
      return;
    }
    if (node === undefined) {
      // 容器暂时不在（ref 解绑、StrictMode 的解绑重绑之间）：留住 failed 状态，
      // 等容器回来再重试；这里不能报 false，否则会和调用方的「失败就摘容器」形成死循环。
      this.disposeHandle();
      return;
    }
    if (this.handle !== undefined && this.handleFamily !== familyOf(spec)) {
      this.disposeHandle();
    }
    if (this.handle === undefined) {
      this.startMount(node, spec);
      return;
    }
    this.updateHandle(this.handle, node, spec);
  }

  private startMount(node: Node, spec: ChartInput): void {
    let themed: ChartInput;
    try {
      themed = this.deps.theme(node, spec);
    } catch (error) {
      this.deps.warn("[rtk] cannot read the chart palette", error);
      this.report(true);
      return;
    }
    const controller = new AbortController();
    // 先把 task 放进 this.task，再启动挂载：同步 reject 的挂载也不会在 task 赋值前
    // 被 abortTask 看到空档。
    const deferred = Promise.withResolvers<ChartHandle | undefined>();
    const task: ChartTask<Node> = {
      node,
      family: familyOf(spec),
      spec,
      signal: controller.signal,
      cancel: () => {
        controller.abort();
      },
      promise: deferred.promise,
    };
    this.task = task;
    void (async () => {
      try {
        deferred.resolve(await this.mountSafely(node, themed, controller.signal));
      } catch (error) {
        // gates-allow: reject 是这趟挂载的失败出口，错误交给等待方而不是在本层吞掉
        deferred.reject(error);
      }
    })();
    // 本轮 pump 收尾后会看到 dirty，再起一轮去 await 这趟挂载。
    this.dirty = true;
  }

  private updateHandle(handle: ChartHandle, node: Node, spec: ChartInput): void {
    const { version } = this;
    try {
      // 更新前重新取色：等待挂载期间主题可能已经变了，不能回放排队时的快照。
      handle.update(this.deps.theme(node, spec));
      // `setOption` 会顺手把 loading 摘掉（ECharts 的行为），所以每次就地更新之后
      // 按当前意图再盖回去；请求还在路上时不能让 spinner 被一次重绘抹掉。
      this.syncLoading();
      this.report(false);
      // 这期间没有新请求，说明这次 update 已经把最新意图画进去了；把 dirty 还回去，
      // 免得 pump 下一圈拿同一份规格再 setOption 一次。若 report 里又触发了请求，
      // version 已经不同，保留 dirty 让下一圈处理。
      if (this.version === version) {
        this.dirty = false;
      }
    } catch (error) {
      // gates-allow: 更新失败只告警并上报失败态；updateHandle 没有可返回的结果
      this.deps.warn("[rtk] cannot update the chart", error);
      this.report(true);
    }
  }

  private async pump(): Promise<void> {
    try {
      // `request` 只在置脏后调度 pump，所以进到这里 dirty 必然为真；不再留一条
      // 「没脏就退出」的不可达分支。
      this.dirty = false;
      await this.reconcile();
    } catch (error) {
      // gates-allow: pump 的失败出口是告警 + 失败态；finally 还要复位 running
      this.deps.warn("[rtk] chart lifecycle failed", error);
      this.report(true);
    } finally {
      this.running = false;
    }
    // 最后一轮 reconcile 期间又来的请求不能被丢掉。
    if (this.dirty) {
      this.request();
    }
  }
}

/**
 * 建一个容器对应的运行时。`initialSpec` 只作为首帧的意图，之后由 `setSpec` 更新。
 */
export function createChartRuntime<Node>(
  deps: ChartLifecycleDeps<Node>,
  initialSpec: ChartInput | undefined,
): ChartRuntime<Node> {
  return new ChartRuntimeImpl(deps, initialSpec);
}
