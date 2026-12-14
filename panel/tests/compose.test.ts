import { test, expect } from 'vitest'
import { bboxToFrameBox, outputSizePx, composeSourceFor } from '../src/compose'
import type { ComposeBbox } from '../src/bridge'
import type { CustomSource } from '../src/custom-sources'

// T6 截图拼合纯计算契约（计划 Task 6 Step 1）。
// 独立参照公式（不 import compose 实现）：Web Mercator 球面约定 R=6378137（与 synced/geo.ts toMercatorMeters 一致），
// x = deg2rad(lng)·R；y = ln(tan(π/4 + φ/2))·R。
const R = 6_378_137
const rad = (d: number) => (d * Math.PI) / 180
const mercY = (latDeg: number) => Math.log(Math.tan(Math.PI / 4 + rad(latDeg) / 2)) * R
const spanRatio = (bb: ComposeBbox) =>
  (mercY(bb.north) - mercY(bb.south)) / (rad(bb.east - bb.west) * R)

// 温州夹具：0.1° 经 × 0.05° 纬
const WZ: ComposeBbox = { west: 120.6, south: 28.0, east: 120.7, north: 28.05 }

test('bboxToFrameBox：正常 bbox → 跨度>0 且米数与独立墨卡托公式一致', () => {
  const f = bboxToFrameBox(WZ)
  expect(f.widthMeters).toBeGreaterThan(0)
  expect(f.heightMeters).toBeGreaterThan(0)
  expect(f.widthMeters).toBeCloseTo(rad(WZ.east - WZ.west) * R, 6)
  expect(f.heightMeters).toBeCloseTo(mercY(WZ.north) - mercY(WZ.south), 6)
  expect(f.bounds).toEqual({ minLat: WZ.south, maxLat: WZ.north, minLng: WZ.west, maxLng: WZ.east })
  expect(f.center).toEqual({ lat: (WZ.south + WZ.north) / 2, lng: (WZ.west + WZ.east) / 2 })
})

test('bboxToFrameBox：west==east 零宽 → 抛中文错', () => {
  expect(() => bboxToFrameBox({ ...WZ, east: WZ.west })).toThrow('截图范围非法')
})

test('bboxToFrameBox：south==north 零高 → 抛中文错', () => {
  expect(() => bboxToFrameBox({ ...WZ, north: WZ.south })).toThrow('截图范围非法')
})

test('bboxToFrameBox：west>east 反转 → 抛中文错', () => {
  expect(() => bboxToFrameBox({ ...WZ, west: 120.8 })).toThrow('截图范围非法')
})

test('bboxToFrameBox：south>north 反转 → 抛中文错', () => {
  expect(() => bboxToFrameBox({ ...WZ, south: 28.1 })).toThrow('截图范围非法')
})

test('bboxToFrameBox：非有限坐标 → 抛中文错', () => {
  expect(() => bboxToFrameBox({ ...WZ, west: NaN })).toThrow('截图范围非法')
  expect(() => bboxToFrameBox({ ...WZ, east: Infinity })).toThrow('截图范围非法')
})

test('outputSizePx：输出高宽比 = 墨卡托跨度比（容差 1px）', () => {
  const out = outputSizePx(WZ, 2048)
  expect(out.widthPx).toBe(2048)
  const expectedH = 2048 * spanRatio(WZ)
  expect(Math.abs(out.heightPx - expectedH)).toBeLessThanOrEqual(1)
})

// R2 块⑦：自定义源进合成。composeSourceFor 是纯函数（Provider → {TileProvider, coord}），可 Node 单测。
const CUSTOM: CustomSource = { name: '我的源', base: 'https://t/{z}/{x}/{y}.png', coord: 'gcj02' }

test('composeSourceFor：tianditu → 天地图 provider + wgs84', () => {
  const r = composeSourceFor('tianditu', null)
  expect(r.provider.name).toBe('tianditu')
  expect(r.coord).toBe('wgs84')
})

test('composeSourceFor：amap / amap-tiles → 高德卫星 provider + gcj02', () => {
  expect(composeSourceFor('amap', null).coord).toBe('gcj02')
  expect(composeSourceFor('amap-tiles', null).coord).toBe('gcj02')
  expect(composeSourceFor('amap', null).provider.name).toBe('amap')
})

test('composeSourceFor：custom:<name> 带 spec → customTileProvider + spec.coord', () => {
  const r = composeSourceFor('custom:我的源', CUSTOM)
  expect(r.provider.name).toBe('我的源')
  expect(r.coord).toBe('gcj02')
  // 占位符替换走 customTileProvider（{x}/{y}/{z}）
  expect(r.provider.tileUrl(1, 2, 3)).toBe('https://t/3/1/2.png')
})

test('composeSourceFor：custom:<name> 缺 spec → 抛中文错', () => {
  expect(() => composeSourceFor('custom:没有', null)).toThrow('自定义源')
})
