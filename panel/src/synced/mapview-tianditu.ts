// MapView 的天地图实现：Leaflet + WMTS 瓦片（卫星 img_w + 注记 cia_w）；同容器也承载高德卫星瓦片与用户自定义源
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { TIANDITU_TOKEN } from './config'
import { wgs84ToGcj02, type LatLng } from './geo'
import type { FrameBox } from './frame'
import type { Route } from './routes'
import type { MapView } from './mapview'

/**
 * 自定义瓦片源模板（{x}/{y}/{z} 必填、{s} 可选）。
 * {s} 由 Leaflet 的 subdomains 轮换（缺省 ['1','2','3','4']，与 composite 拼接侧一致）；
 * coord 声明瓦片坐标系（'gcj02' 时叠加层坐标需回转，与 AMapView 同契约）。
 */
export interface TileSpec {
  base: string
  annotation?: string
  coord: 'wgs84' | 'gcj02'
  subdomains?: string[]
  /** #12：TMS 下原点源（如腾讯系）→ 瓦片层开 Leaflet 原生 tms 选项（y 翻转为 2^z − 1 − y） */
  flipY?: boolean
  /** v2.3 #9：标注层 y 轴翻转（分层 flipY）；缺省沿用 flipY */
  annoFlipY?: boolean
}

/** 天地图 WMTS 瓦片模板（w 坐标系，Web Mercator） */
function tiandituTemplate(layer: string): string {
  return (
    'http://{s}.tianditu.gov.cn/' + layer + '_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0' +
    '&LAYER=' + layer + '&STYLE=default&FORMAT=tiles&TILEMATRIXSET=w' +
    '&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=' + TIANDITU_TOKEN
  )
}

/**
 * 高德卫星瓦片模板：瓦片服务直连、免 Key。
 * style 号实测（2026-12-04）：6 = 卫星底图；8 = 卫星标注层（透明，红路+POI）；7 = 街道图（勿用）。
 * 与导出底图拼接（composite.amapSatelliteProvider）同源同样式。
 */
function amapTileTemplate(style: string): string {
  return `https://webst{s}.is.autonavi.com/appmaptile?style=${style}&x={x}&y={y}&z={z}`
}

// 叠加层样式：折线蓝色 4px、顶点黄色小圆、导出框白色虚线 2px
// interactive: false 让点击穿透叠加层落到地图（点击加点不被挡住）
const ROUTE_STYLE: L.PolylineOptions = {
  color: 'blue',
  weight: 4,
  opacity: 1,
  interactive: false,
}
const VERTEX_STYLE: L.CircleMarkerOptions = {
  radius: 4,
  color: '#b8860b',
  weight: 1,
  fillColor: 'yellow',
  fillOpacity: 1,
  interactive: false,
}
const FRAME_STYLE: L.PathOptions = {
  color: 'white',
  weight: 2,
  dashArray: '6 6',
  fill: false,
  interactive: false,
}

// 搜索命中高亮标记（divIcon 黄色圆，比顶点大一号，区别于线路顶点）
const POI_HTML =
  '<div style="width:20px;height:20px;border-radius:50%;background:#ffd700;border:2px solid #b8860b;box-shadow:0 1px 4px rgba(0,0,0,.5);"></div>'
const POI_ICON = L.divIcon({
  className: 'poi-marker',
  html: POI_HTML,
  iconSize: [20, 20],
  iconAnchor: [10, 10],
})

export class TiandituView implements MapView {
  readonly provider: 'amap' | 'amap-tiles' | 'tianditu' | 'custom'
  readonly coord: 'wgs84' | 'gcj02'
  /** 具体 Leaflet 地图实例，供应用层接点击/取中心（不进 MapView 接口） */
  readonly map: L.Map
  private routesLayer: L.LayerGroup
  private frameLayer: L.LayerGroup
  private rubberLayer: L.LayerGroup
  private rubberLine: L.Polyline | undefined
  private rubberTip: L.Marker | undefined

  constructor(container: string | HTMLElement, tileset: 'tianditu' | 'amap' | TileSpec = 'tianditu') {
    const isSpec = typeof tileset === 'object' && tileset !== null
    this.provider = isSpec ? 'custom' : tileset === 'amap' ? 'amap-tiles' : 'tianditu'
    // 高德瓦片 = GCJ-02；天地图 = WGS-84；自定义源按建源声明
    this.coord = isSpec ? tileset.coord : tileset === 'amap' ? 'gcj02' : 'wgs84'
    // doubleClickZoom 关闭：双击用于"结束线路"，不应触发缩放
    this.map = L.map(container, { doubleClickZoom: false })
    if (isSpec) {
      // 自定义源：底图模板 + 可选注记层（模板占位符 {x}{y}{z} 由表单校验保证；{s} 由 subdomains 轮换）
      // #12：flipY（TMS 下原点源）→ Leaflet 原生 tms 选项翻 y（官方方案，勿手写翻转）
      const baseTileOptions: L.TileLayerOptions = {
        minZoom: 1,
        maxZoom: 18,
        subdomains: tileset.subdomains ?? ['1', '2', '3', '4'],
        tms: tileset.flipY || undefined,
      }
      L.tileLayer(tileset.base, baseTileOptions).addTo(this.map)
      if (tileset.annotation) {
        // v2.3 #9：标注层 flipY 独立（缺省沿用底图）——支持谷歌上原点底图 + 腾讯下原点注记混源
        L.tileLayer(tileset.annotation, {
          ...baseTileOptions,
          tms: (tileset.annoFlipY ?? tileset.flipY) || undefined,
        }).addTo(this.map)
      }
    } else if (tileset === 'amap') {
      // 高德卫星瓦片直连（免 Key）：底图 style=6 + 标注层 style=8（叠加顺序=后加在上）
      const tileOptions = { minZoom: 1, maxZoom: 18, subdomains: ['01', '02', '03', '04'] }
      L.tileLayer(amapTileTemplate('6'), tileOptions).addTo(this.map)
      L.tileLayer(amapTileTemplate('8'), tileOptions).addTo(this.map)
    } else {
      // 天地图：卫星底图 img_w + 注记层 cia_w（注记默认开）
      const tileOptions = { minZoom: 1, maxZoom: 18, subdomains: ['t0', 't1', 't2', 't3'] }
      L.tileLayer(tiandituTemplate('img'), tileOptions).addTo(this.map)
      L.tileLayer(tiandituTemplate('cia'), tileOptions).addTo(this.map)
    }
    this.routesLayer = L.layerGroup().addTo(this.map)
    this.frameLayer = L.layerGroup().addTo(this.map)
    this.rubberLayer = L.layerGroup().addTo(this.map)
    // Leaflet 只监听 window resize；容器自身尺寸变化（分栏布局、面板大小变化）
    // 用 ResizeObserver 驱动 invalidateSize → 触发 map 'resize' 事件 → 应用层刷新导出框
    new ResizeObserver(() => this.map.invalidateSize()).observe(this.map.getContainer())
  }

  /** 地图容器像素宽（CSS 像素）；导出框宽用（模型三） */
  viewportPixelWidth(): number {
    return this.map.getContainer().clientWidth
  }

  /** 当前缩放级别（Leaflet 引擎同步可得，无未就绪态） */
  currentZoom(): number {
    return this.map.getZoom()
  }

  /**
   * WGS-84 → 显示空间。coord=gcj02 的源（高德瓦片/自定义 GCJ 源）需把应用层的 WGS-84
   * 输入转成 GCJ-02 再写入地图；coord=wgs84 恒等。所有"写入地图"的点统一走这里（边界转换，spec §3.5）。
   */
  private toDisplay(p: LatLng): LatLng {
    return this.coord === 'gcj02' ? wgs84ToGcj02(p) : p
  }

  setView(center: LatLng, zoom: number): void {
    const c = this.toDisplay(center)
    this.map.setView([c.lat, c.lng], zoom)
  }

  /** 视野缩放并框住点集（收藏夹点击跳转，v2.1）。WGS-84 → 显示坐标后 Leaflet fitBounds */
  fitRoute(points: LatLng[]): void {
    if (points.length === 0) return
    const display = points.map((p) => this.toDisplay(p))
    this.map.fitBounds(display.map((p) => [p.lat, p.lng] as [number, number]), { padding: [40, 40] })
  }

  onMoved(cb: () => void): void {
    // move 实时跟随平移；moveend/zoomend 在平移结束与缩放动画结束后各补一次，
    // 保证缩放动画中的分数级不污染最终框尺寸（不用 'zoom'：动画中途触发、缩放级别为分数）；
    // resize 覆盖容器尺寸变化
    this.map.on('move moveend zoomend resize', cb)
  }

  /** WGS-84 → 容器像素（v2.3 #7 命中测试）；Leaflet latLngToContainerPoint 同步可得 */
  latLngToPixel(p: LatLng): { x: number; y: number } | null {
    const d = this.toDisplay(p)
    const pt = this.map.latLngToContainerPoint([d.lat, d.lng])
    return { x: pt.x, y: pt.y }
  }

  renderRoutes(routes: Route[], active: Route | null, selected?: Route | null): void {
    this.routesLayer.clearLayers()
    // 活动线路画在最上层，便于看到正在绘制的那条
    const ordered: Route[] = active ? [...routes.filter((r) => r !== active), active] : [...routes]
    for (const route of ordered) {
      // v2.3 #7：选中线路（收藏夹行高亮联动）橙色加粗
      const style = selected != null && route === selected ? { ...ROUTE_STYLE, color: 'orange', weight: 6 } : ROUTE_STYLE
      if (route.points.length >= 2) {
        const pts: L.LatLngTuple[] = route.points.map((p) => {
          const d = this.toDisplay(p)
          return [d.lat, d.lng]
        })
        L.polyline(pts, style).addTo(this.routesLayer)
      }
      for (const p of route.points) {
        const d = this.toDisplay(p)
        L.circleMarker([d.lat, d.lng], VERTEX_STYLE).addTo(this.routesLayer)
      }
    }
  }

  renderFrame(box: FrameBox): void {
    this.frameLayer.clearLayers()
    const b = box.bounds
    // 四角各自转显示坐标系再连线：GCJ 偏移不均匀，四边形比矩形准（coord=wgs84 时恒等，等价原矩形）
    const corners: L.LatLngTuple[] = [
      { lat: b.minLat, lng: b.minLng },
      { lat: b.minLat, lng: b.maxLng },
      { lat: b.maxLat, lng: b.maxLng },
      { lat: b.maxLat, lng: b.minLng },
    ].map((c) => {
      const d = this.toDisplay(c)
      return [d.lat, d.lng]
    })
    L.polygon(corners, FRAME_STYLE).addTo(this.frameLayer)
  }

  clearOverlays(): void {
    this.routesLayer.clearLayers()
    this.frameLayer.clearLayers()
  }

  /** 搜索命中高亮标记；pos = WGS-84（接口契约），coord=gcj02 的源（高德瓦片/自定义 GCJ 源）先转 GCJ-02 */
  showPoiMarker(pos: LatLng): void {
    const d = this.toDisplay(pos)
    this.clearPoiMarker()
    this.poiMarker = L.marker([d.lat, d.lng], {
      icon: POI_ICON,
      zIndexOffset: 1000, // 压在路由/导出框之上
      interactive: false,
    }).addTo(this.map)
  }

  clearPoiMarker(): void {
    if (this.poiMarker) {
      this.poiMarker.remove()
      this.poiMarker = undefined
    }
  }

  /** 橡皮筋预览：橙色虚线 + 光标旁浮动标签（permanent tooltip，direction right，.rubber-label 自定义样式）；
   *  update 时原地改 setLatLngs/setLatLng/setTooltipContent（spec §3.10） */
  updateRubberBand(lastPoint: LatLng, cursor: LatLng, label: string): void {
    const a = this.toDisplay(lastPoint)
    const b = this.toDisplay(cursor)
    if (!this.rubberLine) {
      this.rubberLine = L.polyline([], {
        color: 'orange',
        weight: 3,
        opacity: 0.9,
        dashArray: '4 4',
        interactive: false,
      }).addTo(this.rubberLayer)
      // 隐形锚点 Marker（空 divIcon）挂 tooltip：方向 right = 显示在光标右侧
      const anchor = L.marker([b.lat, b.lng], {
        icon: L.divIcon({ className: '', html: '', iconSize: [0, 0] }),
        interactive: false,
        keyboard: false,
      })
      anchor.bindTooltip(label, {
        permanent: true,
        direction: 'right',
        offset: [8, 0],
        className: 'rubber-label',
      })
      this.rubberTip = anchor
      this.rubberTip.addTo(this.rubberLayer)
    }
    this.rubberLine.setLatLngs([a, b])
    this.rubberTip!.setLatLng([b.lat, b.lng])
    this.rubberTip!.setTooltipContent(label)
  }

  clearRubberBand(): void {
    this.rubberLayer.clearLayers()
    this.rubberLine = undefined
    this.rubberTip = undefined
  }

  private poiMarker: L.Marker | undefined
}
