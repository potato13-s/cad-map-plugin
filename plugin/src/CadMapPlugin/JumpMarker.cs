using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace CadMapPlugin
{
    /// <summary>
    /// 搜索跳转临时标记（R3 C + R5 用户定稿改点标记）：红色点实体圈住目标图纸点。
    /// 屏显尺寸由 CAD 自维护（PDSIZE 默认 0=视口高 5%，缩放时 CAD 重算点显示——不再需要视图监听/防抖/删旧建新整套重建机制）。
    /// PDMODE/PDSIZE 系统变量不动（保持图纸原样）。图层「地图标记」未锁定（锁定层禁止 API 编辑教训同源）。
    /// 生命周期：新跳转替换旧点；保存类命令前清除（交付 DWG 干净，挂 BackgroundController 保存钩子）；
    /// 文档销毁/Terminate 清除；不随 MAPBG 关而消失（独立功能）。任何异常静默（宿主 UI 不炸 AutoCAD）。
    /// R5：插入目标=显式模型空间（CurrentSpaceId 在布局标签页=图纸空间，标记误入纸空间）。
    /// </summary>
    public static class JumpMarker
    {
        private const string LayerName = "地图标记";
        private const short RedColorIndex = 1;

        private sealed class Marker
        {
            public Document Doc;
            public Point3d Point;
            public ObjectId PointId = ObjectId.Null;
        }

        private static readonly Dictionary<Document, Marker> _markers = new Dictionary<Document, Marker>();

        /// <summary>放置/替换标记：单事务删旧点+建新点（1 撤销）。屏显尺寸 CAD 随缩放自维护，无重建机制。</summary>
        public static void Mark(Document doc, Point3d point)
        {
            try
            {
                if (doc == null) return;
                Marker m;
                if (!_markers.TryGetValue(doc, out m))
                {
                    m = new Marker { Doc = doc };
                    _markers[doc] = m;
                }
                m.Point = point;
                DrawPoint(m);
            }
            catch { /* 宿主 UI：静默 */ }
        }

        /// <summary>画/替换点标记：同事务删旧点+建新点（1 撤销）。</summary>
        private static void DrawPoint(Marker m)
        {
            var doc = m.Doc;
            var db = doc.Database;
            using (doc.LockDocument())
            using (var tr = db.TransactionManager.StartTransaction())
            {
                var lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForWrite);
                if (!lt.Has(LayerName))
                {
                    var ltr = new LayerTableRecord { Name = LayerName };
                    lt.Add(ltr);
                    tr.AddNewlyCreatedDBObject(ltr, true);
                }
                if (!m.PointId.IsNull)
                {
                    try
                    {
                        var old = tr.GetObject(m.PointId, OpenMode.ForWrite) as DBObject;
                        if (old != null && !old.IsErased) old.Erase();
                    }
                    catch { /* 旧点已失效：静默 */ }
                    m.PointId = ObjectId.Null;
                }
                // R5：显式模型空间（布局标签页下 CurrentSpaceId=图纸空间）
                var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                var btr = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForWrite);
                var pt = new DBPoint(m.Point); // AcDbPoint 托管包装= DBPoint
                pt.SetDatabaseDefaults();
                pt.Layer = LayerName;
                pt.ColorIndex = RedColorIndex;
                btr.AppendEntity(pt);
                tr.AddNewlyCreatedDBObject(pt, true);
                m.PointId = pt.ObjectId;
                tr.Commit();
            }
        }

        /// <summary>清除指定文档标记（保存钩子/文档销毁用）：删点+移除。</summary>
        public static void ClearQuiet(Document doc)
        {
            try
            {
                Marker m;
                if (doc == null || !_markers.TryGetValue(doc, out m)) return;
                if (!m.PointId.IsNull)
                {
                    using (doc.LockDocument())
                    using (var tr = doc.Database.TransactionManager.StartTransaction())
                    {
                        var c = tr.GetObject(m.PointId, OpenMode.ForWrite) as DBObject;
                        if (c != null && !c.IsErased) c.Erase();
                        tr.Commit();
                    }
                }
                _markers.Remove(doc);
            }
            catch { /* 静默 */ }
        }

        /// <summary>Terminate 全清。</summary>
        public static void CleanupAll()
        {
            var keys = new List<Document>(_markers.Keys);
            foreach (var doc in keys) ClearQuiet(doc);
        }
    }
}
