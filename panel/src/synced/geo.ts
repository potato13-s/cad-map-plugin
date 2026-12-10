// 地理计算纯函数（Web Mercator），无外部依赖

export type LatLng = { lat: number; lng: number }

const WGS84_RADIUS_M = 6_378_137
const EARTH_MEAN_RADIUS_M = 6_371_008.8
const MERCATOR_LAT_LIMIT_DEG = 85.06

const deg2rad = (deg: number): number => (deg * Math.PI) / 180
const rad2deg = (rad: number): number => (rad * 180) / Math.PI
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** 两点球面距离（米），haversine 公式 */
export function haversine(a: LatLng, b: LatLng): number {
  const dLat = deg2rad(b.lat - a.lat)
  const dLng = deg2rad(b.lng - a.lng)
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(deg2rad(a.lat)) * Math.cos(deg2rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_MEAN_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)))
}

/** 该纬度、该缩放级别下每像素代表的米数（Web Mercator 标准公式） */
export function metersPerPixel(lat: number, zoom: number): number {
  return (156543.03392 * Math.cos(deg2rad(lat))) / 2 ** zoom
}

/** 经纬度 → Web Mercator 米坐标（以赤道为基准，东为 +x、北为 +y） */
function toMercatorMeters(p: LatLng): { x: number; y: number } {
  return {
    x: deg2rad(p.lng) * WGS84_RADIUS_M,
    y: Math.log(Math.tan(Math.PI / 4 + deg2rad(p.lat) / 2)) * WGS84_RADIUS_M,
  }
}

/** 以 center 为原点的本地米坐标（东为 +x、北为 +y） */
export function planar(center: LatLng, p: LatLng): { x: number; y: number } {
  const c = toMercatorMeters(center)
  const q = toMercatorMeters(p)
  return { x: q.x - c.x, y: q.y - c.y }
}

/** 本地米坐标 → 经纬度（planar 的精确逆运算） */
export function unproject(center: LatLng, p: { x: number; y: number }): LatLng {
  const c = toMercatorMeters(center)
  const latRad = 2 * Math.atan(Math.exp((c.y + p.y) / WGS84_RADIUS_M)) - Math.PI / 2
  return { lat: rad2deg(latRad), lng: rad2deg((c.x + p.x) / WGS84_RADIUS_M) }
}

/** 经纬度 → 瓦片编号（Google/高德瓦片方案，tileY 从北起） */
export function tileAt(p: LatLng, zoom: number): { tileX: number; tileY: number } {
  const n = 2 ** zoom
  const lat = clamp(p.lat, -MERCATOR_LAT_LIMIT_DEG, MERCATOR_LAT_LIMIT_DEG)
  const mercYDeg = rad2deg(Math.log(Math.tan(Math.PI / 4 + deg2rad(lat) / 2)))
  const tileX = Math.floor(((p.lng + 180) / 360) * n)
  const tileY = Math.floor(((180 - mercYDeg) / 360) * n)
  return { tileX: clamp(tileX, 0, n - 1), tileY: clamp(tileY, 0, n - 1) }
}

/** 覆盖以 center 为中心、宽 widthMeters 的方框所需的瓦片范围（含边界） */
export function tileRange(
  center: LatLng,
  widthMeters: number,
  zoom: number,
): { minTileX: number; maxTileX: number; minTileY: number; maxTileY: number } {
  const half = widthMeters / 2
  const nw = unproject(center, { x: -half, y: half })
  const se = unproject(center, { x: half, y: -half })
  const a = tileAt(nw, zoom)
  const b = tileAt(se, zoom)
  return {
    minTileX: Math.min(a.tileX, b.tileX),
    maxTileX: Math.max(a.tileX, b.tileX),
    minTileY: Math.min(a.tileY, b.tileY),
    maxTileY: Math.max(a.tileY, b.tileY),
  }
}

// ── GCJ-02（国测局坐标）⇄ WGS-84 边界转换 ──────────────────────────
// 内部坐标一律 WGS-84；高德系显示空间是 GCJ-02，只在显示/落点/搜索边界转换。
// Krasovsky 椭球参数（官方 GCJ-02 算法）
const GCJ_A = 6378245
const GCJ_EE = 0.00669342162296594328

/** 粗略中国大陆包围盒；境外点两个方向都原样返回 */
export function isInChina(p: LatLng): boolean {
  return p.lng >= 73.66 && p.lng <= 135.05 && p.lat >= 3.86 && p.lat <= 53.55
}

function gcjTransformLat(x: number, y: number): number {
  let ret =
    -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  ret += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3
  ret += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3
  ret += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3
  return ret
}

function gcjTransformLng(x: number, y: number): number {
  let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  ret += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3
  ret += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3
  ret += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3
  return ret
}

/** WGS-84 → GCJ-02；境外点原样返回 */
export function wgs84ToGcj02(p: LatLng): LatLng {
  if (!isInChina(p)) return p
  const x = p.lng - 105
  const y = p.lat - 35
  let dLat = gcjTransformLat(x, y)
  let dLng = gcjTransformLng(x, y)
  const radLat = (p.lat * Math.PI) / 180
  let magic = Math.sin(radLat)
  magic = 1 - GCJ_EE * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180) / (((GCJ_A * (1 - GCJ_EE)) / (magic * sqrtMagic)) * Math.PI)
  dLng = (dLng * 180) / ((GCJ_A / sqrtMagic) * Math.cos(radLat) * Math.PI)
  return { lat: p.lat + dLat, lng: p.lng + dLng }
}

/** GCJ-02 → WGS-84（反向差值迭代 5 次）；境外点原样返回 */
export function gcj02ToWgs84(p: LatLng): LatLng {
  if (!isInChina(p)) return p
  let wgs = { lat: p.lat, lng: p.lng }
  for (let i = 0; i < 5; i++) {
    const gcj = wgs84ToGcj02(wgs)
    wgs = { lat: wgs.lat + (p.lat - gcj.lat), lng: wgs.lng + (p.lng - gcj.lng) }
  }
  return wgs
}

/** 点集的经纬度包围盒（收藏夹跳转 fitRoute 用；空数组抛错，单点 min==max） */
export function boundsOf(points: LatLng[]): {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
} {
  if (points.length === 0) throw new Error('boundsOf: 点集为空')
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const p of points) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lng < minLng) minLng = p.lng;
    if (p.lng > maxLng) maxLng = p.lng;
  }
  return { minLat, maxLat, minLng, maxLng };
}

/** 取最大缩放级别（下限 1、上限 18），使框宽在任一键的瓦片数 ≤ maxTilesPerSide */
export function chooseZoom(
  center: LatLng,
  widthMeters: number,
  maxTilesPerSide: number,
): number {
  for (let zoom = 18; zoom >= 1; zoom--) {
    const r = tileRange(center, widthMeters, zoom)
    const tilesX = r.maxTileX - r.minTileX + 1
    const tilesY = r.maxTileY - r.minTileY + 1
    if (tilesX <= maxTilesPerSide && tilesY <= maxTilesPerSide) return zoom
  }
  return 1
}
