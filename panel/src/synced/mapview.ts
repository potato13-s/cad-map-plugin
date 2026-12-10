// MapView 适配器接口：统一高德/天地图两个引擎的叠加层渲染与视口信息
// 接口不依赖任何地图库类型；Task 5 的 AMapView 将实现同一接口
import type { LatLng } from './geo'
import type { Route } from './routes'
import type { FrameBox } from './frame'

export interface MapView {
  /** amap = 高德 JS API 引擎（需 Key）；amap-tiles = 高德卫星瓦片直连（免 Key，Leaflet 引擎）；tianditu = 天地图；custom = 用户自定义瓦片源（Task 9） */
  provider: 'amap' | 'amap-tiles' | 'tianditu' | 'custom'
  /**
   * 该源的显示坐标系。契约：MapView 对外 API（setView/viewCenter）一律 WGS-84；
   * 视图内部负责换成自己的显示坐标系（高德 = GCJ-02；天地图/自定义源按建源声明）。
   * 导出侧据此决定瓦片网格换算（planComposite）与中心坐标回转（viewCenter）。
   */
  readonly coord: 'wgs84' | 'gcj02'
  setView(center: LatLng, zoom: number): void
  /**
   * 视野缩放并框住给定的点集（收藏夹点击跳转，v2.1）。
   * points = WGS-84（接口契约，同 setView）；实现内部换算显示坐标系后自适应缩放。
   */
  fitRoute(points: LatLng[]): void
  /** 地图容器像素宽（CSS 像素）；导出框宽 = 此值 × 0.8（模型三：范围随当前 zoom 变） */
  viewportPixelWidth(): number
  /** 当前缩放级别；高德未就绪时回退缺省 15（与 main.ts INITIAL_ZOOM 一致） */
  currentZoom(): number
  onMoved(cb: () => void): void
  renderRoutes(routes: Route[], active: Route | null, selected?: Route | null): void
  /**
   * WGS-84 点 → 地图容器像素坐标（v2.3 #7 命中测试用）。
   * 入参 WGS-84（接口契约），实现内部转显示坐标系；引擎未就绪/换算失败返回 null。
   */
  latLngToPixel(p: LatLng): { x: number; y: number } | null
  renderFrame(box: FrameBox): void
  clearOverlays(): void
  /** 搜索命中的高亮标记。pos = WGS-84（接口契约），实现内部自行换算显示坐标系；重复调用先清旧标记 */
  showPoiMarker(pos: LatLng): void
  clearPoiMarker(): void
  /**
   * 橡皮筋预览（spec §3.10）：橙色虚线（最后一点 → 光标）+ 光标旁浮动标签（label = rubberLabel 文本）。
   * 绘制中随 mousemove 重复调用；lastPoint/cursor = WGS-84（接口契约）。
   */
  updateRubberBand(lastPoint: LatLng, cursor: LatLng, label: string): void
  /** 清除橡皮筋预览（加点 / 撤销 / 结束线路 / 清空后调用） */
  clearRubberBand(): void
}
