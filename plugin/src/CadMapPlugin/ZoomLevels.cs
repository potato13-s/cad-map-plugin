using System;
using System.Collections.Generic;

namespace CadMapPlugin
{
    /// <summary>
    /// 工具栏层级下拉的可用层级，按当前源决定——与面板 zoom-lock.ts levelsFor 同口径：
    /// amap [3,20]，天地图/高德瓦片/自定义源 [1,18]。纯函数（provider 字符串 → 层级数组），离线可测。
    /// </summary>
    public static class ZoomLevels
    {
        public static int[] ForProvider(string provider)
        {
            bool isAmap = provider != null && string.Equals(provider.Trim(), "amap", StringComparison.OrdinalIgnoreCase);
            int lo = isAmap ? 3 : 1;
            int hi = isAmap ? 20 : 18;
            var levels = new List<int>(hi - lo + 1);
            for (int z = lo; z <= hi; z++) levels.Add(z);
            return levels.ToArray();
        }

        // ---- R3 ⑥：图纸视口高度 ↔ 地图层级 ----
        // 判据（与面板 planComposite 的 16×16 瓦片上限同语义，y 轴单方向）：层级 z 下单瓦片地面高
        // tileGround(z) = 256 × 156543.03392 × cos(lat) / 2^z 米；y 轴瓦片数 = ceil(H / tileGround) ≤ 16。
        // 解出 z ≤ log2(16×256×156543.03392×cos(lat) / H) → 取整钳 [1,18]。HeightForLevel 为其精确反解。

        private const double EquatorialMpp = 156543.03392;

        /// <summary>层级 N 对应的图纸视口高度（米，y 轴瓦片数恰 16）。</summary>
        public static double HeightForLevel(int level, double latDeg)
        {
            double cos = Math.Cos(latDeg * Math.PI / 180.0);
            return 16.0 * 256.0 * EquatorialMpp * cos / Math.Pow(2.0, level);
        }

        /// <summary>图纸视口高度（米）→ 地图层级（y 轴瓦片数 ≤16 的最大 z，钳 [1,18]）。</summary>
        public static int LevelFromViewHeight(double heightMeters, double latDeg)
        {
            if (double.IsNaN(heightMeters) || double.IsInfinity(heightMeters) || heightMeters <= 0) return 1;
            double cos = Math.Cos(latDeg * Math.PI / 180.0);
            double z = Math.Floor(Math.Log(16.0 * 256.0 * EquatorialMpp * cos / heightMeters) / Math.Log(2.0) + 1e-9);
            if (z < 1) return 1;
            if (z > 18) return 18;
            return (int)z;
        }

        /// <summary>
        /// 连续层级（R4 校准：读数带一位小数，滚轮每格都可见变化）：log2(K/H) 不取整，钳 [1,18]。
        /// 与 LevelFromViewHeight 同常数 K；HeightForLevel 的反解往返恒为整数级（12.0/13.0/11.0）。
        /// </summary>
        public static double LevelContinuousFromViewHeight(double heightMeters, double latDeg)
        {
            if (double.IsNaN(heightMeters) || double.IsInfinity(heightMeters) || heightMeters <= 0) return 1.0;
            double cos = Math.Cos(latDeg * Math.PI / 180.0);
            double z = Math.Log(16.0 * 256.0 * EquatorialMpp * cos / heightMeters) / Math.Log(2.0);
            if (z < 1.0) return 1.0;
            if (z > 18.0) return 18.0;
            return z;
        }
    }
}