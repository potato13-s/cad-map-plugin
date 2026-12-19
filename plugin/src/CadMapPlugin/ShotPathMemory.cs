using System.Runtime.CompilerServices;
using Autodesk.AutoCAD.ApplicationServices;

namespace CadMapPlugin
{
    /// <summary>
    /// 截图落点记忆（R7）：按文档记住最近一次有效的「目录 + 图纸名」。
    ///
    /// 背景（真机实证）：未存盘的图纸，AutoCAD 把 Database.Filename 指向 %TEMP% 下的临时工作副本
    /// （Drawing1_1_&lt;PID&gt;_&lt;哈希&gt;.dwg）。截图目录若直接取它，就会落到临时目录，且图纸里存的是
    /// 指向临时文件的外链——临时目录被清理后图片变空框。有记忆时沿用上次有效落点，截图不再乱跑。
    ///
    /// 只在 Filename 本身可用时刷新，临时路径不会污染记忆。
    /// ConditionalWeakTable：不持有 Document，文档关闭即自动回收。
    /// </summary>
    public static class ShotPathMemory
    {
        private static ConditionalWeakTable<Document, Screenshot.Target> table =
            new ConditionalWeakTable<Document, Screenshot.Target>();
        private static readonly object gate = new object();

        /// <summary>取记忆（没有则返回 null）。</summary>
        public static Screenshot.Target Get(Document doc)
        {
            if (doc == null) return null;
            lock (gate)
            {
                return table.TryGetValue(doc, out var t) ? t : null;
            }
        }

        /// <summary>记下有效落点（Filename 可用时调用；不可用的目录会被忽略）。</summary>
        public static void Set(Document doc, string dir, string baseName)
        {
            if (doc == null) return;
            if (!Screenshot.IsUsableDirectory(dir) || string.IsNullOrEmpty(baseName)) return;
            lock (gate)
            {
                var t = new Screenshot.Target { Directory = dir, BaseName = baseName };
                table.Remove(doc);
                table.Add(doc, t);
            }
        }

        /// <summary>清空（插件卸载时调用）。</summary>
        public static void Clear()
        {
            lock (gate)
            {
                table = new ConditionalWeakTable<Document, Screenshot.Target>();
            }
        }
    }
}
