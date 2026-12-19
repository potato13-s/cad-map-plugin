import { describe, expect, it } from 'vitest'
import { buildPlaceTextUrl, formatHitLabel, normalizeSearchHit, parseCityHint } from '../../src/synced/search'

describe('search', () => {
  it('normalizeSearchHit 合法提取', () => {
    const h = normalizeSearchHit({ name: '温州站', address: '站前大道', location: { lng: 120.7, lat: 28.0 } })
    expect(h).toEqual({ name: '温州站', address: '站前大道', lng: 120.7, lat: 28.0 })
  })

  it('normalizeSearchHit 非法 → null', () => {
    expect(normalizeSearchHit(null)).toBeNull()
    expect(normalizeSearchHit({ name: 'x', location: { lng: NaN, lat: 1 } })).toBeNull()
    expect(normalizeSearchHit({ location: { lng: 1, lat: 2 } })).toBeNull() // 缺 name
  })

  it('formatHitLabel', () => {
    expect(formatHitLabel({ name: '温州站', address: '站前大道', lat: 28, lng: 120.7 })).toBe('温州站（站前大道）')
  })

  it('normalizeSearchHit 兼容 Web 服务 REST 形态（location 字符串 + address 数组）', () => {
    const h = normalizeSearchHit({ name: '温州站', address: ['站前大道'], location: '120.7,28.0' })
    expect(h).toEqual({ name: '温州站', address: '站前大道', lng: 120.7, lat: 28.0 })
    expect(normalizeSearchHit({ name: 'x', location: 'abc' })).toBeNull()
    expect(normalizeSearchHit({ name: 'x', location: '120.7' })).toBeNull()
  })

  it('normalizeSearchHit 空 address 兜底空串', () => {
    const h = normalizeSearchHit({ name: '温州站', address: [], location: '120.7,28.0' })
    expect(h?.address).toBe('')
    expect(formatHitLabel(h!)).toBe('温州站')
  })
})

describe('v2.5 #4 搜索本地域优先', () => {
  it('buildPlaceTextUrl 无 cityHint → 不带 city 参数（现状行为）', () => {
    const url = buildPlaceTextUrl('KEY', '加油站')
    expect(url.startsWith('https://restapi.amap.com/v3/place/text?')).toBe(true)
    expect(url).toContain('keywords=' + encodeURIComponent('加油站'))
    expect(url).toContain('key=KEY')
    expect(url).toContain('citylimit=false')
    expect(url).not.toContain('city=')
  })

  it('buildPlaceTextUrl 带 cityHint → 追加 &city= 且 URL 编码', () => {
    const url = buildPlaceTextUrl('KEY', '加油站', '温州市')
    expect(url).toContain('city=' + encodeURIComponent('温州市'))
    expect(url).toContain('citylimit=false')
  })

  it('buildPlaceTextUrl 空关键词抛错（与 searchPlaces 原校验一致）', () => {
    expect(() => buildPlaceTextUrl('KEY', '   ')).toThrow('搜索关键词不能为空')
  })

  it('parseCityHint regeo 正常 → 城市名优先', () => {
    const body = { status: '1', info: 'OK', regeocode: { addressComponent: { city: '温州市', citycode: '0577', adcode: 330302 } } }
    expect(parseCityHint(body)).toBe('温州市')
  })

  it('parseCityHint 直辖市 city 为空数组 → 回退 citycode', () => {
    const body = { status: '1', regeocode: { addressComponent: { city: [], citycode: '010' } } }
    expect(parseCityHint(body)).toBe('010')
  })

  it('parseCityHint 非法/缺字段/非 OK → null（搜索降级为不限城市）', () => {
    expect(parseCityHint(null)).toBeNull()
    expect(parseCityHint({})).toBeNull()
    expect(parseCityHint({ status: '0', info: 'INVALID_USER_KEY' })).toBeNull()
    expect(parseCityHint({ status: '1', regeocode: {} })).toBeNull()
    expect(parseCityHint({ status: '1', regeocode: { addressComponent: { city: [], citycode: [] } } })).toBeNull()
  })
})
