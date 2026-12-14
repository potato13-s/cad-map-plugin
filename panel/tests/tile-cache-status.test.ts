import { describe, expect, it } from 'vitest'
import { DEFAULT_CAP_BYTES } from '../src/tile-store'
import { formatCacheBytes, tileCacheLabel } from '../src/tile-cache-status'

// 设置抽屉「瓦片缓存」一行的文案（纯函数，便于单测与后续调整口径）。

describe('formatCacheBytes — 字节数人类可读', () => {
  it('小于 1KB 按字节整数显示', () => {
    expect(formatCacheBytes(0)).toBe('0 B')
    expect(formatCacheBytes(512)).toBe('512 B')
  })
  it('KB/MB/GB 保留一位小数', () => {
    expect(formatCacheBytes(1536)).toBe('1.5 KB')
    expect(formatCacheBytes(10 * 1024 * 1024)).toBe('10.0 MB')
    expect(formatCacheBytes(1024 ** 3)).toBe('1.0 GB')
  })
})

describe('tileCacheLabel — 缓存占用文案', () => {
  it('已用 / 上限 / 块数', () => {
    expect(tileCacheLabel({ bytes: 10 * 1024 * 1024, count: 620 }, DEFAULT_CAP_BYTES)).toBe(
      '已用 10.0 MB / 1.0 GB · 620 块',
    )
  })
  it('存储不可用（无 IndexedDB / 未开启）', () => {
    expect(tileCacheLabel(null, DEFAULT_CAP_BYTES)).toBe('不可用')
  })
})