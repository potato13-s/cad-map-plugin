import { describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { canonicalKey, createCachedFetch, createFinalImageLru, flushTileWrites, type FetchCacheStats } from '../src/tile-cache'
import { openIdbTileStore, type TileStore } from '../src/tile-store'

// R6 瓦片缓存层契约：归一键跨子域名命中；LRU 淘汰；并发池上限；失败/非图片不缓存；终图 LRU。

const imgBlob = () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })

function counter(raw: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const calls: string[] = []
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url
    calls.push(url)
    return raw(input, init)
  }
  return { calls, wrapped }
}

describe('canonicalKey — 子域名归一', () => {
  it('webst01 与 webst04 同键', () => {
    const a = canonicalKey('https://webst01.is.autonavi.com/appmaptile?style=6&x=1&y=2&z=3')
    const b = canonicalKey('https://webst04.is.autonavi.com/appmaptile?style=6&x=1&y=2&z=3')
    expect(a).toBe(b)
    expect(a).toContain('webst*')
  })
  it('t0 与 t3 同键；无数字后缀主机不变', () => {
    const a = canonicalKey('http://t0.tianditu.gov.cn/img_w/wmts?TILECOL=1')
    const b = canonicalKey('http://t3.tianditu.gov.cn/img_w/wmts?TILECOL=1')
    expect(a).toBe(b)
    expect(canonicalKey('http://example.com/a.png')).toBe('http://example.com/a.png')
  })
  it('不同路径/查询仍不同键', () => {
    const a = canonicalKey('https://webst01.x.com/t?x=1')
    const b = canonicalKey('https://webst01.x.com/t?x=2')
    expect(a).not.toBe(b)
  })
})

describe('createCachedFetch — 命中与淘汰', () => {
  it('跨子域名同瓦片只走一次网络', async () => {
    const stats: FetchCacheStats = { hits: 0, misses: 0, evictions: 0, fetched: 0 }
    const { calls, wrapped } = counter(async () => new Response(imgBlob(), { headers: { 'content-type': 'image/png' } }))
    const fetchCached = createCachedFetch(wrapped, { stats })
    const r1 = await fetchCached('https://webst01.x.com/t?x=1&y=2&z=3')
    const r2 = await fetchCached('https://webst03.x.com/t?x=1&y=2&z=3')
    expect(calls.length).toBe(1)
    expect(stats.hits).toBe(1)
    expect(await r2.arrayBuffer()).toEqual(await r1.arrayBuffer())
  })
  it('LRU 淘汰：超上限逐出最旧键', async () => {
    const stats: FetchCacheStats = { hits: 0, misses: 0, evictions: 0, fetched: 0 }
    const { calls, wrapped } = counter(async () => new Response(imgBlob(), { headers: { 'content-type': 'image/png' } }))
    const fetchCached = createCachedFetch(wrapped, { cap: 2, stats })
    await fetchCached('https://webst01.x.com/a')
    await fetchCached('https://webst01.x.com/b')
    await fetchCached('https://webst01.x.com/c') // 淘汰 a
    expect(stats.evictions).toBe(1)
    await fetchCached('https://webst02.x.com/a') // 归一后同键 a → 已被淘汰 → 重取
    expect(calls.length).toBe(4)
  })
  it('失败响应不缓存（下次重取）', async () => {
    const { calls, wrapped } = counter(async () => new Response('nope', { status: 404, headers: { 'content-type': 'image/png' } }))
    const fetchCached = createCachedFetch(wrapped)
    await fetchCached('https://webst01.x.com/t')
    await fetchCached('https://webst01.x.com/t')
    expect(calls.length).toBe(2)
  })
  it('非 image 响应不缓存', async () => {
    const { calls, wrapped } = counter(async () => new Response('{}', { headers: { 'content-type': 'application/json' } }))
    const fetchCached = createCachedFetch(wrapped)
    await fetchCached('https://webst01.x.com/api')
    await fetchCached('https://webst01.x.com/api')
    expect(calls.length).toBe(2)
  })
  it('非 GET 直通', async () => {
    const { calls, wrapped } = counter(async () => new Response(imgBlob(), { headers: { 'content-type': 'image/png' } }))
    const fetchCached = createCachedFetch(wrapped)
    await fetchCached('https://webst01.x.com/t', { method: 'POST' })
    await fetchCached('https://webst01.x.com/t', { method: 'POST' })
    expect(calls.length).toBe(2)
  })
  it('并发池上限生效', async () => {
    let active = 0
    let maxActive = 0
    const raw = async (): Promise<Response> => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 10))
      active--
      return new Response(imgBlob(), { headers: { 'content-type': 'image/png' } })
    }
    const fetchCached = createCachedFetch(raw, { concurrency: 2 })
    await Promise.all(Array.from({ length: 6 }, (_, i) => fetchCached(`https://webst0${i}.x.com/t?i=${i}`)))
    expect(maxActive).toBeLessThanOrEqual(2)
  })
  it('默认并发上限 = 24', async () => {
    let active = 0
    let maxActive = 0
    const raw = async (): Promise<Response> => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 10))
      active--
      return new Response(imgBlob(), { headers: { 'content-type': 'image/png' } })
    }
    const fetchCached = createCachedFetch(raw)
    await Promise.all(Array.from({ length: 30 }, (_, i) => fetchCached(`https://webst01.x.com/t?def=${i}`)))
    expect(maxActive).toBe(24)
  })
  it('动态调并发立即生效：先 2 后 6，后续不再受旧上限限制', async () => {
    let active = 0
    let maxActive = 0
    const raw = async (): Promise<Response> => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 10))
      active--
      return new Response(imgBlob(), { headers: { 'content-type': 'image/png' } })
    }
    const fetchCached = createCachedFetch(raw, { concurrency: 2 })
    const first = Promise.all(Array.from({ length: 2 }, (_, i) => fetchCached(`https://webst01.x.com/t?dyn1=${i}`)))
    await new Promise((r) => setTimeout(r, 2))
    fetchCached.setConcurrency(6)
    const second = Promise.all(Array.from({ length: 6 }, (_, i) => fetchCached(`https://webst01.x.com/t?dyn2=${i}`)))
    await Promise.all([first, second])
    expect(maxActive).toBe(6)
    // 非法值钳制到 1–256；非数字回退默认 24
    expect(fetchCached.setConcurrency(0)).toBe(1)
    expect(fetchCached.setConcurrency(999)).toBe(256)
    expect(fetchCached.setConcurrency('bad' as unknown as number)).toBe(24)
  })
})

describe('createFinalImageLru — 终图复用', () => {
  it('命中复用、超上限逐出最旧', () => {
    const lru = createFinalImageLru(2)
    lru.set('k1', 'd1')
    lru.set('k2', 'd2')
    expect(lru.get('k1')).toBe('d1') // 命中并刷新序 → k2 成最旧
    lru.set('k3', 'd3') // 逐出 k2
    expect(lru.size).toBe(2)
    expect(lru.get('k2')).toBeUndefined()
    expect(lru.get('k3')).toBe('d3')
  })
  it('未命中返回 undefined', () => {
    expect(createFinalImageLru(4).get('nope')).toBeUndefined()
  })
})

// ---- 硬盘缓存层（tile-store 接入）：离线可复用、过期刷新、写入失败不阻塞 ----

const png = (n = 3) => new Blob([new Uint8Array(n).fill(9)], { type: 'image/png' })
let storeSeq = 0
const newStore = async (capBytes?: number): Promise<TileStore> => {
  const store = await openIdbTileStore({ capBytes, dbName: `fc${++storeSeq}` })
  if (store === null) throw new Error('fake-indexeddb 未生效：测试环境缺少 IndexedDB')
  return store
}
const offline = async (): Promise<Response> => {
  throw new Error('离线：网络不可用')
}
const okRaw = (bytes: number[]) => async (): Promise<Response> =>
  new Response(new Blob([new Uint8Array(bytes)], { type: 'image/png' }), {
    headers: { 'content-type': 'image/png' },
  })

describe('createCachedFetch — 硬盘缓存层', () => {
  it('内存未命中、硬盘命中：不走网络（离线可出图）', async () => {
    const store = await newStore()
    await store.put(canonicalKey('https://webst01.x.com/t?x=1&y=2&z=3'), png(), 'image/png', Date.now())
    const fetchCached = createCachedFetch(offline, { store: store })
    const res = await fetchCached('https://webst03.x.com/t?x=1&y=2&z=3') // 子域名不同 → 归一后同键
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/png')
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([9, 9, 9])
  })

  it('瓦片过期且网络失败：仍返回旧图（离线降级）', async () => {
    const store = await newStore()
    await store.put(canonicalKey('https://webst01.x.com/t'), png(), 'image/png', Date.now() - 10_000)
    const fetchCached = createCachedFetch(offline, { store: store, ttlMs: 1000 })
    const res = await fetchCached('https://webst01.x.com/t')
    expect(res.status).toBe(200)
  })

  it('瓦片过期且网络可用：返回新图并刷新硬盘', async () => {
    const store = await newStore()
    await store.put(canonicalKey('https://webst01.x.com/t'), png(), 'image/png', Date.now() - 10_000)
    const { calls, wrapped } = counter(okRaw([7, 7, 7]))
    const fetchCached = createCachedFetch(wrapped, { store: store, ttlMs: 1000 })
    const res = await fetchCached('https://webst01.x.com/t')
    await flushTileWrites()
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([7, 7, 7])
    expect(calls.length).toBe(1)
    const rec = await store.get(canonicalKey('https://webst01.x.com/t'))
    expect(rec?.size).toBe(3)
    expect(Array.from(new Uint8Array(await rec!.blob.arrayBuffer()))).toEqual([7, 7, 7])
  })

  it('未缓存过的瓦片 + 离线：请求失败上抛（不假装成功）', async () => {
    const store = await newStore()
    const fetchCached = createCachedFetch(offline, { store: store })
    await expect(fetchCached('https://webst01.x.com/never')).rejects.toThrow('离线')
  })

  it('失败响应不写硬盘（下次仍会重试）', async () => {
    const store = await newStore()
    const raw = async (): Promise<Response> => new Response('nope', { status: 500 })
    const fetchCached = createCachedFetch(raw, { store: store })
    await fetchCached('https://webst01.x.com/t')
    await flushTileWrites()
    expect((await store.info()).count).toBe(0)
  })

  it('非图片响应不写硬盘', async () => {
    const store = await newStore()
    const raw = async (): Promise<Response> => new Response('{}', { headers: { 'content-type': 'application/json' } })
    const fetchCached = createCachedFetch(raw, { store: store })
    await fetchCached('https://webst01.x.com/api')
    await flushTileWrites()
    expect((await store.info()).count).toBe(0)
  })

  it('非 GET 请求不写硬盘', async () => {
    const store = await newStore()
    const fetchCached = createCachedFetch(okRaw([1]), { store: store })
    await fetchCached('https://webst01.x.com/t', { method: 'POST' })
    await flushTileWrites()
    expect((await store.info()).count).toBe(0)
  })

  it('硬盘命中计入 diskHits（与内存命中分开统计）', async () => {
    const store = await newStore()
    await store.put(canonicalKey('https://webst01.x.com/t'), png(), 'image/png', Date.now())
    const stats: FetchCacheStats = { hits: 0, misses: 0, evictions: 0, fetched: 0 }
    const fetchCached = createCachedFetch(offline, { store: store, stats })
    await fetchCached('https://webst01.x.com/t')
    expect(stats.diskHits).toBe(1)
    expect(stats.hits).toBe(0)
  })

  it('硬盘命中后提升到内存：同键二次请求不再读硬盘', async () => {
    const store = await newStore()
    await store.put(canonicalKey('https://webst01.x.com/t'), png(), 'image/png', Date.now())
    let gets = 0
    const counting: TileStore = { ...store, get: async (k, now) => (gets++, store.get(k, now)) }
    const fetchCached = createCachedFetch(offline, { store: counting })
    await fetchCached('https://webst01.x.com/t')
    await fetchCached('https://webst01.x.com/t')
    expect(gets).toBe(1)
  })

  it('硬盘写入失败不影响出图（配额满等）', async () => {
    const store = await newStore()
    const broken: TileStore = { ...store, put: async () => { throw new Error('配额不足') } }
    const { wrapped } = counter(okRaw([1]))
    const fetchCached = createCachedFetch(wrapped, { store: broken })
    const res = await fetchCached('https://webst01.x.com/t')
    await flushTileWrites()
    expect(res.status).toBe(200)
  })
})