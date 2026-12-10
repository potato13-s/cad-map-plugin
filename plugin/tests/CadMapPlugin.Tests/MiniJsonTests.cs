using System;
using System.Collections.Generic;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    /// <summary>
    /// MiniJson（手写零依赖 JSON）行为锁：对象/数组/字符串转义（含代理对）/数字/字面量往返；
    /// 非法输入抛 ParseException；Bridge.Parse 对类型错字段返回 null（对齐原 STJ 防御契约）。
    /// 根因背景：AutoCAD 2022 进程内 STJ 必炸 TypeInitializationException，本类是桥接与 NOD 记录的唯一 JSON 实现。
    /// </summary>
    public class MiniJsonTests
    {
        [Fact]
        public void 对象往返_嵌套与类型保真()
        {
            var d = new Dictionary<string, object>
            {
                ["cmd"] = "pick",
                ["reqId"] = 7L,
                ["count"] = 3L,
                ["hint"] = "点击地图",
                ["level"] = null,
                ["bbox"] = new Dictionary<string, object> { ["west"] = 120.5, ["north"] = 28.2 },
                ["items"] = new List<object> { 1.0, "two", true, null },
            };
            var json = MiniJson.Serialize(d);
            var back = MiniJson.Parse(json) as Dictionary<string, object>;
            Assert.NotNull(back);
            Assert.Equal("pick", back["cmd"] as string);
            Assert.Equal(7.0, (double)back["reqId"]);
            Assert.True(back.ContainsKey("level"));
            Assert.Null(back["level"]);
            var bbox = back["bbox"] as Dictionary<string, object>;
            Assert.NotNull(bbox);
            Assert.Equal(120.5, (double)bbox["west"]);
            var items = back["items"] as List<object>;
            Assert.NotNull(items);
            Assert.Equal(4, items.Count);
            Assert.Null(items[3]);
        }

        [Fact]
        public void 字符串转义_含代理对往返()
        {
            var raw = "引号\"反斜杠\\换行\n制表\t中文🗺emoji";
            var json = MiniJson.Serialize(new Dictionary<string, object> { ["text"] = raw });
            var back = MiniJson.Parse(json) as Dictionary<string, object>;
            Assert.NotNull(back);
            Assert.Equal(raw, back["text"] as string);
        }

        [Theory]
        [InlineData("0", 0.0)]
        [InlineData("-12.5", -12.5)]
        [InlineData("1e3", 1000.0)]
        [InlineData("2.5E-2", 0.025)]
        public void 数字解析_invariant(string text, double expected)
        {
            Assert.Equal(expected, (double)MiniJson.Parse(text), 12);
        }

        [Theory]
        [InlineData("{bad")]
        [InlineData("{} trailing")]
        [InlineData("{\"a\":}")]
        [InlineData("\"unterminated")]
        [InlineData("[1,2")]
        public void 非法输入抛ParseException(string json)
        {
            Assert.Throws<MiniJson.ParseException>(() => MiniJson.Parse(json));
        }

        [Fact]
        public void 深度超限抛ParseException()
        {
            var deep = new string('[', 200) + new string(']', 200);
            Assert.Throws<MiniJson.ParseException>(() => MiniJson.Parse(deep));
        }

        [Fact]
        public void Bridge_Parse_错类型字段返回null()
        {
            // reqId 是字符串 → 类型错 → 整条消息判非法（对齐原 STJ 行为，Review Focus #10）
            Assert.Null(Bridge.Parse("{\"cmd\":\"pick\",\"reqId\":\"7\"}"));
            Assert.Null(Bridge.Parse("{\"ev\":\"pick-result\",\"lat\":\"abc\"}"));
            Assert.Null(Bridge.Parse("{\"ev\":\"compose-result\",\"bbox\":\"notobject\"}"));
        }

        [Fact]
        public void Bridge_Parse_数字与null字段正常()
        {
            var msg = Bridge.Parse("{\"ev\":\"pick-result\",\"reqId\":7,\"lat\":28.0,\"lng\":120.7}");
            Assert.NotNull(msg);
            Assert.Equal(7, msg.ReqId);
            Assert.Equal(28.0, msg.Lat);

            var zoom = Bridge.Parse("{\"cmd\":\"zoom-lock\",\"level\":null}");
            Assert.NotNull(zoom);
            Assert.Null(zoom.Level);
        }
    }
}