import { gcj02ToWgs84, type LatLng } from './synced/geo'

/**
 * 从引擎点击事件防御提取经纬度（T5 取点）：
 * Leaflet 事件 e.latlng 为属性式 {lat,lng}；AMap 2.0 的 LngLat 为方法式 getLat()/getLng()。
 * 兼容 e.latlng / e.lnglat 两种挂点；无法提取 → null。
 */
export function latLngOf(e: unknown): LatLng | null {
  const o = e as { latlng?: unknown; lnglat?: unknown } | null
  if (!o || typeof o !== 'object') return null
  for (const cand of [o.latlng, o.lnglat]) {
    if (!cand || typeof cand !== 'object') continue
    const c = cand as Record<string, unknown>
    const lat = typeof c.getLat === 'function' ? (c.getLat as () => unknown)() : c.lat
    const lng = typeof c.getLng === 'function' ? (c.getLng as () => unknown)() : c.lng
    if (typeof lat === 'number' && typeof lng === 'number'
      && Number.isFinite(lat) && Number.isFinite(lng)) {
      return { lat, lng }
    }
  }
  return null
}

// 取点/回传统一 WGS-84（设计 §定位）：高德引擎源显示坐标为 GCJ-02 需转换；
// 天地图/高德瓦片源本就是 WGS-84（coord='wgs84'）恒等。 coord 由源声明（MapView.coord）。
export function engineToWgs84(p: LatLng, coord: 'wgs84' | 'gcj02'): LatLng {
  return coord === 'gcj02' ? gcj02ToWgs84(p) : p
}

/**
 * 取点会话收集器（T5）：C# 发 {cmd:"pick", count:N}，面板收满 N 个地图点击后退出取点态。
 * count 防御：非正数/NaN 按 1 处理；收满后继续 add 被忽略（一次会话一次性，main.ts 每次 pick 消息新建）。
 */
export interface PickCollector {
  /** 加入一个点击点；返回是否已收满（true=会话完成，调用方应退出取点态） */
  add(p: LatLng): boolean
  /** 已收集点（按点击顺序） */
  readonly collected: readonly LatLng[]
}

export function createPickCollector(count: number): PickCollector {
  const need = Number.isFinite(count) && count >= 1 ? Math.floor(count) : 1
  const got: LatLng[] = []
  let done = false
  return {
    get collected(): readonly LatLng[] {
      return got
    },
    add(p: LatLng): boolean {
      if (done) return false
      got.push(p)
      if (got.length >= need) {
        done = true
        return true
      }
      return false
    },
  }
}
