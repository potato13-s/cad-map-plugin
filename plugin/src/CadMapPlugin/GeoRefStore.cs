using System;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Runtime;

namespace CadMapPlugin
{
    /// <summary>
    /// 定位持久化：图纸数据库 NOD（NamedObjectsDictionaryId）→ 子字典「CadMapPlugin」→ Xrecord「GeoRef」（GeoRefRecord JSON）。
    /// TryLoad：无定位/坏数据/任何 AcDb 异常 → null（不阻断命令）；Save：覆盖写。
    /// 依赖 AcDb 运行时，单元测试不覆盖——真机门 2 验证（保存→关闭→重开→定位仍在）。
    /// </summary>
    public static class GeoRefStore
    {
        private const string DictName = "CadMapPlugin";
        private const string KeyName = "GeoRef";

        /// <summary>读现有定位；无或坏 → null。</summary>
        public static GeoRef TryLoad(Document doc)
        {
            if (doc == null) return null;
            try
            {
                var db = doc.Database;
                using (var tr = db.TransactionManager.StartTransaction())
                {
                    var nod = tr.GetObject(db.NamedObjectsDictionaryId, OpenMode.ForRead) as DBDictionary;
                    if (nod == null || !nod.Contains(DictName)) return null;
                    var sub = tr.GetObject(nod.GetAt(DictName), OpenMode.ForRead) as DBDictionary;
                    if (sub == null || !sub.Contains(KeyName)) return null;
                    var xrec = tr.GetObject(sub.GetAt(KeyName), OpenMode.ForRead) as Xrecord;
                    if (xrec == null) return null;

                    var rec = GeoRefRecord.TryParse(ExtractJson(xrec));
                    if (rec == null) return null;
                    try
                    {
                        return rec.ToGeoRef();
                    }
                    catch (ArgumentException)
                    {
                        return null; // 退化记录按无定位处理
                    }
                }
            }
            catch
            {
                return null; // 任何异常都不阻断命令流程
            }
        }

        /// <summary>写定位（覆盖既有记录）。API 签名经反射核实：SetAt(string, DBObject)、Contains(string)、NamedObjectsDictionaryId。</summary>
        public static void Save(Document doc, GeoRef geo)
        {
            if (doc == null) throw new ArgumentNullException(nameof(doc));
            if (geo == null) throw new ArgumentNullException(nameof(geo));
            var json = geo.ToRecord().ToJson();
            // Xrecord 1000 码字符串上限 255 字符：正常 JSON ≈110-210 字符；超长立即报错，防静默截断。
            if (json.Length > 255) throw new ArgumentException("定位记录超长（>255 字符，Xrecord 字符串码上限），请检查图纸坐标量级。");
            var db = doc.Database;
            using (var tr = db.TransactionManager.StartTransaction())
            {
                var nod = tr.GetObject(db.NamedObjectsDictionaryId, OpenMode.ForWrite) as DBDictionary;
                if (nod == null) throw new ArgumentException("无法打开命名对象字典（NOD）。");
                if (!nod.Contains(DictName))
                {
                    var newSub = new DBDictionary();
                    nod.SetAt(DictName, newSub);              // 先 SetAt 把对象挂进数据库
                    tr.AddNewlyCreatedDBObject(newSub, true);  // 再登记事务；顺序颠倒 → eNotInDatabase（社区标准序）
                }
                var sub = tr.GetObject(nod.GetAt(DictName), OpenMode.ForWrite) as DBDictionary;
                if (sub == null) throw new ArgumentException("无法打开定位子字典 CadMapPlugin。");
                if (sub.Contains(KeyName))
                {
                    var old = tr.GetObject(sub.GetAt(KeyName), OpenMode.ForWrite) as Xrecord;
                    if (old == null) throw new ArgumentException("无法打开定位记录 GeoRef。");
                    var oldData = old.Data;
                    old.Data = NewData(json);
                    oldData?.Dispose();
                }
                else
                {
                    var xrec = new Xrecord();
                    xrec.Data = NewData(json);
                    sub.SetAt(KeyName, xrec);                 // 同上：先 SetAt 后 AddNewlyCreatedDBObject
                    tr.AddNewlyCreatedDBObject(xrec, true);
                }
                tr.Commit();
            }
        }

        private static ResultBuffer NewData(string json)
        {
            // Xrecord 字符串数据：DXF 类型码 1000 = DxfCode.ExtendedDataAsciiString（ASCII 字符串）。
            // 教训（真机门 2）：LispDataType.Text = 5005 是 LISP 类型码而非 DXF 组码，
            // 当 TypedValue 码用会 eInvalidDxfCode（反射核实于 AutoCAD 2022 acdbmgd）。1000 串上限 255 字符（Save 有守卫）。
            return new ResultBuffer(new TypedValue((int)DxfCode.ExtendedDataAsciiString, json));
        }

        private static string ExtractJson(Xrecord xrec)
        {
            var rb = xrec.Data;
            if (rb == null) return null;
            foreach (var tv in rb)
            {
                if (tv is TypedValue t && t.Value is string s) return s;
            }
            return null;
        }
    }
}
