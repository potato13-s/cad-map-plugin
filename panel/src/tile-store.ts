// tile-store.ts — R6：瓦片硬盘缓存层（IndexedDB）。
// 目的：瓦片跨 AutoCAD 会话持久化 → ①同区域重看不必重新下载；②离线时已缓存区域仍能出背景/截图。
// 容量上限默认 1GB（超出按最久未用 lastUsed 淘汰）；过期判定（TTL）由取图层用 isStale 决定，本层只存不管。
// 存储位置由宿主决定：面板跑在 WebView2（固定 http://panel.local + %LOCALAPPDATA%\CadMapPlugin\EBWebView），
// 因此同一台机器、同一个 Windows 用户下面板重开即复用本库。
// 无 IndexedDB 环境（Node 单测未注入 fake-indexeddb、浏览器禁用存储）→ openIdbTileStore 返回 null，取图层降级为纯内存。

/** 一条瓦片记录（key = tile-cache.canonicalKey 的归一键）。 */
export interface TileRecord {
  key: string
  blob: Blob
  /** 响应 content-type（命中时原样回给取图层，保持 res.headers 语义）。 */
  type: string
  /** 首次取回时间（TTL 判定基准）。 */
  fetchedAt: number
  /** 最近使用时间（容量淘汰排序基准）。 */
  lastUsed: number
  /** 字节数（容量统计用，避免每次扫全库累加 blob.size）。 */
  size: number
}

export interface StoreMeta {
  bytes: number
  count: number
}

/** 存储后端：IndexedDB 实现（idbBackend）；单测用 fake-indexeddb 跑同一实现。 */
export interface TileStoreBackend {
  getTile(key: string): Promise<TileRecord | undefined>
  putTile(rec: TileRecord): Promise<void>
  deleteTile(key: string): Promise<void>
  allTiles(): Promise<TileRecord[]>
  clearTiles(): Promise<void>
  getMeta(): Promise<StoreMeta>
  setMeta(meta: StoreMeta): Promise<void>
  /** 可选：单事务写瓦片并返回更新后的容量计数（IndexedDB 适配器实现；缺省走 get→put→setMeta 多步）。 */
  putWithMeta?(rec: TileRecord): Promise<StoreMeta>
  /** 可选：单事务批量刷新 lastUsed（IndexedDB 适配器实现；缺省回退逐条 putTile）。 */
  touchTiles?(updates: { key: string; lastUsed: number }[]): Promise<void>
}

export interface TileStore {
  /** 取瓦片并刷新 lastUsed；未命中 undefined。回写异步合并，不阻塞取图。 */
  get(key: string, now?: number): Promise<TileRecord | undefined>
  /** 写入/覆盖瓦片并更新容量计数；超上限自动淘汰最旧。 */
  put(key: string, blob: Blob, type: string, now?: number): Promise<void>
  /** 容量概览（供设置抽屉展示）。 */
  info(): Promise<StoreMeta>
  /** 清空全部瓦片与计数。 */
  clear(): Promise<void>
  /** 等待排队中的 lastUsed 回写落定（单测断言/清理前用；生产无需）。 */
  flushPending(): Promise<void>
}

/** 默认容量上限 1GB（单张卫星瓦片约 10~30KB → 约 4~8 万块，覆盖上百屏不同区域）。 */
export const DEFAULT_CAP_BYTES = 1024 * 1024 * 1024
/** 默认过期窗口 30 天：在线时过期瓦片会重新下载（保持影像新鲜），下载失败仍用旧的。0 = 永不过期。 */
export const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** 过期判定：fetchedAt 早于 now − ttlMs 即过期；ttlMs ≤ 0 视为永不过期。 */
export function isStale(rec: { fetchedAt: number }, ttlMs: number, now: number): boolean {
  if (ttlMs <= 0) return false
  return now - rec.fetchedAt > ttlMs
}

/** 造存储层（策略：容量计数 + 超限按 lastUsed 淘汰）；后端可替换，便于单测。 */
export function createTileStore(backend: TileStoreBackend, opts: { capBytes?: number } = {}): TileStore {
  const capBytes = opts.capBytes ?? DEFAULT_CAP_BYTES

  // lastUsed 回写合并：get 立即返回不 await 落盘，50ms 窗口/put 前/显式 flush 合并成一次批量 touch。
  const pendingTouch = new Map<string, TileRecord>()
  let touchTimer: ReturnType<typeof setTimeout> | undefined
  let flushChain: Promise<void> = Promise.resolve()

  async function flushPendingTouches(): Promise<void> {
    while (pendingTouch.size > 0) {
      const batch = [...pendingTouch.values()]
      pendingTouch.clear()
      if (backend.touchTiles) {
        const updates = batch.map((r) => ({ key: r.key, lastUsed: r.lastUsed }))
        try {
          await backend.touchTiles(updates)
        } catch {
          // 存储不可用（隐私模式/配额）：lastUsed 晚些再刷，不影响取图
        }
      } else {
        for (const rec of batch) {
          try {
            await backend.putTile(rec)
          } catch {
            // 静默：同上
          }
        }
      }
    }
  }

  function flushPending(): Promise<void> {
    if (touchTimer !== undefined) {
      clearTimeout(touchTimer)
      touchTimer = undefined
    }
    flushChain = flushChain.then(flushPendingTouches, flushPendingTouches)
    return flushChain
  }

  function scheduleTouchFlush(): void {
    if (touchTimer !== undefined) return
    touchTimer = setTimeout(() => {
      touchTimer = undefined
      void flushPending()
    }, 50)
  }

  /** 超上限时按最久未用淘汰，直到回到上限内（一次淘汰即停，不追求留余量）。 */
  async function pruneIfOver(metaIn?: StoreMeta): Promise<void> {
    const meta = metaIn ?? (await backend.getMeta())
    if (meta.bytes <= capBytes) return
    const all = await backend.allTiles()
    all.sort((a, b) => a.lastUsed - b.lastUsed)
    let bytes = meta.bytes
    let count = meta.count
    for (const rec of all) {
      if (bytes <= capBytes) break
      await backend.deleteTile(rec.key)
      bytes -= rec.size
      count -= 1
    }
    await backend.setMeta({ bytes: Math.max(0, bytes), count: Math.max(0, count) })
  }

  return {
    async get(key, now = Date.now()) {
      const rec = await backend.getTile(key)
      if (rec === undefined) return undefined
      if (rec.lastUsed === now) return rec
      const updated = { ...rec, lastUsed: now }
      pendingTouch.set(key, updated) // 同键多次 get 合并，只落最新值
      scheduleTouchFlush()
      return updated
    },
    async put(key, blob, type, now = Date.now()) {
      const size = blob.size
      const rec: TileRecord = { key, blob, type, fetchedAt: now, lastUsed: now, size }
      // 新写入已带最新 lastUsed；先落定其它待回写项，保证紧随其后的淘汰排序看到最新使用序
      pendingTouch.delete(key)
      await flushPending()
      if (backend.putWithMeta) {
        const meta = await backend.putWithMeta(rec)
        if (meta.bytes > capBytes) await pruneIfOver(meta)
        return
      }
      const prev = await backend.getTile(key)
      const meta = await backend.getMeta()
      const next: StoreMeta = {
        bytes: Math.max(0, meta.bytes - (prev?.size ?? 0) + size),
        count: prev === undefined ? meta.count + 1 : meta.count,
      }
      await backend.putTile(rec)
      await backend.setMeta(next)
      if (next.bytes > capBytes) await pruneIfOver(next)
    },
    async info() {
      return backend.getMeta()
    },
    async clear() {
      pendingTouch.clear()
      if (touchTimer !== undefined) {
        clearTimeout(touchTimer)
        touchTimer = undefined
      }
      await backend.clearTiles()
      await backend.setMeta({ bytes: 0, count: 0 })
    },
    flushPending,
  }
}

// ---- IndexedDB 后端 ----

const DB_VERSION = 1
const TILE_OBJECT_STORE = 'tiles'
const META_OBJECT_STORE = 'meta'
const META_KEY = 'total'

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(TILE_OBJECT_STORE)) {
        const os = db.createObjectStore(TILE_OBJECT_STORE, { keyPath: 'key' })
        os.createIndex('lastUsed', 'lastUsed') // 预留：按最近使用序扫描
      }
      if (!db.objectStoreNames.contains(META_OBJECT_STORE)) db.createObjectStore(META_OBJECT_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'))
    req.onblocked = () => reject(new Error('IndexedDB 被其他连接占用'))
  })
}

function idbBackend(db: IDBDatabase): TileStoreBackend {
  const tileStore = (tx: IDBTransaction) => tx.objectStore(TILE_OBJECT_STORE)
  const metaStore = (tx: IDBTransaction) => tx.objectStore(META_OBJECT_STORE)

  return {
    getTile(key) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TILE_OBJECT_STORE, 'readonly')
        const req = tileStore(tx).get(key)
        req.onsuccess = () => resolve(req.result as TileRecord | undefined)
        req.onerror = () => reject(req.error)
      })
    },
    putTile(rec) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TILE_OBJECT_STORE, 'readwrite')
        const req = tileStore(tx).put(rec)
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
      })
    },
    deleteTile(key) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TILE_OBJECT_STORE, 'readwrite')
        const req = tileStore(tx).delete(key)
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
      })
    },
    allTiles() {
      return new Promise((resolve, reject) => {
        const out: TileRecord[] = []
        const tx = db.transaction(TILE_OBJECT_STORE, 'readonly')
        const req = tileStore(tx).openCursor()
        req.onsuccess = () => {
          const cursor = req.result
          if (cursor === null) {
            resolve(out)
            return
          }
          out.push(cursor.value as TileRecord)
          cursor.continue()
        }
        req.onerror = () => reject(req.error)
      })
    },
    clearTiles() {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(TILE_OBJECT_STORE, 'readwrite')
        const req = tileStore(tx).clear()
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
      })
    },
    getMeta() {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(META_OBJECT_STORE, 'readonly')
        const req = metaStore(tx).get(META_KEY)
        req.onsuccess = () => {
          const m = req.result as StoreMeta | undefined
          resolve(m ?? { bytes: 0, count: 0 })
        }
        req.onerror = () => reject(req.error)
      })
    },
    setMeta(meta) {
      return new Promise((resolve, reject) => {
        const tx = db.transaction(META_OBJECT_STORE, 'readwrite')
        const req = metaStore(tx).put(meta, META_KEY)
        req.onsuccess = () => resolve()
        req.onerror = () => reject(req.error)
      })
    },
    putWithMeta(rec) {
      // 单事务跨 tiles+meta：读旧记录/旧计数 → 写新瓦片 → 写新计数（原实现 4 个事务合并为 1 个）
      return new Promise((resolve, reject) => {
        const tx = db.transaction([TILE_OBJECT_STORE, META_OBJECT_STORE], 'readwrite')
        const tiles = tx.objectStore(TILE_OBJECT_STORE)
        const metas = tx.objectStore(META_OBJECT_STORE)
        let prev: TileRecord | undefined
        let base: StoreMeta = { bytes: 0, count: 0 }
        let reads = 0
        let next: StoreMeta = { bytes: 0, count: 0 }
        const compute = () => {
          if (++reads < 2) return
          next = {
            bytes: Math.max(0, base.bytes - (prev?.size ?? 0) + rec.size),
            count: base.count + (prev === undefined ? 1 : 0),
          }
          tiles.put(rec)
          metas.put(next, META_KEY)
        }
        const prevReq = tiles.get(rec.key)
        prevReq.onsuccess = () => {
          prev = prevReq.result as TileRecord | undefined
          compute()
        }
        prevReq.onerror = () => reject(prevReq.error)
        const metaReq = metas.get(META_KEY)
        metaReq.onsuccess = () => {
          base = (metaReq.result as StoreMeta | undefined) ?? { bytes: 0, count: 0 }
          compute()
        }
        metaReq.onerror = () => reject(metaReq.error)
        tx.oncomplete = () => resolve(next)
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 写入失败'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 写入中止'))
      })
    },
    touchTiles(updates) {
      // 单事务批量刷新 lastUsed：只改已存在记录的 lastUsed（不重写 blob，不复活已清空记录）
      return new Promise((resolve, reject) => {
        if (updates.length === 0) {
          resolve()
          return
        }
        const tx = db.transaction(TILE_OBJECT_STORE, 'readwrite')
        const os = tileStore(tx)
        for (const u of updates) {
          const req = os.get(u.key)
          req.onsuccess = () => {
            const rec = req.result as TileRecord | undefined
            if (rec === undefined) return
            rec.lastUsed = u.lastUsed
            os.put(rec)
          }
        }
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB 更新失败'))
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB 更新中止'))
      })
    },
  }
}

/**
 * 打开硬盘瓦片库（默认库名 cadmap-tiles）。
 * 失败/无 IndexedDB → 返回 null（调用方降级为纯内存缓存，不阻断出图）。
 */
export async function openIdbTileStore(opts: { capBytes?: number; dbName?: string } = {}): Promise<TileStore | null> {
  if (typeof indexedDB === 'undefined') return null
  try {
    const db = await openDb(opts.dbName ?? 'cadmap-tiles')
    return createTileStore(idbBackend(db), { capBytes: opts.capBytes })
  } catch {
    return null
  }
}