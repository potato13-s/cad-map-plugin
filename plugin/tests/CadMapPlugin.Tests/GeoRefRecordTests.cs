using System;
using Xunit;

namespace CadMapPlugin.Tests
{
    /// <summary>
    /// GeoRefRecord：NOD 持久化的序列化 DTO（T5 设计变更：1 点模式，4 个原点值 x0,y0 ↔ lat0,lng0；
    /// 比例恒 1 单位=1 米，行业约定给定、不入库）。
    /// 契约：ToJson/TryParse 往返一致；坏输入（空/非 JSON/缺字段/错类型）→ null；ToGeoRef 经 FromOrigin 重建。
    /// </summary>
    public class GeoRefRecordTests
    {
        private static GeoRefRecord Sample() => new GeoRefRecord
        {
            X0 = 100.0, Y0 = 200.0, Lat0 = 28.0, Lng0 = 120.7,
        };

        [Fact]
        public void 往返一致_四字段全等()
        {
            var r = Sample();
            var json = r.ToJson();
            var back = GeoRefRecord.TryParse(json);
            Assert.NotNull(back);
            Assert.Equal(r.X0, back.X0);
            Assert.Equal(r.Y0, back.Y0);
            Assert.Equal(r.Lat0, back.Lat0);
            Assert.Equal(r.Lng0, back.Lng0);
        }

        [Fact]
        public void ToGeoRef_原点命中()
        {
            var r = Sample();
            var geo = r.ToGeoRef();
            var p = geo.ToGeo(r.X0, r.Y0);
            Assert.Equal(r.Lat0, p.Lat, 9);
            Assert.Equal(r.Lng0, p.Lng, 9);
        }

        [Theory]
        [InlineData("")]
        [InlineData("   ")]
        [InlineData(null)]
        [InlineData("{bad")]
        [InlineData("[1,2]")]
        [InlineData("null")]
        [InlineData("\"x\"")]
        [InlineData("{}")]
        [InlineData("{\"x0\":0}")]
        public void 坏输入_解析返回null(string json)
        {
            Assert.Null(GeoRefRecord.TryParse(json));
        }

        [Fact]
        public void 错类型字段_解析返回null()
        {
            var json = "{\"x0\":\"abc\",\"y0\":0,\"lat0\":0,\"lng0\":0}";
            Assert.Null(GeoRefRecord.TryParse(json));
        }
    }
}