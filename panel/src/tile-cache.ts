// tile-cache.ts — R6：瓦片 fetch 缓存层（内存 LRU + 硬盘持久层 + 并发池）+ 终图 LRU。
// 背景（真机对照：面板显示快、MAPBG 背景慢，同源）：背景 compose 路径每次视口停稳全量重取瓦片
// （composite.ts 子域名 Math.random 随机 → HTTP 缓存按完整 URL 做键被打散；面板侧无内存缓存）→ 平移慢。
// 对策一（内存）：包一层 window.fetch——成功 image 响应按「归一键」缓存（首级子域名数字后缀归一为 *），
//   LRU 上限 1024；网络请求过并发池上限 12。不碰同步镜像、不改 composite.ts 调用链（res.ok/content-type/arrayBuffer 语义原样）。
// 对策二（硬盘，tile-store.ts）：内存未命中再查 IndexedDB → 跨 AutoCAD 会话复用；离线时已缓存区域仍能出图。
//   取图顺序：内存 → 硬盘（未过期直接回；过期先联网刷新，联网失败降级用旧图）→ 联网。
// 终图 LRU：handleCompose 同键（源+bbox+widthPx+层级锁）复用终图 dataUrl，平移往返跳过取瓦+编码。

import {
  DEFAULT_TTL_MS,
  isStale,
  openIdbTileStore,
  type StoreMeta,
  type TileStore,
} from './tile-store'

export interface FetchCacheStats {
  hits: number
  misses: number
  evictions: number
  fetched: number
  /** 硬盘层命中（内存未命中但硬盘有）——离线出图的来源计数。 */
  diskHits?: number
  /** 硬盘里有但已过期 + 联网失败 → 仍用旧图降级。 */
  staleHits?: number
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

/** 硬盘层命中条目（取图层只用这三项；TileRecord 结构兼容）。 */
interface DiskHit {
  blob: Blob
  type: string
  fetchedAt: number
}

export interface CachedFetchOptions {
  cap?: number
  concurrency?: number
  stats?: FetchCacheStats
  /** 硬盘缓存层（静态实例）。 */
  store?: TileStore | null
  /** 硬盘缓存层（惰性取）：installTileFetchCache 先装内存层，硬盘层异步开启后自动生效。 */
  getStore?: () => TileStore | null | undefined
  /** 瓦片新鲜期（毫秒）：超期先联网刷新，联网失败仍用旧图。0/缺省 = 永不过期。 */
  ttlMs?: number
}

/**
 * 造一个带缓存的 fetch：GET + http(s) + 成功 image/* 响应才缓存；失败/非图片直通不缓存。
 * 缓存命中返回 new Response(blob)（content-type 头保留，compositeFrame 的 res.ok/headers 语义不变）。
 * 硬盘写入不阻塞响应（fire-and-forget，失败静默——配额满等不影响出图）；单测用 flushTileWrites 等待落盘。
 */
export function createCachedFetch(
  raw: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  opts: CachedFetchOptions = {},
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const cap = opts.cap ?? 1024
  const store = new Map<string, { blob: Blob; type: string }>()
  const stats: FetchCacheStats = opts.stats ?? { hits: 0, misses: 0, evictions: 0, fetched: 0 }
  const ttlMs = opts.ttlMs ?? 0
  const acquire = createSemaphore(opts.concurrency ?? 12)

  const hitResponse = (entry: { blob: Blob; type: string }): Response =>
    new Response(entry.blob, { status: 200, headers: { 'content-type': entry.type } })

  const memPut = (key: string, entry: { blob: Blob; type: string }): void => {
    store.delete(key) // LRU：写入即置最新
    store.set(key, entry)
    while (store.size > cap) {
      store.delete(store.keys().next().value as string)
      stats.evictions++
    }
  }

  const bump = (name: 'diskHits' | 'staleHits'): void => {
    stats[name] = (stats[name] ?? 0) + 1
  }

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase()
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    if (method !== 'GET' || !/^https?:/i.test(url)) return raw(input, init)

    const key = canonicalKey(url)
    const mem = store.get(key)
    if (mem !== undefined) {
      stats.hits++
      store.delete(key) // LRU：命中刷新序
      store.set(key, mem)
      return hitResponse(mem)
    }
    stats.misses++

    // 硬盘层：内存未命中即查（离线场景在这里就地取到旧图，不必等网络失败）。
    const diskStore = opts.getStore?.() ?? opts.store ?? null
    let disk: DiskHit | undefined
    if (diskStore !== null) {
      try {
        disk = (await diskStore.get(key)) ?? undefined
      } catch {
        disk = undefined // 存储不可用（隐私模式/配额）→ 当未命中处理，继续走网络
      }
    }
    if (disk !== undefined && !isStale(disk, ttlMs, Date.now())) {
      memPut(key, { blob: disk.blob, type: disk.type }) // 提升到内存层，二次同键不再读硬盘
      bump('diskHits')
      return hitResponse(disk)
    }

    let fetched: { res: Response; fresh?: { blob: Blob; type: string } }
    try {
      fetched = await acquire(async () => {
        const again = store.get(key) // 排队期间可能已被同键请求填好
        if (again !== undefined) {
          stats.hits++
          return { res: hitResponse(again) }
        }
        const res = await raw(input, init)
        const ct = res.headers.get('content-type') ?? ''
        if (res.ok && ct.startsWith('image/')) {
          const blob = await res.clone().blob()
          memPut(key, { blob, type: ct })
          stats.fetched++
          return { res, fresh: { blob, type: ct } }
        }
        return { res }
      })
    } catch (err) {
      // 联网失败（离线/断网）：硬盘里有旧图（含已过期）就用旧图，没有才把错误上抛。
      if (disk !== undefined) {
        memPut(key, { blob: disk.blob, type: disk.type })
        bump('staleHits')
        return hitResponse(disk)
      }
      throw err
    }

    if (fetched.fresh !== undefined && diskStore !== null) {
      const { blob, type } = fetched.fresh
      trackWrite(diskStore.put(key, blob, type).catch(() => undefined)) // 落盘失败不影响本次出图
    }
    return fetched.res
  }
}

// ---- 硬盘写入的等待钩子（生产不阻塞；单测/清理前用）----

const pendingWrites = new Set<Promise<unknown>>()

function trackWrite(p: Promise<unknown>): void {
  pendingWrites.add(p)
  void p.catch(() => undefined).then(() => pendingWrites.delete(p))
}

/** 等待所有在途硬盘写入落定（单测断言前调用；生产无需）。 */
export async function flushTileWrites(): Promise<void> {
  while (pendingWrites.size > 0) await Promise.allSettled([...pendingWrites])
}

// ---- 安装到 window.fetch + 硬盘层开关 ----

let installed = false
let liveStats: FetchCacheStats = { hits: 0, misses: 0, evictions: 0, fetched: 0 }
let persistent: TileStore | null = null

/** 安装到 window.fetch（幂等；无 window 的环境 no-op，便于单测）。 */
export function installTileFetchCache(): void {
  if (installed) return
  installed = true
  if (typeof window === 'undefined' || typeof window.fetch !== 'function') return
  const raw = window.fetch.bind(window)
  // 硬盘层默认关闭，enablePersistentTiles() 异步开启后由 getStore 自动生效（不重启、不丢已装补丁）。
  window.fetch = createCachedFetch(raw, {
    stats: liveStats,
    getStore: () => persistent,
    ttlMs: DEFAULT_TTL_MS,
  }) as typeof window.fetch
}

/** 缓存统计（控制台/诊断用）。 */
export function tileCacheStats(): FetchCacheStats {
  return liveStats
}

/**
 * 开启硬盘瓦片缓存（异步；无 IndexedDB / 打开失败 → 返回 false 并保持纯内存缓存，不阻断出图）。
 * 顺带请求持久存储（navigator.storage.persist），降低被浏览器自动清理的概率。
 */
export async function enablePersistentTiles(capBytes?: number): Promise<boolean> {
  const store = await openIdbTileStore({ capBytes })
  persistent = store
  if (store !== null && typeof navigator !== 'undefined' && navigator.storage !== undefined) {
    navigator.storage.persist().catch(() => undefined)
  }
  return store !== null
}

/** 硬盘缓存概览（设置抽屉展示）；未开启/不可用 → null。 */
export async function tileStoreInfo(): Promise<StoreMeta | null> {
  return persistent === null ? null : await persistent.info()
}

/** 清空硬盘瓦片缓存（离线缓存也一并清掉；下次联网重新下载）。 */
export async function clearTileStore(): Promise<void> {
  if (persistent !== null) await persistent.clear()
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