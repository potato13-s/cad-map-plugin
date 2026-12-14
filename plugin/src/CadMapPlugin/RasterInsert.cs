using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace CadMapPlugin
{
    /// <summary>
    /// 栅格插入（T6 MAPSHOT）：锁定图层「地图截图」+ RasterImageDef/RasterImage 置入模型空间当前空间。
    /// 依赖 AcDb 运行时，单元测试不覆盖——真机门 3 验证（Orientation 缩放语义、锁定图层不可选/移动、保存重开外链）。
    ///
    /// 定位/缩放机制（经 AutoCAD 2022 反射 + 官方文档核实）：RasterImage.Position/Scale/Width/Height 为只读派生属性
    /// （CS0200），正道是 <c>Orientation</c>（CoordinateSystem3d：原点=插入点、轴向量幅值=图纸空间总跨度）+ <c>Rotation</c>。
    /// 栅格定义须先入镜像字典（RasterImageDef.GetImageDictionary/CreateImageDictionary + SetAt），否则 XREF 面板报「未引用」。
    /// </summary>
    public static class RasterInsert
    {
        private const string LayerName = "地图截图";

        /// <summary>
        /// 把 JPEG 插入当前空间，置入锁定图层「地图截图」。
        /// position=插入点（图纸坐标，bbox 西南角）、extent=图纸空间总跨度 (宽,高)（=Vector2d(东西向,南北向)，单位=图纸单位=米）。
        /// 返回实体 ObjectId。AcDb 异常原样上抛（调用方 catch 后中文提示）。
        /// </summary>
        public static ObjectId Insert(Document doc, string jpgPath, Point3d position, Vector2d extent)
        {
            var db = doc.Database;
            using (var tr = db.TransactionManager.StartTransaction())
            {
                // 图层：建或取「地图截图」，强制锁定（不变量：截图层恒锁定）
                var lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForWrite);
                LayerTableRecord ltr;
                if (lt.Has(LayerName))
                    ltr = (LayerTableRecord)tr.GetObject(lt[LayerName], OpenMode.ForRead);
                else
                {
                    ltr = new LayerTableRecord { Name = LayerName };
                    ltr.IsLocked = true;
                    lt.Add(ltr);
                    tr.AddNewlyCreatedDBObject(ltr, true);
                }

                // 栅格定义：入镜像字典（ISM_RASTER_IMAGE_DICT），避免 XREF 面板「未引用」警告
                var dictId = RasterImageDef.GetImageDictionary(db);
                if (dictId.IsNull) dictId = RasterImageDef.CreateImageDictionary(db);
                var dict = (DBDictionary)tr.GetObject(dictId, OpenMode.ForWrite);
                RasterImageDef def;
                var defName = System.IO.Path.GetFileNameWithoutExtension(jpgPath);
                if (dict.Contains(defName))
                    def = (RasterImageDef)tr.GetObject(dict.GetAt(defName), OpenMode.ForRead);
                else
                {
                    def = new RasterImageDef { SourceFileName = jpgPath };
                    def.Load();
                    dict.SetAt(defName, def);
                    tr.AddNewlyCreatedDBObject(def, true);
                }

                // 栅格实体：Orientation 定位置+缩放（轴向量幅值=图纸空间总跨度），Rotation=0（北朝上）
                var img = new RasterImage();
                img.SetDatabaseDefaults();
                img.Layer = LayerName;
                img.ImageDefId = def.ObjectId;
                img.Orientation = new CoordinateSystem3d(
                    position,
                    new Vector3d(extent.X, 0, 0),
                    new Vector3d(0, extent.Y, 0));
                img.Rotation = 0;
                img.ShowImage = true;

                var btr = (BlockTableRecord)tr.GetObject(db.CurrentSpaceId, OpenMode.ForWrite);
                btr.AppendEntity(img);
                tr.AddNewlyCreatedDBObject(img, true);
                RasterImage.EnableReactors(true);
                img.AssociateRasterDef(def);
                tr.Commit();
                return img.ObjectId;
            }
        }
    }
}
