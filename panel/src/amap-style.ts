// 自定义样式归一（R2 块⑥）：仅高德源使用。应用层复刻 mapview-amap.ts 的 resolveMapStyle
// （synced 镜像勿手改，3 行逻辑在此独立维护 + 单测）：
// 空/'official' → 官方标准样式 amap://styles/normal；裸 ID 补 amap://styles/ 前缀；已带 amap:// 原样。
export function resolveAmapStyle(style: string): string {
  const s = (typeof style === 'string' ? style : '').trim()
  if (!s || s.toLowerCase() === 'official') return 'amap://styles/normal'
  return s.startsWith('amap://') ? s : 'amap://styles/' + s
}