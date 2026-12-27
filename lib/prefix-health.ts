/**
 * 命令改写（prefix）这一层在运行期到底有没有装上。
 *
 * prefix 统计只在遮蔽体实际执行后记录分母；配置关闭、安装失败和尚未执行在账本中都可能表现为零。
 * 运行期健康状态需要单独的数据面，不能让界面仅凭“没有成功改写”猜测原因。
 *
 * 判定只看**运行期事实**，不看历史账本：配置关掉 / 版本不够 / 形态里没有 prefix → `off`；
 * 已经装成过一次 → `ok`；尝试过但全部失败 → `unmounted`。
 *
 * 为什么成功只记一次、不回退：`tools/change` 会把被换掉的遮蔽体装回去，而单个 agent 销毁
 * 时它的遮蔽体随作用域一起回收——那是正常生命周期，不代表整台 host「装不上」。
 * @module
 */

/** 装配期观察到的遮蔽层状态；两个位都只增不减（理由见文件头）。 */
export interface PrefixMountState {
  /** 至少一个 agent 上成功注册过遮蔽体。 */
  installed: boolean;
  /** 至少一次安装尝试失败（没有 shell、注册被拒、装完自检失败、rtk 不在 PATH）。 */
  failed: boolean;
}

/**
 * 命令改写的运行期可用性。
 *
 * - `off`：用户或版本把改写关了（`enabled: false`、`supported: false`、`enabledForms` 没有 prefix）。
 * - `ok`：装配正常；有没有数据交给账本说。
 * - `unmounted`：配置开着，但这台 host 里没有一次成功安装（遮蔽层缺席的原因见日志那一行）。
 */
export type PrefixHealth = "ok" | "off" | "unmounted";

/**
 * 由装配期参数与安装记录折出一格可用性。
 *
 * 顺序是刻意的：**配置关掉优先于一切**——用户自己关的改写不该被说成「装不上」，否则下一步
 * 动作会指向错误的方向（去查 PATH / 作用域，而实际只需要把开关打开）。
 * @param input - 现读的配置与安装记录
 * @returns 命令改写这一格的可用性
 */
export function prefixHealthOf(input: {
  readonly enabled: boolean;
  readonly forms: readonly string[];
  readonly supported: boolean | undefined;
  readonly mounted: PrefixMountState;
}): PrefixHealth {
  if (!input.enabled || input.supported === false || !input.forms.includes("prefix")) {
    return "off";
  }
  if (input.mounted.installed) {
    return "ok";
  }
  return input.mounted.failed ? "unmounted" : "ok";
}
