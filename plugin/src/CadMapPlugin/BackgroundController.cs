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
    /// CommandInProgress 非空（用户命令中）跳过、距上次视图变更 ≥1 秒（防抖）→ 刷新。
    /// 刷新链：GeoRefStore.TryLoad（每次重读，重新定位立即生效）→ ViewBbox（外扩25%）→
    /// GeoRef.ToGeoBox → Commands.WaitForCompose（DoEvents 消息泵）→ 唯一临时文件名 JPEG（%TEMP%，句柄锁根除）→ BackgroundRefresher 原位更新。
    /// 保存钩子（R1）：Document.CommandWillStart 命中 SAVE/QSAVE/SAVEAS → 保存前删背景实体 → 交付 DWG 恒干净。
    /// 每次刷新=1 事务=1 条撤销记录（公开 API 无撤销抑制——设计文档「撤销的现实」）。
    /// MAPBG 关=删背景实体+孤儿 def+临时文件；文档销毁/Terminate 清理。
    /// </summary>
    public static class BackgroundController
    {
        /// <summary>防抖毫秒：停止缩放/平移约 1 秒后刷新（「跟随」唯一合理形态——设计文档 §4）。</summary>
        private const int DebounceMs = 1000;

        /// <summary>会话栅格定义的稳定字典键（R1：临时文件名每刷递增，不能当键；单键复用+SourceFileName 同步）。</summary>
        private const string DefKey = "MAPBG_SESSION";

        private sealed class Session
        {
            public Document Doc;
            public ObjectId EntityId = ObjectId.Null; // 背景实体（原位更新对象；失效→重建）
            public bool Armed;
            public bool Dirty;                        // 视图已变更，待刷新
            public int LastChangeMs;                   // 上次视图变更时刻（Environment.TickCount）
            public bool FailureNotified;               // 失败提示每会话一次（成功后复位）
            public bool ViewInvalidNotified;           // 视口非法提示一次
            public EventHandler ViewHandler;           // ViewChanged 订阅引用（退订用）
            public CommandEventHandler SaveHandler;    // CommandWillStart 订阅引用（R1：保存类命令前删背景）
            public string TempTag = Guid.NewGuid().ToString("N"); // 会话临时文件前缀（多文档互不串扰）
            public int TempIndex;                      // 临时文件序号（每刷递增→唯一文件名）
            public string LastTempPath;                // 最近临时 jpg 路径（会话结束尽力删）
            public ObjectId ModelSpaceId = ObjectId.Null; // R5：模型空间 ObjectId（MAPBG 开启时缓存一次）——纸空间守卫用：CurrentSpaceId≠它=在布局标签页，跳过刷新（纸空间视图参数是图纸单位，拿去摆模型空间背景=背景搬飞，用户回报）
        }

        private static readonly Dictionary<Document, Session> _sessions = new Dictionary<Document, Session>();
        private static bool _idleHooked;
        private static bool _destroyHooked;
        private static bool _refreshing;               // 重入守卫（DoEvents 泵内 Idle 会再入）

        /// <summary>MAPBG 切换。未定位 → 中文提示，不开。（R1：背景=会话期临时下衬，无「图纸已保存」前提。）</summary>
        public static void Toggle(Document doc)
        {
            if (doc == null) return;
            Session s;
            _sessions.TryGetValue(doc, out s);

            if (s != null && s.Armed)
            {
                s.Armed = false;
                s.Dirty = false;
                UnhookView(doc, s);
                UnhookSave(doc, s);
                BackgroundRefresher.EraseEntityQuiet(doc, s.EntityId); // R1：关=背景即删（不入库）
                s.EntityId = ObjectId.Null;
                BackgroundRefresher.EraseDefQuiet(doc, DefKey);        // R1：孤儿定义清理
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
            s.ModelSpaceId = GetModelSpaceId(doc); // R5 纸空间守卫：缓存模型空间 ObjectId（开一次，后续比对零事务）
            s.Dirty = false; // 首刷由下方同步完成；不留脏标记（评审备案1：避免 Idle 再白刷一次+多一条撤销）
            s.LastChangeMs = Environment.TickCount; // 以当前为基准：开启后首次视图变更走正常 1s 防抖
            if (IsPaperSpace(s))
            {
                // R5：布局标签页下首刷推迟——纸空间视图参数（图纸单位）不得驱动模型空间背景；切回模型标签页时 ViewChanged 触发自动补刷
                doc.Editor.WriteMessage("\n地图背景：开——当前在布局标签页，切回模型空间后约 1 秒生效。");
                return;
            }
            doc.Editor.WriteMessage("\n地图背景：开——缩放/平移图纸后约 1 秒自动刷新；背景仅会话浏览，保存图纸时自动清除、不入库。再跑一次 MAPBG 关闭。");
            TryRefresh(s);
        }

        /// <summary>MAPLOCATE 定位成功后调用：该文档背景在跟随 → 脏标记（下次 Idle 立即用新定位刷新）。</summary>
        public static void NotifyGeoChanged(Document doc)
        {
            Session s;
            if (doc != null && _sessions.TryGetValue(doc, out s) && s.Armed)
            {
                s.Dirty = true;
                s.LastChangeMs = Environment.TickCount - DebounceMs - 1;
            }
        }

        /// <summary>插件 Terminate：清会话+退订全部事件钩子+清理会话临时目录（R1）。</summary>
        public static void CleanupAll()
        {
            foreach (var kv in _sessions)
            {
                UnhookView(kv.Key, kv.Value);
                UnhookSave(kv.Key, kv.Value);
            }
            _sessions.Clear();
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
                s.Dirty = true;
                s.LastChangeMs = Environment.TickCount;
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

        private static void OnIdle(object sender, EventArgs e)
        {
            try
            {
                if (_refreshing) return; // DoEvents 泵内 Idle 再入 → 跳过
                var docs = new List<Document>(_sessions.Keys);
                bool anyArmed = false;
                foreach (var doc in docs)
                {
                    Session s;
                    if (!_sessions.TryGetValue(doc, out s) || !s.Armed) continue;
                    anyArmed = true;
                    if (!s.Dirty) continue;
                    // 用户命令进行中（画线等）不刷新——命令结束后下一次 Idle 补刷
                    if (!string.IsNullOrEmpty(doc.CommandInProgress)) continue;
                    if (Environment.TickCount - s.LastChangeMs < DebounceMs) continue;
                    // R5：纸空间守卫——布局标签页下不刷新（移动 MV 视口/平移纸空间也触发 ViewChanged，
                    // 纸空间视图参数=图纸单位，拿去摆模型空间背景=背景搬飞，用户回报）；保留脏标记，切回模型标签页 ViewChanged 触发补刷
                    if (IsPaperSpace(s)) continue;
                    // R5：DVIEW 扭转瞬态垃圾视图态守卫（真机日志实锤：center=(0,0) 且 ViewDirection 非单位共现=瞬态；
                    // 按瞬态盒摆放背景会偏，需后续视图变更才自愈）——跳过本次、保留脏标记待正常态刷新
                    if (IsTransientGarbageView(doc.Editor.GetCurrentView())) continue;
                    s.Dirty = false;
                    TryRefresh(s);
                }
                if (!anyArmed) MaybeUnhookIdle();
            }
            catch
            {
                // 宿主级异常兜底：不上抛；脏标记仍在，下次 Idle 自愈重试
            }
        }

        // ---- 刷新编排 ----

        private static void TryRefresh(Session s)
        {
            var doc = s.Doc;
            var ed = doc.Editor;
            var prevRefreshing = _refreshing; // 评审应该修2：save/restore 守卫——嵌套调用时内层 finally 不清外层守卫
            _refreshing = true;
            try
            {
                var geo = GeoRefStore.TryLoad(doc);
                if (geo == null)
                {
                    // 定位丢失（用户清 NOD）→ 自动解除跟随（R1：背景即删，与「不入库」口径一致）
                    s.Armed = false;
                    s.Dirty = false;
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
                    return;
                }

                // 视口 → 图纸 bbox（ViewBbox 守卫：非法 → 一次性提示，跳过本次）
                var view = ed.GetCurrentView();
                LogViewState(view); // R5 诊断行：旋转视图持久偏的根因定位用（%TEMP%\opencode\bgview.log）
                if (IsTransientGarbageView(view)) return; // R5 瞬态守卫（首刷路径同护）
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
                    if (!s.ViewInvalidNotified)
                    {
                        s.ViewInvalidNotified = true;
                        ed.WriteMessage("\n地图背景：当前视口范围非法（宽/高非正），已跳过刷新。");
                    }
                    return;
                }

                var box = geo.ToGeoBox(west, south, east, north);
                string dataUrl = Commands.WaitForCompose(ed, box, "地图背景", false); // 后台刷新：只初始化不显示（builder-check 拍板）
                if (dataUrl == null) return; // WaitForCompose 已中文提示（label=地图背景）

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
            catch (Exception ex)
            {
                NotifyFailure(s, ed, ex.Message);
            }
            finally
            {
                _refreshing = prevRefreshing;
            }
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
