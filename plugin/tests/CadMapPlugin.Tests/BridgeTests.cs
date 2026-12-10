using System;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // C#↔面板桥接协议（单一事实来源：计划「桥接协议」表）。
    // C#→面板 cmd=pick/compose/source/zoom-lock/toast；面板→C# ev=ready/pick-result/compose-result/compose-error。
    // 传输全部 JSON 字符串；测试内写死协议表全部消息形状样例，与 TS 侧 bridge.ts 逐消息对照。
    public class BridgeTests
    {
        // ---- 协议表样例（C#→面板）----

        [Fact]
        public void Pick_构建与解析_字段一致()
        {
            var json = Bridge.BuildPick(reqId: 7, count: 3, hint: "点击地图");
            // 与 TS 侧协议表样例对照：{cmd:'pick', reqId:7, count:3, hint:'点击地图'}
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("pick", parsed.Cmd);
            Assert.Equal(7, parsed.ReqId);
            Assert.Equal(3, parsed.Count);
            Assert.Equal("点击地图", parsed.Hint);
            // 序列化往返：C# 对象 → JSON → 解析回对象，字段一致
            Assert.Equal(json, Bridge.BuildPick(reqId: 7, count: 3, hint: "点击地图"));
        }

        [Fact]
        public void Pick_无hint_不输出hint字段()
        {
            var json = Bridge.BuildPick(1, 2, null);
            Assert.DoesNotContain("hint", json);
            var parsed = Bridge.Parse(json);
            Assert.Null(parsed.Hint);
        }

        [Fact]
        public void Compose_构建与解析_字段一致()
        {
            var json = Bridge.BuildCompose(reqId: 9, west: 120.5, south: 27.9, east: 120.9, north: 28.2, widthPx: 2048);
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("compose", parsed.Cmd);
            Assert.Equal(9, parsed.ReqId);
            Assert.Equal(2048, parsed.WidthPx);
            Assert.NotNull(parsed.Bbox);
            Assert.Equal(120.5, parsed.Bbox.West);
            Assert.Equal(27.9, parsed.Bbox.South);
            Assert.Equal(120.9, parsed.Bbox.East);
            Assert.Equal(28.2, parsed.Bbox.North);
        }

        [Fact]
        public void Source_构建与解析_字段一致()
        {
            var json = Bridge.BuildSource("amap-tiles");
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("source", parsed.Cmd);
            Assert.Equal("amap-tiles", parsed.Provider);
        }

        [Fact]
        public void ZoomLock_构建与解析_字段一致_含null()
        {
            var withLevel = Bridge.BuildZoomLock(15);
            var p1 = Bridge.Parse(withLevel);
            Assert.NotNull(p1);
            Assert.Equal("zoom-lock", p1.Cmd);
            Assert.Equal(15, p1.Level);

            var nullLevel = Bridge.BuildZoomLock(null);
            var p2 = Bridge.Parse(nullLevel);
            Assert.NotNull(p2);
            Assert.Equal("zoom-lock", p2.Cmd);
            // level:null 必须显式序列化（TS 端 parse 要求字段存在且为 null），不能被忽略
            Assert.Contains("null", nullLevel);
            Assert.Null(p2.Level);
        }

        [Fact]
        public void Toast_构建与解析_字段一致()
        {
            var json = Bridge.BuildToast("已定位");
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("toast", parsed.Cmd);
            Assert.Equal("已定位", parsed.Text);
        }

        [Fact]
        public void Search_构建与解析_字段一致()
        {
            // R2 块⑧：工具栏搜索框 → 面板（cmd=search）。BuildSearch 产出可被 Parse 往返。
            var json = Bridge.BuildSearch(reqId: 5, kw: "北京市朝阳区");
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("search", parsed.Cmd);
            Assert.Equal(5, parsed.ReqId);
            Assert.Equal("北京市朝阳区", parsed.Kw);
        }

        [Fact]
        public void Search_空关键词_仍构建()
        {
            var json = Bridge.BuildSearch(1, "");
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("search", parsed.Cmd);
            Assert.Equal("", parsed.Kw);
        }

        // ---- 协议表样例（面板→C#）----

        [Fact]
        public void Ready_解析_字段一致()
        {
            var parsed = Bridge.Parse("{\"ev\":\"ready\"}");
            Assert.NotNull(parsed);
            Assert.Equal("ready", parsed.Ev);
        }

        [Fact]
        public void PickResult_解析_字段一致()
        {
            var parsed = Bridge.Parse("{\"ev\":\"pick-result\",\"reqId\":7,\"lat\":28.0,\"lng\":120.7}");
            Assert.NotNull(parsed);
            Assert.Equal("pick-result", parsed.Ev);
            Assert.Equal(7, parsed.ReqId);
            Assert.Equal(28.0, parsed.Lat);
            Assert.Equal(120.7, parsed.Lng);
        }

        [Fact]
        public void ComposeResult_解析_字段一致()
        {
            var parsed = Bridge.Parse("{\"ev\":\"compose-result\",\"reqId\":9,\"dataUrl\":\"data:image/jpeg;base64,AAA\"}");
            Assert.NotNull(parsed);
            Assert.Equal("compose-result", parsed.Ev);
            Assert.Equal(9, parsed.ReqId);
            Assert.Equal("data:image/jpeg;base64,AAA", parsed.DataUrl);
        }

        [Fact]
        public void ComposeError_解析_字段一致()
        {
            var parsed = Bridge.Parse("{\"ev\":\"compose-error\",\"reqId\":9,\"message\":\"合成失败\"}");
            Assert.NotNull(parsed);
            Assert.Equal("compose-error", parsed.Ev);
            Assert.Equal(9, parsed.ReqId);
            Assert.Equal("合成失败", parsed.Message);
        }

        [Fact]
        public void SearchResults_解析_hits数组()
        {
            // R2 块⑧：面板搜索结果回工具栏。hits=[{name,address,lat,lng}]（WGS-84）。
            var json = "{\"ev\":\"search-results\",\"reqId\":5,\"hits\":[" +
                "{\"name\":\"故宫\",\"address\":\"东城区\",\"lat\":39.9,\"lng\":116.4}," +
                "{\"name\":\"颐和园\",\"address\":\"\",\"lat\":39.99,\"lng\":116.27}]}";
            var parsed = Bridge.Parse(json);
            Assert.NotNull(parsed);
            Assert.Equal("search-results", parsed.Ev);
            Assert.Equal(5, parsed.ReqId);
            Assert.NotNull(parsed.Hits);
            Assert.Equal(2, parsed.Hits.Count);
            Assert.Equal("故宫", parsed.Hits[0].Name);
            Assert.Equal("东城区", parsed.Hits[0].Address);
            Assert.Equal(39.9, parsed.Hits[0].Lat);
            Assert.Equal(116.4, parsed.Hits[0].Lng);
            Assert.Equal("", parsed.Hits[1].Address);
        }

        [Fact]
        public void SearchResults_空hits数组_解析为空列表()
        {
            var parsed = Bridge.Parse("{\"ev\":\"search-results\",\"reqId\":5,\"hits\":[]}");
            Assert.NotNull(parsed);
            Assert.NotNull(parsed.Hits);
            Assert.Empty(parsed.Hits);
        }

        [Fact]
        public void SearchError_解析_字段一致()
        {
            var parsed = Bridge.Parse("{\"ev\":\"search-error\",\"reqId\":5,\"message\":\"请先填入搜索 Key\"}");
            Assert.NotNull(parsed);
            Assert.Equal("search-error", parsed.Ev);
            Assert.Equal(5, parsed.ReqId);
            Assert.Equal("请先填入搜索 Key", parsed.Message);
        }

        [Fact]
        public void PanelState_解析_provider字段()
        {
            var parsed = Bridge.Parse("{\"ev\":\"panel-state\",\"provider\":\"custom:我的源\"}");
            Assert.NotNull(parsed);
            Assert.Equal("panel-state", parsed.Ev);
            Assert.Equal("custom:我的源", parsed.Provider);
        }

        [Fact]
        public void ZoomState_解析_level字段()
        {
            var parsed = Bridge.Parse("{\"ev\":\"zoom-state\",\"level\":14}");
            Assert.NotNull(parsed);
            Assert.Equal("zoom-state", parsed.Ev);
            Assert.Equal(14, parsed.Level);
        }

        [Fact]
        public void CoordJump_解析_lat_lng字段()
        {
            // R3 C：坐标回车直跳信号（面板→C#）
            var parsed = Bridge.Parse("{\"ev\":\"coord-jump\",\"lat\":27.848431,\"lng\":120.77703}");
            Assert.NotNull(parsed);
            Assert.Equal("coord-jump", parsed.Ev);
            Assert.Equal(27.848431, parsed.Lat, 9);
            Assert.Equal(120.77703, parsed.Lng, 9);
        }

        [Fact]
        public void SearchResults_hits错类型_整条判非法()
        {
            // 防御口径（Review Focus #10）：hits 非数组（字符串冒充）→ null
            Assert.Null(Bridge.Parse("{\"ev\":\"search-results\",\"reqId\":5,\"hits\":\"nope\"}"));
            // hits 元素非对象 → null
            Assert.Null(Bridge.Parse("{\"ev\":\"search-results\",\"reqId\":5,\"hits\":[1,2]}"));
        }

        // ---- 防御解析（Review Focus #10：两端各自防御）----

        [Fact]
        public void Parse_非法JSON返回null()
        {
            Assert.Null(Bridge.Parse("not json"));
            Assert.Null(Bridge.Parse(null));
            Assert.Null(Bridge.Parse(""));
            Assert.Null(Bridge.Parse("[1,2]"));
        }

        [Fact]
        public void Parse_未知消息返回null()
        {
            Assert.Null(Bridge.Parse("{\"cmd\":\"bogus\"}"));
            Assert.Null(Bridge.Parse("{\"ev\":\"bogus\"}"));
        }
    }
}