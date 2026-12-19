import { describe, expect, it } from 'vitest'
import { parseLatLngInput } from '../src/coord-input'

// 经纬度直跳输入解析（R2 块②）：'39.9,116.4' 形态 → {lat,lng}；其余 → null（走地址搜索）。
// 规则：trim、半角/全角逗号、恰两段、均有限数；先按 (lat,lng) 序校验（|lat|≤90、|lng|≤180），
// 不合法再按 (lng,lat) 序重试；两序皆合法取 (lat,lng)（用户自然序）。坐标原样使用、不做坐标系转换。
describe('parseLatLngInput — 合法坐标', () => {
  it('纬度在前（用户自然序）', () => {
    expect(parseLatLngInput('39.9,116.4')).toEqual({ lat: 39.9, lng: 116.4 })
  })
  it('经度在前（首值 >90 作纬度非法 → 换序重试成功）', () => {
    expect(parseLatLngInput('116.4,39.9')).toEqual({ lat: 39.9, lng: 116.4 })
  })
  it('全角逗号', () => {
    expect(parseLatLngInput('39.9，116.4')).toEqual({ lat: 39.9, lng: 116.4 })
  })
  it('两侧与段间空白容忍', () => {
    expect(parseLatLngInput('  39.9 ,  116.4  ')).toEqual({ lat: 39.9, lng: 116.4 })
  })
  it('负坐标（南纬/西经）', () => {
    expect(parseLatLngInput('-33.87,-151.21')).toEqual({ lat: -33.87, lng: -151.21 })
  })
  it('边界值：|lat|=90、|lng|=180 合法', () => {
    expect(parseLatLngInput('90,0')).toEqual({ lat: 90, lng: 0 })
    expect(parseLatLngInput('0,180')).toEqual({ lat: 0, lng: 180 })
  })
  it('两序皆合法时取 (lat,lng) 序', () => {
    expect(parseLatLngInput('10,20')).toEqual({ lat: 10, lng: 20 })
  })
  it('整数无小数点', () => {
    expect(parseLatLngInput('39,116')).toEqual({ lat: 39, lng: 116 })
  })
})

describe('parseLatLngInput — 非法形态返回 null', () => {
  it('空串/纯空白', () => {
    expect(parseLatLngInput('')).toBeNull()
    expect(parseLatLngInput('   ')).toBeNull()
  })
  it('单段（不是坐标形态 → 走地址搜索）', () => {
    expect(parseLatLngInput('39.9')).toBeNull()
    expect(parseLatLngInput('北京市朝阳区')).toBeNull()
  })
  it('空格分隔（表格粘贴常见形态，经度在前）', () => {
    expect(parseLatLngInput('120.777030 27.848431')).toEqual({ lat: 27.848431, lng: 120.777030 })
  })
  it('制表符分隔（表格粘贴）', () => {
    expect(parseLatLngInput('120.778623\t27.851429')).toEqual({ lat: 27.851429, lng: 120.778623 })
  })
  it('多空格/混合分隔', () => {
    expect(parseLatLngInput('27.848431   120.777030')).toEqual({ lat: 27.848431, lng: 120.777030 })
  })
  it('三段以上', () => {
    expect(parseLatLngInput('1,2,3')).toBeNull()
    expect(parseLatLngInput('1 2 3')).toBeNull()
  })
  it('非数字段', () => {
    expect(parseLatLngInput('abc,def')).toBeNull()
    expect(parseLatLngInput('NaN,5')).toBeNull()
    expect(parseLatLngInput('Infinity,5')).toBeNull()
  })
  it('空段（尾随/前导逗号）', () => {
    expect(parseLatLngInput('39.9,')).toBeNull()
    expect(parseLatLngInput(',116.4')).toBeNull()
  })
  it('相邻逗号合并为单分隔符（宽容表格粘贴）', () => {
    expect(parseLatLngInput('39.9,,116.4')).toEqual({ lat: 39.9, lng: 116.4 })
  })
  it('两序皆越界', () => {
    expect(parseLatLngInput('100,200')).toBeNull()
    expect(parseLatLngInput('0,181')).toBeNull()
    expect(parseLatLngInput('91,0')).not.toBeNull() // 换序后 lat=0,lng=91 合法
  })
  it('分号分隔不支持', () => {
    expect(parseLatLngInput('39.9;116.4')).toBeNull()
  })
  it('null/undefined 输入不抛', () => {
    expect(parseLatLngInput(null as unknown as string)).toBeNull()
    expect(parseLatLngInput(undefined as unknown as string)).toBeNull()
  })
})