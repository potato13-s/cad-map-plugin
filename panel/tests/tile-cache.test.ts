import { describe, expect, it } from 'vitest'
import { canonicalKey, createCachedFetch, createFinalImageLru, type FetchCacheStats } from '../src/tile-cache'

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