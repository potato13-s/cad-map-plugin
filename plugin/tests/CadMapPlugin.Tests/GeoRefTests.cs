using System;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // GeoRef 定位纯数学的契约测试（T5 设计变更：1 点模式）。
    // 行业约定：图纸 1 单位 = 1 地面米、恒北朝上（x→东、y→北），与 CAD 单位设置（INSUNITS）无关。
    // 球面换算约定：1° 纬 = R·π/180 米；1° 经 = R·cos(纬度)·π/180 米（R=6371008.8，与旧项目 geo.ts 一致）。
    public class GeoRefTests
    {
        private const double R = 6_371_008.8;
        private static double MetersPerDegLat => R * Math.PI / 180.0;

        // 映射夹具：图纸原点 (0,0) ↔ 地理原点 (28, 120.7)
        private static GeoRef WenzhouRef() => GeoRef.FromOrigin(0, 0, new GeoPoint(28.0, 120.7));

        [Fact]
        public void FromOrigin_原点命中_图纸原点到地理原点()
        {
            var g0 = new GeoPoint(28.0, 120.7);
            var r = GeoRef.FromOrigin(123.0, 456.0, g0);
            var p = r.ToGeo(123.0, 456.0);
            Assert.Equal(g0.Lat, p.Lat, 12);
            Assert.Equal(g0.Lng, p.Lng, 12);
        }

        [Fact]
        public void FromOrigin_往返_图纸到地理再回来()
        {
            var r = WenzhouRef();
            // 任取图纸点 → ToGeo → ToDrawing 应回到原点（线性互逆，容差 1e-9；含负坐标）
            foreach (var (x, y) in new[] { (0.0, 0.0), (500.0, 300.0), (-1000.0, 2500.0), (123.0, 456.0) })
            {
                var gp = r.ToGeo(x, y);
                var (bx, by) = r.ToDrawing(gp);
                Assert.True(Math.Abs(bx - x) < 1e-9, $"x 往返失败：{bx} != {x}");
                Assert.True(Math.Abs(by - y) < 1e-9, $"y 往返失败：{by} != {y}");
            }
        }

        [Fact]
        public void 约定_北向1000单位_纬度增量恰为1000米对应的度()
        {
            // y+ 为北：1000 图纸单位 = 1000 地面米 → 纬度增量 = 1000 / (R·π/180) 度（球面约定，精确线性）
            var r = WenzhouRef();
            var p = r.ToGeo(0, 1000);
            Assert.Equal(1000.0 / MetersPerDegLat, p.Lat - 28.0, 12);
        }

        [Fact]
        public void 约定_东向1000单位_经度增量按原点纬度余弦折算()
        {
            // x+ 为东：1000 图纸单位 = 1000 地面米 → 经度增量 = 1000 / (R·cos(28°)·π/180) 度
            var r = WenzhouRef();
            var p = r.ToGeo(1000, 0);
            double expected = 1000.0 / (R * Math.Cos(28.0 * Math.PI / 180.0) * Math.PI / 180.0);
            Assert.Equal(expected, p.Lng - 120.7, 12);
        }

        [Fact]
        public void 北朝上_x东y北_四方向正确()
        {
            var r = WenzhouRef();
            Assert.True(r.ToGeo(0, 10).Lat > 28.0, "y+ 应为北");
            Assert.True(r.ToGeo(0, -10).Lat < 28.0, "y- 应为南");
            Assert.True(r.ToGeo(10, 0).Lng > 120.7, "x+ 应为东");
            Assert.True(r.ToGeo(-10, 0).Lng < 120.7, "x- 应为西");
        }

        [Theory]
        [InlineData(90.0, 0.0)]
        [InlineData(-90.0, 0.0)]
        [InlineData(double.NaN, 0.0)]
        [InlineData(28.0, double.NaN)]
        public void 非法地理坐标抛中文错(double lat, double lng)
        {
            var ex = Assert.Throws<ArgumentException>(
                () => GeoRef.FromOrigin(0, 0, new GeoPoint(lat, lng)));
            Assert.Contains("定位", ex.Message);
        }

        [Theory]
        [InlineData(true, false)]
        [InlineData(false, true)]
        [InlineData(true, true)]
        public void 非法图纸原点抛中文错(bool nanX, bool nanY)
        {
            var ex = Assert.Throws<ArgumentException>(
                () => GeoRef.FromOrigin(nanX ? double.NaN : 0.0, nanY ? double.NaN : 0.0, new GeoPoint(28.0, 120.7)));
            Assert.Contains("定位", ex.Message);
        }

        [Fact]
        public void ToGeoBox_四角换算正确()
        {
            var r = WenzhouRef();
            var box = r.ToGeoBox(0, 0, 1000, 1000);
            Assert.Equal(28.0, box.MinLat, 9);
            Assert.Equal(28.0 + 1000.0 / MetersPerDegLat, box.MaxLat, 9);
            Assert.Equal(120.7, box.MinLng, 9);
            Assert.Equal(120.7 + 1000.0 / (R * Math.Cos(28.0 * Math.PI / 180.0) * Math.PI / 180.0), box.MaxLng, 9);
        }

        [Fact]
        public void ToDrawing_地理点反算图纸坐标()
        {
            var r = WenzhouRef();
            // 原点以北 1000 单位（=1000 米）对应的地理点，应反算回 (0,1000)
            double latNorth = 28.0 + 1000.0 / MetersPerDegLat;
            var (x, y) = r.ToDrawing(new GeoPoint(latNorth, 120.7));
            Assert.True(Math.Abs(x) < 1e-9, $"x={x}");
            Assert.True(Math.Abs(y - 1000.0) < 1e-9, $"y={y}");
        }
    }
}