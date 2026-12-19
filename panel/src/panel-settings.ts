import { levelsFor } from './zoom-lock'
import type { Provider } from './bridge'
import { isCustomProvider, customProviderName, sanitizeCustomSources, type CustomSource } from './custom-sources'

// 面板设置（localStorage 键 cmp.panel）。Key 不入代码库，用户录入一次存本机（设计 §约束）。
// R2 块⑤⑥⑦：styleId（自定义样式，仅高德源）、customSources（自定义瓦片源列表）。
export interface PanelSettings {
  provider: Provider
  amapKey: string
  amapJscode: string
  searchKey: string
  /** R6 开源易用性：天地图 token 用户自填（留空=用内置占位/本机真实值）；存 localStorage。 */
  tiandituToken: string
  rotationDeg: number
  zoomLock: number | null
  styleId: string
  customSources: CustomSource[]
  /** 瓦片并发下载上限（同时进行的瓦片 fetch 数；1–256，默认 24）。 */
  tileConcurrency: number
  /** MAPBG 背景刷新防抖（ms；停止缩放/平移后等待多久发 compose；200–5000，默认 1000）。 */
  debounceMs: number
}

export const STORAGE_KEY = 'cmp.panel'

/** 默认瓦片并发数（原 12 提高到 24：背景/截图整幅取瓦时更快填满链路）。 */
export const DEFAULT_TILE_CONCURRENCY = 24
export const MIN_TILE_CONCURRENCY = 1
export const MAX_TILE_CONCURRENCY = 256

/** MAPBG 背景刷新防抖默认值（ms）。 */
export const DEFAULT_DEBOUNCE_MS = 1000
export const MIN_DEBOUNCE_MS = 200
export const MAX_DEBOUNCE_MS = 5000

export const DEFAULT_SETTINGS: PanelSettings = {
  provider: 'amap-tiles', // R6：非代码用户开箱即用——高德卫星瓦片免 Key；天地图需自填 token
  amapKey: '',
  amapJscode: '',
  searchKey: '',
  tiandituToken: '',
  rotationDeg: 0,
  zoomLock: null,
  styleId: '',
  customSources: [],
  tileConcurrency: DEFAULT_TILE_CONCURRENCY,
  debounceMs: DEFAULT_DEBOUNCE_MS,
}

/** 并发数归一：非有限数 → 默认 24；四舍五入并钳制到 1–256。 */
export function normalizeTileConcurrency(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_TILE_CONCURRENCY
  return Math.min(MAX_TILE_CONCURRENCY, Math.max(MIN_TILE_CONCURRENCY, Math.round(v)))
}

/** 防抖时间归一：非有限数 → 默认 1000；四舍五入并钳制到 200–5000。 */
export function normalizeDebounceMs(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_DEBOUNCE_MS
  return Math.min(MAX_DEBOUNCE_MS, Math.max(MIN_DEBOUNCE_MS, Math.round(v)))
}

function normRotation(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0
  return ((v % 360) + 360) % 360
}

function isProvider(v: unknown): v is Provider {
  return v === 'tianditu' || v === 'amap-tiles' || v === 'amap' || isCustomProvider(v)
}

/** 逐字段校验/归一：坏值→缺省；旋转归一 0–359；zoomLock 越界→null；custom:<name> 无对应源→回退 tianditu。 */
export function sanitize(raw: unknown): PanelSettings {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const customSources = sanitizeCustomSources(o.customSources)
  let provider: Provider = isProvider(o.provider) ? o.provider : DEFAULT_SETTINGS.provider
  // R2 块⑦：custom:<name> 指向的源已被删/从未有 → 回退缺省源（同旧项目 provider='custom' 无源回退语义）
  if (isCustomProvider(provider)) {
    const name = customProviderName(provider)
    if (!customSources.some((s) => s.name === name)) provider = DEFAULT_SETTINGS.provider
  }

  let zoomLock: number | null = null
  if (typeof o.zoomLock === 'number' && Number.isFinite(o.zoomLock)) {
    const lv = levelsFor(provider)
    if (o.zoomLock >= lv[0] && o.zoomLock <= lv[lv.length - 1]) zoomLock = o.zoomLock
  }

  return {
    provider,
    amapKey: typeof o.amapKey === 'string' ? o.amapKey : '',
    amapJscode: typeof o.amapJscode === 'string' ? o.amapJscode : '',
    searchKey: typeof o.searchKey === 'string' ? o.searchKey : '',
    tiandituToken: typeof o.tiandituToken === 'string' ? o.tiandituToken : '',
    rotationDeg: normRotation(o.rotationDeg),
    zoomLock,
    styleId: typeof o.styleId === 'string' ? o.styleId : '',
    customSources,
    tileConcurrency: normalizeTileConcurrency(o.tileConcurrency),
    debounceMs: normalizeDebounceMs(o.debounceMs),
  }
}

export function loadSettings(): PanelSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_SETTINGS }
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === null) return { ...DEFAULT_SETTINGS }
    return sanitize(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(s: PanelSettings): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
  } catch {
    // 存储不可用 → 静默（面板仍可用，仅不持久）
  }
}
