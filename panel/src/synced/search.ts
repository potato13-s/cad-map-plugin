// 高德地址搜索：纯类型 + 结果归一化 + REST Web 服务请求。
// 说明：搜索用高德 Web 服务（restapi.amap.com/v3/place/text），与地图显示的 JS API 是
// 两条独立配额线、用不同的 Key（实测：JS API Key 未开 PlaceSearch 配额，Web 服务 Key 可用）。
// 坐标为 GCJ-02（高德返回原样），应用层负责转 WGS-84（见 main.ts）。

export interface SearchHit {
  name: string
  address: string
  lat: number
  lng: number
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * 高德搜索结果项 → SearchHit；字段缺失 / 非有限数 → null。
 * 兼容两种返回形态：
 * - Web 服务 REST：location = "lng,lat" 字符串、address = 字符串数组（常为空）
 * - JS API PlaceSearch：location = { lng, lat } 对象、address = 字符串
 */
export function normalizeSearchHit(raw: unknown): SearchHit | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const name = r.name
  if (typeof name !== 'string' || name.trim() === '') return null

  // address：字符串（JS API）或字符串数组（REST，常为空）→ 拼成一行；缺失兜底 ''
  let address = ''
  if (typeof r.address === 'string') address = r.address
  else if (Array.isArray(r.address)) {
    address = r.address
      .filter((x) => typeof x === 'string' && x.trim() !== '')
      .join(' ')
  }

  // location：{ lng, lat } 对象 或 "lng,lat" 字符串
  const loc = r.location
  let lng: number
  let lat: number
  if (typeof loc === 'object' && loc !== null) {
    const l = loc as Record<string, unknown>
    if (!isFiniteNumber(l.lng) || !isFiniteNumber(l.lat)) return null
    lng = l.lng
    lat = l.lat
  } else if (typeof loc === 'string') {
    const parts = loc.split(',')
    if (parts.length !== 2) return null
    const nLng = Number(parts[0])
    const nLat = Number(parts[1])
    if (!Number.isFinite(nLng) || !Number.isFinite(nLat)) return null
    lng = nLng
    lat = nLat
  } else {
    return null
  }

  return { name, address, lat, lng }
}

/** 结果列表展示文案：「name（address）」；address 为空时只出 name */
export function formatHitLabel(h: SearchHit): string {
  return h.address ? `${h.name}（${h.address}）` : h.name
}

/**
 * 高德地址搜索（Web 服务 REST v3/place/text）。
 * @param searchKey 高德 Web 服务 Key（与 JS API Key 不同）
 * @param keyword   搜索关键词
 * @param cityHint  v2.5 #4 本地域优先：城市名/adcode/citycode（来自当前视野中心逆地理）；空则不限城市（现状行为）
 * @returns GCJ-02 坐标的命中列表（无结果返回空数组）
 * @throws 网络失败 / 高德返回非 OK / 解析异常
 */
export async function searchPlaces(searchKey: string, keyword: string, cityHint?: string | null): Promise<SearchHit[]> {
  const url = buildPlaceTextUrl(searchKey, keyword, cityHint)
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    throw new Error('搜索失败：网络异常（无法连接高德服务）')
  }
  if (!res.ok) throw new Error(`搜索失败：高德服务返回 HTTP ${res.status}`)
  let body: unknown
  try {
    body = await res.json()
  } catch {
    throw new Error('搜索失败：高德返回内容无法解析')
  }
  const j = body as Record<string, unknown>
  if (String(j.status) !== '1') {
    const info = typeof j.info === 'string' ? j.info : 'UNKNOWN'
    throw new Error(`搜索失败：${info}`)
  }
  const pois: unknown[] = Array.isArray(j.pois) ? j.pois : []
  const hits: SearchHit[] = []
  for (const raw of pois) {
    const h = normalizeSearchHit(raw)
    if (h) hits.push(h)
  }
  return hits
}

/**
 * v2.5 #4：构造 place/text 请求 URL（纯函数，可单测）。
 * cityHint 非空 → 追加 &city=（高德实测：城市名/adcode/citycode 三种形态均生效，结果本地域优先）。
 */
export function buildPlaceTextUrl(searchKey: string, keyword: string, cityHint?: string | null): string {
  const kw = keyword.trim()
  if (kw === '') throw new Error('搜索关键词不能为空')
  let url =
    'https://restapi.amap.com/v3/place/text' +
    '?keywords=' + encodeURIComponent(kw) +
    '&citylimit=false' +
    '&key=' + encodeURIComponent(searchKey)
  const hint = typeof cityHint === 'string' ? cityHint.trim() : ''
  if (hint !== '') url += '&city=' + encodeURIComponent(hint)
  return url
}

/**
 * v2.5 #4：regeo 响应体 → 城市提示（纯函数，可单测）。
 * 城市名优先；直辖市 city 为空数组 []（高德已知形态）→ 回退 citycode；任何异常形态 → null。
 */
export function parseCityHint(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null
  const j = body as Record<string, unknown>
  if (String(j.status) !== '1') return null
  const rc = j.regeocode as Record<string, unknown> | undefined
  const ac = rc?.addressComponent as Record<string, unknown> | undefined
  if (typeof ac !== 'object' || ac === null) return null
  const city = ac.city
  if (typeof city === 'string' && city.trim() !== '') return city.trim()
  const cc = ac.citycode
  if (typeof cc === 'string' && cc.trim() !== '') return cc.trim()
  return null
}

/**
 * v2.5 #4：取 GCJ-02 坐标所属城市提示（搜索本地域优先用）。
 * 任何失败（网络/配额/解析）→ null，搜索降级为现状的不限城市行为，绝不阻断搜索。
 */
export async function fetchCityHint(searchKey: string, lng: number, lat: number): Promise<string | null> {
  try {
    const url =
      'https://restapi.amap.com/v3/geocode/regeo' +
      '?location=' + lng + ',' + lat +
      '&extensions=base' +
      '&key=' + encodeURIComponent(searchKey)
    const res = await fetch(url)
    if (!res.ok) return null
    return parseCityHint(await res.json())
  } catch {
    return null
  }
}
