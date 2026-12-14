using Xunit;

namespace CadMapPlugin.Tests
{
    /// <summary>桥接解析回归：ready 等 ev 白名单消息必须可解析（真机门 2 排查：PanelReady 置位依赖 Parse）。</summary>
    public class BridgeReadyTests
    {
        [Fact]
        public void Parse_ready_ev_returns_message_with_ev()
        {
            var msg = Bridge.Parse("{\"ev\":\"ready\"}");
            Assert.NotNull(msg);
            Assert.Equal("ready", msg.Ev);
        }

        [Fact]
        public void Parse_pick_result_returns_message()
        {
            var msg = Bridge.Parse("{\"ev\":\"pick-result\",\"reqId\":1,\"lat\":28.0,\"lng\":120.0}");
            Assert.NotNull(msg);
            Assert.Equal("pick-result", msg.Ev);
            Assert.Equal(28.0, msg.Lat);
        }

        [Fact]
        public void Parse_junk_returns_null()
        {
            Assert.Null(Bridge.Parse("not json"));
            Assert.Null(Bridge.Parse("{\"cmd\":\"bogus\"}"));
        }
    }
}