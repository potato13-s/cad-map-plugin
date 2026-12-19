using System;
using System.IO;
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

        // ---------- R7 截图落点：临时目录判定与记忆回退 ----------

        [Theory]
        [InlineData("")]
        [InlineData(null)]
        [InlineData("   ")]
        public void IsUsableDirectory_空或空白_false(string dir)
        {
            Assert.False(Screenshot.IsUsableDirectory(dir));
        }

        [Fact]
        public void IsUsableDirectory_普通绝对目录_true()
        {
            Assert.True(Screenshot.IsUsableDirectory(@"C:\dwg\项目A"));
        }

        [Fact]
        public void IsUsableDirectory_相对路径_false()
        {
            Assert.False(Screenshot.IsUsableDirectory(@"dwg\子目录"));
            Assert.False(Screenshot.IsUsableDirectory("."));
        }

        [Fact]
        public void IsUsableDirectory_系统临时目录根_false()
        {
            Assert.False(Screenshot.IsUsableDirectory(Path.GetTempPath()));
        }

        [Fact]
        public void IsUsableDirectory_临时目录子目录_false()
        {
            Assert.False(Screenshot.IsUsableDirectory(Path.Combine(Path.GetTempPath(), "CadMapPlugin", "123")));
        }

        [Fact]
        public void IsUsableDirectory_临时目录大小写不同_false()
        {
            Assert.False(Screenshot.IsUsableDirectory(Path.GetTempPath().ToUpperInvariant()));
        }

        [Fact]
        public void IsUsableDirectory_带尾分隔符的普通目录_true()
        {
            Assert.True(Screenshot.IsUsableDirectory(@"C:\dwg\项目A\"));
        }

        [Fact]
        public void TryResolveTarget_Filename正常_不回退()
        {
            var ok = Screenshot.TryResolveTarget(@"C:\dwg\厂区.dwg", null, out var t, out var fallback);
            Assert.True(ok);
            Assert.False(fallback);
            Assert.Equal(@"C:\dwg", t.Directory);
            Assert.Equal("厂区", t.BaseName);
        }

        [Fact]
        public void TryResolveTarget_Filename为空_用记忆目录()
        {
            var mem = new Screenshot.Target { Directory = @"C:\dwg", BaseName = "厂区" };
            var ok = Screenshot.TryResolveTarget(null, mem, out var t, out var fallback);
            Assert.True(ok);
            Assert.True(fallback);
            Assert.Equal(@"C:\dwg", t.Directory);
            Assert.Equal("厂区", t.BaseName);
        }

        [Fact]
        public void TryResolveTarget_Filename在临时目录_用记忆目录()
        {
            var tempDwg = Path.Combine(Path.GetTempPath(), "Drawing1_1_29790_fe70b926.dwg");
            var mem = new Screenshot.Target { Directory = @"C:\dwg", BaseName = "厂区" };
            var ok = Screenshot.TryResolveTarget(tempDwg, mem, out var t, out var fallback);
            Assert.True(ok);
            Assert.True(fallback);
            Assert.Equal(@"C:\dwg", t.Directory);
            Assert.Equal("厂区", t.BaseName);
        }

        [Fact]
        public void TryResolveTarget_两者都不可用_false()
        {
            var tempDwg = Path.Combine(Path.GetTempPath(), "Drawing1.dwg");
            var badMem = new Screenshot.Target { Directory = Path.GetTempPath(), BaseName = "厂区" };
            Assert.False(Screenshot.TryResolveTarget(tempDwg, badMem, out var t, out _));
            Assert.Null(t);
            Assert.False(Screenshot.TryResolveTarget(null, null, out _, out _));
        }

        [Fact]
        public void BuildSavePath_临时目录下的图纸_抛中文错()
        {
            var tempDwg = Path.Combine(Path.GetTempPath(), "Drawing1_1_29790_fe70b926.dwg");
            var ex = Assert.Throws<ArgumentException>(() => Screenshot.BuildSavePath(tempDwg, DateTime.Now));
            Assert.Contains("SAVEAS", ex.Message);
        }

        [Fact]
        public void BuildSavePath_仅文件名无目录_抛中文错()
        {
            var ex = Assert.Throws<ArgumentException>(() => Screenshot.BuildSavePath("Drawing1.dwg", DateTime.Now));
            Assert.Contains("SAVEAS", ex.Message);
        }

        [Fact]
        public void PathFor_目录加文件名()
        {
            var t = new Screenshot.Target { Directory = @"C:\dwg", BaseName = "厂区" };
            var p = Screenshot.PathFor(t, new DateTime(2026, 12, 15, 9, 8, 7));
            Assert.Equal(@"C:\dwg\厂区_截图_20261215_090807.jpg", p);
        }
    }
}
