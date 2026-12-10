import { describe, expect, it } from 'vitest'
import { levelsFor, clampLevel } from '../src/zoom-lock'

// 层级下拉的纯逻辑：每源的可用层级 + 越界钳制。高德实际范围以浏览器实测为准（计划 T3 注明）。
describe('levelsFor', () => {
  it('amap：3..20', () => {
    expect(levelsFor('amap')).toEqual(Array.from({ length: 18 }, (_, i) => i + 3))
  })
  it('tianditu：1..18', () => {
    expect(levelsFor('tianditu')).toEqual(Array.from({ length: 18 }, (_, i) => i + 1))
  })
  it('amap-tiles：1..18', () => {
    expect(levelsFor('amap-tiles')).toEqual(Array.from({ length: 18 }, (_, i) => i + 1))
  })
  it('custom:<name>（R2 自定义源）：1..18（与 Leaflet maxZoom:18 一致）', () => {
    expect(levelsFor('custom:我的源' as 'custom:x')).toEqual(Array.from({ length: 18 }, (_, i) => i + 1))
  })
})

describe('clampLevel', () => {
  it('高于上限钳到上限', () => {
    expect(clampLevel(25, 'tianditu')).toBe(18)
  })
  it('低于下限钳到下限', () => {
    expect(clampLevel(0, 'tianditu')).toBe(1)
  })
  it('范围内不变', () => {
    expect(clampLevel(10, 'amap')).toBe(10)
  })
  it('amap 按自身范围钳', () => {
    expect(clampLevel(2, 'amap')).toBe(3)
    expect(clampLevel(30, 'amap')).toBe(20)
  })
  it('custom 源按 [1,18] 钳', () => {
    expect(clampLevel(0, 'custom:x' as 'custom:x')).toBe(1)
    expect(clampLevel(30, 'custom:x' as 'custom:x')).toBe(18)
  })
})
