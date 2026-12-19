using System;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.Runtime;

// 命令注册：NETLOAD 加载本程序集时，AutoCAD 扫描 CommandClass 特性并注册带 [CommandMethod] 的命令。
[assembly: CommandClass(typeof(CadMapPlugin.Commands))]

namespace CadMapPlugin
{
    /// <summary>插件入口：IExtensionApplication.Initialize/Terminate。</summary>
    public class Plugin : IExtensionApplication
    {
        public void Initialize()
        {
            // R2 块②：ribbon 页签「地图参照」整体拆除 → 改浮动工具栏 Toolbar（启动即显示）。
            // 启动加载旗标 LoadOnAutoCADStartup=True（deploy/PackageContents.xml）→ 本方法在 AutoCAD 启动时执行。
            // 工具栏是宿主 UI：全程 try/catch 静默，失败不阻断命令注册。
            try { Toolbar.ShowToolbar(); }
            catch { /* 工具栏钩子失败不阻断命令注册 */ }
        }

        public void Terminate()
        {
            try { Toolbar.Instance?.Dispose(); } catch { } // 卸载后孤儿按钮点击会抛已卸载程序集异常 → 移除工具栏
            BackgroundController.CleanupAll();              // 视图/Idle/销毁事件退订 + 会话表清空
            ShotPathMemory.Clear();                         // 截图落点记忆清空（文档关闭本会自动回收，卸载时一并清）
            // 卸载时销毁面板（FormClosing 拦截只针对用户点 X，卸载走 Dispose）
            PanelHost.Instance?.Dispose();
        }
    }
}