using System;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.EditorInput;
using Autodesk.AutoCAD.Geometry;
using Autodesk.AutoCAD.Runtime;

namespace CadMapPlugin
{
    /// <summary>命令入口（计划 T4 用英文命令名；中文名待真机确认 Unicode 可行后再议）。</summary>
    public static class Commands
    {
        /// <summary>取点等待超时（毫秒）：面板无回信时中文提示取消（Review Focus #9 禁硬阻塞：消息泵+超时兜底）。</summary>
        private const long PickTimeoutMs = 120_000;

        /// <summary>合成等待超时（毫秒）：瓦片下载量可能大，给 180s（仍走消息泵，禁硬阻塞）；后台异步刷新共用同一上限。</summary>
        internal const long ComposeTimeoutMs = BackgroundComposeState.ComposeTimeoutMs;

        /// <summary>截图输出宽度（px）：2048 基准（数学前提；高由面板按墨卡托跨度比定）。</summary>
        internal const long ComposeWidthPx = 2048;

        private static long _reqId;

        /// <summary>分配全局递增请求号（compose/pick 回包按 reqId 匹配；后台异步刷新与前台 WaitForCompose 共用）。</summary>
        internal static long NextReqId()
        {
            return Interlocked.Increment(ref _reqId);
        }

        /// <summary>打开/隐藏地图参照面板（浮动非模态）。</summary>
        [CommandMethod("MAPPANEL")]
        public static void MapPanel()
        {
            PanelHost.ShowPanel();
        }

        /// <summary>重新显示浮动工具栏（R2 块①：✕ 隐藏后用 MAPTOOL 重显；启动时 Plugin.Initialize 亦调用）。</summary>
        [CommandMethod("MAPTOOL")]
        public static void MapTool()
        {
            Toolbar.ShowToolbar();
        }

        /// <summary>
        /// 把 CAD 视口平移到给定地理点（WGS-84 度），缩放比例不变（R2 块①：工具栏搜索结果双击）。
        /// 未定位 → 中文提示跑 MAPLOCATE（复用 MAPSHOT/MAPBG 文案）。
        /// 实现（R3 ②真机修复）：ViewTableRecord 副本改写不生效（真机实证），改走命令行
        /// "_ZOOM _C x,y H "——ZOOM C 提示序列=中心点→高度（默认值=当前高度，Enter 即缩放不变）。
        /// </summary>
        public static void JumpToGeo(double lat, double lng)
        {
            var doc = Autodesk.AutoCAD.ApplicationServices.Application.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            var ed = doc.Editor;

            var geo = GeoRefStore.TryLoad(doc);
            if (geo == null)
            {
                ed.WriteMessage("\n未定位：请先运行 MAPLOCATE 完成定位。");
                return;
            }

            var xy = geo.ToDrawing(new GeoPoint(lat, lng));
            JumpMarker.Mark(doc, new Point3d(xy.Item1, xy.Item2, 0)); // R3 C：跳转同时落临时标记（红环）
            var view = ed.GetCurrentView();
            double h = view != null && view.Height > 0 ? view.Height : 1.0;
            string cmd = string.Format(
                System.Globalization.CultureInfo.InvariantCulture,
                "_ZOOM _C {0},{1} {2} ",
                xy.Item1, xy.Item2, h);
            doc.SendStringToExecute(cmd, true, false, true);
        }

        /// <summary>
        /// 定位流程（T5 设计定案：1 点模式）：图纸原点 → 面板取地理原点 → GeoRef.FromOrigin（比例恒 1 单位=1 米，约定给定）→ NOD 持久化。
        /// 取点等待用 DoEvents 消息泵（不硬阻塞）；一次性事件订阅防串扰。
        /// </summary>
        [CommandMethod("MAPLOCATE")]
        public static void MapLocate()
        {
            var doc = Autodesk.AutoCAD.ApplicationServices.Application.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            var ed = doc.Editor;

            var existing = GeoRefStore.TryLoad(doc);
            if (existing != null)
            {
                ed.WriteMessage("\n已存在定位。");
                if (!ConfirmRelocate(ed)) return;
            }

            var p1 = ed.GetPoint("\n指定图纸原点（图纸上与地面原点对应的点）: ");
            if (p1.Status != PromptStatus.OK) { ed.WriteMessage("\n定位已取消。"); return; }
            var g1 = WaitForPanelPick(ed, "取点：请在面板地图点击与图纸原点对应的地面位置，Esc 取消");
            if (g1 == null) return;

            GeoRef geo;
            try
            {
                geo = GeoRef.FromOrigin(p1.Value.X, p1.Value.Y, g1.Value);
            }
            catch (ArgumentException ex)
            {
                ed.WriteMessage("\n" + ex.Message);
                return;
            }

            try
            {
                GeoRefStore.Save(doc, geo);
            }
            catch (System.Exception ex)
            {
                ed.WriteMessage("\n定位已标定但持久化失败: " + ex.Message);
                return;
            }
            ed.WriteMessage($"\n定位完成：图纸 ({p1.Value.X},{p1.Value.Y}) ↔ 地理 ({g1.Value.Lat:F6},{g1.Value.Lng:F6})，比例 1 单位 = 1 米。");
            BackgroundController.NotifyGeoChanged(doc);
        }

        /// <summary>已有定位时询问是否重新定位；返回 false = 取消命令。</summary>
        private static bool ConfirmRelocate(Editor ed)
        {
            var opts = new PromptKeywordOptions("\n是否重新定位？");
            opts.Keywords.Add("是");
            opts.Keywords.Add("否");
            opts.Keywords.Default = "是";
            var kx = ed.GetKeywords(opts);
            if (kx.Status != PromptStatus.OK || !string.Equals(kx.StringResult, "是", StringComparison.OrdinalIgnoreCase))
            {
                ed.WriteMessage("\n定位已取消。");
                return false;
            }
            return true;
        }

        /// <summary>
        /// 等待面板取点回信：先确保面板可见/就绪（WebView2 异步初始化），再发 cmd=pick，
        /// DoEvents 消息泵循环至收信/取消/超时（禁硬阻塞）；finally 退订防串扰。
        /// </summary>
        private static GeoPoint? WaitForPanelPick(Editor ed, string hint)
        {
            EnsurePanelVisible(true); // 定位需用户在面板地图上点击 → 必须可见
            var host = PanelHost.Instance;
            if (host == null || host.IsDisposed) return null;

            GeoPoint? result = null;
            bool cancelled = false;
            long pickReqId = NextReqId();

            void OnPanelMessage(string json)
            {
                var msg = Bridge.Parse(json);
                if (msg == null || msg.ReqId != pickReqId) return; // 只认本次取点回信
                if (msg.Ev == "pick-result") result = new GeoPoint(msg.Lat, msg.Lng);
                else if (msg.Ev == "pick-cancel") cancelled = true;
            }

            host.WebMessageJson += OnPanelMessage;
            try
            {
                // 面板首次初始化是异步的：等 ready 上限 15s
                var readySw = Stopwatch.StartNew();
                while (!host.PanelReady && readySw.ElapsedMilliseconds < 15000)
                {
                    System.Windows.Forms.Application.DoEvents();
                    Thread.Sleep(16);
                }
                if (!host.PanelReady)
                {
                    ed.WriteMessage("\n定位已取消：面板 15s 内未就绪。");
                    return null;
                }

                host.PostToPanel(Bridge.BuildPick(pickReqId, 1, hint));
                var sw = Stopwatch.StartNew();
                while (result == null && !cancelled && sw.ElapsedMilliseconds < PickTimeoutMs)
                {
                    System.Windows.Forms.Application.DoEvents();
                    Thread.Sleep(16);
                }

                if (cancelled) { ed.WriteMessage("\n定位已取消（面板内 Esc）。"); return null; }
                if (result == null) { ed.WriteMessage($"\n定位已取消：面板 {PickTimeoutMs / 1000}s 内无回信。"); return null; }
                return result;
            }
            finally
            {
                host.WebMessageJson -= OnPanelMessage;
            }
        }

        /// <summary>
        /// 确保面板可用：forceVisible=true（用户主动命令：定位/截图）→ 显示；
        /// false（MAPBG 后台刷新）→ 只初始化不显示（builder-check 拍板：隐藏面板不得被反复弹出抢焦点）。
        /// </summary>
        internal static void EnsurePanelVisible(bool forceVisible)
        {
            var host = PanelHost.Instance;
            if (host == null || host.IsDisposed)
            {
                if (forceVisible)
                {
                    PanelHost.ShowPanel();
                    return;
                }
                host = new PanelHost(); // 构造函数登记 Instance；后台路径不显示
            }
            if (forceVisible && !host.Visible) host.Show();
            else host.EnsureInitialized();
        }

        /// <summary>
        /// 截图流程（T6 MAPSHOT）：框选范围（模型空间两次 GetCorner）→ 图纸 bbox → 地理 bbox → 面板瓦片拼合 → JPEG 存盘（与 DWG 同目录）→ 锁定图层「地图截图」插入。
        /// 范围用 GetCorner 两次（模型空间，图纸坐标）；布局视口范围（简报候选 a）暂缓——AutoCAD 2022 无 Editor.ViewToViewport（反射核实），
        /// 且图纸空间坐标需视口比例换算，真机门 3 后再议。零面积框 → 中文提示重选（compose.ts 守卫已兜底）。
        /// </summary>
        [CommandMethod("MAPSHOT")]
        public static void MapShot()
        {
            var doc = Autodesk.AutoCAD.ApplicationServices.Application.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            var ed = doc.Editor;

            var geo = GeoRefStore.TryLoad(doc);
            if (geo == null)
            {
                ed.WriteMessage("\n未定位：请先运行 MAPLOCATE 完成定位。");
                return;
            }

            // 截图文件须与 DWG 同目录。注意取的是 Document.Name（真实 DWG 完整路径，SAVEAS 后同步更新），
            // 不能用 Database.Filename：AutoCAD 自动保存（SAVETIME）后会把后者改指向 %TEMP% 下的 .sv$ 临时文件
            // （AutoCAD 既定行为，真机/官方文档均证实），导致正常打开的图纸也被误判为「未存盘」。
            // 未存盘的新图 Document.Name 只有 "Drawing1.dwg"（无目录）→ 判不可用；此时退回记忆落点，
            // 都没有则提前拦截（放在框选之前，别让用户框完才发现存不了）。
            var remembered = ShotPathMemory.Get(doc);
            if (!Screenshot.TryResolveTarget(doc.Name, remembered, out var shotTarget, out var usedFallback))
            {
                ed.WriteMessage("\n" + Screenshot.UnusableDirectoryMessage);
                return;
            }
            if (usedFallback)
                ed.WriteMessage($"\n注意：当前图纸未指向有效目录，截图将沿用上次的有效目录：{shotTarget.Directory}");

            // R3 ⑩：GetCorner(string, Point3d) 重载把第二参当橡胶框锚点（真机实证：第一角提示时从 XY 原点画怪框）。
            // 改标准组合（同 ObjectARX 官方样例）：第一角 GetPoint（无锚点）；第二角 GetCorner 以第一角为基准（常规框选橡皮筋）。
            var p1 = ed.GetPoint(new PromptPointOptions("\n指定截图范围第一角: "));
            if (p1.Status != PromptStatus.OK) { ed.WriteMessage("\n截图已取消。"); return; }
            var p2 = ed.GetCorner(new PromptCornerOptions("\n指定截图范围对角: ", p1.Value));
            if (p2.Status != PromptStatus.OK) { ed.WriteMessage("\n截图已取消。"); return; }

            double west = Math.Min(p1.Value.X, p2.Value.X), east = Math.Max(p1.Value.X, p2.Value.X);
            double south = Math.Min(p1.Value.Y, p2.Value.Y), north = Math.Max(p1.Value.Y, p2.Value.Y);
            if (west == east || south == north)
            {
                ed.WriteMessage("\n截图范围非法（零面积），请重新框选。");
                return;
            }

            var box = geo.ToGeoBox(west, south, east, north);
            string dataUrl = WaitForCompose(ed, box, "截图", true); // MAPSHOT 用户主动命令：面板可见（T6 行为不变）
            if (dataUrl == null) return;

            byte[] bytes;
            try { bytes = Screenshot.DecodeJpeg(dataUrl); }
            catch (ArgumentException ex) { ed.WriteMessage("\n" + ex.Message); return; }

            string path = Screenshot.PathFor(shotTarget, DateTime.Now);

            try { BackgroundRefresher.WriteBytesRobust(doc, path, bytes); }
            catch (System.Exception ex) { ed.WriteMessage("\n截图保存失败: " + ex.Message); return; }

            ShotPathMemory.Set(doc, shotTarget.Directory, shotTarget.BaseName); // 有效落点入记忆（Filename 临时化后兜底）

            try
            {
                // Orientation 轴向量幅值 = 图纸空间总跨度（东西向, 南北向；单位=图纸单位=米）；插入点=bbox 西南角。缩放/对齐语义真机门 3 敲定。
                RasterInsert.Insert(doc, path, new Point3d(west, south, 0), new Vector2d(east - west, north - south));
            }
            catch (System.Exception ex)
            {
                ed.WriteMessage("\n截图已保存但插入图纸失败: " + ex.Message);
                return;
            }
            ed.WriteMessage($"\n截图完成：{path}");
        }

        /// <summary>
        /// 地图背景开关（需求 B MAPBG，R1）：开=视口跟随刷新（缩放/平移停约 1 秒；背景仅会话浏览，保存类命令执行前自动删除→交付 DWG 恒干净），关=停止跟随并清除背景实体。
        /// 守卫（未定位）与文案在 BackgroundController.Toggle。（R1：背景不写 DWG 目录，无「图纸已保存」前提。）
        /// </summary>
        [CommandMethod("MAPBG")]
        public static void MapBg()
        {
            var doc = Autodesk.AutoCAD.ApplicationServices.Application.DocumentManager.MdiActiveDocument;
            if (doc == null) return;
            BackgroundController.Toggle(doc);
        }

        /// <summary>
        /// 等待面板合成回信：先确保面板可用（forceVisible 见 EnsurePanelVisible），再发 cmd=compose，
        /// DoEvents 消息泵循环至收信/错误/超时（禁硬阻塞，同 WaitForPanelPick）；finally 退订防串扰。
        /// label=业务前缀（「截图」/「地图背景」，需求 B：消息文案随调用方区分）。internal：BackgroundController 复用。
        /// </summary>
        internal static string WaitForCompose(Editor ed, GeoBox box, string label, bool forceVisible)
        {
            EnsurePanelVisible(forceVisible);
            var host = PanelHost.Instance;
            if (host == null || host.IsDisposed)
            {
                ed.WriteMessage($"\n{label}已取消：面板不可用。");
                return null;
            }

            var reqId = NextReqId(); // 只接受本次请求的回包：后台刷新/过期回包按 reqId 过滤
            string dataUrl = null;
            string errorMsg = null;

            void OnPanelMessage(string json)
            {
                var msg = Bridge.Parse(json);
                if (msg == null || msg.ReqId != reqId) return;
                if (msg.Ev == "compose-result") dataUrl = msg.DataUrl;
                else if (msg.Ev == "compose-error") errorMsg = msg.Message;
            }

            host.WebMessageJson += OnPanelMessage;
            try
            {
                var readySw = Stopwatch.StartNew();
                while (!host.PanelReady && readySw.ElapsedMilliseconds < 15000)
                {
                    System.Windows.Forms.Application.DoEvents();
                    Thread.Sleep(16);
                }
                if (!host.PanelReady)
                {
                    ed.WriteMessage($"\n{label}已取消：面板 15s 内未就绪。");
                    return null;
                }

                // 前台主动合成（MAPSHOT）抢占面板合成通道：作废后台在途请求（回包丢弃），结束后由 Idle 补刷最新视口
                BackgroundController.YieldPanelToForegroundCompose();
                host.PostToPanel(Bridge.BuildCompose(reqId, box.MinLng, box.MinLat, box.MaxLng, box.MaxLat, ComposeWidthPx));
                var sw = Stopwatch.StartNew();
                while (dataUrl == null && errorMsg == null && sw.ElapsedMilliseconds < ComposeTimeoutMs)
                {
                    System.Windows.Forms.Application.DoEvents();
                    Thread.Sleep(16);
                }

                if (errorMsg != null) { ed.WriteMessage($"\n{label}失败：" + errorMsg); return null; }
                if (dataUrl == null) { ed.WriteMessage($"\n{label}已取消：面板 {ComposeTimeoutMs / 1000}s 内无回信。"); return null; }
                return dataUrl;
            }
            finally
            {
                host.WebMessageJson -= OnPanelMessage;
            }
        }
    }
}