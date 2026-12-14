using System;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    /// <summary>
    /// Screenshot：截图文件命名/存盘路径/dataURL 解码（T6 MAPSHOT）。
    /// 纯逻辑可单测：BuildFileName/BuildSavePath 命名、DecodeJpeg base64 解码守卫、ScalePerPixel 缩放语义；
    /// SavePath/RasterInsert 依赖 AcDb 运行时，真机门 3 验证。
    /// </summary>
    public class ScreenshotTests
    {
        [Fact]
        public void BuildFileName_命名格式_图纸名加时间戳()
        {
            var name = Screenshot.BuildFileName("线路图", new DateTime(2026, 12, 8, 10, 30, 45));
            Assert.Equal("线路图_截图_20261208_103045.jpg", name);
        }

        [Fact]
        public void BuildFileName_时间戳格式_yyyyMMdd_HHmmss()
        {
            var name = Screenshot.BuildFileName("A", new DateTime(2026, 1, 2, 3, 4, 5));
            Assert.Equal("A_截图_20260102_030405.jpg", name);
        }

        [Fact]
        public void BuildSavePath_与DWG同目录()
        {
            var p = Screenshot.BuildSavePath(@"C:\dwg\线路图.dwg", new DateTime(2026, 12, 8, 10, 30, 45));
            Assert.Equal(@"C:\dwg\线路图_截图_20261208_103045.jpg", p);
        }

        [Theory]
        [InlineData("")]
        [InlineData(null)]
        public void BuildSavePath_未保存图纸_抛中文错(string filename)
        {
            Assert.Throws<ArgumentException>(() => Screenshot.BuildSavePath(filename, DateTime.Now));
        }

        [Fact]
        public void DecodeJpeg_合法dataUrl_返回原字节()
        {
            var bytes = new byte[] { 0xFF, 0xD8, 0xFF, 0x00, 0x7F };
            var decoded = Screenshot.DecodeJpeg("data:image/jpeg;base64," + Convert.ToBase64String(bytes));
            Assert.Equal(bytes, decoded);
        }

        [Theory]
        [InlineData("")]
        [InlineData(null)]
        [InlineData("not-a-data-url")]
        [InlineData("data:image/jpeg;base64,!!!非法base64!!!")]
        public void DecodeJpeg_坏输入_抛中文错(string dataUrl)
        {
            Assert.Throws<ArgumentException>(() => Screenshot.DecodeJpeg(dataUrl));
        }

        [Fact]
        public void ScalePerPixel_图纸单位每像素()
        {
            var (sx, sy) = Screenshot.ScalePerPixel(100.0, 50.0, 2048, 1024);
            Assert.Equal(100.0 / 2048, sx, 12);
            Assert.Equal(50.0 / 1024, sy, 12);
        }

        [Theory]
        [InlineData(0)]
        [InlineData(-1)]
        public void ScalePerPixel_像素尺寸非法_抛中文错(int px)
        {
            Assert.Throws<ArgumentException>(() => Screenshot.ScalePerPixel(100.0, 50.0, px, 1024));
        }
    }
}
