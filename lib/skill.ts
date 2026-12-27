// 将完整使用口径注册为虚拟 skill。
//
// 常驻 systemPrompt 只保留每轮都需要的摘要和加载指引；完整的压缩规则、取回方式和绕开方法
// 注册为名为 `rtk` 的 skill，由模型在需要时按名加载，避免把长文本放入每轮上下文。
//
// 注册动作复用 shared 的 `registerSkill`：它负责获取可选 skill 服务、校验入参、执行注册和
// 处理生命周期。本模块只保留 skill 名称以及文案到注册参数的转换。
//
// skill 服务是可选的；服务未装载或正文为空时注册失败，但常驻摘要仍然生效，因此 skill 不进入
// 硬性 inject 依赖。名称使用 kebab-case，并与 rtk 命令前缀及界面中的“rtk 统计”保持同一概念。
import { registerSkill, type SkillRegistryContext } from "@jayyuen66/dsh-plugin-shared/tool";

/** skill 名：kebab-case，也是模型用 skill 工具加载时的入参。 */
export const SKILL_NAME = "rtk";

/**
 * systemPrompt 段的段名。与 `SKILL_NAME` 分开：段名是宿主内部的去重键（同一 name 再注册由
 * first-wins 忽略），skill 名是模型加载时的入参，两者将来可能各自改，不该绑在一起。
 */
export const USAGE_SECTION = "rtk-usage";

/**
 * 常驻摘要段的固定展示顺序。段顺序只影响模型读取多个 systemPrompt 片段的先后；
 * 命名空间去重由宿主按段名处理，具体相邻段和保留区间以宿主当前注册面为准。
 */
export const USAGE_ORDER = 1565;

/**
 * 注册（或重新注册）本包的使用口径 skill。
 *
 * 文案随调用点传入而不是在这里取：语言由 apply 时的官方 locale 偏好决定，与工具描述、
 * 参数说明、常驻摘要同源——三处各取一次就会出现「摘要中文、skill 正文英文」那种错位。
 * @param ctx - 只需 `get`（读可选服务），不要求 skills 进 inject；带上 `effect` 时注册的
 *   撤销权交给插件 fiber（见 shared 同文件头注释）
 * @param content - 口径全文（`messages.usageText`）
 * @param description - skill 目录里那行说明（模型据此决定要不要加载）
 * @returns 注册成功与否；未装载 skill 服务或正文为空时为 false（不抛，摘要段照旧生效）
 */
export function registerUsageSkill(
  ctx: SkillRegistryContext,
  content: string,
  description: string,
): boolean {
  return registerSkill(ctx, { name: SKILL_NAME, description, content });
}
