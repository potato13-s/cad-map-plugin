using System;
using System.IO;
using Autodesk.AutoCAD.ApplicationServices;

namespace CadMapPlugin
{
    /// <summary>
    /// 截图文件（T6 MAPSHOT）：命名 / 存盘路径 / dataURL 解码 / 缩放语义。
    /// 纯逻辑（BuildFileName / BuildSavePath / TryResolveTarget / IsUsableDirectory / DecodeJpeg / ScalePerPixel）可离线单测（ScreenshotTests）；
    /// SavePath 依赖 AcDb 文档（Document.Name），真机门 3 验证。
    ///
    /// R7 目录可用性：路径不可信时截图会落进 %TEMP% 或相对位置（未存盘新图的 Database.Filename 指向
    /// %TEMP% 下的临时工作副本 Drawing1_1_&lt;PID&gt;_&lt;哈希&gt;.dwg；已存盘图纸自动保存后 Database.Filename
    /// 又会被 AutoCAD 改指向 %TEMP% 下的 .sv$）——所以取路径一律用 Document.Name 而非 Database.Filename。
    /// 目录为空 / 非绝对路径 / 位于系统临时目录下，一律判不可用。
    /// </summary>
    public static class Screenshot
    {
        /// <summary>目录不可用时的统一中文提示（MAPSHOT 提前拦截用）。</summary>
        public const string UnusableDirectoryMessage =
            "当前图纸还没保存到实际位置（AutoCAD 把未存盘的图纸放在系统临时目录，截图会随临时文件一起被清掉）。请先保存图纸（SAVEAS）到目标文件夹，再运行 MAPSHOT。";

        /// <summary>截图落点：目录 + 图纸名（不含扩展名）。记忆层用它兜住 Filename 变成临时路径的情况。</summary>
        public sealed class Target
        {
            public string Directory { get; set; }
            public string BaseName { get; set; }
        }

        /// <summary>截图文件名：{图纸名}_截图_{yyyyMMdd_HHmmss}.jpg。</summary>
        public static string BuildFileName(string drawingBaseName, DateTime when)
        {
            return string.Format("{0}_截图_{1:yyyyMMdd_HHmmss}.jpg", drawingBaseName, when);
        }

        /// <summary>按落点拼出完整截图路径。</summary>
        public static string PathFor(Target target, DateTime when)
        {
            if (target == null) throw new ArgumentNullException(nameof(target));
            return Path.Combine(target.Directory, BuildFileName(target.BaseName, when));
        }

        /// <summary>
        /// 存盘路径：与 DWG 同目录。未保存图纸（空文件名）或目录不可用（相对路径 / 系统临时目录）时抛中文 <see cref="ArgumentException"/>。
        /// </summary>
        public static string BuildSavePath(string dwgFilename, DateTime when)
        {
            if (!TryResolveTarget(dwgFilename, null, out var target, out _))
                throw new ArgumentException(UnusableDirectoryMessage);
            return PathFor(target, when);
        }

        /// <summary>
        /// 存盘路径（文档版）：取 Document.Name（真实 DWG 完整路径，自动保存不会改它），与 DWG 同目录。
        /// 不要改用 Database.Filename：自动保存后它会变成 %TEMP% 下的 .sv$ 临时路径。
        /// </summary>
        public static string SavePath(Document doc)
        {
            if (doc == null) throw new ArgumentNullException(nameof(doc));
            return BuildSavePath(doc.Name, DateTime.Now);
        }

        /// <summary>
        /// 解析截图落点：优先用真实 DWG 路径（调用方须传 Document.Name）的目录；不可用时退回 remembered
        /// （上次有效的目录 + 图纸名）。两者都不可用返回 false。remembered 为 null 时只走第一条。纯函数，可离线单测。
        /// </summary>
        public static bool TryResolveTarget(string dwgFilename, Target remembered, out Target target, out bool usedFallback)
        {
            usedFallback = false;
            var dir = string.IsNullOrEmpty(dwgFilename) ? null : Path.GetDirectoryName(dwgFilename);
            var baseName = string.IsNullOrEmpty(dwgFilename) ? null : Path.GetFileNameWithoutExtension(dwgFilename);
            if (IsUsableDirectory(dir) && !string.IsNullOrEmpty(baseName))
            {
                target = new Target { Directory = dir, BaseName = baseName };
                return true;
            }
            if (remembered != null && IsUsableDirectory(remembered.Directory) && !string.IsNullOrEmpty(remembered.BaseName))
            {
                usedFallback = true;
                target = new Target { Directory = remembered.Directory, BaseName = remembered.BaseName };
                return true;
            }
            target = null;
            return false;
        }

        /// <summary>
        /// 目录能否当截图落点：非空、绝对路径、且不在系统临时目录之下（含子目录，大小写不敏感）。
        /// </summary>
        public static bool IsUsableDirectory(string dir)
        {
            if (string.IsNullOrWhiteSpace(dir)) return false;
            if (!Path.IsPathRooted(dir)) return false;
            string full, temp;
            try { full = Path.GetFullPath(dir); } catch { return false; }
            try { temp = Path.GetFullPath(Path.GetTempPath()); } catch { return true; }
            full = TrimTrailingSeparator(full);
            temp = TrimTrailingSeparator(temp);
            if (string.Equals(full, temp, StringComparison.OrdinalIgnoreCase)) return false;
            return !full.StartsWith(temp + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>去掉尾分隔符（保留盘根 "C:\"），便于前缀比较。</summary>
        private static string TrimTrailingSeparator(string path)
        {
            if (path.Length > 3 && (path.EndsWith("\\") || path.EndsWith("/")))
                return path.TrimEnd('\\', '/');
            return path;
        }

        /// <summary>
        /// dataURL → JPEG 字节。坏输入（空 / 缺 base64 段 / 非法 base64）抛中文 <see cref="ArgumentException"/>。
        /// 只取第一个逗号后的段做 base64 解码（mime 子类型不校验——面板恒输出 image/jpeg，宽松解析对齐防御原则）。
        /// </summary>
        public static byte[] DecodeJpeg(string dataUrl)
        {
            if (string.IsNullOrEmpty(dataUrl))
                throw new ArgumentException("截图失败：面板未返回图像数据。");
            var comma = dataUrl.IndexOf(',');
            if (comma < 0)
                throw new ArgumentException("截图失败：面板返回的图像数据格式非法（缺少 base64 段）。");
            try
            {
                return Convert.FromBase64String(dataUrl.Substring(comma + 1));
            }
            catch (FormatException)
            {
                throw new ArgumentException("截图失败：图像 base64 数据非法。");
            }
        }

        /// <summary>
        /// 缩放（图纸单位/像素）：X=图纸宽/图像宽px、Y=图纸高/图像高px。像素尺寸非正抛中文错。
        /// 语义（Scale 是「单位/像素」还是倒数）真机门 3 敲定——此处按「图纸单位/像素」约定。
        /// </summary>
        public static (double X, double Y) ScalePerPixel(double drawingWidth, double drawingHeight, double pxWidth, double pxHeight)
        {
            if (pxWidth <= 0 || pxHeight <= 0)
                throw new ArgumentException("截图失败：图像像素尺寸非法（须为正）。");
            return (drawingWidth / pxWidth, drawingHeight / pxHeight);
        }
    }
}
