using System;
using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // MAPBG 异步刷新状态机（纯逻辑）：防抖、在途 compose 请求号匹配、过期回包丢弃、180s 超时、15s 面板就绪等待、取消语义。
    public class BackgroundComposeStateTests
    {
        private const int Debounce = 1000;
        private const int ComposeTimeout = 180_000;
        private const int ReadyTimeout = 15_000;

        [Fact]
        public void 初始_不脏_无在途_未等面板就绪()
        {
            var st = new BackgroundComposeState();
            Assert.False(st.Dirty);
            Assert.False(st.HasPending);
            Assert.False(st.IsWaitingPanelReady);
            Assert.False(st.IsReadyToSend(10_000));
        }

        [Fact]
        public void 视图变更后_防抖1000毫秒才可发()
        {
            var st = new BackgroundComposeState();
            st.MarkViewChanged(1_000);
            Assert.True(st.Dirty);
            Assert.False(st.IsReadyToSend(1_000 + Debounce - 1));
            Assert.True(st.IsReadyToSend(1_000 + Debounce));
        }

        [Fact]
        public void 定位变更通知_跳闸防抖立即可发()
        {
            var st = new BackgroundComposeState();
            st.NotifyGeoChanged(5_000);
            Assert.True(st.Dirty);
            Assert.True(st.IsReadyToSend(5_000));
        }

        [Fact]
        public void 发起请求_清脏并记录在途请求号()
        {
            var st = new BackgroundComposeState();
            st.MarkViewChanged(1_000);
            st.StartRequest(7, 2_000);
            Assert.False(st.Dirty);
            Assert.True(st.HasPending);
            Assert.Equal(7, st.PendingReqId);
            Assert.Equal(2_000, st.PendingSentMs);
            Assert.False(st.IsReadyToSend(9_999));
        }

        [Fact]
        public void 回包_只接受匹配的reqId_过期回包丢弃且不破坏在途()
        {
            var st = new BackgroundComposeState();
            st.StartRequest(7, 1_000);
            Assert.False(st.AcceptResponse(8)); // 旧/别的请求回包：丢弃
            Assert.True(st.HasPending);
            Assert.Equal(7, st.PendingReqId);
            Assert.True(st.AcceptResponse(7));
            Assert.False(st.HasPending);
            Assert.False(st.AcceptResponse(7)); // 重复回包：不再接受
        }

        [Fact]
        public void 等待期间再平移_新请求覆盖旧请求_旧回包失效()
        {
            var st = new BackgroundComposeState();
            st.StartRequest(1, 1_000);
            st.MarkViewChanged(1_100);
            st.StartRequest(2, 2_200);
            Assert.False(st.AcceptResponse(1)); // 旧请求回包被丢弃
            Assert.Equal(2, st.PendingReqId);
            Assert.True(st.AcceptResponse(2));
            Assert.False(st.HasPending);
        }

        [Fact]
        public void 视图变更_立即作废在途请求回包_防抖后重新可发()
        {
            var st = new BackgroundComposeState();
            st.StartRequest(1, 1_000);
            st.MarkViewChanged(1_100);
            Assert.False(st.HasPending);
            Assert.False(st.AcceptResponse(1)); // 等待期间再平移：旧回包丢弃
            Assert.True(st.Dirty);
            Assert.False(st.IsReadyToSend(1_100 + Debounce - 1));
            Assert.True(st.IsReadyToSend(1_100 + Debounce));
        }

        [Fact]
        public void 定位变更_立即作废在途请求回包并立即可发()
        {
            var st = new BackgroundComposeState();
            st.StartRequest(1, 1_000);
            st.NotifyGeoChanged(1_100);
            Assert.False(st.HasPending);
            Assert.False(st.AcceptResponse(1));
            Assert.True(st.IsReadyToSend(1_100));
        }

        [Fact]
        public void 关闭或保存取消在途_其后回包一律拒绝()
        {
            var st = new BackgroundComposeState();
            st.StartRequest(5, 1_000);
            st.CancelPending();
            Assert.False(st.HasPending);
            Assert.False(st.AcceptResponse(5));
        }

        [Fact]
        public void 在途请求_180秒超时()
        {
            var st = new BackgroundComposeState();
            Assert.False(st.IsRequestTimedOut(999_999)); // 无在途不超时
            st.StartRequest(1, 1_000);
            Assert.False(st.IsRequestTimedOut(1_000 + ComposeTimeout - 1));
            Assert.True(st.IsRequestTimedOut(1_000 + ComposeTimeout));
        }

        [Fact]
        public void 面板就绪等待_15秒超时_重复Begin不改起点()
        {
            var st = new BackgroundComposeState();
            st.BeginWaitPanelReady(1_000);
            st.BeginWaitPanelReady(5_000); // 不重置起点
            Assert.True(st.IsWaitingPanelReady);
            Assert.False(st.IsPanelReadyTimedOut(1_000 + ReadyTimeout - 1));
            Assert.True(st.IsPanelReadyTimedOut(1_000 + ReadyTimeout));
            st.ClearPanelReadyWait();
            Assert.False(st.IsWaitingPanelReady);
            Assert.False(st.IsPanelReadyTimedOut(999_999));
        }

        [Fact]
        public void 发出请求_停止面板就绪等待计时()
        {
            var st = new BackgroundComposeState();
            st.MarkViewChanged(1_000);
            st.BeginWaitPanelReady(1_100);
            st.StartRequest(3, 12_000);
            Assert.False(st.IsWaitingPanelReady);
            Assert.False(st.IsPanelReadyTimedOut(999_999));
        }

        [Fact]
        public void ResetForArm_重置脏状态与在途与就绪等待()
        {
            var st = new BackgroundComposeState();
            st.MarkViewChanged(1_000);
            st.StartRequest(4, 2_000);
            st.MarkViewChanged(2_500);
            st.BeginWaitPanelReady(2_600);
            st.ResetForArm(9_000);
            Assert.False(st.Dirty);
            Assert.False(st.HasPending);
            Assert.False(st.IsWaitingPanelReady);
            Assert.Equal(9_000, st.LastChangeMs);
            Assert.False(st.IsReadyToSend(9_000));
        }

        [Fact]
        public void RequestImmediate_首刷立即可发()
        {
            var st = new BackgroundComposeState();
            st.ResetForArm(3_000);
            st.RequestImmediate(3_000);
            Assert.True(st.Dirty);
            Assert.True(st.IsReadyToSend(3_000));
        }

        [Fact]
        public void 防抖判定_兼容TickCount回绕()
        {
            var st = new BackgroundComposeState();
            int start = int.MaxValue - 500;
            st.MarkViewChanged(start);
            Assert.False(st.IsReadyToSend(unchecked(start + Debounce - 1)));
            Assert.True(st.IsReadyToSend(unchecked(start + Debounce)));
        }
    }
}
