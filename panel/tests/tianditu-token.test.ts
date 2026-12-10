import { describe, expect, it } from 'vitest'
import { setTiandituToken, getTiandituToken } from '../src/tianditu-token'
import { TIANDITU_TOKEN as BUILTIN } from '../src/synced/config'
import { tiandituProvider } from '../src/synced/composite'
import { DEFAULT_SETTINGS } from '../src/panel-settings'

// R6 开源易用性：天地图 token 运行时覆盖——同步模块经 vite alias 取 live binding；留空回退内置。

describe('tianditu-token 覆盖层', () => {
  it('缺省=内置值', () => {
    setTiandituToken('')
    expect(getTiandituToken()).toBe(BUILTIN)
  })
  it('录入后 live 生效：同步合成侧 URL 带新 token', () => {
    setTiandituToken('abc123')
    expect(getTiandituToken()).toBe('abc123')
    const p = tiandituProvider()
    const url = p.tileUrl(1, 2, 3)
    expect(url).toContain('tk=abc123')
    setTiandituToken('') // 还原，防串测试
  })
  it('空白串回退内置', () => {
    setTiandituToken('   ')
    expect(getTiandituToken()).toBe(BUILTIN)
  })
})

describe('panel-settings 新缺省（R6 开箱即用）', () => {
  it('缺省源=高德卫星（免 Key）', () => {
    expect(DEFAULT_SETTINGS.provider).toBe('amap-tiles')
  })
  it('tiandituToken 缺省空串', () => {
    expect(DEFAULT_SETTINGS.tiandituToken).toBe('')
  })
})