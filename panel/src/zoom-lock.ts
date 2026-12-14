import type { Provider } from './bridge'

// 层级下拉的纯逻辑：每源可用层级 + 越界钳制。
// 高德 JS API 源范围 [3,20]、天地图/高德瓦片源 [1,18]（与 mapview-tianditu 的 maxZoom:18 一致；高德以浏览器实测为准）。
export function levelsFor(provider: Provider): number[] {
  return provider === 'amap' ? range(3, 20) : range(1, 18)
}

export function clampLevel(level: number, provider: Provider): number {
  const lv = levelsFor(provider)
  const min = lv[0]
  const max = lv[lv.length - 1]
  return Math.min(max, Math.max(min, level))
}

function range(from: number, to: number): number[] {
  const out: number[] = []
  for (let i = from; i <= to; i++) out.push(i)
  return out
}
