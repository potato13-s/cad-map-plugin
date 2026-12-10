using System.Collections.Generic;
using System.Linq;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // R2 块①：工具栏层级下拉的可用层级，按当前源决定——与面板 zoom-lock.ts levelsFor 同口径
    // （amap [3,20]、天地图/高德瓦片/自定义源 [1,18]）。纯函数，离线可测。
    public class ZoomLevelsTests
    {
        [Fact]
        public void amap_层级为_3到20()
        {
            var levels = ZoomLevels.ForProvider("amap");
            Assert.Equal(Enumerable.Range(3, 18).ToArray(), levels);
        }

        [Theory]
        [InlineData("tianditu")]
        [InlineData("amap-tiles")]
        [InlineData("custom:我的源")]
        [InlineData("")]
        [InlineData(null)]
        public void 其余源_层级为_1到18(string provider)
        {
            var levels = ZoomLevels.ForProvider(provider);
            Assert.Equal(Enumerable.Range(1, 18).ToArray(), levels);
        }

        [Fact]
        public void 大小写不敏感_amap()
        {
            Assert.Equal(Enumerable.Range(3, 18).ToArray(), ZoomLevels.ForProvider("AMAP"));
        }

        // ---- R3 ⑥：图纸视口高度 ↔ 地图层级（y 轴瓦片数 ≤16 判据，与下拉反解同公式）----

        [Theory]
        [InlineData(1)]
        [InlineData(8)]
        [InlineData(15)]
        [InlineData(18)]
        public void 层级反解往返一致(int level)
        {
            foreach (double lat in new[] { 0.0, 27.8, -33.9 })
            {
                double h = ZoomLevels.HeightForLevel(level, lat);
                Assert.Equal(level, ZoomLevels.LevelFromViewHeight(h, lat));
            }
        }

        [Fact]
        public void 高度越大层级越低_单调()
        {
            int prev = 18;
            double h = ZoomLevels.HeightForLevel(1, 27.8);
            for (int z = 1; z <= 18; z++)
            {
                int lh = ZoomLevels.LevelFromViewHeight(h, 27.8);
                Assert.True(lh <= prev);
                prev = lh;
                h *= 2;
            }
        }

        [Fact]
        public void 越界钳制_1到18()
        {
            Assert.Equal(18, ZoomLevels.LevelFromViewHeight(1.0, 27.8)); // 极小高度→顶格
            Assert.Equal(1, ZoomLevels.LevelFromViewHeight(1e12, 27.8)); // 极大高度→底格
        }

        [Fact]
        public void 高度恒正_纬度余弦生效()
        {
            Assert.True(ZoomLevels.HeightForLevel(10, 27.8) > 0);
            // 赤道 cos=1 最高；高纬 cos 小 → 同层级高度更小
            Assert.True(ZoomLevels.HeightForLevel(10, 0.0) > ZoomLevels.HeightForLevel(10, 60.0));
        }

        // ---- R4 校准：连续层级读数（一位小数，滚轮每格可见变化）----

        [Theory]
        [InlineData(0.0)]
        [InlineData(27.8)]
        [InlineData(-33.9)]
        public void 连续层级_反解往返恒为整数(double lat)
        {
            double h12 = ZoomLevels.HeightForLevel(12, lat);
            Assert.Equal(12.0, ZoomLevels.LevelContinuousFromViewHeight(h12, lat), 6);
            Assert.Equal(13.0, ZoomLevels.LevelContinuousFromViewHeight(h12 / 2.0, lat), 6);
            Assert.Equal(11.0, ZoomLevels.LevelContinuousFromViewHeight(h12 * 2.0, lat), 6);
        }

        [Fact]
        public void 连续层级_钳制与非法输入()
        {
            Assert.Equal(18.0, ZoomLevels.LevelContinuousFromViewHeight(1e-9, 27.8), 6);   // 极小高度→顶格
            Assert.Equal(1.0, ZoomLevels.LevelContinuousFromViewHeight(1e12, 27.8), 6);    // 极大高度→底格
            Assert.Equal(1.0, ZoomLevels.LevelContinuousFromViewHeight(double.NaN, 27.8), 6);
            Assert.Equal(1.0, ZoomLevels.LevelContinuousFromViewHeight(0.0, 27.8), 6);
        }
    }
}