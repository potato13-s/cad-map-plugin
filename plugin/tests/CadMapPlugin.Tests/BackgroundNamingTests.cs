using System;
using System.IO;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // R1：会话临时文件命名契约——bg_{会话标签}_{序号}.jpg（每刷唯一文件名→句柄锁根除）。
    // 旧「固定名+DWG 同目录」口径已作废（R1-2 删 BackgroundFileName/BackgroundSavePath，测试随之移除）。
    // UpdateOrInsert/控制器为 AcDb 运行时逻辑——真机门验证，不在离线测试范围。
    public class BackgroundNamingTests
    {
        [Fact]
        public void BuildTempFileName_命名格式()
        {
            Assert.Equal("bg_abc_3.jpg", BackgroundRefresher.BuildTempFileName("abc", 3));
        }

        [Fact]
        public void BuildTempFileName_index递增则名不同()
        {
            Assert.NotEqual(
                BackgroundRefresher.BuildTempFileName("abc", 1),
                BackgroundRefresher.BuildTempFileName("abc", 2));
        }

        [Fact]
        public void BuildTempFileName_会话标签不同则名不同()
        {
            Assert.NotEqual(
                BackgroundRefresher.BuildTempFileName("会话甲", 1),
                BackgroundRefresher.BuildTempFileName("会话乙", 1));
        }
    }
}
