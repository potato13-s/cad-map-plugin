import { describe, expect, it } from 'vitest'
import { engineToWgs84, createPickCollector, latLngOf } from '../src/pick'
import { gcj02ToWgs84, type LatLng } from '../src/synced/geo'

// T5 取点：从引擎点击事件防御提取经纬度。Leaflet 事件 e.latlng 为属性式；AMap 2.0 的 LngLat 为方法式 getLat()/getLng()。
describe('latLngOf', () => {
  it('Leaflet 风格 e.latlng {lat,lng} → 提取', () => {
    expect(latLngOf({ latlng: { lat: 28.0, lng: 120.7 } })).toEqual({ lat: 28.0, lng: 120.7 })
  })
  it('AMap 风格 e.lnglat 方法式 getLat()/getLng() → 提取', () => {
    const lnglat = {
      getLat: () => 28.0,
      getLng: () => 120.7,
    }
    expect(latLngOf({ lnglat })).toEqual({ lat: 28.0, lng: 120.7 })
  })
  it('缺失/错类型/NaN → null（防御）', () => {
    expect(latLngOf(null)).toBeNull()
    expect(latLngOf(undefined)).toBeNull()
    expect(latLngOf({})).toBeNull()
    expect(latLngOf({ latlng: 'x' })).toBeNull()
    expect(latLngOf({ latlng: { lat: NaN, lng: 1 } })).toBeNull()
    expect(latLngOf({ latlng: { lat: 1 } })).toBeNull()
  })
})

// 取点坐标统一回传 WGS-84（设计 §定位）：高德引擎源显示坐标为 GCJ-02 需转换；天地图/高德瓦片源本就是 WGS-84 恒等。
describe('engineToWgs84', () => {
  it('coord=wgs84 → 恒等', () => {
    const p: LatLng = { lat: 28.0, lng: 120.7 }
    expect(engineToWgs84(p, 'wgs84')).toEqual(p)
  })
  it('coord=gcj02 → 转 WGS-84（与 geo.gcj02ToWgs84 一致）', () => {
    const p: LatLng = { lat: 28.0, lng: 120.7 }
    expect(engineToWgs84(p, 'gcj02')).toEqual(gcj02ToWgs84(p))
  })
  it('gcj02 转换确实偏移（非恒等）', () => {
    const p: LatLng = { lat: 28.0, lng: 120.7 }
    const w = engineToWgs84(p, 'gcj02')
    expect(w.lat !== p.lat || w.lng !== p.lng).toBe(true)
  })
})

// T5 取点会话收集器：C# 发 {cmd:"pick", count:N}，面板收满 N 个地图点击后退出取点态。
describe('createPickCollector', () => {
  it('count=1：第一个点即收满', () => {
    const c = createPickCollector(1)
    expect(c.collected).toHaveLength(0)
    expect(c.add({ lat: 28.0, lng: 120.7 })).toBe(true)
    expect(c.collected).toHaveLength(1)
  })
  it('count=2：按序收集，第二个点收满', () => {
    const c = createPickCollector(2)
    const a: LatLng = { lat: 28.0, lng: 120.7 }
    const b: LatLng = { lat: 28.1, lng: 120.8 }
    expect(c.add(a)).toBe(false)
    expect(c.add(b)).toBe(true)
    expect(c.collected).toEqual([a, b])
  })
  it('count=0/负数/NaN：防御按 1 处理', () => {
    for (const bad of [0, -3, NaN]) {
      const c = createPickCollector(bad)
      expect(c.add({ lat: 1, lng: 2 })).toBe(true)
    }
  })
  it('收满后继续 add 被忽略（一次会话一次性）', () => {
    const c = createPickCollector(1)
    expect(c.add({ lat: 1, lng: 2 })).toBe(true)
    expect(c.add({ lat: 3, lng: 4 })).toBe(false)
    expect(c.collected).toHaveLength(1)
  })
})
