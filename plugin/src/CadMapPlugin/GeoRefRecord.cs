using System;
using System.Collections.Generic;

namespace CadMapPlugin
{
    /// <summary>
    /// 定位标定记录（T5 设计定案：1 点模式）：4 个原点值（图纸原点 x0,y0 ↔ 地理原点 lat0,lng0，WGS-84 度）。
    /// 比例恒 1 单位 = 1 米——行业约定给定，不入库。
    /// NOD 持久化载体（GeoRefStore）；ToGeoRef 经 <see cref="GeoRef.FromOrigin"/> 重建（非法纬度抛中文 ArgumentException）。
    /// TryParse 防御解析：空/非 JSON/缺字段/错类型 → null（Review Focus #10）。
    /// JSON 实现：MiniJson（手写零依赖；STJ 在 AutoCAD 进程内必炸 TypeInitializationException，详见 MiniJson 类注释）。
    /// </summary>
    public sealed class GeoRefRecord
    {
        /// <summary>4 个必填字段（顺序即 ToJson 输出顺序；全部必须存在且为数字，否则 TryParse → null）。</summary>
        private static readonly string[] RequiredKeys = { "x0", "y0", "lat0", "lng0" };

        public double X0 { get; set; }

        public double Y0 { get; set; }

        public double Lat0 { get; set; }

        public double Lng0 { get; set; }

        public string ToJson()
        {
            var d = new Dictionary<string, object>(StringComparer.Ordinal)
            {
                ["x0"] = X0,
                ["y0"] = Y0,
                ["lat0"] = Lat0,
                ["lng0"] = Lng0,
            };
            return MiniJson.Serialize(d);
        }

        /// <summary>防御解析；任何非法输入返回 null（不抛）。</summary>
        public static GeoRefRecord TryParse(string json)
        {
            if (string.IsNullOrWhiteSpace(json)) return null;
            object root;
            try
            {
                root = MiniJson.Parse(json);
            }
            catch (MiniJson.ParseException)
            {
                return null;
            }
            var d = root as Dictionary<string, object>;
            if (d == null) return null; // 根必须是对象（数组/字符串/数字/null 字面量均视为坏输入）

            var r = new GeoRefRecord();
            var vals = new double[4];
            for (var i = 0; i < RequiredKeys.Length; i++)
            {
                object v;
                if (!d.TryGetValue(RequiredKeys[i], out v)) return null; // 必填字段缺失
                if (!(v is double num)) return null;                      // 错类型
                vals[i] = num;
            }
            r.X0 = vals[0];
            r.Y0 = vals[1];
            r.Lat0 = vals[2];
            r.Lng0 = vals[3];
            return r;
        }

        /// <summary>重建定位参照；非法纬度由 FromOrigin 抛中文 ArgumentException。</summary>
        public GeoRef ToGeoRef() => GeoRef.FromOrigin(X0, Y0, new GeoPoint(Lat0, Lng0));
    }
}