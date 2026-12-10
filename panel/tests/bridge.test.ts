import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { parseCadToPanel, postToCad, onCadMessage, type CadToPanel } from '../src/bridge'

// 桥接协议契约测试（计划 Task 2 Step 2）：合法消息解析通过；缺字段/错类型/未知 cmd → null；
// postToCad 在 window.chrome.webview 缺失时不抛（no-op）。两端解析各自防御（Review Focus #10）。

describe('parseCadToPanel — 合法消息', () => {
  it('解析 pick', () => {
    const m = parseCadToPanel(JSON.stringify({ cmd: 'pick', reqId: 1, count: 2, hint: '点两下' }))
    expect(m).toEqual({ cmd: 'pick', reqId: 1, count: 2, hint: '点两下' })
  })
  it('解析 compose', () => {
    const bbox = { west: 120, south: 28, east: 121, north: 29 }
    const m = parseCadToPanel(JSON.stringify({ cmd: 'compose', reqId: 2, bbox, widthPx: 2048 }))
    expect(m).toEqual({ cmd: 'compose', reqId: 2, bbox, widthPx: 2048 })
  })
  it('解析 source', () => {
    expect(parseCadToPanel(JSON.stringify({ cmd: 'source', provider: 'amap' }))).toEqual({
      cmd: 'source',
      provider: 'amap',
    })
  })
  it('解析 zoom-lock（level 可为 null）', () => {
    expect(parseCadToPanel(JSON.stringify({ cmd: 'zoom-lock', level: 15 }))).toEqual({
      cmd: 'zoom-lock',
      level: 15,
    })
    expect(parseCadToPanel(JSON.stringify({ cmd: 'zoom-lock', level: null }))).toEqual({
      cmd: 'zoom-lock',
      level: null,
    })
  })
  it('解析 toast', () => {
    expect(parseCadToPanel(JSON.stringify({ cmd: 'toast', text: '你好' }))).toEqual({
      cmd: 'toast',
      text: '你好',
    })
  })
  it('解析 search（R2 块⑧：工具栏搜索框 → 面板）', () => {
    expect(parseCadToPanel(JSON.stringify({ cmd: 'search', reqId: 7, kw: '北京市朝阳区' }))).toEqual({
      cmd: 'search',
      reqId: 7,
      kw: '北京市朝阳区',
    })
  })
  it('source 接受 custom:<name> provider（R2 块⑦）', () => {
    expect(parseCadToPanel(JSON.stringify({ cmd: 'source', provider: 'custom:我的源' }))).toEqual({
      cmd: 'source',
      provider: 'custom:我的源',
    })
  })
  it('对象输入（非字符串）也能解析', () => {
    expect(parseCadToPanel({ cmd: 'toast', text: '对象' })).toEqual({ cmd: 'toast', text: '对象' })
  })
})

describe('parseCadToPanel — 非法输入返回 null', () => {
  it('未知 cmd → null', () => {
    expect(parseCadToPanel(JSON.stringify({ cmd: 'bogus', reqId: 1 }))).toBeNull()
  })
  it('缺必填字段 → null', () => {
    // pick 缺 count
    expect(parseCadToPanel(JSON.stringify({ cmd: 'pick', reqId: 1 }))).toBeNull()
    // compose 缺 bbox
    expect(parseCadToPanel(JSON.stringify({ cmd: 'compose', reqId: 1, widthPx: 2048 }))).toBeNull()
    // source 缺 provider
    expect(parseCadToPanel(JSON.stringify({ cmd: 'source' }))).toBeNull()
    // search 缺 kw
    expect(parseCadToPanel(JSON.stringify({ cmd: 'search', reqId: 1 }))).toBeNull()
  })
  it('字段类型错 → null', () => {
    // reqId 非数
    expect(parseCadToPanel(JSON.stringify({ cmd: 'pick', reqId: 'x', count: 2 }))).toBeNull()
    // provider 非法枚举
    expect(parseCadToPanel(JSON.stringify({ cmd: 'source', provider: 'google' }))).toBeNull()
    // bbox 缺字段
    expect(parseCadToPanel(JSON.stringify({ cmd: 'compose', reqId: 1, bbox: { west: 0 }, widthPx: 1 }))).toBeNull()
    // search kw 非字符串
    expect(parseCadToPanel(JSON.stringify({ cmd: 'search', reqId: 1, kw: 42 }))).toBeNull()
  })
  it('非 JSON 字符串 → null', () => {
    expect(parseCadToPanel('not json{{{')).toBeNull()
  })
  it('null/undefined → null', () => {
    expect(parseCadToPanel(null)).toBeNull()
    expect(parseCadToPanel(undefined)).toBeNull()
  })
})

describe('postToCad — window.chrome.webview 缺失时 no-op', () => {
  let savedWindow: unknown
  beforeEach(() => {
    savedWindow = (globalThis as { window?: unknown }).window
    // 确保无 webview
    delete (globalThis as { window?: unknown }).window
  })
  afterEach(() => {
    if (savedWindow !== undefined) (globalThis as { window?: unknown }).window = savedWindow
    else delete (globalThis as { window?: unknown }).window
  })
  it('不抛异常', () => {
    expect(() => postToCad({ ev: 'ready' })).not.toThrow()
    expect(() => postToCad({ ev: 'pick-result', reqId: 1, lat: 28, lng: 120 })).not.toThrow()
  })
})

describe('postToCad — webview 存在时发 JSON', () => {
  let posted: string[] = []
  let savedWindow: unknown
  beforeEach(() => {
    posted = []
    savedWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      chrome: { webview: { postMessage: (s: string) => posted.push(s) } },
    }
  })
  afterEach(() => {
    if (savedWindow !== undefined) (globalThis as { window?: unknown }).window = savedWindow
    else delete (globalThis as { window?: unknown }).window
  })
  it('序列化并 postMessage', () => {
    postToCad({ ev: 'ready' })
    expect(posted).toHaveLength(1)
    expect(JSON.parse(posted[0])).toEqual({ ev: 'ready' })
  })
})

describe('onCadMessage — 收到合法消息调用 handler，非法丢弃', () => {
  let listeners: ((e: { data: unknown }) => void)[] = []
  let savedWindow: unknown
  beforeEach(() => {
    listeners = []
    savedWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      chrome: {
        webview: {
          addEventListener: (_type: string, fn: (e: { data: unknown }) => void) => listeners.push(fn),
          postMessage: () => {},
        },
      },
    }
  })
  afterEach(() => {
    if (savedWindow !== undefined) (globalThis as { window?: unknown }).window = savedWindow
    else delete (globalThis as { window?: unknown }).window
  })
  it('合法消息触发 handler，非法消息被丢弃', () => {
    const got: CadToPanel[] = []
    onCadMessage((m) => got.push(m))
    // 触发监听器（模拟 WebView2 来信）
    for (const fn of listeners) fn({ data: JSON.stringify({ cmd: 'toast', text: ' hi ' }) })
    for (const fn of listeners) fn({ data: JSON.stringify({ cmd: 'bogus' }) })
    expect(got).toEqual([{ cmd: 'toast', text: ' hi ' }])
  })
  it('无 webview 时不抛', () => {
    delete (globalThis as { window?: unknown }).window
    expect(() => onCadMessage(() => {})).not.toThrow()
  })
})
