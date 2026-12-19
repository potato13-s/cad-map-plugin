// 底图拼接：把瓦片拼成覆盖导出框的单张 PNG。
// 纯计算（planComposite/pixelOf）与 I/O（compositeFrame）分离，前者可在 Node 里单测。
import {
  chooseZoom,
  metersPerPixel,
  tileRange,
  wgs84ToGcj02,
  type LatLng,
} from './geo'
import type { FrameBox } from './frame'
import { TIANDITU_TOKEN } from './config'

export const TILE_PX = 256

export interface TileProvider {
  name: string
  tileUrl(tileX: number, tileY: number, zoom: number): string
  /** 可选标注叠加层（半透明 PNG，画在底图之上）。高德卫星注记 style=8 即此类 */
  annotationTileUrl?(tileX: number, tileY: number, zoom: number): string
}

const AMAP_SUBDOMAINS = ['webst01', 'webst02', 'webst03', 'webst04']
const TIANDITU_SUBDOMAINS = ['t0', 't1', 't2', 't3']

/**
 * 高德卫星瓦片（appmaptile）。
 * style 号实测结论（2026-12-04 瓦片目检 + alpha 分析）：
 *   6 = 卫星底图（JPEG）；8 = 卫星标注层（透明 PNG，红路+POI）；7 = 街道矢量图。
 * 裁决：拼接固定用高德卫星+注记（底 6 + 标注 8），与显示样式（官方/自定义 ID）无关。
 * 历史修正：曾误用 style=7 作"卫星"，导出底图实际是街道地图，本函数取代旧的 amapProvider。
 */
export function amapSatelliteProvider(): TileProvider {
  const tileUrl = (style: string) => (tileX: number, tileY: number, zoom: number) => {
    const s = AMAP_SUBDOMAINS[Math.floor(Math.random() * AMAP_SUBDOMAINS.length)]
    return `https://${s}.is.autonavi.com/appmaptile?style=${style}&x=${tileX}&y=${tileY}&z=${zoom}`
  }
  return {
    name: 'amap',
    tileUrl: tileUrl('6'),
    annotationTileUrl: tileUrl('8'),
  }
}

/**
 * 天地图卫星瓦片（WMTS，w 坐标系/Web Mercator）：TILECOL=tileX、TILEROW=tileY（自北起）、TILEMATRIX=zoom。
 * 底图 img_w + 注记层 cia_w（半透明叠加）。token 缺省用 config 的 TIANDITU_TOKEN，
 * 设置弹窗里的 token（Task 7/8）经 tiandituProvider(token) 传入。
 */
export function tiandituProvider(token?: string): TileProvider {
  const tk = token && token.trim() ? token.trim() : TIANDITU_TOKEN
  const url = (layer: string) => (tileX: number, tileY: number, zoom: number) => {
    const s = TIANDITU_SUBDOMAINS[Math.floor(Math.random() * TIANDITU_SUBDOMAINS.length)]
    return (
      `http://${s}.tianditu.gov.cn/${layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
      `&LAYER=${layer}&STYLE=default&FORMAT=tiles&TILEMATRIXSET=w` +
      `&TILEMATRIX=${zoom}&TILEROW=${tileY}&TILECOL=${tileX}&tk=${tk}`
    )
  }
  return {
    name: 'tianditu',
    tileUrl: url('img'),
    annotationTileUrl: url('cia'),
  }
}

/**
 * 用户自定义瓦片源（Task 7 入设置、Task 9 建源 UI）。
 * 模板占位符：{x}/{y}/{z} 为瓦片数值；{s} 取 ['1','2','3','4'] 轮换（无 {s} 则原样保留）。
 * annotation 非空时按同一替换规则生成标注叠加层。
 */
export function customTileProvider(spec: {
  name: string
  base: string
  annotation?: string
  /** #12：TMS 下原点源 → 拼 {y} 时翻转为 2^z − 1 − y */
  flipY?: boolean
  /** v2.3 #9：标注层 y 轴翻转（分层 flipY）；缺省沿用 flipY */
  annoFlipY?: boolean
}): TileProvider {
  const SUBS = ['1', '2', '3', '4']
  const fill = (tmpl: string, x: number, y: number, z: number, flip?: boolean) =>
    tmpl
      .replace(/\{x\}/g, String(x))
      .replace(/\{y\}/g, String(flip ? 2 ** z - 1 - y : y))
      .replace(/\{z\}/g, String(z))
      .replace(/\{s\}/g, SUBS[(x + y + z) % SUBS.length])
  const baseFlip = spec.flipY === true
  const annoFlip = spec.annoFlipY ?? baseFlip
  const provider: TileProvider = {
    name: spec.name,
    tileUrl: (x, y, z) => fill(spec.base, x, y, z, baseFlip),
  }
  if (spec.annotation && spec.annotation.trim()) {
    const anno = spec.annotation
    provider.annotationTileUrl = (x, y, z) => fill(anno, x, y, z, annoFlip)
  }
  return provider
}

/** 拼接计划：整瓦片网格 + 框内精确像素裁剪矩形（单位/量纲见 planComposite 注释） */
export interface CompositePlan {
  zoom: number
  minTileX: number
  maxTileX: number
  minTileY: number
  maxTileY: number
  cropX: number
  cropY: number
  widthPx: number
  heightPx: number
  metersPerPixel: number
  topLeft: LatLng
}

const MERCATOR_LAT_LIMIT_DEG = 85.06

/**
 * 经纬度 → 该 zoom 下的世界像素坐标（slippy map / 高德瓦片方案，tileY 自北起）。
 * x = (lng+180)/360 × 256×2^z；y 为标准 Web Mercator 公式，与 geo.tileAt 同方案。
 */
export function pixelOf(lng: number, lat: number, zoom: number): { x: number; y: number } {
  const n = TILE_PX * 2 ** zoom
  const latC = Math.min(MERCATOR_LAT_LIMIT_DEG, Math.max(-MERCATOR_LAT_LIMIT_DEG, lat))
  const sin = Math.sin((latC * Math.PI) / 180)
  return {
    x: ((lng + 180) / 360) * n,
    y: ((1 - Math.log((1 + sin) / (1 - sin)) / (2 * Math.PI)) / 2) * n,
  }
}

/** 瓦片 (tileX, tileY) 的西北角经纬度（pixelOf 的逆） */
function tileTopLeft(tileX: number, tileY: number, zoom: number): LatLng {
  const n = 2 ** zoom
  const lng = (tileX / n) * 360 - 180
  const yFrac = (tileY * TILE_PX) / (TILE_PX * n)
  const lat = (2 * Math.atan(Math.exp(Math.PI * (1 - 2 * yFrac))) - Math.PI / 2) * (180 / Math.PI)
  return { lat, lng }
}

/**
 * 输出分辨率自适应层级：取「框的像素跨度不超过目标输出像素」的最高层级
 * （例：2048px 输出 → 源像素跨度 1024–2048px，瓦片每边约 5–9 块，避免旧版固定 16 块/边
 * 导致 2048px 输出白取 4096px 瓦片）；仍受 maxTilesPerSide 硬上限约束。
 */
export function chooseAdaptiveZoom(
  center: LatLng,
  widthMeters: number,
  targetPx: number,
  maxTilesPerSide: number,
): number {
  let zoom = 18
  if (widthMeters > 0 && targetPx > 0) {
    const ideal = Math.floor(Math.log2((targetPx * 156543.03392) / widthMeters))
    if (Number.isFinite(ideal)) zoom = Math.max(1, Math.min(18, ideal))
  }
  while (zoom > 1) {
    const r = tileRange(center, widthMeters, zoom)
    const tilesX = r.maxTileX - r.minTileX + 1
    const tilesY = r.maxTileY - r.minTileY + 1
    if (tilesX <= maxTilesPerSide && tilesY <= maxTilesPerSide) return zoom
    zoom--
  }
  return 1
}

/**
 * 纯函数：算出覆盖 frame 的整瓦片网格与框内精确裁剪矩形。
 * 量纲约定：与 Task 2/Task 4 一致——帧米数是 Web Mercator 米（unproject 空间），
 * 因此 metersPerPixel 取 Web Mercator 米/像素 = 156543.03392/2^z，
 * 即 geo.metersPerPixel 在赤道的值（赤道处地面米 = Mercator 米）。
 * 注意不是"中心纬度地面值"（含 cos(lat)）——widthPx = widthMeters / metersPerPixel 必须成立。
 * crop/width/height 全部由"框边界经纬度→像素"公式直接得出（pixelOf），不取整，无 off-by-one。
 * @param outWidthPx 目标输出宽度（px，可选）：提供时按输出分辨率自适应选层级；缺省沿用旧 chooseZoom。
 */
export function planComposite(
  frame: FrameBox,
  maxTilesPerSide: number,
  coord: 'wgs84' | 'gcj02' = 'wgs84',
  levelOverride?: number | null,
  outWidthPx?: number,
): CompositePlan {
  // 瓦片空间 = 源的显示坐标系：GCJ-02 源（高德）先把中心与 bounds 四角换算成 GCJ-02 再算网格
  if (coord === 'gcj02') {
    const nw = wgs84ToGcj02({ lat: frame.bounds.maxLat, lng: frame.bounds.minLng })
    const ne = wgs84ToGcj02({ lat: frame.bounds.maxLat, lng: frame.bounds.maxLng })
    const sw = wgs84ToGcj02({ lat: frame.bounds.minLat, lng: frame.bounds.minLng })
    const se = wgs84ToGcj02({ lat: frame.bounds.minLat, lng: frame.bounds.maxLng })
    frame = {
      ...frame,
      center: wgs84ToGcj02(frame.center),
      bounds: {
        minLat: Math.min(sw.lat, se.lat),
        maxLat: Math.max(nw.lat, ne.lat),
        minLng: Math.min(nw.lng, sw.lng),
        maxLng: Math.max(ne.lng, se.lng),
      },
    }
  }
  // 用框的最大边选 zoom，保证横、纵两个方向瓦片数都不超限
  const side = Math.max(frame.widthMeters, frame.heightMeters)
  const aspect = frame.widthMeters > 0 ? frame.heightMeters / frame.widthMeters : 1
  const zoom = resolveZoom(frame.center, side, maxTilesPerSide, levelOverride, outWidthPx, aspect)
  const r = tileRange(frame.center, side, zoom)
  const b = frame.bounds
  const tl = pixelOf(b.minLng, b.maxLat, zoom)
  const br = pixelOf(b.maxLng, b.minLat, zoom)
  const originX = r.minTileX * TILE_PX
  const originY = r.minTileY * TILE_PX
  return {
    zoom,
    minTileX: r.minTileX,
    maxTileX: r.maxTileX,
    minTileY: r.minTileY,
    maxTileY: r.maxTileY,
    cropX: tl.x - originX,
    cropY: tl.y - originY,
    widthPx: br.x - tl.x,
    heightPx: br.y - tl.y,
    metersPerPixel: metersPerPixel(0, zoom),
    topLeft: tileTopLeft(r.minTileX, r.minTileY, zoom),
  }
}

/**
 * 层级解析（需求 B）：levelOverride 有效（有限正数）→ 用该层级；
 * 若该层级下瓦片数/边超 maxTilesPerSide → 回退自适应（16×16 硬上限不破）。
 * null/undefined/非法 → 自适应（给了 outWidthPx 时按输出分辨率，否则旧 chooseZoom）。
 */
function resolveZoom(
  center: LatLng,
  side: number,
  maxTilesPerSide: number,
  levelOverride?: number | null,
  outWidthPx?: number,
  aspect = 1,
): number {
  if (levelOverride != null && Number.isFinite(levelOverride) && levelOverride > 0) {
    const r = tileRange(center, side, levelOverride)
    if (r.maxTileX - r.minTileX + 1 <= maxTilesPerSide && r.maxTileY - r.minTileY + 1 <= maxTilesPerSide)
      return levelOverride
  }
  if (typeof outWidthPx === 'number' && Number.isFinite(outWidthPx) && outWidthPx > 0) {
    // 按框的长边对应输出的长边做 1:1 匹配（横图=widthPx；竖图=heightPx≈widthPx×aspect）
    const targetLongPx = outWidthPx * Math.max(1, aspect)
    return chooseAdaptiveZoom(center, side, targetLongPx, maxTilesPerSide)
  }
  return chooseZoom(center, side, maxTilesPerSide)
}

/**
 * 浏览器端：逐瓦片 fetch → 画进整瓦片网格大 canvas → 按 crop 精确裁剪缩放到指定输出尺寸 → toBlob PNG。
 * 模型三（v2.3 #4）：输出尺寸 outW×outH 由调用方决定（exportSizePx），与瓦片网格尺寸解耦——
 * 源矩形仍为 plan 的 cropX/cropY/widthPx/heightPx（浮点精确），drawImage 一步缩放到输出画布。
 * 任何失败（HTTP 非 200 / 网络 / CORS / canvas 被污染）都 reject 且携带可读原因。
 * 只能在浏览器里调用（document/canvas/fetch）。
 */
export async function compositeFrame(
  provider: TileProvider,
  plan: CompositePlan,
  outW: number,
  outH: number,
  signal?: AbortSignal,
): Promise<{ blob: Blob; plan: CompositePlan }> {
  if (!(outW > 0) || !(outH > 0)) throw new Error('输出画布尺寸非法（需 > 0）')
  const tiles: { tileX: number; tileY: number }[] = []
  for (let ty = plan.minTileY; ty <= plan.maxTileY; ty++) {
    for (let tx = plan.minTileX; tx <= plan.maxTileX; tx++) {
      tiles.push({ tileX: tx, tileY: ty })
    }
  }

  const grid = document.createElement('canvas')
  grid.width = (plan.maxTileX - plan.minTileX + 1) * TILE_PX
  grid.height = (plan.maxTileY - plan.minTileY + 1) * TILE_PX
  const gctx = grid.getContext('2d')
  if (!gctx) throw new Error('无法创建 2D canvas 上下文')

  await Promise.all(
    tiles.map(async ({ tileX, tileY }) => {
      const dx = (tileX - plan.minTileX) * TILE_PX
      const dy = (tileY - plan.minTileY) * TILE_PX
      const url = provider.tileUrl(tileX, tileY, plan.zoom)
      const init = signal ? { signal } : undefined
      const annoUrl = provider.annotationTileUrl?.(tileX, tileY, plan.zoom)

      // 底图与注记并行 fetch（同瓦片两路同时发出，不再等底图下载+解码完才发注记）；
      // 注记失败/取消不致命 → 返回 null，该块降级纯底图。
      const annoTask: Promise<ImageBitmap | null> =
        annoUrl === undefined
          ? Promise.resolve(null)
          : (async () => {
              try {
                const res = await fetch(annoUrl, init)
                if (!res.ok) return null
                const buf = await res.arrayBuffer()
                const type = res.headers.get('content-type') ?? 'image/png'
                return await createImageBitmap(new Blob([buf], { type }))
              } catch (err) {
                if (!signal?.aborted) {
                  console.warn(`[composite] 标注层瓦片加载失败，该块为纯底图（${provider.name}）`, err)
                }
                return null
              }
            })()

      let baseBmp: ImageBitmap
      try {
        const res = await fetch(url, init)
        if (!res.ok) throw new Error(`HTTP ${res.status}（${provider.name} 瓦片被拒，可能无权限或跨域）`)
        const buf = await res.arrayBuffer()
        const type = res.headers.get('content-type') ?? 'image/png'
        baseBmp = await createImageBitmap(new Blob([buf], { type }))
      } catch (err) {
        // 底图失败仍按原错误上抛；注记已在后台自行 catch，不会再抛，顺手回收可能迟到的位图
        void annoTask.then((bmp) => bmp?.close())
        const reason = err instanceof Error ? err.message : String(err)
        throw new Error(`拼接失败（${provider.name}）：加载瓦片 ${url} 失败：${reason}`)
      }

      // 同瓦片绘制顺序固定：先底图、后注记（格子互不重叠，跨瓦片并行不影响结果）
      try {
        gctx.drawImage(baseBmp, dx, dy)
      } finally {
        baseBmp.close()
      }
      const annoBmp = await annoTask
      if (annoBmp !== null) {
        try {
          gctx.drawImage(annoBmp, dx, dy)
        } finally {
          annoBmp.close()
        }
      }
    }),
  )

  // 按 crop 精确裁剪并缩放到调用方指定的输出尺寸（源矩形用浮点坐标，drawImage 一步缩放）
  const out = document.createElement('canvas')
  out.width = Math.round(outW)
  out.height = Math.round(outH)
  const octx = out.getContext('2d')
  if (!octx) throw new Error('无法创建 2D canvas 上下文（裁剪步骤）')
  try {
    octx.drawImage(grid, plan.cropX, plan.cropY, plan.widthPx, plan.heightPx, 0, 0, out.width, out.height)
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    throw new Error(`拼接失败（${provider.name}）：裁剪绘制失败，canvas 可能被污染（跨域瓦片）：${reason}`)
  }

  // #10（v2.3）：四角+中心采样 alpha；有透明像素 → PNG（防纯标注透明源变黑底），否则 JPEG q=0.85
  const samplePts: [number, number][] = [
    [0, 0],
    [out.width - 1, 0],
    [0, out.height - 1],
    [out.width - 1, out.height - 1],
    [Math.floor(out.width / 2), Math.floor(out.height / 2)],
  ]
  let hasAlpha = false
  try {
    for (const [px, py] of samplePts) {
      const d = octx.getImageData(px, py, 1, 1).data
      if (d[3] < 255) {
        hasAlpha = true
        break
      }
    }
  } catch {
    hasAlpha = false /* 污染画布：getImageData 抛 SecurityError → 走下方 toBlob 错误路径 */
  }
  const mime = hasAlpha ? 'image/png' : 'image/jpeg'
  const blob = await new Promise<Blob | null>((resolve) => {
    out.toBlob(resolve, mime, mime === 'image/jpeg' ? 0.85 : undefined)
  })
  if (!blob) throw new Error(`拼接失败（${provider.name}）：canvas 导出图像失败（canvas 可能被污染）`)
  return { blob, plan }
}
