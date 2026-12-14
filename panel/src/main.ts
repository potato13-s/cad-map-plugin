import './styles.css'
import { TiandituView } from './synced/mapview-tianditu'
import { AMapView } from './synced/mapview-amap'
import type { MapView } from './synced/mapview'
import { searchPlaces, fetchCityHint, type SearchHit } from './synced/search'
import { loadSettings, saveSettings, type PanelSettings } from './panel-settings'
import { onCadMessage, postToCad } from './bridge'
import type { Provider, PickMsg, ComposeMsg, SearchMsg } from './bridge'
import { composeToDataUrl } from './compose'
import { engineToWgs84, createPickCollector, latLngOf, type PickCollector } from './pick'
import { parseLatLngInput } from './coord-input'
import { gcj02ToWgs84 } from './synced/geo'
import { isCustomProvider, customProviderName, sanitizeCustomSources, type CustomSource } from './custom-sources'
import { resolveAmapStyle } from './amap-style'
import {
  installTileFetchCache,
  createFinalImageLru,
  enablePersistentTiles,
  tileStoreInfo,
  clearTileStore,
} from './tile-cache'
import { DEFAULT_CAP_BYTES } from './tile-store'
import { tileCacheLabel } from './tile-cache-status'
import { setTiandituToken } from './tianditu-token'

// 面板主壳（R2）：地图 + 指南针 + ⚙ 设置抽屉（源/Key/样式/自定义源）。
// 搜索框/层级下拉已迁至 WinForms 浮动工具栏（块①）：工具栏发 cmd=search / cmd=zoom-lock，
// 面板执行搜索（持搜索 Key）回 search-results/search-error，层级锁定经 applyZoomLock，当前层级回 zoom-state。

let settings: PanelSettings = loadSettings()
let view: MapView | null = null
let currentProvider: Provider = settings.provider

/** R6：终图 LRU（上限 8）——handleCompose 同键复用，平移往返跳过取瓦+编码。 */
const finalImageLru = createFinalImageLru(8)

const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

// ---- 视图构建 / 销毁 ----

function destroyView(): void {
  if (!view) return
  const v = view as unknown as {
    abandon?: () => void
    map?: { remove?: () => void; invalidateSize?: () => void }
  }
  if (typeof v.abandon === 'function') v.abandon() // AMapView
  else if (v.map && typeof v.map.remove === 'function') {
    // TiandituView 内部 ResizeObserver 回调 this.map.invalidateSize()；map.remove() 后
    // 观察者仍可能触发并打到已销毁地图（_leaflet_pos 未定义抛错循环）。置 no-op 阻断。
    if (typeof v.map.invalidateSize === 'function') v.map.invalidateSize = () => undefined
    v.map.remove()
  }
  view = null
}

function centerOf(v: MapView | null): { lat: number; lng: number } {
  const leaflet = v as unknown as { map?: { getCenter?: () => { lat: number; lng: number } } }
  if (leaflet?.map?.getCenter) {
    const c = leaflet.map.getCenter()
    return { lat: c.lat, lng: c.lng }
  }
  return { lat: 28.0, lng: 120.7 }
}

/** 自定义源名 → CustomSource（找不到 → null）。 */
function findCustomSource(name: string | null): CustomSource | null {
  if (name === null) return null
  return settings.customSources.find((s) => s.name === name) ?? null
}

function buildView(provider: Provider): void {
  destroyView()
  currentProvider = provider
  settings.provider = provider
  syncStyleRowVisibility()
  if (provider === 'amap') {
    const av = new AMapView('map', settings.amapKey, settings.amapJscode)
    view = av
    av.whenReady().then((map) => {
      el('map-hint').hidden = map !== undefined
      if (map) {
        wireAmap(av)
        applyCustomStyle(av) // R2 块⑥：自定义样式 ID → 运行时 setMapStyle（仅高德源）
      }
    }).catch((err: unknown) => {
      // 加载失败（Key/jscode 无效、网络拦截）：显示真实原因，不停留在占位提示
      const hint = el('map-hint')
      hint.hidden = false
      hint.textContent = '高德加载失败：' + (err instanceof Error ? err.message : String(err))
    })
  } else if (isCustomProvider(provider)) {
    // R2 块⑦：自定义瓦片源 → TiandituView 以 TileSpec 建源（CustomSource 结构兼容 TileSpec）
    const spec = findCustomSource(customProviderName(provider))
    if (spec) {
      const tv = new TiandituView('map', spec)
      view = tv
      el('map-hint').hidden = true
      el('compass').hidden = true
      tv.setView({ lat: 28.0, lng: 120.7 }, 15)
    } else {
      // 源已被删（理论上 sanitize 已回退）：占位提示
      el('map-hint').hidden = false
      el('map-hint').textContent = '自定义源不存在或已被删除'
    }
  } else {
    const tv = new TiandituView('map', provider === 'amap-tiles' ? 'amap' : 'tianditu')
    view = tv
    el('map-hint').hidden = true
    el('compass').hidden = true
    tv.setView({ lat: 28.0, lng: 120.7 }, 15)
  }
  applyZoomLock()
  wireZoomFollow()
}

// ---- 层级锁定 ----

function applyZoomLock(): void {
  const v = view
  if (!v) return
  const lock = settings.zoomLock
  const leaflet = v as unknown as { map?: { scrollWheelZoom?: { disable(): void; enable(): void } } }
  const amap = v as unknown as { map?: { setStatus?: (o: Record<string, unknown>) => void } }
  try {
    leaflet.map?.scrollWheelZoom
      ? lock === null
        ? leaflet.map.scrollWheelZoom.enable()
        : leaflet.map.scrollWheelZoom.disable()
      : undefined
    amap.map?.setStatus?.({ scrollWheel: lock === null })
  } catch {
    // 引擎选项差异 → 静默；zoomend 回弹兜底见 wireZoomFollow
  }
  if (lock !== null) {
    try {
      v.setView(centerOf(v), lock)
    } catch {
      /* ignore */
    }
  }
}

/** 工具栏层级下拉 → 面板：cmd=zoom-lock（块①⑧）。 */
function handleZoomLock(level: number | null): void {
  settings.zoomLock = level
  saveSettings(settings)
  applyZoomLock()
}

let lastReportedZoom: number | null = null
// 跟随态实时同步：层级整数变化时回传工具栏（zoom-state，块⑧；去重防刷屏）；锁定态被引擎意外改级时回弹。
function wireZoomFollow(): void {
  const v = view
  if (!v) return
  v.onMoved(() => {
    const z = v.currentZoom()
    if (z !== lastReportedZoom) {
      lastReportedZoom = z
      postToCad({ ev: 'zoom-state', level: z })
    }
    if (settings.zoomLock !== null && z !== settings.zoomLock) {
      try {
        v.setView(centerOf(v), settings.zoomLock)
      } catch {
        /* ignore */
      }
    }
  })
}

function applyCustomStyle(av: AMapView): void {
  const map = av.map as unknown as { setMapStyle?: (s: string) => void } | undefined
  try {
    map?.setMapStyle?.(resolveAmapStyle(settings.styleId))
  } catch {
    /* 引擎未就绪/不支持 → 静默 */
  }
}

function syncStyleRowVisibility(): void {
  const row = el('style-row')
  if (row) row.hidden = currentProvider !== 'amap'
}

// ---- 旋转（仅高德源）----

function wireAmap(av: AMapView): void {
  const compass = el('compass')
  compass.hidden = false
  const amapMap = av.map as unknown as { on?: (ev: string, cb: () => void) => void }
  const syncRotate = (): void => {
    const deg = Math.round(av.getRotation())
    settings.rotationDeg = ((deg % 360) + 360) % 360
    saveSettings(settings)
    compass.style.transform = `rotate(${-settings.rotationDeg}deg)`
  }
  amapMap.on?.('rotate', syncRotate)
  compass.onclick = () => {
    av.resetView()
    syncRotate()
  }
}

// ---- 取点模式（T5：C# cmd=pick → 地图单击 → pick-result；Esc → pick-cancel）----
// 会话一次性：每次 pick 消息新建收集器，收满 count 自动退出；旧会话未退出时新会话先清理（防串扰）。

let pickSession: { reqId: number; collector: PickCollector; detach: () => void } | null = null

function engineClickMap(v: MapView | null): { on?: (ev: string, cb: (e: unknown) => void) => void; off?: (ev: string, cb: (e: unknown) => void) => void } | null {
  const m = (v as unknown as { map?: { on?: unknown; off?: unknown } })?.map as
    { on?: (ev: string, cb: (e: unknown) => void) => void; off?: (ev: string, cb: (e: unknown) => void) => void } | undefined
  return m && typeof m.on === 'function' && typeof m.off === 'function' ? m : null
}

function startPick(msg: PickMsg): void {
  endPick()
  const collector = createPickCollector(msg.count)
  const m = engineClickMap(view)
  const onClick = (e: unknown): void => {
    const s = pickSession
    if (!s || s.reqId !== msg.reqId) return
    const ll = latLngOf(e)
    if (!ll) return
    // 桥接回传统一 WGS-84：高德 JS 源 coord='gcj02' 需转换，其余恒等
    const w = engineToWgs84(ll, view ? view.coord : 'wgs84')
    postToCad({ ev: 'pick-result', reqId: s.reqId, lat: w.lat, lng: w.lng })
    if (collector.add(w)) endPick()
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      postToCad({ ev: 'pick-cancel', reqId: msg.reqId })
      endPick()
    }
  }
  if (m && m.on) m.on('click', onClick)
  window.addEventListener('keydown', onKey)
  pickSession = {
    reqId: msg.reqId,
    collector,
    detach: () => {
      if (m && m.off) m.off('click', onClick)
      window.removeEventListener('keydown', onKey)
    },
  }
  document.body.classList.add('picking')
  const banner = el('pick-banner')
  banner.hidden = false
  banner.textContent = msg.hint || '取点模式：在地图上单击选取地点，Esc 取消'
}

function endPick(): void {
  const s = pickSession
  pickSession = null
  document.body.classList.remove('picking')
  el('pick-banner').hidden = true
  if (s) s.detach()
}

// ---- 截图合成（T6：C# cmd=compose → 瓦片拼合 → compose-result / compose-error）----
// 源跟随面板当前源（composeSourceFor 内部映射：tianditu→天地图 WMTS；amap-tiles/amap→高德卫星瓦片；custom:<name>→自定义源）。
// 失败原因透传 C#（compose-error），中文消息原样上命令行。

async function handleCompose(msg: ComposeMsg): Promise<void> {
  // R6：终图 LRU——同键（源+bbox+widthPx+层级锁）平移往返/反复刷同范围零取瓦零编码直接复用
  const key = `${currentProvider}|${msg.bbox.west},${msg.bbox.south},${msg.bbox.east},${msg.bbox.north}|${msg.widthPx}|${settings.zoomLock}`
  const cached = finalImageLru.get(key)
  if (cached !== undefined) {
    postToCad({ ev: 'compose-result', reqId: msg.reqId, dataUrl: cached })
    return
  }
  try {
    // 需求 B：层级锁定态（settings.zoomLock）作用合成——背景/截图分辨率跟随工具栏下拉选择；跟随态自适应
    const custom = isCustomProvider(currentProvider) ? findCustomSource(customProviderName(currentProvider)) : null
    const dataUrl = await composeToDataUrl(currentProvider, msg.bbox, msg.widthPx, settings.zoomLock, custom)
    finalImageLru.set(key, dataUrl)
    postToCad({ ev: 'compose-result', reqId: msg.reqId, dataUrl })
  } catch (err) {
    postToCad({ ev: 'compose-error', reqId: msg.reqId, message: err instanceof Error ? err.message : String(err) })
  }
}

// ---- 搜索（R2 块①②③：工具栏搜索框 → cmd=search → 面板执行 → search-results/search-error；R3 C：坐标直跳改 coord-jump）----
// 坐标直跳：parseLatLngInput 命中 → post coord-jump（C# 直接跳转+临时标记）；否则高德地址搜索回 search-results。
// 命中坐标统一 WGS-84 回传（块③：高德 GCJ-02 → WGS-84 边界转换）。

async function handleSearch(msg: SearchMsg): Promise<void> {
  const kw = msg.kw.trim()
  if (kw === '') {
    postToCad({ ev: 'search-results', reqId: msg.reqId, hits: [] })
    return
  }
  // 坐标直跳（块② + R3 C）：'39.9,116.4' → coord-jump 信号，C# 直接跳转+落临时标记，不弹结果框
  const coord = parseLatLngInput(kw)
  if (coord) {
    postToCad({ ev: 'coord-jump', lat: coord.lat, lng: coord.lng })
    return
  }
  // 地址搜索需高德 Web 服务 Key
  if (!settings.searchKey.trim()) {
    postToCad({ ev: 'search-error', reqId: msg.reqId, message: '请先填入高德搜索 Key（面板 设置 抽屉）' })
    return
  }
  try {
    const c = centerOf(view)
    const cityHint = await fetchCityHint(settings.searchKey, c.lng, c.lat)
    const rawHits: SearchHit[] = await searchPlaces(settings.searchKey, kw, cityHint)
    // 块③：高德命中坐标为 GCJ-02 → 统一转 WGS-84 回传（工具栏双击跳 CAD 视口用）
    const hits = rawHits.map((h) => {
      const w = gcj02ToWgs84({ lat: h.lat, lng: h.lng })
      return { name: h.name, address: h.address, lat: w.lat, lng: w.lng }
    })
    postToCad({ ev: 'search-results', reqId: msg.reqId, hits })
  } catch (err) {
    postToCad({ ev: 'search-error', reqId: msg.reqId, message: err instanceof Error ? err.message : '搜索失败' })
  }
}

// ---- 源切换 / Key / 样式 / 自定义源（抽屉）----

function fillProviderOptions(): void {
  const sel = el<HTMLSelectElement>('provider-select')
  sel.innerHTML = ''
  const base: { value: Provider; label: string }[] = [
    { value: 'tianditu', label: '天地图' },
    { value: 'amap-tiles', label: '高德卫星（免 Key）' },
    { value: 'amap', label: '高德（需 Key）' },
  ]
  for (const b of base) {
    const opt = document.createElement('option')
    opt.value = b.value
    opt.textContent = b.label
    sel.appendChild(opt)
  }
  for (const s of settings.customSources) {
    const opt = document.createElement('option')
    opt.value = `custom:${s.name}`
    opt.textContent = `自定义：${s.name}`
    sel.appendChild(opt)
  }
  sel.value = settings.provider
}

/** R6：panel-state 携带自定义源名称列表——工具栏地图切换下拉据此重建自定义项；列表增删改/源切换统一走此出口。 */
function postPanelState(): void {
  postToCad({ ev: 'panel-state', provider: String(settings.provider), customs: settings.customSources.map((s) => s.name) })
}

function onProviderChange(): void {
  const sel = el<HTMLSelectElement>('provider-select')
  buildView(sel.value as Provider)
  postPanelState()
}

/** R5 终修：C# 工具栏地图切换下拉 → cmd 'source' = 与改抽屉下拉同语义（改动即保存+重建视图+回信 panel-state 同步工具栏）。 */
function applyProvider(value: Provider): void {
  if (value === settings.provider) return
  settings.provider = value
  saveSettings(settings)
  fillProviderOptions() // 抽屉下拉回显同步
  buildView(settings.provider)
  postPanelState()
}

function onKeyInput(): void {
  settings.amapKey = el<HTMLInputElement>('key-amap').value
  settings.amapJscode = el<HTMLInputElement>('key-jscode').value
  settings.searchKey = el<HTMLInputElement>('key-search').value
  saveSettings(settings)
  if (currentProvider === 'amap') buildView('amap')
}

/** R6 开源易用性：天地图 token 自填——live 注入覆盖层（同步模块经 vite alias 取 live binding），改后重建视图重载瓦片。 */
function onTiandituTokenInput(): void {
  settings.tiandituToken = el<HTMLInputElement>('key-tianditu').value
  saveSettings(settings)
  setTiandituToken(settings.tiandituToken)
  if (currentProvider === 'tianditu') buildView('tianditu')
}

function onStyleInput(): void {
  settings.styleId = el<HTMLInputElement>('style-id').value
  saveSettings(settings)
  if (currentProvider === 'amap' && view) applyCustomStyle(view as AMapView)
}

// ---- R5：自定义源表单（瓦片层/标注层轴向分离 + 已添加源可编辑；对齐旧网页工具 v2.3 #9/#11）----

let editingName: string | null = null // null=添加态；非空=编辑该源（保存=原位替换，改名=原位换名）

/** y 轴方向单选 → flipY（下原点 TMS = true） */
function flipYValue(): boolean {
  const r = document.querySelector('input[name="cs-flip-y"]:checked') as HTMLInputElement | null
  return r?.value === 'bottom'
}

/** 标注层 y 轴单选 → annoFlipY（下原点 TMS = true；仅标注层非空时有意义） */
function flipYAnnoValue(): boolean {
  const r = document.querySelector('input[name="cs-anno-flip-y"]:checked') as HTMLInputElement | null
  return r?.value === 'bottom'
}

function setRadio(name: string, value: string): void {
  const r = document.querySelector(`input[name="${name}"][value="${value}"]`) as HTMLInputElement | null
  if (r) r.checked = true
}

/** 启停「标注层 y 轴」单选组：标注层模板非空才有意义（空则禁用，避免误存 annoFlipY） */
function setAnnoFlipEnabled(on: boolean): void {
  document.querySelectorAll('input[name="cs-anno-flip-y"]').forEach((n) => ((n as HTMLInputElement).disabled = !on))
}

function renderCustomSourceList(): void {
  const ul = el('custom-source-list')
  ul.innerHTML = ''
  for (const s of settings.customSources) {
    const li = document.createElement('li')
    const name = document.createElement('span')
    name.className = 'cs-name'
    name.textContent = `${s.name}（${s.coord === 'gcj02' ? 'GCJ-02' : 'WGS-84'}${s.flipY ? ' · TMS' : ''}）`
    const edit = document.createElement('button')
    edit.type = 'button'
    edit.textContent = '编辑'
    edit.onclick = () => startEditCustomSource(s.name)
    const del = document.createElement('button')
    del.type = 'button'
    del.textContent = '删除'
    del.onclick = () => removeCustomSource(s.name)
    li.append(name, edit, del)
    ul.appendChild(li)
  }
}

/** 点「编辑」→ 回填表单，按钮变「保存修改」+ 显形「取消编辑」（编辑态） */
function startEditCustomSource(name: string): void {
  const src = settings.customSources.find((q) => q.name === name)
  if (!src) return
  editingName = name
  el<HTMLInputElement>('cs-name').value = src.name
  el<HTMLInputElement>('cs-base').value = src.base
  el<HTMLInputElement>('cs-anno').value = src.annotation ?? ''
  el<HTMLSelectElement>('cs-coord').value = src.coord
  setRadio('cs-flip-y', src.flipY ? 'bottom' : 'top')
  setRadio('cs-anno-flip-y', (src.annoFlipY ?? src.flipY) ? 'bottom' : 'top')
  setAnnoFlipEnabled(typeof src.annotation === 'string' && src.annotation.trim() !== '')
  el('cs-msg').textContent = ''
  el<HTMLButtonElement>('cs-add').textContent = '保存修改'
  el<HTMLButtonElement>('cs-cancel').hidden = false
}

/** 取消编辑/保存完成后复位表单（回到「添加」态） */
function resetCustomForm(): void {
  editingName = null
  el<HTMLInputElement>('cs-name').value = ''
  el<HTMLInputElement>('cs-base').value = ''
  el<HTMLInputElement>('cs-anno').value = ''
  el<HTMLSelectElement>('cs-coord').value = 'wgs84'
  setRadio('cs-flip-y', 'top')
  setRadio('cs-anno-flip-y', 'top')
  setAnnoFlipEnabled(false)
  el('cs-msg').textContent = ''
  el<HTMLButtonElement>('cs-add').textContent = '添加自定义源'
  el<HTMLButtonElement>('cs-cancel').hidden = true
}

function removeCustomSource(name: string): void {
  settings.customSources = settings.customSources.filter((s) => s.name !== name)
  saveSettings(settings)
  // 当前源若为被删自定义源 → 回退天地图（sanitize 同语义）
  if (isCustomProvider(settings.provider) && customProviderName(settings.provider) === name) {
    settings.provider = 'tianditu'
  }
  if (editingName === name) resetCustomForm() // 删的正是编辑中的源 → 表单退回添加态
  fillProviderOptions()
  renderCustomSourceList()
  buildView(settings.provider)
  postPanelState()
}

/** 保存：编辑态=按旧名原位替换（改名撞其它源→拒绝）；添加态=同名覆盖或追加。改的是当前源→立即用新定义重建视图 */
function onSaveCustomSource(): void {
  const msg = el('cs-msg')
  const annotation = el<HTMLInputElement>('cs-anno').value.trim()
  const candidate: CustomSource = {
    name: el<HTMLInputElement>('cs-name').value.trim(),
    base: el<HTMLInputElement>('cs-base').value.trim(),
    coord: el<HTMLSelectElement>('cs-coord').value as 'wgs84' | 'gcj02',
    flipY: flipYValue(), // y 轴方向（下原点 TMS = true）
  }
  if (annotation !== '') {
    candidate.annotation = annotation
    candidate.annoFlipY = flipYAnnoValue() // 标注层分层 flipY（无标注层不存）
  }
  const ok = sanitizeCustomSources([candidate])
  if (ok.length !== 1) {
    msg.textContent = '源非法：名称必填，底图模板须含 {x}{y}{z}，坐标系须为 wgs84/gcj02'
    return
  }
  msg.textContent = ''
  const wasActive = isCustomProvider(settings.provider) && customProviderName(settings.provider) === ok[0].name
  if (editingName !== null) {
    const idx = settings.customSources.findIndex((s) => s.name === editingName)
    if (idx < 0) {
      editingName = null // 旧名已不在（异常态）→ 退回添加路径
    } else {
      // 改名撞其它源 → 拒绝（避免静默覆盖别人的源）
      if (ok[0].name !== editingName && settings.customSources.some((s) => s.name === ok[0].name)) {
        msg.textContent = '已存在同名源，请换个名称'
        return
      }
      settings.customSources[idx] = ok[0]
      if (wasActive && ok[0].name !== editingName) settings.provider = ('custom:' + ok[0].name) as Provider // 改名后指针跟随
      saveSettings(settings)
      if (wasActive) buildView(settings.provider)
      postPanelState()
      resetCustomForm()
      fillProviderOptions()
      renderCustomSourceList()
      return
    }
  }
  // 添加路径：同名覆盖（更新模板），避免重复源
  const existingIdx = settings.customSources.findIndex((s) => s.name === ok[0].name)
  if (existingIdx >= 0) settings.customSources[existingIdx] = ok[0]
  else settings.customSources.push(ok[0])
  saveSettings(settings)
  if (wasActive) buildView(settings.provider)
  postPanelState()
  resetCustomForm()
  fillProviderOptions()
  renderCustomSourceList()
}

function showToast(text: string): void {
  const t = document.createElement('div')
  t.className = 'toast'
  t.textContent = text
  document.body.appendChild(t)
  setTimeout(() => t.remove(), 3000)
}

// ---- 瓦片硬盘缓存（离线可复用）：开启 + 占用展示 + 清空 ----

/** 刷新设置抽屉的占用文案；存储不可用（无 IndexedDB / 未开启）→ 文案「不可用」并置灰清空按钮。 */
async function refreshTileCacheInfo(): Promise<void> {
  const info = await tileStoreInfo()
  el('tile-cache-info').textContent =
    info === null ? '不可用（本机未启用本地存储）' : tileCacheLabel(info, DEFAULT_CAP_BYTES)
  el<HTMLButtonElement>('tile-cache-clear').disabled = info === null
}

function onClearTileCache(): void {
  clearTileStore()
    .then(() => {
      showToast('瓦片缓存已清空')
      return refreshTileCacheInfo()
    })
    .catch(() => showToast('清空瓦片缓存失败'))
}

// ---- 设置抽屉开合（内部工具：即时开合，无滑动动画）----

function setDrawer(open: boolean): void {
  const drawer = el('settings-drawer')
  const toggle = el('settings-toggle')
  drawer.hidden = !open
  toggle.setAttribute('aria-expanded', String(open))
  syncStyleRowVisibility()
  if (open) void refreshTileCacheInfo() // 每次打开刷新占用（缓存随时在变）
}

// ---- 启动 ----

function boot(): void {
  installTileFetchCache() // R6：瓦片 fetch 缓存层先于一切瓦片请求装好
  // 硬盘持久层异步开启（无 IndexedDB → 静默保持纯内存）；开启后 fetch 包装自动改走「内存→硬盘→网络」。
  void enablePersistentTiles().then(() => refreshTileCacheInfo())
  el<HTMLInputElement>('key-amap').value = settings.amapKey
  el<HTMLInputElement>('key-jscode').value = settings.amapJscode
  el<HTMLInputElement>('key-search').value = settings.searchKey
  el<HTMLInputElement>('key-tianditu').value = settings.tiandituToken
  setTiandituToken(settings.tiandituToken) // 留空=内置占位/本机真实值；有值=覆盖同步内置
  el<HTMLInputElement>('key-tianditu').oninput = onTiandituTokenInput
  el<HTMLInputElement>('style-id').value = settings.styleId
  fillProviderOptions()
  renderCustomSourceList()
  syncStyleRowVisibility()

  el<HTMLSelectElement>('provider-select').onchange = onProviderChange
  for (const id of ['key-amap', 'key-jscode', 'key-search']) {
    el<HTMLInputElement>(id).oninput = onKeyInput
  }
  el<HTMLInputElement>('style-id').oninput = onStyleInput
  el('settings-toggle').onclick = () => setDrawer(true)
  el('settings-close').onclick = () => {
    setDrawer(false)
    if (editingName !== null) resetCustomForm() // R5：关抽屉时编辑态复位（避免下次打开残留「保存修改」态，对齐旧工具弹窗 close 语义）
  }
  el('cs-add').onclick = onSaveCustomSource
  el('cs-cancel').onclick = () => resetCustomForm()
  el('tile-cache-clear').onclick = onClearTileCache
  // R5：标注层模板输入 → 启停「标注层 y 轴」单选组（无标注层时禁用，避免误存 annoFlipY）
  el<HTMLInputElement>('cs-anno').oninput = () => setAnnoFlipEnabled(el<HTMLInputElement>('cs-anno').value.trim() !== '')

  buildView(settings.provider)
  // 桥接：取点（T5）/合成（T6）/搜索（R2）/层级锁定（R2）
  onCadMessage((msg) => {
    if (msg.cmd === 'toast') showToast(msg.text)
    if (msg.cmd === 'pick') startPick(msg)
    if (msg.cmd === 'compose') void handleCompose(msg)
    if (msg.cmd === 'search') void handleSearch(msg)
    if (msg.cmd === 'zoom-lock') handleZoomLock(msg.level)
    if (msg.cmd === 'source') applyProvider(msg.provider) // R5 终修：工具栏地图切换下拉
  })
  postToCad({ ev: 'ready' })
  postPanelState()
}

boot()