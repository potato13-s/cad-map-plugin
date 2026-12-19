// MapView 的高德实现：AMap JS API 2.0（script 动态注入，非 npm 包）
// 关键约定（已对照 AMap JS API 2.0 官方文档确认）：
// - 经纬度顺序是 [lng, lat]，与 Leaflet 的 [lat, lng] 相反
// - 旋转/倾斜（rotate/pitch）是 3D 视图（viewMode: '3D'）的能力，故用 3D 模式；
//   旋转 API 是 map.setRotation(deg) / map.setPitch(deg)（2.0 无 setRotate）
// - 样式：官方 amap://styles/normal 等；自定义样式 ID 写法为 amap://styles/{样式ID}
// - 坐标系为 GCJ-02（天地图/Leaflet 侧是 WGS-84，跨源坐标会偏移，见 task-5-report）
import { AMAP_STYLE } from './config'
import { boundsOf, wgs84ToGcj02, type LatLng } from './geo'
import type { FrameBox } from './frame'
import type { Route } from './routes'
import type { MapView } from './mapview'

// ---- AMap JS API 2.0 最小子集类型（只声明本项目用到的成员，不引 @amap/amap-jsapi-types）----

/** AMap 经纬度元组，顺序 [lng, lat] */
type AMapLngLat = [number, number]

/** AMap 覆盖物（Polyline/Marker/Rectangle 等）；本项目只做 add/remove，声明最小契约 */
interface AMapOverlay {}

/** AMap 瓦片图层（Satellite/RoadNet 等） */
interface AMapLayer {}

/** AMap.LngLat 暴露的本项目用到的读取方式 */
interface AMapLngLatPoint {
  lat: number
  lng: number
  getLat(): number
  getLng(): number
}

/** AMap 地图事件（click 等携带点击处经纬度） */
interface AMapEvent {
  lnglat?: AMapLngLatPoint
}

/** AMap 经纬度矩形边界（西南角 + 东北角，官方示例 new AMap.Bounds(sw, ne)） */
interface AMapBounds {}

interface AMapMap {
  setZoomAndCenter(zoom: number, center: AMapLngLat): void
  getCenter(): AMapLngLatPoint
  getZoom(): number
  setMapStyle(style: string): void
  setRotation(degrees: number): void
  setPitch(degrees: number): void
  /** 获取地图顺时针旋转角度，范围 [0, 360]（官方参考手册确认） */
  getRotation(): number
  /** 指定地图显示范围（官方示例：bounds = new AMap.Bounds(southWest, northEast)） */
  setBounds(bounds: AMapBounds): void
  on(event: string, handler: (e: AMapEvent) => void): void
  add(overlays: AMapOverlay | AMapOverlay[]): void
  remove(overlays: AMapOverlay | AMapOverlay[]): void
  destroy(): void
}

interface AMapNamespace {
  Map: new (container: HTMLElement, options?: Record<string, unknown>) => AMapMap
  Polyline: new (options: Record<string, unknown>) => AMapOverlay
  Marker: new (options: Record<string, unknown>) => AMapOverlay
  Polygon: new (options: Record<string, unknown>) => AMapOverlay
  Bounds: new (southWest: AMapLngLat, northEast: AMapLngLat) => AMapBounds
  /** 像素对象（containerToLngLat 参数用）；旧版本可能缺失，故可选 */
  Pixel?: new (x: number, y: number) => unknown
  TileLayer: {
    Satellite: new () => AMapLayer
    RoadNet: new () => AMapLayer
  }
}

declare global {
  interface Window {
    /** 高德安全配置（必须在 AMap 脚本加载前设置） */
    _AMapSecurityConfig?: { securityJsCode?: string; serviceHost?: string }
    AMap: AMapNamespace
  }
}

/**
 * AMAP_STYLE → AMap mapStyle 的确切取值：
 * - 'official'（或空）→ 官方标准样式 amap://styles/normal
 * - 其余视为自定义样式 ID：按官方文档 'amap://styles/样式ID' 形式补前缀
 */
function resolveMapStyle(style: string): string {
  const s = style.trim()
  if (!s || s.toLowerCase() === 'official') return 'amap://styles/normal'
  return s.startsWith('amap://') ? s : 'amap://styles/' + s
}

let amapNamespacePromise: Promise<AMapNamespace> | null = null
let amapCacheKey: string | null = null

/** 动态注入 AMap JS API 2.0 脚本（按 key+jscode 缓存；失败后置空允许重试） */
function loadAMap(key: string, jscode: string): Promise<AMapNamespace> {
  const cacheKey = key + '|' + jscode
  if (window.AMap && amapCacheKey === cacheKey) return Promise.resolve(window.AMap)
  if (!amapNamespacePromise || amapCacheKey !== cacheKey) {
    amapCacheKey = cacheKey
    // 高德要求：_AMapSecurityConfig 必须在脚本加载前设置
    window._AMapSecurityConfig = { securityJsCode: jscode }
    amapNamespacePromise = new Promise<AMapNamespace>((resolve, reject) => {
      const s = document.createElement('script')
      s.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(key)
      s.onload = () => {
        if (window.AMap) {
          resolve(window.AMap)
        } else {
          amapNamespacePromise = null // 脚本"加载成功"但 AMap 缺失（如 Key 无效）→ 允许重试
          reject(new Error('AMap 脚本已加载但 window.AMap 缺失（Key 或安全密钥可能无效）'))
        }
      }
      s.onerror = () => {
        amapNamespacePromise = null
        reject(new Error('AMap 脚本加载失败（网络或域名被拦截）'))
      }
      document.head.appendChild(s)
    })
  }
  return amapNamespacePromise
}

// 叠加层样式：与 TiandituView 一致（蓝色 4px 折线、黄色小圆顶点、白色 2px 虚线 6-6 导出框）
const VERTEX_HTML =
  '<div style="pointer-events:none;width:8px;height:8px;border-radius:50%;background:yellow;border:1px solid #b8860b;"></div>'

// 搜索命中高亮标记（比顶点大一号，金底深金边 + 阴影，区别于线路顶点）
const POI_HTML =
  '<div style="pointer-events:none;width:20px;height:20px;border-radius:50%;background:#ffd700;border:2px solid #b8860b;box-shadow:0 1px 4px rgba(0,0,0,.5);"></div>'

/** 橡皮筋浮动标签（白底橙字小胶囊，pointer-events:none 不挡地图点击）；label 文本先转义防注入 */
function rubberLabelHtml(label: string): string {
  const t = label.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  return (
    '<div style="pointer-events:none;white-space:nowrap;background:rgba(255,255,255,.92);' +
    'color:#e65100;border:1px solid #fb8c00;border-radius:4px;padding:1px 6px;font-size:12px;">' + t + '</div>'
  )
}

export class AMapView implements MapView {
  readonly provider: 'amap' | 'tianditu' = 'amap'
  readonly coord: 'wgs84' | 'gcj02' = 'gcj02' // 高德 JS API 坐标系为 GCJ-02
  /** 具体 AMap 地图实例；Key 未填或加载失败时为 undefined（应用层以此分支） */
  map: AMapMap | undefined
  private ns: AMapNamespace | undefined
  private ready: Promise<AMapMap | undefined>
  private container: HTMLElement
  private routeOverlays: AMapOverlay[] = []
  private frameOverlay: AMapOverlay | undefined
  private poiMarker: AMapOverlay | undefined
  private rubberPoly: AMapOverlay | undefined
  private rubberLabelMarker: AMapOverlay | undefined
  private abandoned = false

  constructor(container: string | HTMLElement, key: string, jscode: string) {
    const el = typeof container === 'string' ? document.getElementById(container) : container
    if (!el) throw new Error('AMapView: 找不到地图容器 ' + (container as string))
    this.container = el
    if (!key.trim()) {
      // Key 未填：不注入 AMap 脚本、无地图实例；接口方法全部 no-op，
      // 由应用层在地图区显示"请填入高德 Key"占位提示（见 main.ts），页面不崩溃
      this.ready = Promise.resolve(undefined)
      return
    }
    this.ready = loadAMap(key, jscode).then((ns) => {
      if (this.abandoned) return undefined
      this.ns = ns
      el.innerHTML = '' // 脚本加载窗口期内容器可能已被其它引擎使用，建图前清理
      // 卫星底图 + 路网注记（对齐 TiandituView 的"卫星 + 注记"底图）；
      // 若瓦片图层不可用则退回默认矢量底图（官方/自定义样式在矢量底图上完整生效）
      let layers: AMapLayer[] = []
      try {
        layers = [new ns.TileLayer.Satellite(), new ns.TileLayer.RoadNet()]
      } catch {
        layers = []
      }
      const map = new ns.Map(el, {
        viewMode: '3D', // 旋转/倾斜为 3D 视图能力（AMap 2.0 文档"3D地图"）；pitch=0 时效果等同 2D
        zoom: 15,
        center: [120.7, 28.0], // 温州，与 TiandituView 初始视野一致
        mapStyle: resolveMapStyle(AMAP_STYLE),
        rotateEnable: true, // 2D 下默认关闭，这里显式开启（浏览用；导出固定北朝上）
        pitchEnable: false, // v2.5：按用户要求取消鼠标倾斜（只保留旋转）；pitch 恒 0，视口效果等同 2D
        doubleClickZoom: false, // v2.3 #6：禁用双击缩放（官方 2.0 选项，缺省 true）——双击保留给「结束线路」，避免叠加缩放冲突
        layers,
      })
      this.map = map
      return map
    })
  }

  /** 等待地图就绪：Key 未填时 resolve(undefined)；脚本加载失败时 reject（应用层各自处理，页面不崩） */
  whenReady(): Promise<AMapMap | undefined> {
    return this.ready
  }

  /** 地图源切换后放弃本视图：已建图则销毁，释放 DOM/WebGL 资源 */
  abandon(): void {
    this.abandoned = true
    if (this.map) {
      try {
        this.map.destroy()
      } catch {
        /* 销毁失败可忽略 */
      }
      this.map = undefined
    }
  }

  /** 地图容器像素宽（CSS 像素）；导出框宽用（模型三） */
  viewportPixelWidth(): number {
    return this.container.clientWidth
  }

  /** 当前缩放级别；地图未就绪（Key 未填/加载失败）回退缺省 15，与 main.ts INITIAL_ZOOM 一致 */
  currentZoom(): number {
    return this.map?.getZoom() ?? 15
  }

  /**
   * WGS-84 → GCJ-02（显示空间）。高德 JS API 以 GCJ-02 为显示坐标系，
   * 而应用层/导出契约统一用 WGS-84，故所有"写入地图"的点都先过这里（边界转换，spec §3.5）。
   */
  private toDisplay(p: LatLng): LatLng {
    return wgs84ToGcj02(p)
  }

  setView(center: LatLng, zoom: number): void {
    const c = this.toDisplay(center)
    this.map?.setZoomAndCenter(zoom, [c.lng, c.lat])
  }

  /** 地图顺时针旋转（0–359，浏览用；导出方向固定北朝上，见 export.ts）；地图未就绪 no-op */
  setMapRotation(deg: number): void {
    this.map?.setRotation(deg)
  }

  /** 地图当前顺时针旋转角（0–360，指南针同步用）；地图未就绪返回 0 */
  getRotation(): number {
    const r = this.map?.getRotation()
    return typeof r === 'number' && Number.isFinite(r) ? r : 0
  }

  /**
   * 容器像素坐标 → GCJ-02 经纬度（#6：DOM 层原生 click 的坐标换算，不依赖高德事件体系）。
   * 方法名按官方参考手册 containerToLngLat，防御性回退 pixelToLngLat；返回 GCJ-02（调用方按 toState 转 WGS-84）。
   */
  pixelToLatLng(x: number, y: number): LatLng | null {
    const map = this.map
    if (!map) return null
    const m = map as unknown as Record<string, unknown>
    const fn = (m.containerToLngLat ?? m.pixelToLngLat) as ((p: unknown) => unknown) | undefined
    if (typeof fn !== 'function') return null
    const PixelCtor = this.ns?.Pixel
    const arg = typeof PixelCtor === 'function' ? new PixelCtor(x, y) : { x, y }
    const ll = fn.call(map, arg) as { getLat?: () => number; getLng?: () => number; lat?: number; lng?: number } | null
    if (!ll) return null
    const lat = typeof ll.getLat === 'function' ? ll.getLat() : ll.lat
    const lng = typeof ll.getLng === 'function' ? ll.getLng() : ll.lng
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return null
    return { lat, lng }
  }

  /**
   * WGS-84 → 容器像素（v2.3 #7 命中测试）。高德 2.0 实例实际方法名为 lngLatToContainer
   * （浏览器实测：lngLatToContainerPoint 不存在，旧代码因此恒 null → 高德源命中测试整条失效；v2.4 修复）。
   * 防御性：方法缺失/返回非法 → null（调用方 hitTestRoutes 会整条跳过该线路）。
   */
  latLngToPixel(p: LatLng): { x: number; y: number } | null {
    const map = this.map
    if (!map) return null
    const m = map as unknown as Record<string, unknown>
    // 高德 2.0 真实方法名是 lngLatToContainer（实例探测确认：lngLatToContainerPoint 不存在 →
    // 旧代码恒 null → 命中测试整条失效，#7 双向高亮在高德源上不工作；v2.4 修复）
    const fn = ((m.lngLatToContainer ?? m.lngLatToContainerPoint) as ((p: unknown) => unknown) | undefined)
    if (typeof fn !== 'function') return null
    const d = this.toDisplay(p) // 高德显示坐标 = GCJ-02，[lng, lat] 顺序
    const nsRec = this.ns as unknown as Record<string, unknown> | undefined
    const LngLatCtor = nsRec?.LngLat as (new (lng: number, lat: number) => unknown) | undefined
    const arg = typeof LngLatCtor === 'function' ? new LngLatCtor(d.lng, d.lat) : [d.lng, d.lat]
    const pt = fn.call(map, arg) as { getX?: () => number; getY?: () => number; x?: number; y?: number } | null
    if (!pt) return null
    const x = typeof pt.getX === 'function' ? pt.getX() : pt.x
    const y = typeof pt.getY === 'function' ? pt.getY() : pt.y
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
    return { x, y }
  }

  /**
   * 视野缩放并框住点集（收藏夹点击跳转，v2.1）。
   * WGS-84 → GCJ-02 后取包围盒四角，new AMap.Bounds(西南角, 东北角)（官方示例确认的参数形）。
   * 零面积包围盒（单点）退化为当前缩放级别下以该点居中，避免 setBounds 抖动。
   */
  fitRoute(points: LatLng[]): void {
    const map = this.map
    if (!map) return
    if (points.length === 0) return
    const b = boundsOf(points)
    const sw = this.toDisplay({ lat: b.minLat, lng: b.minLng })
    const ne = this.toDisplay({ lat: b.maxLat, lng: b.maxLng })
    if (b.minLat === b.maxLat && b.minLng === b.maxLng) {
      map.setZoomAndCenter(map.getZoom(), [sw.lng, sw.lat])
      return
    }
    const ns = this.ns
    if (!ns?.Bounds) return
    map.setBounds(new ns.Bounds([sw.lng, sw.lat], [ne.lng, ne.lat]))
  }

  onMoved(cb: () => void): void {
    const map = this.map
    if (!map) return
    // 高德 2.0 事件名（对照官方事件表）：mapmove=平移中（对应 Leaflet 的 'move'）、
    // moveend=平移结束、zoomend=缩放结束、resize=容器尺寸变化
    for (const ev of ['mapmove', 'moveend', 'zoomend', 'resize']) map.on(ev, cb)
  }

  renderRoutes(routes: Route[], active: Route | null, selected?: Route | null): void {
    const map = this.map
    const ns = this.ns
    if (!map || !ns) return
    map.remove(this.routeOverlays)
    this.routeOverlays = []
    // 活动线路画在最上层（与 TiandituView 一致）
    const ordered: Route[] = active ? [...routes.filter((r) => r !== active), active] : [...routes]
    for (const route of ordered) {
      // v2.3 #7：选中线路（收藏夹行高亮联动）橙色加粗；不重排序，只加粗变色
      const isSel = selected != null && route === selected
      if (route.points.length >= 2) {
        const line = new ns.Polyline({
          path: route.points.map((p) => {
            const d = this.toDisplay(p)
            return [d.lng, d.lat] as AMapLngLat
          }),
          strokeColor: isSel ? 'orange' : 'blue',
          strokeWeight: isSel ? 6 : 4,
          strokeOpacity: 1,
        })
        map.add(line)
        this.routeOverlays.push(line)
      }
      for (const p of route.points) {
        const d = this.toDisplay(p)
        // 顶点小圆（对应 TiandituView CircleMarker r=4）；content 内 pointer-events:none 让点击尽量穿透到地图
        const dot = new ns.Marker({
          position: [d.lng, d.lat],
          anchor: 'center',
          content: VERTEX_HTML,
        })
        map.add(dot)
        this.routeOverlays.push(dot)
      }
    }
  }

  renderFrame(box: FrameBox): void {
    const map = this.map
    const ns = this.ns
    if (!map || !ns) return
    if (this.frameOverlay) {
      map.remove(this.frameOverlay)
      this.frameOverlay = undefined
    }
    const b = box.bounds
    // GCJ 偏移不均匀：四角各自转换后用 4 顶点 Polygon（比 Rectangle 准，spec §3.5）
    const corners: AMapLngLat[] = [
      [b.minLng, b.minLat],
      [b.maxLng, b.minLat],
      [b.maxLng, b.maxLat],
      [b.minLng, b.maxLat],
    ].map((c) => {
      const d = this.toDisplay({ lat: c[1], lng: c[0] })
      return [d.lng, d.lat]
    })
    const rect = new ns.Polygon({
      path: corners,
      strokeColor: 'white',
      strokeWeight: 2,
      strokeStyle: 'dashed',
      strokeDasharray: [6, 6],
      fillColor: 'white',
      fillOpacity: 0,
    })
    map.add(rect)
    this.frameOverlay = rect
  }

  clearOverlays(): void {
    const map = this.map
    if (!map) return
    map.remove(this.routeOverlays)
    this.routeOverlays = []
    if (this.frameOverlay) {
      map.remove(this.frameOverlay)
      this.frameOverlay = undefined
    }
  }

  /** 搜索命中高亮标记；pos = WGS-84（接口契约），内部转 GCJ-02 再落点 */
  showPoiMarker(pos: LatLng): void {
    const map = this.map
    const ns = this.ns
    if (!map || !ns) return
    this.clearPoiMarker()
    const d = this.toDisplay(pos)
    const m = new ns.Marker({ position: [d.lng, d.lat], anchor: 'center', content: POI_HTML })
    map.add(m)
    this.poiMarker = m
  }

  clearPoiMarker(): void {
    const map = this.map
    if (!map) return
    if (this.poiMarker) {
      map.remove(this.poiMarker)
      this.poiMarker = undefined
    }
  }

  /**
   * 橡皮筋预览：橙色虚线 + 光标旁标签。
   * v2.3 #6：原地更新（Polyline.setPath / Marker.setPosition+setContent，AMap 2.0 官方方法），
   * 不再每次 remove+add（消除重建闪烁）；旧版本无这些方法时保留 remove+add 兜底。
   * 调用频率节流（rAF）在 main.ts onRubberMove。
   */
  updateRubberBand(lastPoint: LatLng, cursor: LatLng, label: string): void {
    const map = this.map
    const ns = this.ns
    if (!map || !ns) return
    const a = this.toDisplay(lastPoint)
    const b = this.toDisplay(cursor)
    const path = [
      [a.lng, a.lat],
      [b.lng, b.lat],
    ] as AMapLngLat[]
    // 折线：已有 → setPath 原地更新；无（或旧版本无此方法）→ 新建/兜底重建
    const setPath = (this.rubberPoly as unknown as { setPath?: (p: AMapLngLat[]) => void } | undefined)?.setPath
    if (this.rubberPoly && typeof setPath === 'function') {
      setPath.call(this.rubberPoly, path)
    } else {
      if (this.rubberPoly) map.remove(this.rubberPoly)
      const poly = new ns.Polyline({
        path,
        strokeColor: 'orange',
        strokeWeight: 3,
        strokeOpacity: 0.9,
        strokeStyle: 'dashed',
        strokeDasharray: [4, 4],
      })
      map.add(poly)
      this.rubberPoly = poly
    }
    // 标签：小 Marker 挂光标点，anchor 'left' 使胶囊显示在光标右侧；pointer-events:none 不挡点击。
    // 内容随段长变化 → 原地更新需 setPosition + setContent 双方法（缺一则兜底重建）
    const marker = this.rubberLabelMarker as unknown as
      | { setPosition?: (p: AMapLngLat) => void; setContent?: (c: string) => void }
      | undefined
    if (this.rubberLabelMarker && typeof marker?.setPosition === 'function' && typeof marker?.setContent === 'function') {
      marker.setPosition.call(this.rubberLabelMarker, [b.lng, b.lat])
      marker.setContent.call(this.rubberLabelMarker, rubberLabelHtml(label))
    } else {
      if (this.rubberLabelMarker) map.remove(this.rubberLabelMarker)
      const lab = new ns.Marker({ position: [b.lng, b.lat], anchor: 'left', content: rubberLabelHtml(label) })
      map.add(lab)
      this.rubberLabelMarker = lab
    }
  }

  clearRubberBand(): void {
    const map = this.map
    if (!map) return
    if (this.rubberPoly) {
      map.remove(this.rubberPoly)
      this.rubberPoly = undefined
    }
    if (this.rubberLabelMarker) {
      map.remove(this.rubberLabelMarker)
      this.rubberLabelMarker = undefined
    }
  }

  /** 复位视角：旋转与俯仰归零（旋转仅用于浏览；导出方向固定北朝上） */
  resetView(): void {
    this.map?.setRotation(0)
    this.map?.setPitch(0)
  }
}
