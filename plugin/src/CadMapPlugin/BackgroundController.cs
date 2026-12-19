using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.EditorInput;
using Autodesk.AutoCAD.Geometry;

namespace CadMapPlugin
{
    /// <summary>
    /// MAPBG 背景跟随控制器（需求 B R1 修订：背景=会话期临时下衬，纯浏览不入库）：每文档独立会话。
    /// 时序：Document.ViewChanged → 脏标记+时间戳；Application.Idle（全局单订阅）→
    /// CommandInProgress 非空（用户命令中）跳过、距上次视图变更 ≥1 秒（防抖）→ 发 compose。
    /// 刷新链（异步，不阻塞主线程/不 DoEvents 泵）：GeoRefStore.TryLoad（每次重读，重新定位立即生效）→
    /// ViewBbox（外扩25%）→ GeoRef.ToGeoBox → 记在途 reqId + PostToPanel(cmd=compose) 立即返回；
    /// 面板 compose-result/compose-error 回信 → 按 reqId 匹配（过期回包丢弃；等待期间再平移发新请求替代旧请求）→
    /// 唯一临时文件名 JPEG（%TEMP%，句柄锁根除）→ BackgroundRefresher 原位更新。
    /// 兜底：在途请求 180s 无回信超时作废；面板未就绪 15s 超时；失败提示每会话一次（成功后复位）。
    /// 保存钩子（R1）：Document.CommandWillStart 命中 SAVE/QSAVE/SAVEAS → 保存前删背景实体 + 作废在途回包 → 交付 DWG 恒干净。
    /// 每次刷新=1 事务=1 条撤销记录（公开 API 无撤销抑制——设计文档「撤销的现实」）。
    /// MAPBG 关=作废在途请求+删背景实体+孤儿 def+临时文件；文档销毁/Terminate 取消待处理并退订。
    /// </summary>
    public static class BackgroundController
    {
        /// <summary>会话栅格定义的稳定字典键（R1：临时文件名每刷递增，不能当键；单键复用+SourceFileName 同步）。</summary>
        private const string DefKey = "MAPBG_SESSION";

        private sealed class Session
        {
            public Document Doc;
            public ObjectId EntityId = ObjectId.Null; // 背景实体（原位更新对象；失效→重建）
            public bool Armed;
            public readonly BackgroundComposeState State = new BackgroundComposeState(); // 防抖/在途请求/就绪等待状态机
            public bool FailureNotified;               // 失败提示每会话一次（成功后复位）
            public bool ViewInvalidNotified;           // 视口非法提示一次
            public EventHandler ViewHandler;           // ViewChanged 订阅引用（退订用）
            public CommandEventHandler SaveHandler;    // CommandWillStart 订阅引用（R1：保存类命令前删背景）
            public string TempTag = Guid.NewGuid().ToString("N"); // 会话临时文件前缀（多文档互不串扰）
            public int TempIndex;                      // 临时文件序号（每刷递增→唯一文件名）
            public string LastTempPath;                // 最近临时 jpg 路径（会话结束尽力删）
            public ObjectId ModelSpaceId = ObjectId.Null; // R5：模型空间 ObjectId（MAPBG 开启时缓存一次）——纸空间守卫用：CurrentSpaceId≠它=在布局标签页，跳过刷新（纸空间视图参数是图纸单位，拿去摆模型空间背景=背景搬飞，用户回报）
            // 在途 compose 的图纸视口矩形快照（回包后按发出时的视口摆背景，与请求一致；旧回包按 reqId 丢弃）
            public double PendingWest;
            public double PendingSouth;
            public double PendingEast;
            public double PendingNorth;
        }

        private static readonly Dictionary<Document, Session> _sessions = new Dictionary<Document, Session>();
        private static bool _idleHooked;
        private static bool _destroyHooked;
        private static bool _inIdle;                 // 重入守卫（其它命令 DoEvents 泵内 Idle 会再入）
        private static PanelHost _subscribedHost;    // 已订阅 WebMessageJson 的面板宿主（宿主重建时重订）
        private static int _debounceMs = BackgroundComposeState.DefaultDebounceMs; // 面板设置可调防抖（启动同步 + 改动即时推送）

        /// <summary>面板设置窗口推送防抖时间（ev=debounce）：更新全局基准 + 所有在途会话状态机（即时生效）。</summary>
        public static void SetDebounceMs(int ms)
        {
            _debounceMs = Math.Max(BackgroundComposeState.MinDebounceMs, Math.Min(BackgroundComposeState.MaxDebounceMs, ms));
            foreach (var kv in _sessions)
            {
                kv.Value.State.DebounceMs = _debounceMs;
            }
        }

        /// <summary>MAPBG 切换。未定位 → 中文提示，不开。（R1：背景=会话期临时下衬，无「图纸已保存」前提。）</summary>
        public static void Toggle(Document doc)
        {
            if (doc == null) return;
            Session s;
            _sessions.TryGetValue(doc, out s);

            if (s != null && s.Armed)
            {
                s.Armed = false;
                ClearPending(s);                                          // 在途回包作废（关闭后不得再写背景）
                s.State.ResetForArm(Environment.TickCount);               // 清脏/防抖基准/面板就绪等待
                UnhookView(doc, s);
                UnhookSave(doc, s);
                BackgroundRefresher.EraseEntityQuiet(doc, s.EntityId);    // R1：关=背景即删（不入库）
                s.EntityId = ObjectId.Null;
                BackgroundRefresher.EraseDefQuiet(doc, DefKey);           // R1：孤儿定义清理
                BackgroundRefresher.TryDeleteFileQuiet(s.LastTempPath);
                s.LastTempPath = null;
                MaybeUnhookIdle();
                doc.Editor.WriteMessage("\n地图背景：关——背景已从图纸清除（会话浏览，不入库）。");
                return;
            }

            var geo = GeoRefStore.TryLoad(doc);
            if (geo == null)
            {
                doc.Editor.WriteMessage("\n未定位：请先运行 MAPLOCATE 完成定位。");
                return;
            }

            if (s == null)
            {
                s = new Session { Doc = doc };
                _sessions[doc] = s;
            }
            s.EntityId = ObjectId.Null; // R1：先清理增殖残骸（历史锁定图层时代），首刷重建唯一实体
            BackgroundRefresher.CleanupStraysQuiet(doc, DefKey);
            HookView(doc, s);
            HookSave(doc, s); // R1：保存类命令（SAVE/QSAVE/SAVEAS）执行前删背景实体→交付 DWG 恒干净
            HookIdleOnce();
            HookDestroyOnce();
            s.Armed = true;
            s.State.DebounceMs = _debounceMs; // 应用面板设置的防抖（启动同步或用户调整后即时值）
            s.ModelSpaceId = GetModelSpaceId(doc); // R5 纸空间守卫：缓存模型空间 ObjectId（开一次，后续比对零事务）
            int now = Environment.TickCount;
            s.State.ResetForArm(now); // 清脏+取消在途+清就绪等待，以当前为防抖基准
            if (IsPaperSpace(s))
            {
                // R5：布局标签页下首刷推迟——纸空间视图参数（图纸单位）不得驱动模型空间背景；切回模型标签页时 ViewChanged 触发自动补刷
                doc.Editor.WriteMessage("\n地图背景：开——当前在布局标签页，切回模型空间后约 1 秒生效。");
                return;
            }
            doc.Editor.WriteMessage("\n地图背景：开——缩放/平移图纸后约 1 秒自动刷新；背景仅会话浏览，保存图纸时自动清除、不入库。再跑一次 MAPBG 关闭。");
            s.State.RequestImmediate(now); // 首刷：立即发（异步，不阻塞主线程）
            TryStartRefresh(s);
        }

        /// <summary>MAPLOCATE 定位成功后调用：该文档背景在跟随 → 脏标记（下次 Idle 立即用新定位刷新）。</summary>
        public static void NotifyGeoChanged(Document doc)
        {
            Session s;
            if (doc != null && _sessions.TryGetValue(doc, out s) && s.Armed)
            {
                s.State.NotifyGeoChanged(Environment.TickCount);
            }
        }

        /// <summary>
        /// 前台主动合成（MAPSHOT 的 WaitForCompose）即将发 compose：抢占面板合成通道（面板收到新 compose 会中止旧合成），
        /// 作废所有在途后台请求（其后旧回包丢弃）并安排补刷最新视口（前台命令结束后下一轮 Idle 补刷）。
        /// </summary>
        public static void YieldPanelToForegroundCompose()
        {
            int now = Environment.TickCount;
            foreach (var kv in _sessions)
            {
                var s = kv.Value;
                if (!s.Armed || !s.State.HasPending) continue;
                s.State.CancelPending();
                s.State.RequestImmediate(now); // 前台合成结束后由 Idle 按最新视口补刷
            }
        }

        /// <summary>插件 Terminate：作废全部在途请求+退订全部事件钩子+清理会话临时目录（R1）。</summary>
        public static void CleanupAll()
        {
            foreach (var kv in _sessions)
            {
                UnhookView(kv.Key, kv.Value);
                UnhookSave(kv.Key, kv.Value);
                kv.Value.Armed = false;
                ClearPending(kv.Value);
                kv.Value.State.ResetForArm(Environment.TickCount);
            }
            _sessions.Clear();
            UnsubscribeMessage();
            JumpMarker.CleanupAll(); // R3 C：Terminate 清全部标记环+停防抖定时器
            if (_idleHooked) { Application.Idle -= OnIdle; _idleHooked = false; }
            if (_destroyHooked)
            {
                Application.DocumentManager.DocumentToBeDestroyed -= OnDocumentToBeDestroyed;
                _destroyHooked = false;
            }
            try
            {
                var dir = BackgroundRefresher.TempDirectory();
                if (System.IO.Directory.Exists(dir)) System.IO.Directory.Delete(dir, true);
            }
            catch { /* 尽力而为：临时文件可弃 */ }
        }

        // ---- 事件接线 ----

        private static void HookView(Document doc, Session s)
        {
            UnhookView(doc, s);
            s.ViewHandler = (sender, e) => OnViewChanged(doc, s);
            doc.ViewChanged += s.ViewHandler;
        }

        private static void UnhookView(Document doc, Session s)
        {
            if (s.ViewHandler != null)
            {
                doc.ViewChanged -= s.ViewHandler;
                s.ViewHandler = null;
            }
        }

        // ---- R1：保存钩子（CommandWillStart 命中保存类命令 → 保存前删背景实体）----

        private static void HookSave(Document doc, Session s)
        {
            UnhookSave(doc, s); // 先退订再订，防 Toggle 反复开/关造成重复订阅
            s.SaveHandler = (sender, e) => OnSaveCommandWillStart(s, e);
            doc.CommandWillStart += s.SaveHandler;
        }

        private static void UnhookSave(Document doc, Session s)
        {
            if (s.SaveHandler != null)
            {
                doc.CommandWillStart -= s.SaveHandler;
                s.SaveHandler = null;
            }
        }

        private static void OnSaveCommandWillStart(Session s, CommandEventArgs e)
        {
            try
            {
                if (!s.Armed) return; // 已关/已解除：不动作
                if (SaveCommandMatcher.IsSaveCommand(e.GlobalCommandName))
                {
                    ClearPending(s); // 保存前作废在途合成：其回包不得在保存后把背景写回图纸
                    BackgroundRefresher.EraseEntityQuiet(s.Doc, s.EntityId);
                    s.EntityId = ObjectId.Null; // 下次视图变更时 UpdateOrInsert 重建
                    JumpMarker.ClearQuiet(s.Doc); // R3 C：保存前清临时标记环（交付 DWG 干净）
                }
            }
            catch { /* 尽力而为：不打断保存命令 */ }
        }

        private static void OnViewChanged(Document doc, Session s)
        {
            Session cur;
            if (_sessions.TryGetValue(doc, out cur) && ReferenceEquals(cur, s) && s.Armed)
            {
                s.State.MarkViewChanged(Environment.TickCount);
            }
        }

        private static void HookIdleOnce()
        {
            if (!_idleHooked) { Application.Idle += OnIdle; _idleHooked = true; }
        }

        private static void MaybeUnhookIdle()
        {
            if (!_idleHooked) return;
            foreach (var kv in _sessions)
            {
                if (kv.Value.Armed) return; // 还有跟随中的会话，保持钩子
            }
            Application.Idle -= OnIdle;
            _idleHooked = false;
            UnsubscribeMessage(); // 没有跟随会话：不再接收面板回包
        }

        private static void HookDestroyOnce()
        {
            if (!_destroyHooked)
            {
                Application.DocumentManager.DocumentToBeDestroyed += OnDocumentToBeDestroyed;
                _destroyHooked = true;
            }
        }

        private static void OnDocumentToBeDestroyed(object sender, DocumentCollectionEventArgs e)
        {
            try
            {
                var doc = e.Document;
                Session s;
                if (doc != null && _sessions.TryGetValue(doc, out s))
                {
                    s.Armed = false;
                    ClearPending(s); // 在途回包作废
                    s.State.ResetForArm(Environment.TickCount);
                    UnhookView(doc, s);
                    UnhookSave(doc, s); // R1：保存钩子随文档销毁退订
                    BackgroundRefresher.TryDeleteFileQuiet(s.LastTempPath);
                    _sessions.Remove(doc);
                    MaybeUnhookIdle();
                }
                JumpMarker.ClearQuiet(doc); // R3 C：文档销毁清标记环
            }
            catch { /* 文档销毁路径异常不上抛（不打断 AutoCAD 关闭流程） */ }
        }

        /// <summary>订阅当前面板宿主的来信（宿主重建后自动改订）；只处理 compose-result / compose-error。</summary>
        private static void EnsureMessageSubscription()
        {
            var host = PanelHost.Instance;
            if (ReferenceEquals(_subscribedHost, host)) return;
            UnsubscribeMessage();
            if (host == null) return;
            host.WebMessageJson += OnPanelMessage;
            _subscribedHost = host;
        }

        private static void UnsubscribeMessage()
        {
            var host = _subscribedHost;
            _subscribedHost = null;
            if (host == null) return;
            try { host.WebMessageJson -= OnPanelMessage; } catch { /* 宿主已释放：无需处理 */ }
        }

        /// <summary>
        /// 面板来信（UI 线程）：只接受与某会话在途请求号一致的 compose-result / compose-error；
        /// 过期回包（已被新请求替代/已取消/非后台请求）一律静默丢弃。
        /// </summary>
        private static void OnPanelMessage(string json)
        {
            Session target = null;
            Document targetDoc = null;
            try
            {
                var msg = Bridge.Parse(json);
                if (msg == null) return;
                if (msg.Ev != "compose-result" && msg.Ev != "compose-error") return;
                if (msg.ReqId == BackgroundComposeState.NoRequest) return;

                foreach (var kv in _sessions)
                {
                    var s = kv.Value;
                    if (s.Armed && s.State.HasPending && s.State.PendingReqId == msg.ReqId)
                    {
                        target = s;
                        targetDoc = kv.Key;
                        break;
                    }
                }
                if (target == null) return; // 过期/已取消/非后台请求的回包：丢弃

                // 仅匹配在途请求号才接受（清在途）；不匹配不动状态
                double west = target.PendingWest, south = target.PendingSouth;
                double east = target.PendingEast, north = target.PendingNorth;
                if (!target.State.AcceptResponse(msg.ReqId)) return;
                if (!target.Armed) return;

                var ed = targetDoc.Editor;
                if (msg.Ev == "compose-error")
                {
                    NotifyFailure(target, ed, string.IsNullOrEmpty(msg.Message) ? "面板合成失败" : msg.Message);
                    return;
                }
                ApplyComposeResult(target, targetDoc, msg.DataUrl, west, south, east, north);
            }
            catch (Exception ex)
            {
                try
                {
                    if (target != null && targetDoc != null) NotifyFailure(target, targetDoc.Editor, ex.Message);
                }
                catch { /* 面板回包路径异常不上抛 */ }
            }
        }

        private static void OnIdle(object sender, EventArgs e)
        {
            if (_inIdle) return; // 其它命令 DoEvents 泵内 Idle 再入 → 跳过
            _inIdle = true;
            try
            {
                var docs = new List<Document>(_sessions.Keys);
                bool anyArmed = false;
                foreach (var doc in docs)
                {
                    Session s;
                    if (!_sessions.TryGetValue(doc, out s) || !s.Armed) continue;
                    anyArmed = true;
                    int now = Environment.TickCount;

                    // 在途请求超时兜底（面板 180s 无回信）：作废请求并提示（每会话一次失败提示）
                    if (s.State.IsRequestTimedOut(now))
                    {
                        ClearPending(s);
                        NotifyFailure(s, doc.Editor,
                            $"面板 {BackgroundComposeState.ComposeTimeoutMs / 1000}s 内无回信");
                    }

                    if (!s.State.Dirty) continue;
                    // 用户命令进行中（画线等）不刷新——命令结束后下一次 Idle 补刷
                    if (!string.IsNullOrEmpty(doc.CommandInProgress)) continue;
                    if (!s.State.IsDebounceElapsed(now)) continue;
                    // R5：纸空间守卫——布局标签页下不刷新（移动 MV 视口/平移纸空间也触发 ViewChanged，
                    // 纸空间视图参数=图纸单位，拿去摆模型空间背景=背景搬飞，用户回报）；保留脏标记，切回模型标签页 ViewChanged 触发补刷
                    if (IsPaperSpace(s)) continue;
                    // R5：DVIEW 扭转瞬态垃圾视图态守卫（真机日志实锤：center=(0,0) 且 ViewDirection 非单位共现=瞬态；
                    // 按瞬态盒摆放背景会偏，需后续视图变更才自愈）——跳过本次、清脏等下次正常视图变更（避免每轮 Idle 重算/写日志）
                    if (IsTransientGarbageView(doc.Editor.GetCurrentView()))
                    {
                        s.State.ClearDirty();
                        continue;
                    }
                    TryStartRefresh(s);
                }
                if (!anyArmed) MaybeUnhookIdle();
            }
            catch
            {
                // 宿主级异常兜底：不上抛；脏标记仍在，下次 Idle 自愈重试
            }
            finally
            {
                _inIdle = false;
            }
        }

        // ---- 刷新编排（异步：发出 compose 立即返回；结果由 OnPanelMessage 落图）----

        /// <summary>发出一次后台 compose 请求（不阻塞、不等回包）。面板未就绪保留脏标记由 Idle 重试（15s 超时提示）。</summary>
        private static void TryStartRefresh(Session s)
        {
            var doc = s.Doc;
            var ed = doc.Editor;
            int now = Environment.TickCount;

            // 后台刷新：面板只初始化不显示（builder-check 拍板：隐藏面板不得被反复弹出抢焦点）
            Commands.EnsurePanelVisible(false);
            var host = PanelHost.Instance;
            if (host == null || host.IsDisposed)
            {
                s.State.ResetForArm(now); // 面板不可用：停止自动重试，等下次视图变更
                NotifyFailure(s, ed, "面板不可用");
                return;
            }
            if (!host.PanelReady)
            {
                // 面板首次初始化异步：不阻塞主线程、保持脏标记，每轮 Idle 轻量重查；15s 未就绪提示并停止
                s.State.BeginWaitPanelReady(now);
                if (s.State.IsPanelReadyTimedOut(now))
                {
                    s.State.ResetForArm(now);
                    NotifyFailure(s, ed,
                        $"面板 {BackgroundComposeState.PanelReadyTimeoutMs / 1000}s 内未就绪");
                }
                return;
            }
            s.State.ClearPanelReadyWait();

            var geo = GeoRefStore.TryLoad(doc); // 每次重读：重新定位立即生效
            if (geo == null)
            {
                // 定位丢失（用户清 NOD）→ 自动解除跟随（R1：背景即删，与「不入库」口径一致）
                StopFollowingGeoLost(s);
                return;
            }

            // 视口 → 图纸 bbox（ViewBbox 守卫：非法 → 一次性提示，跳过本次）
            var view = ed.GetCurrentView();
            LogViewState(view); // R5 诊断行：旋转视图持久偏的根因定位用（%TEMP%\opencode\bgview.log）
            if (IsTransientGarbageView(view))
            {
                s.State.ClearDirty(); // R5 瞬态守卫（首刷路径同护）
                return;
            }
            double west, south, east, north;
            try
            {
                // R5：平面俯视图（视图方向沿 Z）带 twist → 旋转感知 AABB；倾斜/侧视 → 轴对齐近似（平面背景几何上铺不满，边界见文档）
                var dir = view.ViewDirection;
                var b = Math.Abs(dir.Z) > 0.9999
                    ? ViewBbox.ComputeRotated(view.CenterPoint.X, view.CenterPoint.Y, view.Width, view.Height, view.ViewTwist)
                    : ViewBbox.Compute(view.CenterPoint.X, view.CenterPoint.Y, view.Width, view.Height);
                west = b.West; south = b.South; east = b.East; north = b.North;
            }
            catch (ArgumentException)
            {
                s.State.ClearDirty(); // 非法视口：跳过本次（与旧行为一致），等下次视图变更
                if (!s.ViewInvalidNotified)
                {
                    s.ViewInvalidNotified = true;
                    ed.WriteMessage("\n地图背景：当前视口范围非法（宽/高非正），已跳过刷新。");
                }
                return;
            }

            var box = geo.ToGeoBox(west, south, east, north);
            EnsureMessageSubscription();
            long reqId = Commands.NextReqId();
            // 清脏 + 记在途请求号（若此前已有在途请求：请求号被新值替代，旧回包到达时 reqId 不匹配即丢弃；
            // 面板端收到新 compose 也会中止旧合成）
            s.State.StartRequest(reqId, now);
            s.PendingWest = west;
            s.PendingSouth = south;
            s.PendingEast = east;
            s.PendingNorth = north;
            try
            {
                host.PostToPanel(Bridge.BuildCompose(
                    reqId, box.MinLng, box.MinLat, box.MaxLng, box.MaxLat, Commands.ComposeWidthPx));
            }
            catch (Exception ex)
            {
                ClearPending(s);
                NotifyFailure(s, ed, ex.Message);
            }
        }

        /// <summary>回包成功：JPEG 解码 → 唯一临时文件（每刷递增）→ BackgroundRefresher 原位更新（按请求时视口快照）。</summary>
        private static void ApplyComposeResult(
            Session s, Document doc, string dataUrl, double west, double south, double east, double north)
        {
            var ed = doc.Editor;
            if (string.IsNullOrEmpty(dataUrl))
            {
                NotifyFailure(s, ed, "面板返回空图");
                return;
            }

            byte[] bytes;
            try { bytes = Screenshot.DecodeJpeg(dataUrl); }
            catch (ArgumentException ex) { NotifyFailure(s, ed, ex.Message); return; }

            // R1：每刷唯一临时文件名（永不重写同一路径→句柄锁根除）；不写 DWG 目录、不污染交付
            string prevPath = s.LastTempPath;
            s.TempIndex++;
            string path = BackgroundRefresher.BuildTempPath(s.TempTag, s.TempIndex);
            try { BackgroundRefresher.WriteSessionTempBytes(path, bytes); }
            catch (Exception ex) { NotifyFailure(s, ed, "背景写盘失败：" + ex.Message); return; }

            try
            {
                s.EntityId = BackgroundRefresher.UpdateOrInsert(
                    doc, s.EntityId, path, DefKey,
                    new Point3d(west, south, 0),
                    new Vector2d(east - west, north - south));
                s.LastTempPath = path;
                if (prevPath != null && prevPath != path)
                    BackgroundRefresher.TryDeleteFileQuiet(prevPath); // 尽力删上一份；句柄锁则留给 CleanupAll 目录级清理
            }
            catch (Exception ex) { NotifyFailure(s, ed, ex.Message); return; }

            s.FailureNotified = false;
        }

        /// <summary>定位丢失：自动解除跟随并清理（R1：背景即删，与「不入库」口径一致）。</summary>
        private static void StopFollowingGeoLost(Session s)
        {
            var doc = s.Doc;
            var ed = doc.Editor;
            s.Armed = false;
            ClearPending(s);
            s.State.ResetForArm(Environment.TickCount);
            UnhookView(doc, s);
            UnhookSave(doc, s);
            BackgroundRefresher.EraseEntityQuiet(doc, s.EntityId);
            s.EntityId = ObjectId.Null;
            BackgroundRefresher.EraseDefQuiet(doc, DefKey);
            BackgroundRefresher.TryDeleteFileQuiet(s.LastTempPath);
            s.LastTempPath = null;
            _sessions.Remove(doc);
            MaybeUnhookIdle();
            ed.WriteMessage("\n地图背景：定位已丢失，跟随已停止。");
        }

        /// <summary>作废在途请求：其后到达的旧回包 reqId 不匹配，一律丢弃。</summary>
        private static void ClearPending(Session s)
        {
            s.State.CancelPending();
        }

        private static void NotifyFailure(Session s, Editor ed, string reason)
        {
            if (s.FailureNotified) return;
            s.FailureNotified = true;
            ed.WriteMessage("\n地图背景刷新失败：" + reason + "；将随下次视图变更重试。");
        }

        /// <summary>R5：DVIEW 扭转瞬态垃圾视图态判别——center 恰为 (0,0) 且 ViewDirection 非单位向量共现（真机日志实锤的瞬态签名）；
        /// 该态下 GetCurrentView 返回垃圾值，按其摆放背景会偏，需后续正常视图变更才自愈 → 守卫跳过刷新。</summary>
        private static bool IsTransientGarbageView(Autodesk.AutoCAD.DatabaseServices.ViewTableRecord view)
        {
            if (view == null) return false;
            var d = view.ViewDirection;
            double len = Math.Sqrt(d.X * d.X + d.Y * d.Y + d.Z * d.Z);
            return Math.Abs(len - 1.0) > 0.01 && view.CenterPoint.X == 0.0 && view.CenterPoint.Y == 0.0;
        }

        /// <summary>R5：纸空间守卫判别——CurrentSpaceId ≠ 缓存的模型空间 ObjectId=当前在布局标签页。
        /// 缓存缺失（异常路径）不守卫（退化为旧行为，不更糟）。</summary>
        private static bool IsPaperSpace(Session s)
        {
            if (s == null || s.ModelSpaceId == ObjectId.Null) return false;
            try { return s.Doc.Database.CurrentSpaceId != s.ModelSpaceId; }
            catch { return false; }
        }

        /// <summary>取模型空间 ObjectId（MAPBG 开启时缓存一次，OnIdle 比对零事务）。失败静默→守卫退化。</summary>
        private static ObjectId GetModelSpaceId(Document doc)
        {
            try
            {
                using (var tr = doc.Database.TransactionManager.StartTransaction())
                {
                    var bt = (BlockTable)tr.GetObject(doc.Database.BlockTableId, OpenMode.ForRead);
                    var id = bt[BlockTableRecord.ModelSpace];
                    tr.Commit();
                    return id;
                }
            }
            catch { return ObjectId.Null; }
        }

        /// <summary>R5 诊断行：每次刷新覆写追加视图状态（twist 弧度/视图方向/中心/宽高）到 %TEMP%\opencode\bgview.log——旋转视图铺满问题真机定位用；静默失败。</summary>
        private static void LogViewState(Autodesk.AutoCAD.DatabaseServices.ViewTableRecord view)
        {
            try
            {
                var dir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "opencode");
                System.IO.Directory.CreateDirectory(dir);
                var line = string.Format(
                    "{0:yyyy-MM-dd HH:mm:ss} twist={1:F4} dir=({2:F3},{3:F3},{4:F3}) center=({5:F2},{6:F2}) WH=({7:F2},{8:F2})",
                    DateTime.Now, view.ViewTwist, view.ViewDirection.X, view.ViewDirection.Y, view.ViewDirection.Z,
                    view.CenterPoint.X, view.CenterPoint.Y, view.Width, view.Height);
                System.IO.File.AppendAllText(System.IO.Path.Combine(dir, "bgview.log"), line + Environment.NewLine);
            }
            catch { /* 静默：诊断日志缺失不影响功能 */ }
        }
    }
}
