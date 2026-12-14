using System;

namespace CadMapPlugin
{
    /// <summary>地理点（WGS-84，度）。</summary>
    public readonly struct GeoPoint
    {
        public readonly double Lat;
        public readonly double Lng;
        public GeoPoint(double lat, double lng)
        {
            Lat = lat;
            Lng = lng;
        }
    }

    /// <summary>地理包围盒（WGS-84，度）。</summary>
    public readonly struct GeoBox
    {
        public readonly double MinLat;
        public readonly double MaxLat;
        public readonly double MinLng;
        public readonly double MaxLng;
        public GeoBox(double minLat, double maxLat, double minLng, double maxLng)
        {
            MinLat = minLat;
            MaxLat = maxLat;
            MinLng = minLng;
            MaxLng = maxLng;
        }
    }

    /// <summary>
    /// 定位参照（T5 设计定案：1 点模式）：图纸原点 (x0,y0) ↔ 地理原点 (lat0,lng0)。
    /// 比例恒为 1 图纸单位 = 1 地面米——行业约定给定（图纸自绘、北朝上、最小计量单位米，
    /// 与 CAD 的 INSUNITS 设置无关），不测量、不入库。
    /// 映射轴对齐：x→东（经度按原点纬度余弦折算）、y→北（纬度）；球面约定 1°纬 = R·π/180 米。
    /// 纯数学、无 AutoCAD 依赖，可单元测试。
    /// </summary>
    public sealed class GeoRef
    {
        // 地球平均半径（米），与 cad-map-route-tool/src/geo.ts 一致（EARTH_MEAN_RADIUS_M）。
        private const double R = 6_371_008.8;

        private readonly double _x0;
        private readonly double _y0;
        private readonly GeoPoint _g0;
        private readonly double _dLngPerUnitX; // 度/单位（x 轴：经度每图纸单位）
        private readonly double _dLatPerUnitY; // 度/单位（y 轴：纬度每图纸单位）

        private GeoRef(double x0, double y0, GeoPoint g0, double dLngPerUnitX, double dLatPerUnitY)
        {
            _x0 = x0;
            _y0 = y0;
            _g0 = g0;
            _dLngPerUnitX = dLngPerUnitX;
            _dLatPerUnitY = dLatPerUnitY;
        }

        /// <summary>每度纬度对应的米数（球面约定）：R·π/180。</summary>
        private static double MetersPerDegLat => R * Math.PI / 180.0;

        /// <summary>
        /// 由原点构造定位：图纸 (x0,y0) ↔ 地理 g0；比例固定 1 单位 = 1 米（约定给定）。
        /// 非法纬度（|lat| ≥ 90 或 NaN）抛中文 <see cref="ArgumentException"/>。
        /// </summary>
        public static GeoRef FromOrigin(double x0, double y0, GeoPoint g0)
        {
            if (double.IsNaN(g0.Lat) || double.IsNaN(g0.Lng) || double.IsNaN(x0) || double.IsNaN(y0)
                || Math.Abs(g0.Lat) >= 90.0)
                throw new ArgumentException("定位失败：原点坐标非法（纬度须在 ±90° 内且非 NaN）。", nameof(x0));

            double dLatPerUnit = 1.0 / MetersPerDegLat;                             // 1 单位 = 1 米 → 南北向 度/单位
            double dLngPerUnit = 1.0 / (MetersPerDegLat * Math.Cos(Deg2Rad(g0.Lat))); // 东西向按原点纬度余弦折算
            return new GeoRef(x0, y0, g0, dLngPerUnit, dLatPerUnit);
        }

        /// <summary>导出标定记录（4 个原点值，供 NOD 持久化；T5 GeoRefRecord）。</summary>
        public GeoRefRecord ToRecord() => new GeoRefRecord
        {
            X0 = _x0,
            Y0 = _y0,
            Lat0 = _g0.Lat,
            Lng0 = _g0.Lng,
        };

        /// <summary>图纸坐标 (x,y) → 地理点（WGS-84 度）。</summary>
        public GeoPoint ToGeo(double x, double y)
        {
            double lng = _g0.Lng + (x - _x0) * _dLngPerUnitX;
            double lat = _g0.Lat + (y - _y0) * _dLatPerUnitY;
            return new GeoPoint(lat, lng);
        }

        /// <summary>地理点（WGS-84 度）→ 图纸坐标 (x,y)。</summary>
        public (double X, double Y) ToDrawing(GeoPoint gp)
        {
            double x = _x0 + (gp.Lng - _g0.Lng) / _dLngPerUnitX;
            double y = _y0 + (gp.Lat - _g0.Lat) / _dLatPerUnitY;
            return (x, y);
        }

        /// <summary>图纸包围盒 → 地理包围盒（轴对齐单调映射，取对角两角的 min/max）。</summary>
        public GeoBox ToGeoBox(double xmin, double ymin, double xmax, double ymax)
        {
            GeoPoint a = ToGeo(xmin, ymin);
            GeoPoint b = ToGeo(xmax, ymax);
            return new GeoBox(
                Math.Min(a.Lat, b.Lat),
                Math.Max(a.Lat, b.Lat),
                Math.Min(a.Lng, b.Lng),
                Math.Max(a.Lng, b.Lng));
        }

        private static double Deg2Rad(double deg) => deg * Math.PI / 180.0;
    }
}