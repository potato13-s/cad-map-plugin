using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CadMapPlugin
{
    /// <summary>
    /// 浮动非模态面板宿主：WinForms Form 内嵌 WebView2。
    /// 面板文件夹 = 程序集所在目录下 panel\index.html（安装布局 T7 对齐；可用 PanelFolderOverride 覆盖）。
    /// Form 关闭 = 隐藏不销毁（保持 WebView2 会话与 localStorage 持久）。
    /// </summary>
    public sealed class PanelHost : Form
    {
        private static PanelHost instance;
        public static PanelHost Instance => instance;

        /// <summary>面板文件夹覆盖（测试/T5 可设）；空则用 BaseDirectory\panel。</summary>
        public static string PanelFolderOverride { get; set; }

        private WebView2 webview;
        private bool initialized;
        private bool shuttingDown;

        /// <summary>面板来信（JSON 字符串）；已转发给 Bridge.Parse 的原始文本。</summary>
        public event Action<string> WebMessageJson;

        public PanelHost()
        {
            instance = this;
            Text = "地图参照";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1024, 720);
            ShowInTaskbar = true; // R3 ①：最小化可用（任务栏恢复）
            MinimizeBox = true;
            // 点 X = 隐藏不销毁（保留 WebView2 会话/localStorage）；仅卸载时真销毁
            FormClosing += OnFormClosing;
            BuildZoomStrip();
        }

        // ---- R3 ⑥：地图参照窗口层级条（跟随/各级 → zoom-lock 锁面板层级）----

        private ComboBox zoomCombo;
        private bool suppressingCombo;

        private void BuildZoomStrip()
        {
            var strip = new FlowLayoutPanel
            {
                Dock = DockStyle.Bottom, // R5 用户定稿：层级条放底部——放顶部时停靠条压住 WebView 顶部，HTML「设置」按钮（WebView 右上角）被盖
                FlowDirection = FlowDirection.LeftToRight,
                WrapContents = false,
                AutoSize = true,
                Padding = new Padding(6, 2, 6, 2),
                BackColor = SystemColors.Control,
            };
            zoomCombo = new ComboBox { Width = 90, DropDownStyle = ComboBoxStyle.DropDownList };
            zoomCombo.Items.Add("跟随");
            zoomCombo.SelectedIndex = 0;
            zoomCombo.SelectedIndexChanged += OnZoomComboChanged;
            var tip = new ToolTip();
            tip.SetToolTip(zoomCombo, "面板地图层级：选层级=锁定面板层级；跟随=面板自由缩放");
            strip.Controls.Add(new Label { AutoSize = true, Margin = new Padding(0, 6, 4, 0), Text = "面板层级:" });
            strip.Controls.Add(zoomCombo);
            Controls.Add(strip);
        }

        private void OnZoomComboChanged(object sender, EventArgs e)
        {
            if (suppressingCombo) return;
            long? level = null;
            string text = zoomCombo.SelectedItem as string;
            if (text != null && text != "跟随" && long.TryParse(text, out long lv)) level = lv;
            try
            {
                if (PanelReady) PostToPanel(Bridge.BuildZoomLock(level));
            }
            catch
            {
                /* 静默 */
            }
        }

        /// <summary>panel-state 来信 → 按源重建层级下拉选项（天地图/自定义 1..18、高德 3..20）。</summary>
        private void RebuildZoomLevels(string provider)
        {
            if (zoomCombo == null) return;
            try
            {
                suppressingCombo = true;
                zoomCombo.Items.Clear();
                zoomCombo.Items.Add("跟随");
                foreach (int z in ZoomLevels.ForProvider(provider)) zoomCombo.Items.Add(z.ToString());
                zoomCombo.SelectedIndex = 0;
            }
            finally
            {
                suppressingCombo = false;
            }
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (shuttingDown) return;
            e.Cancel = true;
            Hide();
        }

        /// <summary>显示（首次显示时异步初始化 WebView2）。</summary>
        public new void Show()
        {
            base.Show();
            EnsureInitialized();
        }

        /// <summary>
        /// 只保证初始化、不显示（builder-check 拍板：MAPBG 后台刷新不得抢焦点）。
        /// 隐藏 Form 不自动创建控件句柄，CreateControl 强制建宿主 HWND 供 WebView2 附着；
        /// 隐藏态 WebView2 的 JS/fetch 是否照常运转 → 真机门验证（若被挂起，降级=首刷显示一次）。
        /// </summary>
        public void EnsureInitialized()
        {
            if (initialized) return;
            try { CreateControl(); } catch { /* 句柄强建失败也继续：InitializeAsync 内有兜底报错 */ }
            InitializeAsync();
        }

        /// <summary>切换显隐。</summary>
        public void Toggle()
        {
            if (Visible) Hide();
            else Show();
        }

        /// <summary>静态入口：无实例则创建，再切换显隐（MAPPANEL 命令用）。</summary>
        public static void ShowPanel()
        {
            if (instance == null || instance.IsDisposed) instance = new PanelHost();
            instance.Toggle();
        }

        /// <summary>向面板发送消息（msg 为 JSON 字符串，见 Bridge.Build*）。</summary>
        public void PostToPanel(object msg)
        {
            var core = webview?.CoreWebView2;
            if (core == null) return;
            var json = msg as string ?? MiniJson.Serialize(msg);
            core.PostWebMessageAsString(json);
        }

        private async void InitializeAsync()
        {
            initialized = true;
            try
            {
                EnsureNativeSearchPath();
                webview = new WebView2();
                webview.Dock = DockStyle.Fill;
                Controls.Add(webview);

                var userData = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "CadMapPlugin", "EBWebView");
                var env = await CoreWebView2Environment.CreateAsync(null, userData);
                await webview.EnsureCoreWebView2Async(env);

                var folder = ResolvePanelFolder();
                webview.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "panel.local", folder, CoreWebView2HostResourceAccessKind.Allow);
                webview.CoreWebView2.Settings.AreDevToolsEnabled = false;
                webview.CoreWebView2.WebMessageReceived += OnWebMessageReceived;
                // 用 http 源而非 https：天地图瓦片模板是 http://（synced 镜像旧项目，旧项目跑在 http dev server 无混合内容问题）；
                // https 页面加载 http 瓦片会被混合内容策略拦截（瓦片=0）。http 源下 http/https 瓦片均合法。
                webview.CoreWebView2.Navigate("http://panel.local/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show("面板初始化失败：" + ex.Message, "地图参照",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        private static extern bool SetDllDirectory(string lpPathName);

        private static bool nativeDirRegistered;

        /// <summary>
        /// 把插件 DLL 所在目录加入进程 DLL 搜索顺序（替换「当前目录」槽位）。
        /// .NET Framework 的裸名 P/Invoke 不搜索程序集旁的 runtimes\ 子目录，AutoCAD 宿主搜索路径亦不可控，
        /// 显式注册确保 WebView2Loader.dll（原生 loader）必可解析。副作用范围：仅影响裸名 LoadLibrary，
        /// AutoCAD 自身原生组件走应用目录（搜索顺序第 1 槽，不受 SetDllDirectory 影响），风险可忽略。
        /// </summary>
        private static void EnsureNativeSearchPath()
        {
            if (nativeDirRegistered) return;
            nativeDirRegistered = true;
            try
            {
                var dllDir = Path.GetDirectoryName(typeof(PanelHost).Assembly.Location);
                if (!string.IsNullOrEmpty(dllDir)) SetDllDirectory(dllDir);
            }
            catch
            {
                // 注册失败不阻断：loader 可能经其他途径已可解析
            }
        }

        /// <summary>面板已回 ready（首次初始化完成）；MAPLOCATE 等待面板就绪用。</summary>
        public volatile bool PanelReady;

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            // 面板 postMessage(string)：必须用 TryGetWebMessageAsString 取原始文本。
            // WebMessageAsJson 会把字符串再 JSON 编码一次（整体被 \" 转义），Bridge.Parse 将解析失败、消息全丢。
            var json = e.TryGetWebMessageAsString();
            if (json == null) json = e.WebMessageAsJson; // 非字符串投递兜底
            PanelMessage msg;
            try
            {
                msg = Bridge.Parse(json);
            }
            catch (Exception)
            {
                msg = null; // 解析异常兜底：坏消息视为无
            }
            if (msg != null && msg.Ev == "ready") PanelReady = true;
            if (msg != null && msg.Ev == "panel-state") RebuildZoomLevels(msg.Provider);
            if (msg != null && msg.Ev == "debounce") BackgroundController.SetDebounceMs((int)msg.DebounceMs);
            WebMessageJson?.Invoke(json);
        }

        private static string ResolvePanelFolder()
        {
            if (!string.IsNullOrEmpty(PanelFolderOverride)) return PanelFolderOverride;
            // 注意：不能依赖 AppDomain.BaseDirectory——AutoCAD 进程里它指向 AutoCAD 安装目录，
            // 插件 DLL 在别处。必须用程序集自身位置。
            var dllDir = Path.GetDirectoryName(typeof(PanelHost).Assembly.Location);
            return Path.Combine(dllDir, "panel");
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                shuttingDown = true;
                if (webview != null)
                {
                    webview.CoreWebView2.WebMessageReceived -= OnWebMessageReceived;
                }
                instance = null;
            }
            base.Dispose(disposing);
        }
    }
}