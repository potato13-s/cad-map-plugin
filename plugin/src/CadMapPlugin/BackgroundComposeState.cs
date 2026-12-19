using System;

namespace CadMapPlugin
{
    /// <summary>
    /// MAPBG 异步刷新状态机（纯逻辑，不依赖 AcDb/WebView2，便于离线单测）。
    /// 每会话维护：视图脏标记 + 1s 防抖基准、在途 compose 请求号/发出时刻、等待面板就绪起点。
    /// 流程：MarkViewChanged → IsReadyToSend → StartRequest（清脏、记 reqId）→
    /// 回包 AcceptResponse(reqId)（不匹配 = 过期回包，丢弃不动状态）或 IsRequestTimedOut → CancelPending。
    /// 取消：CancelPending / ResetForArm（关 MAPBG / 保存类命令 / 文档销毁 / 插件卸载）。
    /// </summary>
    public sealed class BackgroundComposeState
    {
        /// <summary>防抖默认毫秒（面板设置可调整；200–5000）。</summary>
        public const int DefaultDebounceMs = 1000;
        public const int MinDebounceMs = 200;
        public const int MaxDebounceMs = 5000;

        /// <summary>合成等待超时（同 Commands.WaitForCompose：180s 兜底）。</summary>
        public const int ComposeTimeoutMs = 180_000;

        /// <summary>面板就绪等待上限（同 WaitForCompose：15s）。</summary>
        public const int PanelReadyTimeoutMs = 15_000;

        /// <summary>无在途请求的哨兵值（请求号从 1 起递增）。</summary>
        public const long NoRequest = 0;

        private bool _dirty;
        private int _lastChangeMs;
        private long _pendingReqId;
        private int _pendingSentMs;
        private bool _waitingPanelReady;
        private int _readyWaitSinceMs;
        private int _debounceMs = DefaultDebounceMs;

        /// <summary>当前防抖毫秒（面板设置可调；setter 钳制到 200–5000）。</summary>
        public int DebounceMs
        {
            get => _debounceMs;
            set => _debounceMs = Math.Max(MinDebounceMs, Math.Min(MaxDebounceMs, value));
        }

        /// <summary>视图已变更、等待刷新。</summary>
        public bool Dirty => _dirty;

        /// <summary>上次视图变更时刻（Environment.TickCount 基准）。</summary>
        public int LastChangeMs => _lastChangeMs;

        /// <summary>是否存在在途 compose 请求（已发出、等待回包/超时）。</summary>
        public bool HasPending => _pendingReqId != NoRequest;

        /// <summary>在途请求号；NoRequest=无。</summary>
        public long PendingReqId => _pendingReqId;

        /// <summary>在途请求发出时刻（TickCount）。</summary>
        public int PendingSentMs => _pendingSentMs;

        /// <summary>是否正在等待面板 ready（超时上限 15s）。</summary>
        public bool IsWaitingPanelReady => _waitingPanelReady;

        /// <summary>面板 ready 等待起点（TickCount；仅在 IsWaitingPanelReady 时有意义）。</summary>
        public int ReadyWaitSinceMs => _readyWaitSinceMs;

        /// <summary>视图变更：标脏、刷新防抖基准时刻，并作废在途请求（旧视口的回包一律丢弃，防抖后按最新视口重发）。</summary>
        public void MarkViewChanged(int nowMs)
        {
            _dirty = true;
            _lastChangeMs = nowMs;
            CancelPending();
        }

        /// <summary>定位变更通知：标脏并让防抖立即满足（MAPLOCATE 后下次 Idle 即发）；旧定位下的在途回包作废。</summary>
        public void NotifyGeoChanged(int nowMs)
        {
            _dirty = true;
            _lastChangeMs = unchecked(nowMs - DebounceMs - 1);
            CancelPending();
        }

        /// <summary>防抖是否已过（兼容 TickCount 回绕：差值按无符号语义比较）。</summary>
        public bool IsDebounceElapsed(int nowMs) => unchecked(nowMs - _lastChangeMs) >= DebounceMs;

        /// <summary>是否已有可发出的脏刷新（脏 + 防抖已过）。</summary>
        public bool IsReadyToSend(int nowMs) => _dirty && IsDebounceElapsed(nowMs);

        /// <summary>清脏（如瞬态垃圾视图跳过本次等待下次视图变更）。</summary>
        public void ClearDirty()
        {
            _dirty = false;
        }

        /// <summary>开启跟随 / 关闭跟随 / 重置：清脏、取消在途、清面板就绪等待，重置防抖基准。</summary>
        public void ResetForArm(int nowMs)
        {
            _dirty = false;
            _lastChangeMs = nowMs;
            CancelPending();
            ClearPanelReadyWait();
        }

        /// <summary>首刷 / 补刷：标脏并让防抖立即满足（下一次 Idle 即发，不必等 1s）。</summary>
        public void RequestImmediate(int nowMs)
        {
            _dirty = true;
            _lastChangeMs = unchecked(nowMs - DebounceMs - 1);
        }

        /// <summary>发起请求：清脏（已采纳当前视口）、记录在途请求号与发出时刻、停止面板就绪等待计时。</summary>
        public void StartRequest(long reqId, int nowMs)
        {
            if (reqId == NoRequest) throw new ArgumentOutOfRangeException(nameof(reqId));
            _dirty = false;
            _pendingReqId = reqId;
            _pendingSentMs = nowMs;
            ClearPanelReadyWait();
        }

        /// <summary>
        /// 收到 compose 回包：仅当 reqId 与在途请求一致才接受（并清在途）；
        /// 否则是过期/已取消/其它请求的回包，返回 false 且不动状态。
        /// </summary>
        public bool AcceptResponse(long reqId)
        {
            if (reqId == NoRequest || reqId != _pendingReqId) return false;
            _pendingReqId = NoRequest;
            _pendingSentMs = 0;
            return true;
        }

        /// <summary>放弃在途请求（关 MAPBG / 保存类命令 / 文档销毁 / 插件卸载）：其后旧回包一律不匹配。</summary>
        public void CancelPending()
        {
            _pendingReqId = NoRequest;
            _pendingSentMs = 0;
        }

        /// <summary>在途请求是否已超时（180s 兜底；无在途恒为 false）。</summary>
        public bool IsRequestTimedOut(int nowMs) =>
            _pendingReqId != NoRequest && unchecked(nowMs - _pendingSentMs) >= ComposeTimeoutMs;

        /// <summary>开始等待面板就绪（首次记录起点；重复调用不改起点）。</summary>
        public void BeginWaitPanelReady(int nowMs)
        {
            if (_waitingPanelReady) return;
            _waitingPanelReady = true;
            _readyWaitSinceMs = nowMs;
        }

        /// <summary>面板就绪等待是否已超时（15s）。</summary>
        public bool IsPanelReadyTimedOut(int nowMs) =>
            _waitingPanelReady && unchecked(nowMs - _readyWaitSinceMs) >= PanelReadyTimeoutMs;

        /// <summary>结束面板就绪等待（已就绪/超时/取消）。</summary>
        public void ClearPanelReadyWait()
        {
            _waitingPanelReady = false;
            _readyWaitSinceMs = 0;
        }
    }
}
