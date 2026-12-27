// 构造无法创建为目录的数据库路径：父路径包含普通文件时，各平台的目录创建和数据库打开都会失败。
// 不使用设备文件作为路径段，避免不同操作系统对设备名的解释差异。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished } from "vitest";

/**
 * 造一个**必然建不出来**的目录路径，并在用例结束时删掉那个临时根。
 *
 * 只能在 `it` 体内调用（内部用 `onTestFinished` 挂收摊）：它造的是一个真实临时目录。
 *
 * @returns 一个父级是普通文件的目录路径
 */
export function unbuildableDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "rtk-blocked-"));
  // 清理临时根；重试用于处理数据库句柄释放与文件删除之间的时间差。
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const blocker = path.join(root, "blocker");
  writeFileSync(blocker, "");
  return path.join(blocker, "rtk");
}
