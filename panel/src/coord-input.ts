// 经纬度直跳输入解析（R2 块② + R3 ⑦）：'39.9,116.4' / '120.777030 27.848431' / '120.7\t27.8' 形态 → {lat,lng}；其余 → null（走地址搜索）。
// 规则：trim、分隔符=逗号(半/全角)或空白(空格/Tab，连续合并为单分隔符——宽容表格粘贴)、恰两段、均有限数；
// 先按 (lat,lng) 序校验（|lat|≤90、|lng|≤180），不合法再按 (lng,lat) 序重试；两序皆合法取 (lat,lng)（用户自然序）。
// 坐标原样使用、不做坐标系转换（设计 R2 块②备案：用户输入可能是 GCJ-02 也可能是 WGS-84，无法判定意图）。

export interface LatLngInput {
  lat: number
  lng: number
}

function validLat(v: number): boolean {
  return Math.abs(v) <= 90
}
function validLng(v: number): boolean {
  return Math.abs(v) <= 180
}

/** 解析用户输入的经纬度文本；非坐标形态（空/单段/三段+/非数/两序皆越界）→ null。 */
export function parseLatLngInput(text: string): LatLngInput | null {
  if (typeof text !== 'string') return null
  const parts = text.trim().split(/[,，\s]+/)
  if (parts.length !== 2) return null
  const a = parts[0].trim()
  const b = parts[1].trim()
  if (a === '' || b === '') return null
  const na = Number(a)
  const nb = Number(b)
  if (!Number.isFinite(na) || !Number.isFinite(nb)) return null
  if (validLat(na) && validLng(nb)) return { lat: na, lng: nb }
  if (validLat(nb) && validLng(na)) return { lat: nb, lng: na }
  return null
}