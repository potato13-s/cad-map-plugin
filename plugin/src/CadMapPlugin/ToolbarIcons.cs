using System;
using System.Drawing;
using System.Drawing.Drawing2D;

namespace CadMapPlugin
{
    /// <summary>
    /// 工具栏图标（R4：白底+彩色分功能）：GDI 手绘彩色矢量线条，不依赖字体/外部资源；
    /// 悬停 ToolTip 中文提醒（宿主接线）。静态位图随插件生命周期驻留；卸载泄漏一小组位图，可接受。
    /// </summary>
    internal static class ToolbarIcons
    {
        private const int Size = 16;
        // 分功能彩色（白底上可见）：定位蓝 / 截图橙 / 背景绿 / 面板紫 / 搜索青
        private static readonly Color Blue = Color.FromArgb(66, 133, 244);
        private static readonly Color Orange = Color.FromArgb(240, 136, 62);
        private static readonly Color Green = Color.FromArgb(52, 168, 84);
        private static readonly Color Purple = Color.FromArgb(138, 109, 212);
        private static readonly Color Bg = Color.White;            // 工具栏底色（遮挡用）

        public static readonly Bitmap Locate = Draw(b =>
        {
            using (var pen = new Pen(Blue, 1.6F) { StartCap = LineCap.Round, EndCap = LineCap.Round })
            {
                b.SmoothingMode = SmoothingMode.AntiAlias;
                b.DrawEllipse(pen, 4F, 4F, 8F, 8F); // 中心圆
                b.DrawLine(pen, 8F, 0.5F, 8F, 3.5F); // 四向刻度
                b.DrawLine(pen, 8F, 12.5F, 8F, 15.5F);
                b.DrawLine(pen, 0.5F, 8F, 3.5F, 8F);
                b.DrawLine(pen, 12.5F, 8F, 15.5F, 8F);
                b.FillEllipse(Brushes.Red, 6.5F, 6.5F, 3F, 3F); // 中心点
            }
        });

        public static readonly Bitmap Screenshot = Draw(b =>
        {
            using (var pen = new Pen(Orange, 1.6F))
            using (var brush = new SolidBrush(Orange))
            {
                b.SmoothingMode = SmoothingMode.AntiAlias;
                b.DrawRectangle(pen, 1.5F, 3.5F, 13F, 9F); // 相机身
                b.FillEllipse(brush, 6.5F, 6F, 3F, 3F); // 镜头
                b.FillRectangle(brush, 5.5F, 1.5F, 5F, 2F); // 取景 bump
            }
        });

        public static readonly Bitmap Background = Draw(b =>
        {
            using (var pen = new Pen(Green, 1.6F))
            using (var brush = new SolidBrush(Bg))
            {
                b.SmoothingMode = SmoothingMode.AntiAlias;
                b.DrawRectangle(pen, 1.5F, 5.5F, 9F, 9F); // 后层
                b.FillRectangle(brush, 6.5F, 1.5F, 8F, 8F); // 前层底（遮挡后层交线）
                b.DrawRectangle(pen, 6.5F, 1.5F, 8F, 8F); // 前层
            }
        });

        public static readonly Bitmap Panel = Draw(b =>
        {
            using (var pen = new Pen(Purple, 1.6F))
            using (var brush = new SolidBrush(Purple))
            {
                b.SmoothingMode = SmoothingMode.AntiAlias;
                b.DrawRectangle(pen, 1.5F, 2.5F, 13F, 11F); // 窗框
                b.FillRectangle(brush, 2.5F, 3.5F, 11F, 2.5F); // 标题条
            }
        });

        private delegate void DrawAction(Graphics g);

        private static Bitmap Draw(DrawAction action)
        {
            var bmp = new Bitmap(Size, Size);
            using (var g = Graphics.FromImage(bmp))
            {
                action(g);
            }
            return bmp;
        }
    }
}