// 统计面的共用形状：线上命名空间和运行时状态。
//
// 历史累计账本的迁移输入类型位于 `lib/legacy-stats.ts`；当前 Insights 的读写、聚合和接口
// 契约分别由 `insights-store.ts`、`insights-service.ts`、`insights-shape.ts` 维护。迁移 schema
// 与当前统计形状分开演进，避免当前字段调整改变旧账本的读取语义。
import { z } from "zod";

/** 设置卡命名空间（camelCase，与 `id: rtk` 不同源）：`/api/rtkStats/<method>`。 */
export const RTK_STATS_NAMESPACE = "rtkStats";

/**
 * 卡片顶部那行运行时状态。放在本文件而不是 `lib/stats-remote.ts`：客户端读面要按它
 * `safeParse` 线上回执（读到坏形状时点名报错，而不是硬转一份 `as`），而宿主侧的
 * `StatsStatus` 就是同一个形状 —— 一份 schema 两处消费，改形状只改这一处。
 */
export const statsStatusSchema = z.object({
  rtkPath: z.string().nullable(),
  rtkVersion: z.string().nullable(),
  /**
   * 探到的版本够不够新：`null` = 根本没探到（二进制不在 / 超时 / 非零退出），
   * `false` = 读到了但低于下限。两者在卡片上是两句不同的话（装 vs 升级），
   * 而 `rtkVersion === null` 分不开它们——探测失败也交 `null`。
   */
  supported: z.boolean().nullable(),
  enabled: z.boolean(),
  forms: z.array(z.string()),
});
export type StatsStatus = z.infer<typeof statsStatusSchema>;
