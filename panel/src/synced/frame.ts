// 导出框几何：视野中心的 80% 宽 ×（宽/比例）高，纯函数可单测
import { unproject, type LatLng } from './geo'

/**
 * 模型三取景器语义：框的屏幕像素宽恒定（= 视野像素宽），地理范围随当前缩放级别变——
 * 进一级 zoom，范围减半（米/像素减半）；导出输出尺寸与 zoom 无关，CAD 定标（米/单位）随 zoom 变。
 * @param pxWidth 视野像素宽（CSS 像素）
 * @param zoom 当前缩放级别
 */
export function viewWidthMeters(pxWidth: number, zoom: number): number {
  return pxWidth * (156543.03392 / 2 ** zoom)
}

export interface FrameBox {
  center: LatLng
  widthMeters: number
  heightMeters: number
  bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number }
}

/**
 * 导出框 = 视野中心的 80% 宽 ×（宽/比例）高。
 * widthMeters = viewportWidthMeters * 0.8；heightMeters = widthMeters / ratio；
 * bounds 由四角 unproject 求出（东 +x、北 +y）。
 * 单位约定：所有米数均为 Web Mercator 米（unproject 的输入空间，
 * 也是 Task 6 tileRange/chooseZoom 的工作空间）；调用方需传入同一空间的视野宽度。
 */
export function computeFrame(
  center: LatLng,
  viewportWidthMeters: number,
  ratio: number,
): FrameBox {
  const widthMeters = viewportWidthMeters * 0.8
  const heightMeters = widthMeters / ratio
  const hw = widthMeters / 2
  const hh = heightMeters / 2
  const nw = unproject(center, { x: -hw, y: hh })
  const ne = unproject(center, { x: hw, y: hh })
  const sw = unproject(center, { x: -hw, y: -hh })
  const se = unproject(center, { x: hw, y: -hh })
  return {
    center,
    widthMeters,
    heightMeters,
    bounds: {
      minLat: Math.min(nw.lat, sw.lat),
      maxLat: Math.max(nw.lat, ne.lat),
      minLng: Math.min(nw.lng, sw.lng),
      maxLng: Math.max(ne.lng, se.lng),
    },
  }
}
