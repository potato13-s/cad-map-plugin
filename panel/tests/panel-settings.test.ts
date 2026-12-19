import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { sanitize, loadSettings, saveSettings, DEFAULT_SETTINGS, type PanelSettings } from '../src/panel-settings'

// 面板设置：sanitize 纯校验 + localStorage 往返。键 cmp.panel（计划 T3）。
describe('sanitize — R2 新字段（styleId / customSources / custom provider）', () => {
  const GOOD_SOURCE = { name: '我的源', base: 'https://t/{z}/{x}/{y}.png', coord: 'wgs84' }

  it('styleId 非字符串 → 空串；字符串保留', () => {
    expect(sanitize({ styleId: 123 }).styleId).toBe('')
    expect(sanitize({ styleId: null }).styleId).toBe('')
    expect(sanitize({ styleId: 'abc123' }).styleId).toBe('abc123')
  })

  it('customSources 合法条目保留、坏条目剔除', () => {
    const s = sanitize({
      customSources: [
        GOOD_SOURCE,
        { name: '', base: 'https://t/{z}/{x}/{y}.png', coord: 'wgs84' }, // name 空 → 剔除
        { name: 'b', base: 'https://t/no-placeholders', coord: 'wgs84' }, // 缺 {x}{y}{z} → 剔除
        { name: 'c', base: 'https://t/{z}/{x}/{y}.png', coord: 'bogus' }, // coord 非法 → 剔除
        'nope', // 非对象 → 剔除
      ],
    })
    expect(s.customSources).toEqual([GOOD_SOURCE])
  })

  it('customSources 非数组 → 空数组；annotation/flipY/annoFlipY 透传', () => {
    expect(sanitize({ customSources: 'nope' }).customSources).toEqual([])
    const full = { name: 'n', base: 'https://t/{z}/{x}/{y}.png', annotation: 'https://a/{z}/{x}/{y}.png', coord: 'gcj02', flipY: true, annoFlipY: false }
    expect(sanitize({ customSources: [full] }).customSources).toEqual([full])
  })

  it('provider=custom:<name> 有对应源 → 保留；无对应源 → 回退缺省源', () => {
    expect(sanitize({ provider: 'custom:我的源', customSources: [GOOD_SOURCE] }).provider).toBe('custom:我的源')
    expect(sanitize({ provider: 'custom:没有', customSources: [GOOD_SOURCE] }).provider).toBe('amap-tiles')
  })

  it('DEFAULT_SETTINGS 含新字段缺省', () => {
    expect(DEFAULT_SETTINGS.styleId).toBe('')
    expect(DEFAULT_SETTINGS.customSources).toEqual([])
    expect(DEFAULT_SETTINGS.tileConcurrency).toBe(24)
  })

  it('tileConcurrency 非数字回退 24、越界钳制到 1–256、小数取整', () => {
    expect(sanitize({ tileConcurrency: 'x' }).tileConcurrency).toBe(24)
    expect(sanitize({ tileConcurrency: NaN }).tileConcurrency).toBe(24)
    expect(sanitize({ tileConcurrency: 0 }).tileConcurrency).toBe(1)
    expect(sanitize({ tileConcurrency: -5 }).tileConcurrency).toBe(1)
    expect(sanitize({ tileConcurrency: 999 }).tileConcurrency).toBe(256)
    expect(sanitize({ tileConcurrency: 33.6 }).tileConcurrency).toBe(34)
    expect(sanitize({ tileConcurrency: 48 }).tileConcurrency).toBe(48)
  })
})

describe('loadSettings / saveSettings — R2 新字段往返', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    ;(globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    }
  })
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage
  })

  it('styleId/customSources 保存后读回一致', () => {
    const s: PanelSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'custom:我的源',
      styleId: 'abc',
      tileConcurrency: 64,
      customSources: [{ name: '我的源', base: 'https://t/{z}/{x}/{y}.png', coord: 'wgs84' }],
    }
    saveSettings(s)
    expect(loadSettings()).toEqual(s)
  })
})
function installLocalStorageMock(): Map<string, string> {
  const store = new Map<string, string>()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  }
  return store
}
function removeLocalStorageMock(): void {
  delete (globalThis as { localStorage?: unknown }).localStorage
}

describe('sanitize', () => {
  it('null → 缺省', () => {
    expect(sanitize(null)).toEqual(DEFAULT_SETTINGS)
  })
  it('旋转归一 0–359', () => {
    expect(sanitize({ provider: 'tianditu', rotationDeg: 370 }).rotationDeg).toBe(10)
    expect(sanitize({ provider: 'tianditu', rotationDeg: -10 }).rotationDeg).toBe(350)
    expect(sanitize({ provider: 'tianditu', rotationDeg: 'x' }).rotationDeg).toBe(0)
  })
  it('zoomLock 越界 → null', () => {
    expect(sanitize({ provider: 'tianditu', zoomLock: 25 }).zoomLock).toBeNull()
    expect(sanitize({ provider: 'tianditu', zoomLock: 0 }).zoomLock).toBeNull()
  })
  it('zoomLock 范围内保留', () => {
    expect(sanitize({ provider: 'tianditu', zoomLock: 10 }).zoomLock).toBe(10)
    expect(sanitize({ provider: 'amap', zoomLock: 20 }).zoomLock).toBe(20)
  })
  it('非法 provider → 缺省', () => {
    expect(sanitize({ provider: 'bogus' }).provider).toBe('amap-tiles')
  })
  it('非字符串 Key → 空串', () => {
    expect(sanitize({ amapKey: 123 }).amapKey).toBe('')
    expect(sanitize({ searchKey: null }).searchKey).toBe('')
  })
})

describe('loadSettings / saveSettings', () => {
  beforeEach(installLocalStorageMock)
  afterEach(removeLocalStorageMock)

  it('空存储 → 缺省', () => {
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
  })
  it('保存后读回一致', () => {
    const s: PanelSettings = {
      ...DEFAULT_SETTINGS,
      provider: 'amap',
      amapKey: 'k',
      amapJscode: 'j',
      searchKey: 's',
      rotationDeg: 90,
      zoomLock: 15,
    }
    saveSettings(s)
    expect(loadSettings()).toEqual(s)
  })
  it('存储被写坏 → sanitize 兜底为缺省/合法值', () => {
    ;(globalThis as { localStorage: Storage }).localStorage.setItem('cmp.panel', '{bad json')
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS)
  })
})
