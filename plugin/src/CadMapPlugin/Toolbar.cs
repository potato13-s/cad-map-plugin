using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CadMapPlugin
{
    /// <summary>
    /// 浮动工具栏（R2 块① + R3 ③④⑥ + R4/R5 修订）：白底直角无边框、彩色分功能图标、任意空白处可拖拽、
    /// 宽度自适应内容；四命令按钮（定位/截图/背景/面板）+ 搜索框常显 + 层级下拉（锁图纸缩放）+ 地图切换下拉 + ✕。
    /// R3 C：搜索回车自动弹结果框（弹框悬停移走折叠、单击命中跳转+高亮、坐标回车直跳不弹框）。
    /// z 序跟随 CAD：Win32 属主窗口（owned window）原生语义——恒在 CAD 之上、随 CAD 最小化、不遮其他应用、不拦宿主输入。
    /// 全程 try/catch 静默失败——工具栏是宿主 UI，插件异常不得炸 AutoCAD。
    /// </summary>
    public sealed class Toolbar : Form
    {
        // ---- R5：白底 + 彩色图标配色（美观修订：圆角/淡色悬停/留白）----
        private static readonly Color Bg = Color.White;
        private static readonly Color Ink = Color.FromArgb(51, 51, 51);
        private static readonly Color InkSoft = Color.FromArgb(119, 119, 119);
        private static readonly Color Sep = Color.FromArgb(232, 232, 232);
        private static readonly Color Border = Color.FromArgb(208, 208, 208);
        // 分功能淡色悬停（图标色混白 ~10%）：悬停即见功能色，克制不花哨
        private static readonly Color TintBlue = Color.FromArgb(232, 240, 254);
        private static readonly Color TintOrange = Color.FromArgb(253, 240, 230);
        private static readonly Color TintGreen = Color.FromArgb(232, 246, 236);
        private static readonly Color TintPurple = Color.FromArgb(240, 236, 251);
        private static readonly Color TintRed = Color.FromArgb(252, 235, 235);
        internal const int CornerRadius = 8;

        private static Toolbar instance;
        public static Toolbar Instance => instance;

        private bool shuttingDown;
        private bool wiredPanel; // 已订阅 PanelHost.WebMessageJson（防重复）
        private bool userHidden; // ✕ 用户隐藏标记：CAD 最小化同步不得重显

        private const string SearchHint = "输入地点名 或 纬度,经度，回车搜索";
        private TextBox searchBox;
        private SearchResultsPopup resultsPopup;
        private int contentH = 28;                 // R5：strip 行高（读回实际高度定，供整行垂直中线）
        private List<SearchHitPayload> lastHits;   // R5：悬停缓存上次结果（悬停搜索框开框用）
        private ComboBox zoomCombo;
        private ComboBox providerCombo; // R5 终修：地图切换（取代层级读数标签；cmd 'source' 与面板双向同步）
        private bool syncingProvider;    // 程序性 SelectedIndex 赋值防回环

        private static readonly string[] ProviderTexts = { "天地图", "高德卫星（免 Key）", "高德（需 Key）" };
        private static readonly string[] ProviderValues = { "tianditu", "amap-tiles", "amap" };
        private FlowLayoutPanel strip;
        private ToolTip tips;
        private Timer syncTimer;
        private Timer popupHideTimer;
        private Timer enterSearchTimer; // IME 回车防护：确认候选后 150ms 再取文本
        private long searchReqCounter;
        private long lastSearchReqId;
        private bool popupVisible;
        private bool dragging;
        private Point dragStart;
        private Point dragOrigin;

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
        private const int GWL_HWNDPARENT = -8;
        private bool ownerAttached;

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, string lParam);
        private const int EM_SETCUEBANNER = 0x1501;

        public Toolbar()
        {
            instance = this;
            Text = "地图工具";
            FormBorderStyle = FormBorderStyle.None; // 无边框（R4：白底样式）
            BackColor = Bg;
            ForeColor = Ink;
            Font = new Font("Microsoft YaHei UI", 9F);
            ShowInTaskbar = false;
            TopMost = false; // R4：跟随 CAD 窗口 z 序（非全局置顶），前台同步见 OnSyncTick
            StartPosition = FormStartPosition.Manual;
            Location = RestoreToolbarPosition(); // R5：记忆上次拖到的位置（注册表 HKCU\Software\CadMapPlugin；无效/缺失→默认 120,120）
            lastSavedPos = Location; posSaved = true; // 恢复的位置已在册（或为默认值，移动后才需落盘）
            BuildUi();
            FormClosing += OnFormClosing;
            Deactivate += (s, e) => ResetDrag(); // 工具栏失去激活（用户切走/点别处）→ 结束拖拽，防捕获卡死

            syncTimer = new Timer { Interval = 400 }; // R3 ③ 最小化同步 + 看门狗
            syncTimer.Tick += OnSyncTick;
            syncTimer.Start();

            popupHideTimer = new Timer { Interval = 350 }; // 悬停折叠防闪烁
            popupHideTimer.Tick += OnPopupHideTick;

            enterSearchTimer = new Timer { Interval = 150 }; // IME 回车防护
            enterSearchTimer.Tick += OnEnterSearchTick;
        }

        private void BuildUi()
        {
            tips = new ToolTip();

            var strip = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.LeftToRight,
                WrapContents = false,
                AutoSize = false,
                Padding = new Padding(10, 4, 6, 4),
                BackColor = Bg,
            };
            this.strip = strip;
            WireDrag(strip); // R4 拖拽修复：strip 铺满客户区盖住表单级鼠标事件，拖拽须挂到空白背景面上
            strip.Paint += (s, e) => // 1px 直角外框（strip 铺满客户区，表单级绘制不可见，改挂 strip；R5 用户定稿：去圆角）
            {
                using (var pen = new Pen(Border)) e.Graphics.DrawRectangle(pen, 0, 0, strip.ClientSize.Width - 1, strip.ClientSize.Height - 1);
            };

            strip.Controls.Add(MakeIconButton("定位", "MAPLOCATE ", ToolbarIcons.Locate, tips, TintBlue));
            strip.Controls.Add(MakeIconButton("截图", "MAPSHOT ", ToolbarIcons.Screenshot, tips, TintOrange));
            strip.Controls.Add(MakeIconButton("背景", "MAPBG ", ToolbarIcons.Background, tips, TintGreen));
            strip.Controls.Add(MakeIconButton("面板", "MAPPANEL ", ToolbarIcons.Panel, tips, TintPurple));
            strip.Controls.Add(MakeSeparator());

            // R5 定稿：去搜索按钮，搜索框常显（不再点击展开/折叠）
            searchBox = new TextBox { Width = 200, Height = 28, Visible = true, BackColor = Color.White, ForeColor = Ink, BorderStyle = BorderStyle.FixedSingle, Margin = new Padding(4, 0, 4, 0) };
            tips.SetToolTip(searchBox, SearchHint);
            searchBox.KeyDown += OnSearchKeyDown;
            searchBox.MouseEnter += OnSearchBoxMouseEnter; // R5 用户定稿：悬停开结果框
            searchBox.MouseLeave += (s, e) => SchedulePopupHide(); // 鼠标移走→防抖折叠
            strip.Controls.Add(searchBox);
            strip.Controls.Add(MakeSeparator());

            zoomCombo = new ComboBox { Width = 84, Height = 28, DropDownStyle = ComboBoxStyle.DropDownList, BackColor = Color.White, ForeColor = Ink, FlatStyle = FlatStyle.Standard, Margin = new Padding(2, 0, 2, 0) }; // R6：64 致字截断（真机回报）→ 加宽
            zoomCombo.Items.Add("跟随");
            for (int i = 1; i <= 18; i++) zoomCombo.Items.Add(i.ToString(CultureInfo.InvariantCulture)); // 图纸域固定 1..18（与读数判据同界）
            zoomCombo.SelectedIndex = 0;
            zoomCombo.SelectedIndexChanged += OnZoomComboChanged;
            tips.SetToolTip(zoomCombo, "图纸缩放层级：选层级=图纸视口缩放到该级；跟随=不作用图纸");
            strip.Controls.Add(zoomCombo);

            // R5 终修：层级读数标签 → 地图切换下拉（用户定稿：取消读数，切换上工具栏）
            providerCombo = new ComboBox { Width = 132, Height = 28, DropDownStyle = ComboBoxStyle.DropDownList, BackColor = Color.White, ForeColor = Ink, FlatStyle = FlatStyle.Standard, Margin = new Padding(2, 0, 2, 0) };
            foreach (var t in ProviderTexts) providerCombo.Items.Add(t);
            providerCombo.SelectedIndex = 0;
            FitProviderDropDown(); // R6：基线下拉宽度先按基线项实测（SyncProviderCombo 重建自定义项后再跑一次）
            providerCombo.SelectedIndexChanged += OnProviderComboChanged;
            tips.SetToolTip(providerCombo, "地图切换：面板地图源（与设置抽屉双向同步；自定义源按需动态追加）");
            strip.Controls.Add(providerCombo);
            strip.Controls.Add(MakeSeparator());

            var hideBtn = new Button { Text = "✕", Width = 28, Height = 28, FlatStyle = FlatStyle.Flat, BackColor = Bg, ForeColor = InkSoft, Margin = new Padding(1, 0, 1, 0) };
            hideBtn.FlatAppearance.BorderSize = 0;
            hideBtn.FlatAppearance.MouseOverBackColor = TintRed;
            hideBtn.FlatAppearance.MouseDownBackColor = TintRed;
            tips.SetToolTip(hideBtn, "隐藏工具栏（MAPTOOL 重显）");
            hideBtn.Click += (s, e) => { userHidden = true; userHiddenHide(); };
            strip.Controls.Add(hideBtn);

            Controls.Add(strip);
            NormalizeRowAlignment(); // R5 用户定稿：整行垂直中线（读回实际高度定行高 + margin 居中）
            FitWidth(); // R4：宽度自适应内容（去固定 640）

            // 搜索框占位提示（net48 无 PlaceholderText）：句柄强建后发 EM_SETCUEBANNER
            try
            {
                var _ = searchBox.Handle;
                SendMessage(searchBox.Handle, EM_SETCUEBANNER, (IntPtr)0, SearchHint);
            }
            catch { /* 静默：占位提示缺失不影响功能 */ }
        }

        private void userHiddenHide()
        {
            Hide();
        }

        private static Control MakeSeparator()
        {
            var p = new Panel { Width = 1, Height = 20, BackColor = Sep, Margin = new Padding(3, 4, 3, 4) }; // 28 高行内垂直居中
            return p;
        }

        private Button MakeIconButton(string tip, string command, Bitmap icon, ToolTip tips, Color hoverTint)
        {
            var b = new Button
            {
                Image = icon,
                Width = 28,
                Height = 28,
                FlatStyle = FlatStyle.Flat,
                BackColor = Bg,
                ForeColor = Ink,
                Margin = new Padding(1, 0, 1, 0),
            };
            b.FlatAppearance.BorderSize = 0;
            b.FlatAppearance.MouseOverBackColor = hoverTint; // 悬停=功能色淡调（圆角感由 Region 统一裁）
            b.FlatAppearance.MouseDownBackColor = hoverTint;
            tips.SetToolTip(b, tip);
            b.Click += (s, e) => RunCommand(command);
            return b;
        }

        private static void RunCommand(string command)
        {
            try
            {
                var doc = Autodesk.AutoCAD.ApplicationServices.Application.DocumentManager.MdiActiveDocument;
                doc?.SendStringToExecute(command, true, false, true);
            }
            catch
            {
                /* 宿主 UI：静默 */
            }
        }

        // ---- R4：拖拽修复 + 宽度自适应 ----

        /// <summary>拖拽挂到任意空白背景面（strip）：按钮保留点击语义。
        /// R5 终修：不用鼠标捕获（Control.Capture=false 不保证真 ReleaseCapture，OS 级捕获滞留会独占全部鼠标消息→CAD 失响应）；
        /// 改纯 delta 跟随——窗体位置=起点+光标位移，光标恒在窗体上，无需捕获；MouseLeave/看门狗/Deactivate 三重兜底复位。</summary>
        private void WireDrag(Control c)
        {
            c.MouseDown += (s, e) =>
            {
                if (e.Button != MouseButtons.Left) return;
                dragging = true;
                dragStart = Cursor.Position;
                dragOrigin = Location;
            };
            c.MouseMove += (s, e) =>
            {
                if (!dragging) return;
                Location = new Point(dragOrigin.X + Cursor.Position.X - dragStart.X, dragOrigin.Y + Cursor.Position.Y - dragStart.Y);
            };
            c.MouseUp += (s, e) => { if (dragging) ResetDrag(); };
            c.MouseLeave += (s, e) => { if (dragging) ResetDrag(); }; // 光标离开窗体=拖拽中止（无捕获下唯一逃逸路径）
        }

        /// <summary>复位拖拽态（无捕获时代只需清标志；ReleaseCapture 双保险）+ R5：位置变更时落盘（注册表）。</summary>
        private void ResetDrag()
        {
            dragging = false;
            if (!posSaved || lastSavedPos != Location) // 去重：点击/失焦也走此路径，位置未变不写注册表
            {
                SaveToolbarPosition(this);
                lastSavedPos = Location;
                posSaved = true;
            }
        }

        private Point lastSavedPos;
        private bool posSaved;

        // ---- R5：工具栏位置记忆（注册表 HKCU\Software\CadMapPlugin）----

        private const string RegPath = @"Software\CadMapPlugin";
        private static readonly Point DefaultToolbarPos = new Point(120, 120);

        /// <summary>恢复上次位置：注册表有值且落在虚拟屏幕内→用；缺失/越界（换屏/换分辨率）→默认。静默。</summary>
        private static Point RestoreToolbarPosition()
        {
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(RegPath))
                {
                    if (key == null) return DefaultToolbarPos;
                    var x = key.GetValue("ToolbarX");
                    var y = key.GetValue("ToolbarY");
                    if (!(x is int) || !(y is int)) return DefaultToolbarPos;
                    var p = new Point((int)x, (int)y);
                    var vs = SystemInformation.VirtualScreen; // 越界=换屏/分辨率变了，回默认，防不可达
                    if (p.X < vs.Left || p.X > vs.Right - 50 || p.Y < vs.Top || p.Y > vs.Bottom - 30) return DefaultToolbarPos;
                    return p;
                }
            }
            catch { return DefaultToolbarPos; }
        }

        /// <summary>落盘当前位置（拖拽结束/失焦时调用；写失败静默——记忆是增益不是功能前提）。</summary>
        private static void SaveToolbarPosition(Control c)
        {
            try
            {
                using (var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(RegPath))
                {
                    key?.SetValue("ToolbarX", c.Location.X, Microsoft.Win32.RegistryValueKind.DWord);
                    key?.SetValue("ToolbarY", c.Location.Y, Microsoft.Win32.RegistryValueKind.DWord);
                }
            }
            catch { /* 静默 */ }
        }

        /// <summary>宽度自适应内容：按子控件实宽+边距求和（搜索框收起窄、展开加宽；每次显隐切换重算）。</summary>
        private void FitWidth()
        {
            try
            {
                int w = strip.Padding.Horizontal + 8; // +8：1px 边框两侧 + 尾部余量（真机回报 ✕ 被裁，求和贴边致末控件 clipped）
                foreach (Control c in strip.Controls) w += c.Width + c.Margin.Horizontal;
                ClientSize = new Size(Math.Max(w, 240), contentH + strip.Padding.Vertical); // 高度随 strip 行高（NormalizeRowAlignment 定）；直角
            }
            catch { /* 静默：保持现宽 */ }
        }

        /// <summary>圆角矩形路径（供 Region 与边框绘制共用）。</summary>
        internal static GraphicsPath RoundedRectPath(int width, int height, int radius)
        {
            var path = new GraphicsPath();
            int d = radius * 2;
            if (width <= 0 || height <= 0) { path.AddRectangle(new Rectangle(0, 0, Math.Max(width, 1), Math.Max(height, 1))); return path; }
            path.AddArc(0, 0, d, d, 180, 90);
            path.AddArc(width - d, 0, d, d, 270, 90);
            path.AddArc(width - d, height - d, d, d, 0, 90);
            path.AddArc(0, height - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        /// <summary>句柄创建即挂属主：工具栏成为 CAD 主窗口的 owned window（Win32 原生「跟随」语义——
        /// 恒在属主之上、随属主最小化、不遮其他应用、不拦宿主输入；AutoCAD 自家浮动面板同款机制）。
        /// R5 终修：启动期 MainWindowHandle 可能为 0（主窗口未建好）→ 挂不上不致命，OnSyncTick 每 400ms 重试直到成功。</summary>
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            TryAttachOwner();
        }

        private int ownerAttempts;
        private string ownerLastError = "";

        private void TryAttachOwner()
        {
            if (ownerAttached) return;
            ownerAttempts++;
            try
            {
                var acadHwnd = Process.GetCurrentProcess().MainWindowHandle;
                if (acadHwnd != IntPtr.Zero && IsWindow(acadHwnd))
                {
                    SetWindowLongPtr(this.Handle, GWL_HWNDPARENT, acadHwnd);
                    int err = Marshal.GetLastWin32Error(); // SetLastError=true：非 0=挂载失败，继续重试
                    if (err == 0) { ownerAttached = true; return; }
                    ownerLastError = "SetWindowLongPtr err=" + err;
                }
                else ownerLastError = "MainWindowHandle=" + acadHwnd;
            }
            catch (Exception ex) { ownerLastError = ex.GetType().Name + ": " + ex.Message; }
            if (ownerAttempts == 25) WriteOwnerDiag(); // 连续 ~10s 挂不上 → 诊断日志（句柄拿错/P-Invoke 炸均可定位）
        }

        private void WriteOwnerDiag()
        {
            try
            {
                var dir = Path.Combine(Environment.GetEnvironmentVariable("TEMP") ?? ".", "opencode");
                Directory.CreateDirectory(dir);
                File.AppendAllText(Path.Combine(dir, "toolbar_owner.log"),
                    DateTime.Now.ToString("s") + " 属主未挂载: " + ownerLastError + Environment.NewLine);
            }
            catch { /* 静默：诊断尽力而为 */ }
        }

        [DllImport("user32.dll")]
        private static extern bool IsWindow(IntPtr hWnd);

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (shuttingDown) return;
            e.Cancel = true; // ✕ = 隐藏不销毁（保持搜索/层级状态）
            userHidden = true;
            Hide();
        }

        /// <summary>静态入口：无实例则创建，再显示（MAPTOOL 命令用；启动时 Plugin.Initialize 调用）。</summary>
        public static void ShowToolbar()
        {
            try
            {
                if (instance == null || instance.IsDisposed) instance = new Toolbar();
                instance.wiredPanel = false;
                instance.userHidden = false;
                instance.EnsurePanelAndSubscribe();
                instance.Show();
                instance.BringToFront();
            }
            catch
            {
                /* 宿主 UI：静默 */
            }
        }

        /// <summary>确保面板隐藏初始化并订阅其来信（搜索结果路由）。</summary>
        private void EnsurePanelAndSubscribe()
        {
            if (wiredPanel) return;
            var host = PanelHost.Instance;
            if (host == null || host.IsDisposed)
            {
                host = new PanelHost(); // 构造登记 Instance；后台路径不显示
            }
            host.WebMessageJson += OnPanelMessage;
            wiredPanel = true;
            try { host.EnsureInitialized(); } catch { /* 静默 */ }
        }

        private void OnPanelMessage(string json)
        {
            try
            {
                var msg = Bridge.Parse(json);
                if (msg == null) return;
                if (msg.Ev == "coord-jump") BeginInvoke(() => { HidePopup(); Commands.JumpToGeo(msg.Lat, msg.Lng); }); // R3 C：坐标回车直跳+标记，不弹框
                else if (msg.Ev == "search-results") BeginInvoke(() => FillResults(msg.ReqId, msg.Hits));
                else if (msg.Ev == "search-error") BeginInvoke(() => FillResults(msg.ReqId, ErrorHits(msg.Message)));
                else if (msg.Ev == "panel-state") BeginInvoke(() => SyncProviderCombo(msg.Provider, msg.Customs)); // R5 终修：面板地图源变更 → 工具栏 combo 同步
            }
            catch
            {
                /* 静默 */
            }
        }

        // ---- 搜索（R3 C：回车自动弹框、单击跳转、IME 防护；R5 定稿：搜索框常显、无搜索按钮）----

        private void OnSearchKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            enterSearchTimer.Stop();
            enterSearchTimer.Start(); // 150ms 后取文本：IME 回车确认候选后文本才完整
        }

        private void OnEnterSearchTick(object sender, EventArgs e)
        {
            enterSearchTimer.Stop();
            DoSearch(searchBox.Text);
        }

        private static List<SearchHitPayload> ErrorHits(string message)
        {
            var list = new List<SearchHitPayload>(1);
            list.Add(new SearchHitPayload { Name = string.IsNullOrEmpty(message) ? "搜索失败" : message, Address = "", Lat = double.NaN, Lng = double.NaN });
            return list;
        }

        private void DoSearch(string kw)
        {
            kw = (kw ?? "").Trim();
            HidePopup();
            if (kw == "") return;
            lastSearchReqId = ++searchReqCounter;
            ShowPopupNow(new List<SearchHitPayload> { new SearchHitPayload { Name = "搜索中…", Address = "", Lat = double.NaN, Lng = double.NaN } }); // 即时反馈
            EnsurePanelAndSubscribe();
            if (!WaitForPanelReady(15000))
            {
                FillResults(lastSearchReqId, ErrorHits("面板 15s 内未就绪，搜索失败"));
                return;
            }
            try
            {
                PanelHost.Instance?.PostToPanel(Bridge.BuildSearch(lastSearchReqId, kw));
            }
            catch
            {
                FillResults(lastSearchReqId, ErrorHits("面板不可用，搜索失败"));
            }
        }

        private void FillResults(long reqId, List<SearchHitPayload> hits)
        {
            if (hits == null) return;
            if (reqId != 0 && reqId != lastSearchReqId) return; // 过期回信丢弃（防旧搜索覆盖新搜索）
            currentHits.Clear();
            foreach (var h in hits) if (h != null) currentHits.Add(h);
            lastHits = currentHits; // R5：悬停缓存（悬停搜索框开框铺上次结果）
            if (resultsPopup != null && !resultsPopup.IsDisposed) resultsPopup.Fill(currentHits);
            else ShowPopupNow(currentHits);
        }

        private readonly List<SearchHitPayload> currentHits = new List<SearchHitPayload>();

        /// <summary>等待面板回 ready（DoEvents 消息泵 + 超时兜底，禁硬阻塞；同 Commands.WaitForPanelPick）。</summary>
        private static bool WaitForPanelReady(long timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (PanelHost.Instance == null || !PanelHost.Instance.PanelReady)
            {
                if (sw.ElapsedMilliseconds > timeoutMs) return false;
                Application.DoEvents();
                System.Threading.Thread.Sleep(16);
            }
            return true;
        }

        // ---- 结果弹框（R3 C：回车自动弹、单击跳转、悬停移走折叠）----

        /// <summary>R5 用户定稿：整行垂直中线——net48 TextBox/ComboBox 高度被字体度量吸附，设同值未必渲染同高；
        /// 读回各控件实际高度取最大为行高，margin 把每个控件垂直居中，窗体高度随行高。</summary>
        private void NormalizeRowAlignment()
        {
            try
            {
                CreateControl(); // 强建句柄，取吸附后的真实高度
                int rowH = 0;
                foreach (Control c in strip.Controls) rowH = Math.Max(rowH, c.Height);
                contentH = rowH;
                foreach (Control c in strip.Controls)
                {
                    int m = (rowH - c.Height) / 2;
                    c.Margin = new Padding(c.Margin.Left, m, c.Margin.Right, m);
                }
                ClientSize = new Size(ClientSize.Width, rowH + strip.Padding.Vertical);
            }
            catch { /* 静默：保持现状 */ }
        }

        /// <summary>R5 用户定稿：悬停搜索框开结果框——有上次结果铺上次；没搜过铺一行提示。</summary>
        private void OnSearchBoxMouseEnter(object sender, EventArgs e)
        {
            if (popupVisible) return;
            if (lastHits != null) ShowPopupNow(lastHits);
            else ShowPopupNow(null, SearchHint);
        }

        /// <summary>R5：每次显示后重跑行高归一——下拉框实际高度在布局后才定，OnShown 用最终高度再归一（用户回报：整体偏上/偏下）。</summary>
        protected override void OnShown(EventArgs e)
        {
            base.OnShown(e);
            if (!shuttingDown) { NormalizeRowAlignment(); FitWidth(); }
        }

        private void ShowPopupNow(List<SearchHitPayload> hits, string emptyStatus = null)
        {
            try
            {
                if (resultsPopup == null || resultsPopup.IsDisposed)
                {
                    resultsPopup = new SearchResultsPopup(this);
                    resultsPopup.MouseEnter += (s, e) => CancelPopupHide();
                    resultsPopup.MouseLeave += (s, e) => SchedulePopupHide();
                    try { var _ = resultsPopup.Handle; SetWindowLongPtr(resultsPopup.Handle, GWL_HWNDPARENT, this.Handle); } catch { } // 弹框挂工具栏为属主：恒在工具栏上、随其移动
                }
                resultsPopup.Fill(hits ?? new List<SearchHitPayload>(), emptyStatus);
                var pt = searchBox.RectangleToScreen(new Rectangle(Point.Empty, searchBox.Size));
                resultsPopup.Location = new Point(pt.Left, pt.Bottom);
                popupVisible = true;
                resultsPopup.Show();
                popupHideTimer.Stop();
            }
            catch
            {
                /* 静默 */
            }
        }

        private void SchedulePopupHide()
        {
            if (!popupVisible) return;
            popupHideTimer.Start();
        }

        private void CancelPopupHide()
        {
            popupHideTimer.Stop();
        }

        private void OnPopupHideTick(object sender, EventArgs e)
        {
            popupHideTimer.Stop();
            if (!popupVisible) return;
            var p = Cursor.Position;
            if (resultsPopup != null && !resultsPopup.IsDisposed)
            {
                var rect = resultsPopup.RectangleToScreen(new Rectangle(Point.Empty, resultsPopup.Size));
                if (rect.Contains(p)) { popupHideTimer.Start(); return; } // 鼠标仍在弹框上：续等
            }
            HidePopup();
        }

        internal void HidePopup()
        {
            popupVisible = false;
            popupHideTimer.Stop();
            try
            {
                if (resultsPopup != null && !resultsPopup.IsDisposed) resultsPopup.Hide();
            }
            catch
            {
                /* 静默 */
            }
        }

        // ---- 层级下拉（R3 ⑥：锁图纸缩放）----

        private void OnZoomComboChanged(object sender, EventArgs e)
        {
            string text = zoomCombo.SelectedItem as string;
            long? level = null;
            if (text != null && text != "跟随" && long.TryParse(text, out long lv)) level = lv;
            if (!level.HasValue) return; // 跟随：不作用图纸
            try
            {
                var doc = Autodesk.AutoCAD.ApplicationServices.Application.DocumentManager.MdiActiveDocument;
                if (doc == null) return;
                var view = doc.Editor.GetCurrentView();
                if (view == null) return;
                double lat = 0.0;
                var geo = GeoRefStore.TryLoad(doc);
                if (geo != null) lat = geo.ToGeo(view.CenterPoint.X, view.CenterPoint.Y).Lat;
                double h = ZoomLevels.HeightForLevel((int)level.Value, lat);
                string cmd = string.Format(
                    CultureInfo.InvariantCulture,
                    "_ZOOM _C {0},{1} {2} ",
                    view.CenterPoint.X, view.CenterPoint.Y, h);
                doc.SendStringToExecute(cmd, true, false, true);
            }
            catch
            {
                /* 静默 */
            }
        }

        private void OnSyncTick(object sender, EventArgs e)
        {
            try
            {
                // R5 终修：属主挂载重试直到成功（启动期 MainWindowHandle 可能为 0，挂上即停）
                TryAttachOwner();
                // R5 终修：z 序跟随改由 Win32 属主机制（TryAttachOwner）原生承担——owned window 恒在属主之上、
                // 随属主最小化、不遮其他应用；此处仅保留最小化兜底同步与看门狗。
                if (!userHidden)
                {
                    var hwnd = Process.GetCurrentProcess().MainWindowHandle;
                    bool iconic = hwnd != IntPtr.Zero && IsIconic(hwnd);
                    if (iconic && Visible) { HidePopup(); Hide(); }
                    else if (!iconic && !Visible) Show();
                }
                // 看门狗：dragging 卡死（任何异常路径）但左键已松 → 复位
                if (dragging && (Control.MouseButtons & MouseButtons.Left) == 0) ResetDrag();
                // R5 终修：层级读数取消（用户定稿）——OnSyncTick 仅余属主挂载/最小化兜底/看门狗
            }
            catch
            {
                /* 静默 */
            }
        }

        // ---- R5 终修：地图切换（取代层级读数）：combo 选择 → cmd 'source' 发面板；panel-state 回信同步 combo ----

        private void OnProviderComboChanged(object sender, EventArgs e)
        {
            if (syncingProvider) return;
            var value = ProviderValueOf(providerCombo.SelectedItem as string);
            if (value == null) return;
            try
            {
                var host = PanelHost.Instance;
                if (host != null) host.PostToPanel(Bridge.BuildSource(value));
            }
            catch { /* 宿主 UI：静默 */ }
        }

        private static string ProviderValueOf(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            for (int i = 0; i < ProviderTexts.Length; i++)
                if (ProviderTexts[i] == text) return ProviderValues[i];
            if (text.StartsWith("自定义：", StringComparison.Ordinal)) return "custom:" + text.Substring("自定义：".Length);
            return null;
        }

        /// <summary>panel-state 回信同步：地图源 → combo 选中；customs 列表 → 重建全部「自定义：名」项（R6：列表增删改即时同步工具栏）；syncingProvider 防回环。</summary>
        private void SyncProviderCombo(string provider, List<string> customs)
        {
            if (providerCombo == null || string.IsNullOrEmpty(provider)) return;
            syncingProvider = true;
            try
            {
                for (int i = providerCombo.Items.Count - 1; i >= 0; i--)
                {
                    var t = providerCombo.Items[i] as string;
                    if (t != null && t.StartsWith("自定义：", StringComparison.Ordinal)) providerCombo.Items.RemoveAt(i);
                }
                if (customs != null)
                {
                    foreach (var name in customs)
                    {
                        if (string.IsNullOrEmpty(name)) continue;
                        providerCombo.Items.Add("自定义：" + name);
                    }
                }
                int idx = -1;
                if (provider.StartsWith("custom:", StringComparison.Ordinal))
                {
                    string want = "自定义：" + provider.Substring("custom:".Length);
                    for (int i = ProviderTexts.Length; i < providerCombo.Items.Count; i++)
                        if ((providerCombo.Items[i] as string) == want) { idx = i; break; }
                }
                else
                {
                    for (int i = 0; i < ProviderValues.Length; i++)
                        if (ProviderValues[i] == provider) { idx = i; break; }
                }
                if (idx >= 0 && providerCombo.SelectedIndex != idx) providerCombo.SelectedIndex = idx;
                FitProviderDropDown();
            }
            finally { syncingProvider = false; }
        }

        /// <summary>R6：下拉列表宽度默认=控件宽致长条目截断（真机回报）——按最宽项实测字宽设 DropDownWidth。</summary>
        private void FitProviderDropDown()
        {
            try
            {
                int w = 0;
                foreach (var item in providerCombo.Items)
                {
                    var t = item as string;
                    if (t == null) continue;
                    int tw = TextRenderer.MeasureText(t, providerCombo.Font).Width;
                    if (tw > w) w = tw;
                }
                providerCombo.DropDownWidth = Math.Max(140, w + 36);
            }
            catch { /* 宿主 UI：静默 */ }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                shuttingDown = true;
                try { syncTimer?.Stop(); } catch { }
                try { popupHideTimer?.Stop(); } catch { }
                try { enterSearchTimer?.Stop(); } catch { }
                if (wiredPanel && PanelHost.Instance != null)
                {
                    try { PanelHost.Instance.WebMessageJson -= OnPanelMessage; } catch { }
                }
                instance = null;
            }
            base.Dispose(disposing);
        }
    }

    /// <summary>搜索结果弹框（R3 C + R4 白底）：无边框白底小窗，状态行+列表；单击命中→JumpToGeo+高亮；悬停移走由宿主折叠。z 序跟随工具栏（非置顶）。</summary>
    public sealed class SearchResultsPopup : Form
    {
        private readonly ListBox list;
        private readonly Label status;
        private readonly Toolbar owner;

        public SearchResultsPopup(Toolbar owner)
        {
            this.owner = owner;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = false; // R4：跟随 CAD z 序，不全局遮挡
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.White;
            Width = 360;
            KeyPreview = true;
            KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) { e.SuppressKeyPress = true; owner.HidePopup(); } };

            status = new Label { Dock = DockStyle.Top, Height = 22, ForeColor = Color.FromArgb(119, 119, 119), BackColor = Color.FromArgb(245, 245, 245), TextAlign = ContentAlignment.MiddleLeft, Padding = new Padding(6, 0, 0, 0) };
            list = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false, BackColor = Color.White, ForeColor = Color.FromArgb(51, 51, 51), BorderStyle = BorderStyle.None };
            list.IntegralHeight = false;
            list.MouseClick += OnListMouseClick; // R3 C：单击即跳转（取消双击）
            Controls.Add(list);
            Controls.Add(status);
            SizeChanged += (s, e) => // 圆角窗域（与工具栏同 radius）
            {
                try
                {
                    var old = Region;
                    using (var path = Toolbar.RoundedRectPath(Width, Height, Toolbar.CornerRadius))
                    {
                        Region = new Region(path);
                    }
                    if (old != null) old.Dispose();
                }
                catch { }
            };
        }

        private List<SearchHitPayload> CurrentHits = new List<SearchHitPayload>();
        private string _lastSelectedKey; // R5 选中持久化：折叠再开/换源重建后找回「刚才点的是哪条」（用户回报）

        private static string KeyOf(SearchHitPayload h)
        {
            if (h == null) return "";
            return (h.Name ?? "") + "|" + (h.Address ?? "");
        }

        private void OnListMouseClick(object sender, MouseEventArgs e)
        {
            int i = list.IndexFromPoint(e.Location);
            if (i < 0 || i >= CurrentHits.Count) return;
            list.SelectedIndex = i; // 高亮选中行（区别于其余结果）
            _lastSelectedKey = KeyOf(CurrentHits[i]); // R5 选中持久化
            var h = CurrentHits[i];
            if (double.IsNaN(h.Lat) || double.IsNaN(h.Lng)) return; // 占位/错误行不跳转
            try { Commands.JumpToGeo(h.Lat, h.Lng); } catch { }
        }

        public void Fill(List<SearchHitPayload> hits, string emptyStatus = null)
        {
            CurrentHits = hits ?? new List<SearchHitPayload>();
            int n = CurrentHits.Count;
            bool placeholder = n == 1 && double.IsNaN(CurrentHits[0].Lat);
            status.Text = placeholder ? "搜索中…" : (n == 0 ? (emptyStatus ?? "无结果") : n + " 条结果——单击跳转");
            Height = 22 + Math.Min(n, 20) * 18 + 2; // R5 用户定稿：全部结果铺满无滚动条（搜索上限 20 条）
            list.BeginUpdate();
            list.Items.Clear();
            foreach (var h in CurrentHits)
            {
                list.Items.Add(string.IsNullOrEmpty(h.Address) ? h.Name : h.Name + "（" + h.Address + "）");
            }
            list.EndUpdate();
            // R5 选中持久化：重建列表项后按上次点击键找回高亮（用户回报：折叠再开高亮丢失）
            if (_lastSelectedKey != null)
            {
                for (int i = 0; i < CurrentHits.Count; i++)
                {
                    if (KeyOf(CurrentHits[i]) == _lastSelectedKey) { list.SelectedIndex = i; break; }
                }
            }
        }
    }
}