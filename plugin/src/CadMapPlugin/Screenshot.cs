using System;
using System.IO;
using Autodesk.AutoCAD.ApplicationServices;

namespace CadMapPlugin
{
    /// <summary>
    /// 截图文件（T6 MAPSHOT）：命名 / 存盘路径 / dataURL 解码 / 缩放语义。
    /// 纯逻辑（BuildFileName / BuildSavePath / DecodeJpeg / ScalePerPixel）可离线单测（ScreenshotTests）；
    /// SavePath 依赖 AcDb 文档（Document.Database.Filename），真机门 3 验证。
    /// </summary>
    public static class Screenshot
    {
        /// <summary>截图文件名：{图纸名}_截图_{yyyyMMdd_HHmmss}.jpg。</summary>
        public static string BuildFileName(string drawingBaseName, DateTime when)
        {
            return string.Format("{0}_截图_{1:yyyyMMdd_HHmmss}.jpg", drawingBaseName, when);
        }

        /// <summary>
        /// 存盘路径：与 DWG 同目录。未保存图纸（空文件名）抛中文 <see cref="ArgumentException"/>。
        /// </summary>
        public static string BuildSavePath(string dwgFilename, DateTime when)
        {
            if (string.IsNullOrEmpty(dwgFilename))
                throw new ArgumentException("请先保存图纸（SAVEAS）再截图。");
            var dir = Path.GetDirectoryName(dwgFilename);
            var baseName = Path.GetFileNameWithoutExtension(dwgFilename);
            return Path.Combine(dir, BuildFileName(baseName, when));
        }

        /// <summary>存盘路径（文档版）：取当前文档 DWG 文件名，与 DWG 同目录。</summary>
        public static string SavePath(Document doc)
        {
            if (doc == null) throw new ArgumentNullException(nameof(doc));
            return BuildSavePath(doc.Database.Filename, DateTime.Now);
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
