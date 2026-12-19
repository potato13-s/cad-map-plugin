// 自定义瓦片源（R2 块⑦）：类型 + 校验。校验语义照旧项目 cad-map-route-tool/src/settings.ts
// 的 sanitizeCustomSources（只读参照，勿改旧项目）：name 必填非空、base 必填且含 {x}{y}{z}、
// annotation 非空时同规则、coord 枚举、flipY/annoFlipY 布尔；坏条目剔除（不抛）。

export interface CustomSource {
  name: string
  base: string
  annotation?: string
  /** 瓦片坐标系声明：'gcj02' 时显示/合成侧按高德偏移契约处理 */
  coord: 'wgs84' | 'gcj02'
  /** TMS 下原点源（如腾讯系）→ y 翻转 2^z − 1 − y */
  flipY?: boolean
  /** 标注层 y 轴翻转（分层 flipY）；缺省沿用 flipY */
  annoFlipY?: boolean
}

/** provider 值 custom:<name> 判别（bridge/panel-settings/zoom-lock 共用单一事实）。 */
export function isCustomProvider(v: unknown): v is `custom:${string}` {
  return typeof v === 'string' && v.startsWith('custom:')
}

/** custom:<name> → 源名；非 custom provider → null */
export function customProviderName(provider: string): string | null {
  return isCustomProvider(provider) ? provider.slice('custom:'.length) : null
}

function hasPlaceholders(t: string): boolean {
  return t.includes('{x}') && t.includes('{y}') && t.includes('{z}')
}

function sanitizeOne(raw: unknown): CustomSource | null {
  if (typeof raw !== 'object' || raw === null) return null
  const o = raw as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (name === '') return null
  const base = typeof o.base === 'string' ? o.base.trim() : ''
  if (base === '' || !hasPlaceholders(base)) return null
  if (o.coord !== 'wgs84' && o.coord !== 'gcj02') return null
  const s: CustomSource = { name, base, coord: o.coord }
  if (typeof o.annotation === 'string' && o.annotation.trim() !== '') {
    const anno = o.annotation.trim()
    if (!hasPlaceholders(anno)) return null
    s.annotation = anno
  }
  if (o.flipY !== undefined) {
    if (typeof o.flipY !== 'boolean') return null
    s.flipY = o.flipY
  }
  if (o.annoFlipY !== undefined) {
    if (typeof o.annoFlipY !== 'boolean') return null
    s.annoFlipY = o.annoFlipY
  }
  return s
}

/** 逐条校验/剔除；非数组 → 空数组。 */
export function sanitizeCustomSources(raw: unknown): CustomSource[] {
  if (!Array.isArray(raw)) return []
  const out: CustomSource[] = []
  for (const item of raw) {
    const s = sanitizeOne(item)
    if (s) out.push(s)
  }
  return out
}