// T6 截图拼合：WGS-84 bbox → Web Mercator 帧 → 瓦片拼合 → JPEG dataURL（桥接协议 compose-result）。
// 纯计算（bboxToFrameBox/outputSizePx）可在 Node 单测（tests/compose.test.ts）；
// composeToDataUrl 浏览器专用（canvas/fetch/createImageBitmap）。
import type { ComposeBbox, Provider } from './bridge'
import type { FrameBox } from './synced/frame'
import { clampLevel } from './zoom-lock'
import { planar } from './synced/geo'
import { amapSatelliteProvider, compositeFrame, customTileProvider, planComposite, tiandituProvider, type TileProvider } from './synced/composite'
import { customProviderName, type CustomSource } from './custom-sources'

// 与旧项目导出一致（只读参照 cad-map-route-tool/src/export.ts：MAX_TILES_PER_SIDE=16）
const MAX_TILES_PER_SIDE = 16

/**
 * WGS-84 bbox（度）→ FrameBox（Web Mercator 米数跨度，与 synced/frame.ts、geo.ts 同一空间约定）。
 * 守卫：非有限坐标 / 东西反转 / 南北反转 / 零宽 / 零高 → 抛中文错（截图范围非法…）。
 */
export function bboxToFrameBox(bbox: ComposeBbox): FrameBox {
  const { west, south, east, north } = bbox
  if (![west, south, east, north].every(Number.isFinite))
    throw new Error('截图范围非法：坐标须为有限数（west/south/east/north）')
  if (west > east) throw new Error('截图范围非法：东西方向反转（west > east）')
  if (south > north) throw new Error('截图范围非法：南北方向反转（south > north）')
  if (west === east) throw new Error('截图范围非法：东西方向零宽度（west == east）')
  if (south === north) throw new Error('截图范围非法：南北方向零高度（south == north）')

  const center = { lat: (south + north) / 2, lng: (west + east) / 2 }
  // 跨度 = 墨卡托米坐标差；planar 复用 geo.ts 投影约定（R=6378137），不重复公式
  const widthMeters =
    planar(center, { lat: center.lat, lng: east }).x - planar(center, { lat: center.lat, lng: west }).x
  const heightMeters =
    planar(center, { lat: north, lng: center.lng }).y - planar(center, { lat: south, lng: center.lng }).y
  return {
    center,
    widthMeters,
    heightMeters,
    bounds: { minLat: south, maxLat: north, minLng: west, maxLng: east },
  }
}

/** 输出像素尺寸：宽 = 请求值原样，高 = 宽 ×（墨卡托跨度比）取整。bbox 守卫同 bboxToFrameBox。 */
export function outputSizePx(bbox: ComposeBbox, widthPx: number): { widthPx: number; heightPx: number } {
  const frame = bboxToFrameBox(bbox)
  return { widthPx, heightPx: Math.round((widthPx * frame.heightMeters) / frame.widthMeters) }
}

/**
 * 把 WGS-84 bbox 拼合成单张 JPEG dataURL（浏览器专用）。
 * 源选择（composeSourceFor）：tianditu → 天地图 WMTS（coord=wgs84）；
 * amap-tiles/amap → 高德卫星瓦片 appmaptile（coord=gcj02）；
 * custom:<name> → customTileProvider（coord 按源声明）。高德 JS 源的截图走瓦片方案，与显示引擎解耦。
 * 失败抛可读中文原因（main.ts 转 compose-error）。
 */
export async function composeToDataUrl(
  providerId: Provider,
  bbox: ComposeBbox,
  widthPx: number,
  level?: number | null,
  custom?: CustomSource | null,
  signal?: AbortSignal,
): Promise<string> {
  const frame = bboxToFrameBox(bbox)
  const size = outputSizePx(bbox, widthPx)
  const { provider, coord } = composeSourceFor(providerId, custom ?? null)
  // 需求 B：面板层级锁定态时锁定层级作用合成（钳到源可用范围）；跟随态（null）按输出宽度自适应层级
  const zoomLevel = level != null && Number.isFinite(level) && level > 0 ? clampLevel(level, providerId) : null
  const plan = planComposite(frame, MAX_TILES_PER_SIDE, coord, zoomLevel, size.widthPx)
  const { blob } = await compositeFrame(provider, plan, size.widthPx, size.heightPx, signal)
  return blobToJpegDataUrl(blob)
}

/**
 * Provider → 合成源（纯函数，可 Node 单测）：返回 { TileProvider, coord }。
 * tianditu → 天地图 WMTS（wgs84）；amap-tiles/amap → 高德卫星瓦片（gcj02）；
 * custom:<name> → customTileProvider（coord 按源声明）；缺 spec → 抛中文错。
 */
export function composeSourceFor(
  providerId: Provider,
  custom: CustomSource | null,
): { provider: TileProvider; coord: 'wgs84' | 'gcj02' } {
  if (providerId === 'tianditu') return { provider: tiandituProvider(), coord: 'wgs84' }
  const name = customProviderName(providerId)
  if (name !== null) {
    if (!custom || custom.name !== name) throw new Error('自定义源不存在或已被删除，无法合成')
    return {
      provider: customTileProvider({
        name: custom.name,
        base: custom.base,
        annotation: custom.annotation,
        flipY: custom.flipY,
        annoFlipY: custom.annoFlipY,
      }),
      coord: custom.coord,
    }
  }
  return { provider: amapSatelliteProvider(), coord: 'gcj02' }
}

/**
 * blob → data:image/jpeg URL。
 * JPEG 直通（compositeFrame 对不透明图已按 0.85 输出，避免二次压缩损质）；
 * PNG（透明源检出 alpha 时）经 canvas 重编码为 JPEG 0.85（透明区落为黑底，卫星图实际不透明、此分支仅兜底）。
 */
async function blobToJpegDataUrl(blob: Blob): Promise<string> {
  if (blob.type === 'image/jpeg') {
    return await new Promise<string>((resolve, reject) => {
      const fr = new FileReader()
      fr.onload = () => resolve(String(fr.result))
      fr.onerror = () => reject(new Error('截图失败：读取合成图像失败'))
      fr.readAsDataURL(blob)
    })
  }
  const bmp = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bmp.width
  canvas.height = bmp.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('截图失败：无法创建 2D canvas 上下文')
  ctx.drawImage(bmp, 0, 0)
  bmp.close()
  return canvas.toDataURL('image/jpeg', 0.85)
}
