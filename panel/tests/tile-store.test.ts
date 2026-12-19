import { describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { isStale, openIdbTileStore, createTileStore, type TileStore, type TileStoreBackend, type TileRecord } from '../src/tile-store'

// R6 瓦片硬盘缓存层契约：跨会话持久（离线可复用）、容量上限 LRU 淘汰、TTL 判定、清空。
// 测试用 fake-indexeddb（真实 IDB 实现）跑真适配器，不 mock 存储本身。

const TILE = 'image/jpeg'
const img = (n: number) => new Blob([new Uint8Array(n)], { type: TILE })

let seq = 0
/** fake-indexeddb 未生效时直接失败（比满屏 possibly-null 更好读）。 */
const must = (s: TileStore | null): TileStore => {
  if (s === null) throw new Error('fake-indexeddb 未生效：测试环境缺少 IndexedDB')
  return s
}
const newStore = async (capBytes?: number): Promise<TileStore> =>
  must(await openIdbTileStore({ capBytes, dbName: `t${++seq}` }))

describe('openIdbTileStore — 读写', () => {
  it('put 后 get 返回同内容（字节/类型/取回时间）', async () => {
    const store = await newStore()
    await store.put('k1', img(10), TILE, 1000)
    const rec = await store.get('k1')
    expect(rec).toBeDefined()
    expect(rec?.type).toBe(TILE)
    expect(rec?.size).toBe(10)
    expect(rec?.fetchedAt).toBe(1000)
    expect(Array.from(new Uint8Array(await rec!.blob.arrayBuffer()))).toEqual(Array.from(new Uint8Array(10)))
  })

  it('未命中返回 undefined', async () => {
    const store = await newStore()
    expect(await store.get('nope')).toBeUndefined()
  })

  it('同键覆盖只算一份（不重复计容量）', async () => {
    const store = await newStore()
    await store.put('k1', img(10), TILE, 1000)
    await store.put('k1', img(4), 'image/png', 2000)
    expect(await store.info()).toEqual({ bytes: 4, count: 1 })
  })

  it('get 刷新 lastUsed → 淘汰时先逐出更久未用的（而非最旧的）', async () => {
    const store = await newStore(3) // 上限 3 字节
    await store.put('a', img(1), TILE, 1000)
    await store.put('b', img(1), TILE, 1001)
    await store.put('c', img(1), TILE, 1002) // 合计 3 ≤ 3 → 不淘汰
    await store.get('a', 5000) // a 被重新使用 → 变最新
    await store.put('d', img(1), TILE, 5001) // 合计 4 > 3 → 淘汰最久未用的 b（不是 a）
    expect(await store.get('a', 5002)).toBeDefined()
    expect(await store.get('b', 5002)).toBeUndefined()
    expect(await store.get('c', 5002)).toBeDefined()
    expect(await store.get('d', 5002)).toBeDefined()
  })

  it('clear 清空数据与容量计数', async () => {
    const store = await newStore()
    await store.put('k1', img(10), TILE, 1000)
    await store.put('k2', img(10), TILE, 1001)
    await store.clear()
    expect(await store.info()).toEqual({ bytes: 0, count: 0 })
    expect(await store.get('k1')).toBeUndefined()
  })

  it('get 立即刷新 lastUsed 返回，但回写不阻塞；多次 get 合并为一次批量 touch', async () => {
    const recs = new Map<string, TileRecord>()
    let touchCalls = 0
    const touchedKeys: string[] = []
    const backend: TileStoreBackend = {
      getTile: async (key) => recs.get(key),
      putTile: async (rec) => void recs.set(rec.key, rec),
      deleteTile: async (key) => void recs.delete(key),
      allTiles: async () => [...recs.values()],
      clearTiles: async () => recs.clear(),
      getMeta: async () => ({ bytes: [...recs.values()].reduce((s, r) => s + r.size, 0), count: recs.size }),
      setMeta: async () => undefined,
      touchTiles: async (updates) => {
        touchCalls++
        for (const u of updates) {
          touchedKeys.push(u.key)
          const rec = recs.get(u.key)
          if (rec) recs.set(u.key, { ...rec, lastUsed: u.lastUsed })
        }
      },
    }
    const store = createTileStore(backend, { capBytes: 1000 })
    await store.put('a', img(3), TILE, 1000)
    await store.put('b', img(3), TILE, 1001)
    expect(await store.get('a', 5000)).toMatchObject({ lastUsed: 5000 })
    expect(await store.get('b', 5001)).toMatchObject({ lastUsed: 5001 })
    expect(touchCalls).toBe(0) // 不 await 回写
    await store.flushPending()
    expect(touchCalls).toBe(1)
    expect(new Set(touchedKeys)).toEqual(new Set(['a', 'b']))
    expect(recs.get('a')?.lastUsed).toBe(5000)
    expect(recs.get('b')?.lastUsed).toBe(5001)
  })

  it('跨「重开」持久：同名库再开能读到旧瓦片（离线复用的前提）', async () => {
    const name = `persist-${++seq}`
    const first = must(await openIdbTileStore({ dbName: name }))
    await first.put('k1', img(10), TILE, 1000)
    const second = must(await openIdbTileStore({ dbName: name }))
    expect(await second.get('k1')).toBeDefined()
  })
})

describe('openIdbTileStore — 容量上限淘汰', () => {
  it('超过上限时淘汰最久未用的瓦片', async () => {
    const store = await newStore(20) // 上限 20 字节
    await store.put('a', img(10), TILE, 1000)
    await store.put('b', img(10), TILE, 1001)
    await store.put('c', img(10), TILE, 1002) // 合计 30 > 20 → 淘汰 a
    expect(await store.get('a')).toBeUndefined()
    const info = await store.info()
    expect(info.count).toBe(2)
    expect(info.bytes).toBe(20)
  })

  it('未超上限不淘汰', async () => {
    const store = await newStore(1000)
    await store.put('a', img(10), TILE, 1000)
    await store.put('b', img(10), TILE, 1001)
    expect((await store.info()).count).toBe(2)
  })

  it('淘汰后新瓦片仍写入（容量不是硬墙）', async () => {
    const store = await newStore(15)
    await store.put('a', img(10), TILE, 1000)
    await store.put('b', img(10), TILE, 1001) // 20 > 15 → 淘汰 a（a 是更旧）→ 剩 b
    await store.put('c', img(10), TILE, 1002) // 20 > 15 → 淘汰 b → 剩 c
    expect(await store.get('a')).toBeUndefined()
    expect(await store.get('b')).toBeUndefined()
    expect(await store.get('c')).toBeDefined()
  })
})

describe('isStale — 过期判定', () => {
  const rec = (fetchedAt: number) => ({ key: 'k', blob: img(1), type: TILE, fetchedAt, lastUsed: fetchedAt, size: 1 })

  it('取回时间早于 TTL 窗口即过期', () => {
    expect(isStale(rec(0), 100, 101)).toBe(true)
    expect(isStale(rec(0), 100, 100)).toBe(false) // 边界：正好等于窗口 → 未过期
  })

  it('TTL 为 0 视为永不过期', () => {
    expect(isStale(rec(0), 0, Number.MAX_SAFE_INTEGER)).toBe(false)
  })
})