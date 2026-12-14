using System;

namespace CadMapPlugin
{
    /// <summary>
    /// 视口 → 图纸 bbox 纯数学（需求 B）：ViewTableRecord 的中心点 + 宽/高（图纸单位）
    /// → 外扩 25% 留边的图纸坐标包围盒（west/south/east/north）。
    /// 纯静态、零 AutoCAD 依赖，可离线单测（ViewBboxTests）。
    /// 视图扭转（ViewTwist≠0）：俯视图用 <see cref="ComputeRotated"/> 旋转感知（R5 用户回报：旋转视图后背景不以视口中心铺满）；
    /// 倾斜/侧视（视图方向非 Z）几何上平面背景铺不满屏幕框，维持轴对齐近似（边界见背景控制器注释）。
    /// </summary>
    public static class ViewBbox
    {
        /// <summary>外扩系数：25% 留边（小平移不触发背景刷新；范围来源=当前视口，设计文档 §2）。</summary>
        public const double ExpandFactor = 1.25;

        /// <summary>
        /// 计算图纸 bbox：半宽=宽/2×1.25、半高=高/2×1.25，返回 (West, South, East, North)（图纸坐标，北朝上）。
        /// 非法输入（任一非有限数，或宽/高 ≤ 0）抛中文 <see cref="ArgumentException"/>。
        /// </summary>
        public static (double West, double South, double East, double North) Compute(
            double centerX, double centerY, double width, double height)
        {
            if (!IsFinite(centerX) || !IsFinite(centerY) || !IsFinite(width) || !IsFinite(height)
                || width <= 0 || height <= 0)
                throw new ArgumentException("视口范围非法：宽/高须为正的有限数。");

            double halfW = width / 2.0 * ExpandFactor;
            double halfH = height / 2.0 * ExpandFactor;
            return (centerX - halfW, centerY - halfH, centerX + halfW, centerY + halfH);
        }

        /// <summary>
        /// R5 旋转感知（用户回报：旋转视图后背景不以视口中心铺满）：平面俯视图带任意 twist 时，
        /// 视口四角经 twist 旋转投到世界 XY，其轴对齐包围盒半宽=|hw·cos|+|hh·sin|、半高=|hw·sin|+|hh·cos|，
        /// 再外扩 ExpandFactor。twist=0 时与 <see cref="Compute"/> 恒等。twist 弧度（ViewTableRecord.ViewTwist）。
        /// </summary>
        public static (double West, double South, double East, double North) ComputeRotated(
            double centerX, double centerY, double width, double height, double twist)
        {
            if (!IsFinite(centerX) || !IsFinite(centerY) || !IsFinite(width) || !IsFinite(height) || !IsFinite(twist)
                || width <= 0 || height <= 0)
                throw new ArgumentException("视口范围非法：宽/高须为正的有限数。");

            double cos = Math.Abs(Math.Cos(twist));
            double sin = Math.Abs(Math.Sin(twist));
            double halfW = width / 2.0 * ExpandFactor;
            double halfH = height / 2.0 * ExpandFactor;
            double ex = halfW * cos + halfH * sin; // 旋转矩形 AABB 半宽
            double ey = halfW * sin + halfH * cos; // 旋转矩形 AABB 半高
            return (centerX - ex, centerY - ey, centerX + ex, centerY + ey);
        }

        private static bool IsFinite(double v) => !double.IsNaN(v) && !double.IsInfinity(v);
    }
}
