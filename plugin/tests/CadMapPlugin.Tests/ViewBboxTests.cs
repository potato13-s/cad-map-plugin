using System;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // ViewBbox 视口→图纸 bbox 纯数学契约测试（需求 B 任务 B1）。
    // 语义：半宽=宽/2×1.25、半高=高/2×1.25（外扩 25% 留边）；
    // 非法输入（任一非有限数，或宽/高 ≤ 0）抛中文 ArgumentException「视口范围非法：宽/高须为正的有限数。」
    public class ViewBboxTests
    {
        [Fact]
        public void Compute_正常值_外扩25()
        {
            var (west, south, east, north) = ViewBbox.Compute(100, 100, 200, 100);
            Assert.Equal(-25.0, west, 9);
            Assert.Equal(37.5, south, 9);
            Assert.Equal(225.0, east, 9);
            Assert.Equal(162.5, north, 9);
        }

        [Fact]
        public void Compute_负坐标中心_正常计算()
        {
            // 图纸坐标可为负（定位原点不在 (0,0) 时常见）——中心无正负限制
            var (west, south, east, north) = ViewBbox.Compute(-500, -300, 100, 50);
            Assert.Equal(-562.5, west, 9);
            Assert.Equal(-331.25, south, 9);
            Assert.Equal(-437.5, east, 9);
            Assert.Equal(-268.75, north, 9);
        }

        [Fact]
        public void Compute_零宽_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => ViewBbox.Compute(0, 0, 0, 100));
            Assert.Contains("视口范围非法", ex.Message);
        }

        [Fact]
        public void Compute_零高_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => ViewBbox.Compute(0, 0, 100, 0));
            Assert.Contains("视口范围非法", ex.Message);
        }

        [Fact]
        public void Compute_负高_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => ViewBbox.Compute(0, 0, 100, -5));
            Assert.Contains("视口范围非法", ex.Message);
        }

        [Fact]
        public void Compute_NaN_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => ViewBbox.Compute(double.NaN, 0, 100, 100));
            Assert.Contains("视口范围非法", ex.Message);
        }

        [Fact]
        public void Compute_无穷_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => ViewBbox.Compute(0, 0, double.PositiveInfinity, 100));
            Assert.Contains("视口范围非法", ex.Message);
        }

        // ---- R5 旋转感知（ComputeRotated）：视图 twist 下 AABB 半宽=|hw·cos|+|hh·sin|、半高=|hw·sin|+|hh·cos| ----

        [Fact]
        public void ComputeRotated_twist零_与Compute恒等()
        {
            var a = ViewBbox.Compute(100, 100, 200, 100);
            var b = ViewBbox.ComputeRotated(100, 100, 200, 100, 0);
            Assert.Equal(a, b);
        }

        [Fact]
        public void ComputeRotated_twist90_宽高互换()
        {
            // 旋转 90°：旋转矩形 AABB 半宽=hh、半高=hw（halfW=125、halfH=62.5）
            var (west, south, east, north) = ViewBbox.ComputeRotated(100, 100, 200, 100, Math.PI / 2);
            Assert.Equal(37.5, west, 9);
            Assert.Equal(-25.0, south, 9);
            Assert.Equal(162.5, east, 9);
            Assert.Equal(225.0, north, 9);
        }

        [Fact]
        public void ComputeRotated_twist45_两半轴相等且中心不变()
        {
            var (west, south, east, north) = ViewBbox.ComputeRotated(100, 100, 200, 100, Math.PI / 4);
            double ex = east - 100.0, ey = north - 100.0;
            Assert.Equal(ex, ey, 9);
            Assert.Equal(100.0, (west + east) / 2, 9); // 旋转绕视口中心：AABB 中心恒=视口中心
            Assert.Equal(100.0, (south + north) / 2, 9);
        }

        [Fact]
        public void ComputeRotated_twistNaN_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => ViewBbox.ComputeRotated(0, 0, 100, 100, double.NaN));
            Assert.Contains("视口范围非法", ex.Message);
        }
    }
}
