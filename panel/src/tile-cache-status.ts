// tile-cache-status.ts — 设置抽屉「瓦片缓存」一行的文案（纯函数，口径集中便于调整与单测）。
import type { StoreMeta } from './tile-store'

/** 字节数人类可读：小于 1KB 按整数 B，以上按 KB/MB/GB 保留一位小数。 */
export function formatCacheBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(1)} GB`
}

/** 一行文案：已用 / 上限 / 块数；存储不可用（无 IndexedDB 或未开启）→ '不可用'。 */
export function tileCacheLabel(info: StoreMeta | null, capBytes: number): string {
  if (info === null) return '不可用'
  return `已用 ${formatCacheBytes(info.bytes)} / ${formatCacheBytes(capBytes)} · ${info.count} 块`
}