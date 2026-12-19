import { isCustomProvider } from './custom-sources'

// C#↔面板桥接协议（单一事实来源见计划「桥接协议」表）。
// 传输：面板→C# 用 window.chrome.webview.postMessage(JSON字符串)；C#→面板经 WebView2 message 事件。
// 两端解析各自防御（Review Focus #10）：parseCadToPanel 对 string|object 双分支；postToCad 在 webview 缺失时 no-op。

// R2 块⑦：provider 扩为模板字面量 custom:<name>（自定义瓦片源，显示复用 TileSpec、合成复用 customTileProvider）。
export type Provider = 'tianditu' | 'amap-tiles' | 'amap' | `custom:${string}`

export interface PickMsg { cmd: 'pick'; reqId: number; count: number; hint?: string }
export interface ComposeBbox { west: number; south: number; east: number; north: number }
export interface ComposeMsg { cmd: 'compose'; reqId: number; bbox: ComposeBbox; widthPx: number }
export interface SourceMsg { cmd: 'source'; provider: Provider }
export interface ZoomLockMsg { cmd: 'zoom-lock'; level: number | null }
export interface ToastMsg { cmd: 'toast'; text: string }
/** R2 块⑧：工具栏搜索框 → 面板执行搜索（面板持有搜索 Key）。 */
export interface SearchMsg { cmd: 'search'; reqId: number; kw: string }
export type CadToPanel = PickMsg | ComposeMsg | SourceMsg | ZoomLockMsg | ToastMsg | SearchMsg

export interface ReadyEv { ev: 'ready' }
export interface PickResultEv { ev: 'pick-result'; reqId: number; lat: number; lng: number }
export interface PickCancelEv { ev: 'pick-cancel'; reqId: number }
export interface ComposeResultEv { ev: 'compose-result'; reqId: number; dataUrl: string }
export interface ComposeErrorEv { ev: 'compose-error'; reqId: number; message: string }
/** R2 块⑧：搜索结果回工具栏（坐标一律 WGS-84，应用层边界转换）。 */
export interface SearchResultsEv { ev: 'search-results'; reqId: number; hits: { name: string; address: string; lat: number; lng: number }[] }
/** R2 块⑧：搜索失败原因回工具栏（中文原样）。 */
export interface SearchErrorEv { ev: 'search-error'; reqId: number; message: string }
/** R2 块⑧：源变更/就绪 → 工具栏重建层级下拉。 */
export interface PanelStateEv { ev: 'panel-state'; provider: string; customs?: string[] }
/** R2 块⑧：面板当前层级 → 工具栏跟随态标签。 */
export interface ZoomStateEv { ev: 'zoom-state'; level: number }
/** R3 C：坐标回车直跳——C# 直接跳转+落临时标记，不弹结果框。 */
export interface CoordJumpEv { ev: 'coord-jump'; lat: number; lng: number }
/** MAPBG 背景刷新防抖时间（ms）→ C# BackgroundController；面板 boot 时发一次 + 用户改动时即时发。 */
export interface DebounceEv { ev: 'debounce'; debounceMs: number }
export type PanelToCad = ReadyEv | PickResultEv | PickCancelEv | ComposeResultEv | ComposeErrorEv | SearchResultsEv | SearchErrorEv | PanelStateEv | ZoomStateEv | CoordJumpEv | DebounceEv

interface WebviewApi {
  postMessage(message: string): void
  addEventListener(type: string, listener: (e: { data: unknown }) => void): void
}

function getWebview(): WebviewApi | undefined {
  if (typeof window === 'undefined') return undefined
  const w = window as unknown as { chrome?: { webview?: WebviewApi } }
  return w.chrome?.webview
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}
function isStr(v: unknown): v is string {
  return typeof v === 'string'
}
function isProvider(v: unknown): v is Provider {
  return v === 'tianditu' || v === 'amap-tiles' || v === 'amap' || isCustomProvider(v)
}

/** 解析 C#→面板来信（string|object 双分支）；非法（未知 cmd / 缺字段 / 错类型 / 非 JSON）→ null。 */
export function parseCadToPanel(input: unknown): CadToPanel | null {
  let obj: unknown = input
  if (typeof input === 'string') {
    try {
      obj = JSON.parse(input)
    } catch {
      return null
    }
  }
  if (typeof obj !== 'object' || obj === null) return null
  const o = obj as Record<string, unknown>

  switch (o.cmd) {
    case 'pick': {
      if (!isNum(o.reqId) || !isNum(o.count)) return null
      const msg: PickMsg = { cmd: 'pick', reqId: o.reqId, count: o.count }
      if (isStr(o.hint)) msg.hint = o.hint
      return msg
    }
    case 'compose': {
      if (!isNum(o.reqId) || !isNum(o.widthPx)) return null
      const b = o.bbox
      if (typeof b !== 'object' || b === null) return null
      const bb = b as Record<string, unknown>
      if (!isNum(bb.west) || !isNum(bb.south) || !isNum(bb.east) || !isNum(bb.north)) return null
      return { cmd: 'compose', reqId: o.reqId, bbox: { west: bb.west, south: bb.south, east: bb.east, north: bb.north }, widthPx: o.widthPx }
    }
    case 'source': {
      if (!isProvider(o.provider)) return null
      return { cmd: 'source', provider: o.provider }
    }
    case 'zoom-lock': {
      if (!(isNum(o.level) || o.level === null)) return null
      return { cmd: 'zoom-lock', level: o.level as number | null }
    }
    case 'toast': {
      if (!isStr(o.text)) return null
      return { cmd: 'toast', text: o.text }
    }
    case 'search': {
      // R2 块⑧：工具栏搜索框 → 面板；reqId 数、kw 字符串必填
      if (!isNum(o.reqId) || !isStr(o.kw)) return null
      return { cmd: 'search', reqId: o.reqId, kw: o.kw }
    }
    default:
      return null
  }
}

/** 面板→C#：序列化并 postMessage；webview 缺失时 no-op（浏览器开发/Node 测试环境）。 */
export function postToCad(msg: PanelToCad): void {
  const wv = getWebview()
  if (!wv) return
  wv.postMessage(JSON.stringify(msg))
}

/** 订阅 C#→面板来信；非法消息被丢弃（不调用 handler）。webview 缺失时 no-op。 */
export function onCadMessage(handler: (msg: CadToPanel) => void): void {
  const wv = getWebview()
  if (!wv) return
  wv.addEventListener('message', (e: { data: unknown }) => {
    const parsed = parseCadToPanel(e.data)
    if (parsed) handler(parsed)
  })
}
