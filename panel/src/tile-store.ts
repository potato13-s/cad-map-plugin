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
}

export interface TileStore {
  /** 取瓦片并刷新 lastUsed；未命中 undefined。 */
  get(key: string, now?: number): Promise<TileRecord | undefined>
  /** 写入/覆盖瓦片并更新容量计数；超上限自动淘汰最旧。 */
  put(key: string, blob: Blob, type: string, now?: number): Promise<void>
  /** 容量概览（供设置抽屉展示）。 */
  info(): Promise<StoreMeta>
  /** 清空全部瓦片与计数。 */
  clear(): Promise<void>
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

  /** 超上限时按最久未用淘汰，直到回到上限内（一次淘汰即停，不追求留余量）。 */
  async function pruneIfOver(): Promise<void> {
    const meta = await backend.getMeta()
    if (meta.bytes <= capBytes) return
    const all = await backend.allTiles()
    all.sort((a, b) => a.lastUsed - b.lastUsed)
    let { bytes, count } = meta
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
      if (rec.lastUsed !== now) {
        rec.lastUsed = now
        await backend.putTile(rec) // 刷新最近使用序（淘汰排序依据）
      }
      return rec
    },
    async put(key, blob, type, now = Date.now()) {
      const prev = await backend.getTile(key)
      const meta = await backend.getMeta()
      const size = blob.size
      await backend.putTile({ key, blob, type, fetchedAt: now, lastUsed: now, size })
      await backend.setMeta({
        bytes: Math.max(0, meta.bytes - (prev?.size ?? 0) + size),
        count: prev === undefined ? meta.count + 1 : meta.count,
      })
      await pruneIfOver()
    },
    async info() {
      return backend.getMeta()
    },
    async clear() {
      await backend.clearTiles()
      await backend.setMeta({ bytes: 0, count: 0 })
    },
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