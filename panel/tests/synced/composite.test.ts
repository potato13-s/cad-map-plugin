import { test, expect } from 'vitest'
import { computeFrame } from '../../src/synced/frame'
import {
  amapSatelliteProvider,
  customTileProvider,
  planComposite,
  pixelOf,
  tiandituProvider,
  TILE_PX,
  type CompositePlan,
} from '../../src/synced/composite'

// 回归测试：高德瓦片 style 号曾搞反（style=7 实为街道矢量图，导致导出底图变街道地图）。
// 实测结论（2026-12-04 瓦片下载目检 + alpha 通道分析）：
//   style=6 卫星底图（JPEG）；style=8 卫星标注层（透明 PNG，红路+POI）；style=7 街道地图。
test('高德卫星 provider：底图 style=6 + 标注 style=8', () => {
  const p = amapSatelliteProvider()
  const base = p.tileUrl(100, 50, 13)
  expect(base).toMatch(/^https:\/\/webst0[1-4]\.is\.autonavi\.com\/appmaptile\?style=6&x=100&y=50&z=13$/)
  expect(p.annotationTileUrl).toBeTypeOf('function')
  const anno = p.annotationTileUrl!(100, 50, 13)
  expect(anno).toMatch(/^https:\/\/webst0[1-4]\.is\.autonavi\.com\/appmaptile\?style=8&x=100&y=50&z=13$/)
})

// 测试内辅助函数：用与实现相同的公式（composite.pixelOf 世界像素，再减去网格原点，
// 与 planComposite 求 cropX/cropY 完全同式）
function cornerToPixel(lng: number, lat: number, p: CompositePlan): { x: number; y: number } {
  const w = pixelOf(lng, lat, p.zoom)
  return { x: w.x - p.minTileX * TILE_PX, y: w.y - p.minTileY * TILE_PX }
}

test('zoom 使单维瓦片数 <= 16', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 50_000, 1)
  const p = planComposite(f, 16)
  expect(p.maxTileX - p.minTileX + 1).toBeLessThanOrEqual(16)
  expect(p.maxTileY - p.minTileY + 1).toBeLessThanOrEqual(16)
})
test('crop 精确覆盖框边界（无整像素 off-by-one）', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 1000, 1)
  const p = planComposite(f, 16)
  expect(p.widthPx).toBeGreaterThan(0)
  expect(p.heightPx).toBeGreaterThan(0)
  expect(p.widthPx).toBeCloseTo(f.widthMeters / p.metersPerPixel, 1)
  // 框四角像素必须落在 crop 矩形内
  const tl = cornerToPixel(f.bounds.minLng, f.bounds.maxLat, p)
  expect(tl.x).toBeGreaterThanOrEqual(p.cropX - 1)
  expect(tl.x).toBeLessThanOrEqual(p.cropX + p.widthPx + 1)
})
test('tiandituProvider 带注记层 cia_w 与 token', () => {
  const p = tiandituProvider('tk123')
  expect(p.tileUrl(1, 2, 10)).toContain('img_w')
  expect(p.annotationTileUrl!(1, 2, 10)).toContain('cia_w')
  expect(p.annotationTileUrl!(1, 2, 10)).toContain('tk=tk123')
})
test('customTileProvider 占位符替换（{x}/{y}/{z}/{s}）', () => {
  const p = customTileProvider({ name: 'c', base: 'https://t/{s}.example.com/{z}/{x}/{y}.png' })
  expect(p.tileUrl(3, 4, 12)).toMatch(/^https:\/\/t\/[1-4]\.example\.com\/12\/3\/4\.png$/)
  const withAnno = customTileProvider({ name: 'c', base: 'b/{x}', annotation: 'a/{y}' })
  expect(withAnno.annotationTileUrl!(7, 8, 12)).toBe('a/8')
})
test('#12：customTileProvider flipY 翻转 y（TMS 下原点）：y\' = 2^z − 1 − y；无 flipY 不变', () => {
  const p = customTileProvider({ name: 'c', base: 'https://t/{z}/{x}/{y}.png' })
  expect(p.tileUrl(3, 5, 4)).toBe('https://t/4/3/5.png') // 无 flipY：y 原样
  const f = customTileProvider({ name: 'c', base: 'https://t/{z}/{x}/{y}.png', flipY: true })
  expect(f.tileUrl(3, 5, 4)).toBe('https://t/4/3/10.png') // 2^4 − 1 − 5 = 10
  expect(f.tileUrl(0, 0, 3)).toBe('https://t/3/0/7.png') // 2^3 − 1 − 0 = 7
  // 标注层同翻转
  const fa = customTileProvider({ name: 'c', base: 'b/{x}', annotation: 'a/{y}', flipY: true })
  expect(fa.annotationTileUrl!(3, 5, 4)).toBe('a/10')
})
test('#9：分层 flipY——底图上原点原样、标注层 annoFlipY 独立翻转', () => {
  const p = customTileProvider({ name: 'c', base: 'https://t/{z}/{x}/{y}.png', annotation: 'https://a/{z}/{x}/{y}.png', flipY: false, annoFlipY: true })
  expect(p.tileUrl(3, 5, 4)).toBe('https://t/4/3/5.png') // 底图：y 原样（上原点）
  expect(p.annotationTileUrl!(3, 5, 4)).toBe('https://a/4/3/10.png') // 标注：2^4 − 1 − 5 = 10（下原点）
})
test('planComposite coord=gcj02 与 wgs84 瓦片网格不同（GCJ 偏移 ≈ 数米级）', () => {
  const frame = computeFrame({ lat: 28, lng: 120.7 }, 1000, 1)
  const a = planComposite(frame, 16, 'wgs84')
  const b = planComposite(frame, 16, 'gcj02')
  expect(a.zoom).toBe(b.zoom)
  const same = a.minTileX === b.minTileX && a.minTileY === b.minTileY
  expect(same).toBe(false)
})

// 需求 B 任务 B2：层级覆盖（面板 zoom-lock 锁定层级作用截图/背景合成）
test('levelOverride=10 且小框（瓦片数不超限）→ 采用指定层级', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 1000, 1) // widthMeters=800
  const p = planComposite(f, 16, 'wgs84', 10)
  expect(p.zoom).toBe(10)
})
test('levelOverride=18 且大框（瓦片数超 16/边）→ 自动降级到放得下的层级', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 50_000, 1) // widthMeters=40000
  const p = planComposite(f, 16, 'wgs84', 18)
  expect(p.zoom).toBeLessThan(18)
  expect(p.maxTileX - p.minTileX + 1).toBeLessThanOrEqual(16)
  expect(p.maxTileY - p.minTileY + 1).toBeLessThanOrEqual(16)
})
test('levelOverride=null → 行为与旧版一致（chooseZoom 自适应）', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 50_000, 1)
  const withNull = planComposite(f, 16, 'wgs84', null)
  const without = planComposite(f, 16, 'wgs84')
  expect(withNull.zoom).toBe(without.zoom)
})

// 按输出宽度自适应层级（2048px 输出）：源像素≈输出、每边约 5–9 块，取代旧版固定取满 16 块（4096px 过采样）
test('outWidthPx=2048 自适应层级：源像素≈输出、瓦片数明显少于 16 块上限', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 50_000, 1) // widthMeters=40000
  const legacy = planComposite(f, 16)
  const adapt = planComposite(f, 16, 'wgs84', null, 2048)
  expect(adapt.zoom).toBeLessThan(legacy.zoom)
  const tilesX = adapt.maxTileX - adapt.minTileX + 1
  const tilesY = adapt.maxTileY - adapt.minTileY + 1
  expect(tilesX).toBeGreaterThanOrEqual(5)
  expect(tilesX).toBeLessThanOrEqual(9)
  expect(tilesY).toBeGreaterThanOrEqual(5)
  expect(tilesY).toBeLessThanOrEqual(9)
  expect(adapt.widthPx).toBeLessThanOrEqual(2048 + 1e-6)
  expect(adapt.widthPx).toBeGreaterThan(1024 - 1e-6)
})

test('outWidthPx 自适应仍守 maxTilesPerSide 硬上限（更紧上限继续降级）', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 50_000, 1)
  const p = planComposite(f, 2, 'wgs84', null, 2048)
  expect(p.maxTileX - p.minTileX + 1).toBeLessThanOrEqual(2)
  expect(p.maxTileY - p.minTileY + 1).toBeLessThanOrEqual(2)
})

test('zoomLock（levelOverride 有效）优先于输出宽度自适应', () => {
  const f = computeFrame({ lat: 28, lng: 120.7 }, 1000, 1)
  const p = planComposite(f, 16, 'wgs84', 12, 2048)
  expect(p.zoom).toBe(12)
})

