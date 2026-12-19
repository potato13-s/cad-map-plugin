import { afterEach, describe, expect, it, vi } from 'vitest'
import { compositeFrame, type CompositePlan, type TileProvider } from '../../src/synced/composite'

// compositeFrame 并行取瓦契约（Node 环境下用最小 canvas/fetch 桩）：
// 底图与注记同瓦片两路 fetch 同时发出；绘制顺序底图→注记；注记失败降级纯底图；底图失败仍报错。

interface FakeBitmap {
  width: number
  height: number
  tag: string
  close: ReturnType<typeof vi.fn>
}

const PLAN: CompositePlan = {
  zoom: 10,
  minTileX: 0,
  maxTileX: 0,
  minTileY: 0,
  maxTileY: 0,
  cropX: 0,
  cropY: 0,
  widthPx: 256,
  heightPx: 256,
  metersPerPixel: 152.87,
  topLeft: { lat: 0, lng: 0 },
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** 安装 canvas/document/createImageBitmap 桩；返回绘制到网格 canvas 的位图 tag 序列。 */
function installDom(): { drawn: string[] } {
  const drawn: string[] = []
  const makeCanvas = () => {
    const canvas: Record<string, unknown> = {
      width: 0,
      height: 0,
      getContext: () => ({
        drawImage: (img: unknown) => {
          const bmp = img as Partial<FakeBitmap>
          if (typeof bmp?.tag === 'string') drawn.push(bmp.tag)
        },
        getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, 255]) }),
      }),
      toBlob: (cb: (b: Blob | null) => void, mime: string) =>
        cb(new Blob([new Uint8Array([1])], { type: mime })),
    }
    return canvas
  }
  vi.stubGlobal('document', { createElement: () => makeCanvas() })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async (blob: Blob) => {
      const bmp: FakeBitmap = {
        width: 256,
        height: 256,
        tag: blob.type,
        close: vi.fn(),
      }
      return bmp
    }),
  )
  return { drawn }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('compositeFrame — 底图/注记并行 fetch', () => {
  it('同瓦片两路 fetch 同时发出，绘制顺序固定先底图后注记', async () => {
    const { drawn } = installDom()
    const calls: string[] = []
    const base = deferred<Response>()
    const anno = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        calls.push(url)
        return url.includes('anno') ? anno.promise : base.promise
      }),
    )
    const provider: TileProvider = {
      name: 'test',
      tileUrl: () => 'https://x/base',
      annotationTileUrl: () => 'https://x/anno',
    }
    const run = compositeFrame(provider, PLAN, 256, 256)
    // 底图请求尚未返回时，注记请求必须已经发出（旧实现要等底图解码绘制完才发）
    await Promise.resolve()
    await Promise.resolve()
    // 两路都已发出（顺序不关心；旧实现要等底图解码绘制完才发注记，此时 calls 只有 base）
    expect(calls.slice().sort()).toEqual(['https://x/anno', 'https://x/base'])

    base.resolve(new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/base' } }))
    anno.resolve(new Response(new Uint8Array([2]), { headers: { 'content-type': 'image/anno' } }))
    const { blob } = await run
    expect(blob.type).toBe('image/jpeg')
    expect(drawn).toEqual(['image/base', 'image/anno'])
  })

  it('注记失败不致命：仍成功返回纯底图', async () => {
    const { drawn } = installDom()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).includes('anno')
          ? Promise.resolve(new Response('bad', { status: 500 }))
          : Promise.resolve(
              new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/base' } }),
            ),
      ),
    )
    const provider: TileProvider = {
      name: 'test',
      tileUrl: () => 'https://x/base',
      annotationTileUrl: () => 'https://x/anno',
    }
    const { blob } = await compositeFrame(provider, PLAN, 256, 256)
    expect(blob.type).toBe('image/jpeg')
    expect(drawn).toEqual(['image/base'])
  })

  it('底图失败仍报错（错误含瓦片 URL）', async () => {
    installDom()
    const anno = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        String(input).includes('anno')
          ? anno.promise
          : Promise.resolve(new Response('bad', { status: 500 })),
      ),
    )
    const provider: TileProvider = {
      name: 'test',
      tileUrl: () => 'https://x/base',
      annotationTileUrl: () => 'https://x/anno',
    }
    await expect(compositeFrame(provider, PLAN, 256, 256)).rejects.toThrow(/https:\/\/x\/base/)
    anno.resolve(new Response(new Uint8Array([2]), { headers: { 'content-type': 'image/anno' } }))
  })

  it('signal 透传给两路 fetch（新请求可中止旧合成）', async () => {
    installDom()
    const signals: AbortSignal[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal)
        return Promise.resolve(
          new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/t' } }),
        )
      }),
    )
    const provider: TileProvider = {
      name: 'test',
      tileUrl: () => 'https://x/base',
      annotationTileUrl: () => 'https://x/anno',
    }
    const controller = new AbortController()
    await compositeFrame(provider, PLAN, 256, 256, controller.signal)
    expect(signals.length).toBe(2)
    expect(signals.every((s) => s === controller.signal)).toBe(true)
  })
})
