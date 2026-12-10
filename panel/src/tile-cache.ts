// tile-cache.ts — R6：瓦片 fetch 缓存层（内存 LRU + 并发池）+ 终图 LRU。
// 背景（真机对照：面板显示快、MAPBG 背景慢，同源）：背景 compose 路径每次视口停稳全量重取瓦片
// （composite.ts 子域名 Math.random 随机 → HTTP 缓存按完整 URL 做键被打散；面板侧无内存缓存）→ 平移慢。
// 对策：包一层 window.fetch——成功 image 响应按「归一键」缓存（首级子域名数字后缀归一为 *），LRU 上限 1024；
// 网络请求过并发池上限 12。不碰同步镜像、不改 composite.ts 调用链（res.ok/content-type/arrayBuffer 语义原样）。
// 终图 LRU：handleCompose 同键（源+bbox+widthPx+层级锁）复用终图 dataUrl，平移往返跳过取瓦+编码。

export interface FetchCacheStats {
  hits: number
  misses: number
  evictions: number
  fetched: number
}

/** 归一键：首级子域名数字后缀 → *（webst01/webst04 同键、t0/t3 同键）；路径/查询原样（占位填充规则确定）。 */
export function canonicalKey(url: string): string {
  const m = url.match(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]+)(.*)$/i)
  if (!m) return url
  const parts = m[2].split('.')
  const first = parts[0]
  const mm = first.match(/^(.*?)\d+$/)
  if (mm && mm[1]) parts[0] = mm[1] + '*'
  return m[1] + parts.join('.') + m[3]
}

/** 并发信号量：活跃数达上限时排队（FIFO）。 */
function createSemaphore(limit: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0
  const queue: (() => void)[] = []
  return async function <T>(fn: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve))
    active++
    try {
      return await fn()
    } finally {
      active--
      const next = queue.shift()
      if (next) next()
    }
  }
}

export interface CachedFetchOptions {
  cap?: number
  concurrency?: number
  stats?: FetchCacheStats
}

/**
 * 造一个带缓存的 fetch：GET + http(s) + 成功 image/* 响应才缓存；失败/非图片直通不缓存。
 * 缓存命中返回 new Response(blob)（content-type 头保留，compositeFrame 的 res.ok/headers 语义不变）。
 */
export function createCachedFetch(
  raw: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  opts: CachedFetchOptions = {},
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const cap = opts.cap ?? 1024
  const store = new Map<string, { blob: Blob; type: string }>()
  const stats: FetchCacheStats = opts.stats ?? { hits: 0, misses: 0, evictions: 0, fetched: 0 }
  const acquire = createSemaphore(opts.concurrency ?? 12)

  const hitResponse = (entry: { blob: Blob; type: string }): Response =>
    new Response(entry.blob, { status: 200, headers: { 'content-type': entry.type } })

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    if (method !== 'GET' || !/^https?:/i.test(url)) return raw(input, init)

    const key = canonicalKey(url)
    const hit = store.get(key)
    if (hit) {
      stats.hits++
      store.delete(key) // LRU：命中刷新序
      store.set(key, hit)
      return hitResponse(hit)
    }
    stats.misses++
    return acquire(async () => {
      const again = store.get(key) // 排队期间可能已被同键请求填好
      if (again) {
        stats.hits++
        store.delete(key)
        store.set(key, again)
        return hitResponse(again)
      }
      const res = await raw(input, init)
      const ct = res.headers.get('content-type') ?? ''
      if (res.ok && ct.startsWith('image/')) {
        const blob = await res.clone().blob()
        store.set(key, { blob, type: ct })
        stats.fetched++
        while (store.size > cap) {
          const oldest = store.keys().next().value as string
          store.delete(oldest)
          stats.evictions++
        }
      }
      return res
    })
  }
}

let installed = false
let liveStats: FetchCacheStats = { hits: 0, misses: 0, evictions: 0, fetched: 0 }

/** 安装到 window.fetch（幂等；无 window 的环境 no-op，便于单测）。 */
export function installTileFetchCache(): void {
  if (installed) return
  installed = true
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return
  const raw = window.fetch.bind(window)
  window.fetch = createCachedFetch(raw, { stats: liveStats }) as typeof window.fetch
}

/** 缓存统计（控制台/诊断用）。 */
export function tileCacheStats(): FetchCacheStats {
  return liveStats
}

/** 终图 LRU：键=源+bbox+widthPx+层级锁；上限默认 8（平移往返/反复刷同范围零取瓦零编码）。 */
export function createFinalImageLru(cap: number): { get(key: string): string | undefined; set(key: string, value: string): void; size: number } {
  const store = new Map<string, string>()
  return {
    get(key: string): string | undefined {
      const v = store.get(key)
      if (v === undefined) return undefined
      store.delete(key) // LRU 刷新序
      store.set(key, v)
      return v
    },
    set(key: string, value: string): void {
      store.set(key, value)
      while (store.size > cap) {
        const oldest = store.keys().next().value as string
        store.delete(oldest)
      }
    },
    get size(): number {
      return store.size
    },
  }
}