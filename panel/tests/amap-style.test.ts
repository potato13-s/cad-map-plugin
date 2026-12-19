import { describe, expect, it } from 'vitest'
import { resolveAmapStyle } from '../src/amap-style'

// 自定义样式归一（R2 块⑥）：仅高德源。空/'official' → 官方标准样式；裸 ID 补前缀；已带 amap:// 原样。
// mapview-amap.ts 的 resolveMapStyle 是 synced 私有函数（镜像勿手改），应用层复刻此 3 行逻辑。
describe('resolveAmapStyle', () => {
  it('空串 → amap://styles/normal', () => {
    expect(resolveAmapStyle('')).toBe('amap://styles/normal')
  })
  it('official（大小写不敏感）→ amap://styles/normal', () => {
    expect(resolveAmapStyle('official')).toBe('amap://styles/normal')
    expect(resolveAmapStyle('Official')).toBe('amap://styles/normal')
    expect(resolveAmapStyle('  official  ')).toBe('amap://styles/normal')
  })
  it('裸 ID → 补 amap://styles/ 前缀', () => {
    expect(resolveAmapStyle('abc123')).toBe('amap://styles/abc123')
  })
  it('已带 amap:// 前缀 → 原样', () => {
    expect(resolveAmapStyle('amap://styles/abc123')).toBe('amap://styles/abc123')
  })
})