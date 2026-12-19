import { test, expect } from 'vitest'
import { boundsOf, chooseZoom, gcj02ToWgs84, haversine, isInChina, metersPerPixel, planar, tileRange, unproject, wgs84ToGcj02 } from '../../src/synced/geo'

test('haversine 纬度1°≈111km', () => {
  const d = haversine({ lat: 0, lng: 0 }, { lat: 1, lng: 0 });
  expect(d).toBeGreaterThan(110_000);
  expect(d).toBeLessThan(112_000);
});
test('planar/unproject 往返一致', () => {
  const c = { lat: 28.0, lng: 120.7 };
  const p = { lat: 28.001, lng: 120.701 };
  const r = unproject(c, planar(c, p));
  expect(r.lat).toBeCloseTo(p.lat, 6);
  expect(r.lng).toBeCloseTo(p.lng, 6);
});
test('metersPerPixel 赤道 z0≈156543', () => {
  expect(metersPerPixel(0, 0)).toBeCloseTo(156543.03, -2);
});
test('chooseZoom 限制单维瓦片数', () => {
  const z = chooseZoom({ lat: 28, lng: 120.7 }, 10_000, 16);
  const r = tileRange({ lat: 28, lng: 120.7 }, 10_000, z);
  expect(r.maxTileX - r.minTileX + 1).toBeLessThanOrEqual(16);
});
test('isInChina 判定', () => {
  expect(isInChina({ lat: 28, lng: 120.7 })).toBe(true);
  expect(isInChina({ lat: 35.6, lng: 139.7 })).toBe(false);
});
test('wgs84ToGcj02 偏移量级合理（温州约 300-600m）', () => {
  const w = wgs84ToGcj02({ lat: 28, lng: 120.7 });
  expect(Math.abs(w.lat - 28)).toBeGreaterThan(0.001);
  expect(Math.abs(w.lat - 28)).toBeLessThan(0.01);
  expect(Math.abs(w.lng - 120.7)).toBeGreaterThan(0.001);
  expect(Math.abs(w.lng - 120.7)).toBeLessThan(0.01);
});
test('gcj02ToWgs84(wgs84ToGcj02(p)) ≈ p', () => {
  const p = { lat: 28.001, lng: 120.701 };
  const r = gcj02ToWgs84(wgs84ToGcj02(p));
  expect(r.lat).toBeCloseTo(p.lat, 5);
  expect(r.lng).toBeCloseTo(p.lng, 5);
});
test('境外点原样返回', () => {
  const tokyo = { lat: 35.6, lng: 139.7 };
  expect(wgs84ToGcj02(tokyo)).toEqual(tokyo);
  expect(gcj02ToWgs84(tokyo)).toEqual(tokyo);
});
test('boundsOf 取 min/max', () => {
  const b = boundsOf([
    { lat: 28.0, lng: 120.7 },
    { lat: 28.1, lng: 120.6 },
    { lat: 27.9, lng: 120.8 },
  ]);
  expect(b.minLat).toBeCloseTo(27.9);
  expect(b.maxLat).toBeCloseTo(28.1);
  expect(b.minLng).toBeCloseTo(120.6);
  expect(b.maxLng).toBeCloseTo(120.8);
});
test('boundsOf 单点 min==max', () => {
  const b = boundsOf([{ lat: 30, lng: 120 }]);
  expect(b.minLat).toBe(30);
  expect(b.maxLat).toBe(30);
  expect(b.minLng).toBe(120);
  expect(b.maxLng).toBe(120);
});
test('boundsOf 空数组抛错', () => {
  expect(() => boundsOf([])).toThrow();
});
