using System;
using System.Collections.Generic;
using Autodesk.AutoCAD.ApplicationServices;
using Autodesk.AutoCAD.DatabaseServices;
using Autodesk.AutoCAD.Geometry;

namespace CadMapPlugin
{
    /// <summary>
    /// 地图背景栅格（需求 B MAPBG，R1 修订）：会话期临时下衬——JPG 每刷新唯一文件名写 %TEMP%（句柄锁根除，不再写 DWG 同目录固定名）+
    /// 锁定图层「地图截图」+ RasterImage 原位更新（Orientation 有公开 setter，反射核实）/ 重建（实体被用户删/保存钩子清除后）。
    /// 像素重载机制：def.SourceFileName 同步到新临时路径后 Unload() → Load() 强制重读——真机门验证；
    /// 若 setter 运行时不生效，降级路径=每刷新删旧 def+重建（届时改此处）。
    /// 命名/存盘路径为纯逻辑（BackgroundNamingTests 离线覆盖）；UpdateOrInsert 为 AcDb 运行时逻辑（真机门）。
    /// </summary>
    public static class BackgroundRefresher
    {
        // R1 真机实证：锁定图层上的对象不可被 API 编辑（Autodesk 文档「You cannot edit objects on a
        // locked layer」，新增允许）——锁定会杀死原位更新（打开既有实体 ForWrite 抛异常→守卫走重建→实体增殖）。
        // 故会话背景用独立未锁定图层；MAPSHOT 截图仍用锁定图层「地图截图」（RasterInsert，持久交付物保护不变量保留）。
        private const string SessionLayerName = "地图背景";

        // ---- R1：会话临时文件（背景纯浏览，每刷唯一文件名→句柄锁根除；固定名口径作废）----

        /// <summary>会话临时目录：%TEMP%\CadMapPlugin\{pid}（按 AutoCAD 进程隔离，多开互不清扫对方文件）。</summary>
        public static string TempDirectory()
        {
            var pid = System.Diagnostics.Process.GetCurrentProcess().Id;
            return System.IO.Path.Combine(System.IO.Path.GetTempPath(), "CadMapPlugin", pid.ToString());
        }

        /// <summary>会话临时文件名：bg_{sessionTag}_{index}.jpg（纯逻辑，单测覆盖）。</summary>
        public static string BuildTempFileName(string sessionTag, int index)
        {
            return string.Format("bg_{0}_{1}.jpg", sessionTag, index);
        }

        /// <summary>会话临时文件完整路径。</summary>
        public static string BuildTempPath(string sessionTag, int index)
        {
            return System.IO.Path.Combine(TempDirectory(), BuildTempFileName(sessionTag, index));
        }

        /// <summary>写会话临时 JPEG（唯一路径，无句柄锁竞争）；目录不存在则创建。失败上抛给调用方（中文提示路径）。</summary>
        public static void WriteSessionTempBytes(string path, byte[] bytes)
        {
            var dir = System.IO.Path.GetDirectoryName(path);
            if (!System.IO.Directory.Exists(dir)) System.IO.Directory.CreateDirectory(dir);
            System.IO.File.WriteAllBytes(path, bytes);
        }

        /// <summary>尽力删除（被句柄锁/不存在/任何异常 → 静默；遗留文件由 CleanupAll 的目录级清理兜底）。</summary>
        public static void TryDeleteFileQuiet(string path)
        {
            try
            {
                if (!string.IsNullOrEmpty(path) && System.IO.File.Exists(path))
                    System.IO.File.Delete(path);
            }
            catch { /* 静默 */ }
        }

        /// <summary>尽力删除背景实体（保存钩子/MAPBG 关）：有效则 Erase，任何异常静默（不打断保存命令）。自持 DocumentLock（事件上下文安全）。</summary>
        public static void EraseEntityQuiet(Document doc, ObjectId id)
        {
            try
            {
                if (doc == null || id.IsNull) return;
                var db = doc.Database;
                using (doc.LockDocument())
                using (var tr = db.TransactionManager.StartTransaction())
                {
                    var obj = tr.GetObject(id, OpenMode.ForWrite) as DBObject;
                    if (obj != null && !obj.IsErased) obj.Erase();
                    tr.Commit();
                }
            }
            catch { /* 静默：真机门验证 */ }
        }

        /// <summary>
        /// R1 增殖残骸清理：扫描模型空间，删除所有引用指定栅格定义（defKey）的 RasterImage 实体。
        /// 治愈历史增殖残骸（锁定图层时代的测试图纸）。锁定图层上的实体需先解锁再删（锁定图层禁止 API 编辑）：
        /// 同事务内先置目标图层 IsLocked=false → 删实体 → 恢复 IsLocked=true。尽力而为、静默失败（清理不成用户可手动解锁+PURGE）。
        /// </summary>
        public static void CleanupStraysQuiet(Document doc, string defKey)
        {
            try
            {
                if (doc == null) return;
                var db = doc.Database;
                var dictId = RasterImageDef.GetImageDictionary(db);
                if (dictId.IsNull) return;

                ObjectId defId;
                using (var tr0 = db.TransactionManager.StartTransaction())
                {
                    var dict = (DBDictionary)tr0.GetObject(dictId, OpenMode.ForRead);
                    defId = dict.Contains(defKey) ? dict.GetAt(defKey) : ObjectId.Null;
                    tr0.Commit();
                }
                if (defId.IsNull) return;

                using (doc.LockDocument())
                using (var tr = db.TransactionManager.StartTransaction())
                {
                    // R5：显式模型空间——CurrentSpaceId 在布局标签页指向图纸空间（背景误入纸空间，用户回报）；
                    // 残骸扫描双保险：模型空间+当前空间（布局纸空间的历史残骸也清）
                    var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                    var modelId = bt[BlockTableRecord.ModelSpace];
                    var targetIds = new List<ObjectId>();
                    var spaces = new List<ObjectId> { modelId };
                    if (db.CurrentSpaceId != modelId) spaces.Add(db.CurrentSpaceId);
                    foreach (var sid in spaces)
                    {
                        var btr = (BlockTableRecord)tr.GetObject(sid, OpenMode.ForRead);
                        foreach (ObjectId id in btr)
                        {
                            var img = tr.GetObject(id, OpenMode.ForRead) as RasterImage;
                            if (img != null && img.ImageDefId == defId) targetIds.Add(id);
                        }
                    }
                    if (targetIds.Count == 0) { tr.Commit(); return; }

                    // 锁定图层上的目标实体：先解锁所在图层（删除后恢复）——锁定图层禁止 API 编辑
                    var lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForRead);
                    var restoredLayerIds = new List<ObjectId>();
                    foreach (ObjectId id in targetIds)
                    {
                        var img = tr.GetObject(id, OpenMode.ForRead) as RasterImage;
                        if (img == null) continue;
                        string layerName = img.Layer;
                        if (!lt.Has(layerName)) continue;
                        ObjectId layerId = lt[layerName];
                        bool already = false;
                        foreach (var rid in restoredLayerIds) { if (rid == layerId) { already = true; break; } }
                        if (already) continue;
                        var ltrRec = tr.GetObject(layerId, OpenMode.ForWrite) as LayerTableRecord;
                        if (ltrRec != null && ltrRec.IsLocked)
                        {
                            ltrRec.IsLocked = false;
                            restoredLayerIds.Add(layerId);
                        }
                    }

                    foreach (ObjectId id in targetIds)
                    {
                        var obj = tr.GetObject(id, OpenMode.ForWrite) as DBObject;
                        if (obj != null && !obj.IsErased) obj.Erase();
                    }

                    foreach (ObjectId layerId in restoredLayerIds)
                    {
                        var ltrRec = tr.GetObject(layerId, OpenMode.ForWrite) as LayerTableRecord;
                        if (ltrRec != null) ltrRec.IsLocked = true;
                    }
                    tr.Commit();
                }
            }
            catch { /* 静默：尽力而为 */ }
        }

        /// <summary>尽力删除孤儿栅格定义（MAPBG 关时清理；无实体引用后删除，避免 XREF 面板「未引用」残留）。自持 DocumentLock（事件上下文安全）。</summary>
        public static void EraseDefQuiet(Document doc, string defKey)
        {
            try
            {
                if (doc == null) return;
                var db = doc.Database;
                var dictId = RasterImageDef.GetImageDictionary(db);
                if (dictId.IsNull) return;
                using (doc.LockDocument())
                using (var tr = db.TransactionManager.StartTransaction())
                {
                    var dict = (DBDictionary)tr.GetObject(dictId, OpenMode.ForWrite);
                    if (dict.Contains(defKey))
                    {
                        var def = (RasterImageDef)tr.GetObject(dict.GetAt(defKey), OpenMode.ForWrite);
                        def.Unload(false);
                        def.Erase();
                        dict.Remove(defKey);
                    }
                    tr.Commit();
                }
            }
            catch { /* 静默 */ }
        }

        /// <summary>
        /// 卸载指定路径对应的栅格定义（释放 AutoCAD 持有的源文件句柄）。
        /// MAPSHOT 专用（截图固定目录+时间戳命名，重复运行同秒才可能撞句柄）；MAPBG 走唯一临时路径不再需要。
        /// 任何异常静默（调用方的写重试兜底）。
        /// </summary>
        public static void UnloadDefForPath(Document doc, string path)
        {
            try
            {
                if (doc == null) return;
                var db = doc.Database;
                var dictId = RasterImageDef.GetImageDictionary(db);
                if (dictId.IsNull) return;
                var defName = System.IO.Path.GetFileNameWithoutExtension(path);
                using (var tr = db.TransactionManager.StartTransaction())
                {
                    var dict = (DBDictionary)tr.GetObject(dictId, OpenMode.ForWrite);
                    if (dict.Contains(defName))
                    {
                        var def = (RasterImageDef)tr.GetObject(dict.GetAt(defName), OpenMode.ForWrite);
                        def.Unload(false);
                    }
                    tr.Commit();
                }
            }
            catch { /* 静默：写路径重试兜底 */ }
        }

        /// <summary>
        /// 健壮写盘：先 Unload 对应 def 释放句柄 → 写 → 共享冲突 IOException 则再 Unload+短暂等待重试一次。
        /// MAPSHOT 专用（R1：MAPBG 已改唯一临时路径直写，不经此处）。
        /// </summary>
        public static void WriteBytesRobust(Document doc, string path, byte[] bytes)
        {
            UnloadDefForPath(doc, path);
            try
            {
                System.IO.File.WriteAllBytes(path, bytes);
                return;
            }
            catch (System.IO.IOException)
            {
                UnloadDefForPath(doc, path);
                System.Threading.Thread.Sleep(150);
                System.IO.File.WriteAllBytes(path, bytes); // 二次失败上抛给调用方（中文提示路径）
            }
        }

        /// <summary>
        /// 背景实体原位更新或重建（单事务）：图层保障 + 栅格定义（稳定字典键 defKey，R1：会话临时文件名每刷递增不能当键）+
        /// 实体 Orientation（原点=插入点、轴向量幅值=图纸空间总跨度）+ 定义像素重载（Unload→Load）。
        /// existing=上一会话实体 ObjectId（Null/已删/类型不符 → 重建）。返回实体 ObjectId。
        /// </summary>
        public static ObjectId UpdateOrInsert(Document doc, ObjectId existing, string jpgPath, string defKey, Point3d position, Vector2d extent)
        {
            var db = doc.Database;
            // R1 真机修复：Application.Idle 等非命令上下文修改数据库必须先 DocumentLock，否则 eLockViolation
            // （Autodesk 官方文档 Lock and Unlock a Document：failure to lock the document in certain contexts will cause a lock violation）。
            // 命令上下文（MAPBG 首刷）下加锁无害（引用计数嵌套）。
            using (doc.LockDocument())
            using (var tr = db.TransactionManager.StartTransaction())
            {
                // 图层：建或取「地图背景」（未锁定——R1：锁定图层禁止 API 编辑既有实体，原位更新/保存钩子删除依赖未锁定）
                var lt = (LayerTable)tr.GetObject(db.LayerTableId, OpenMode.ForWrite);
                LayerTableRecord ltr;
                if (lt.Has(SessionLayerName))
                    ltr = (LayerTableRecord)tr.GetObject(lt[SessionLayerName], OpenMode.ForRead);
                else
                {
                    ltr = new LayerTableRecord { Name = SessionLayerName };
                    lt.Add(ltr);
                    tr.AddNewlyCreatedDBObject(ltr, true);
                }

                // 栅格定义：稳定键 defKey——R3 ⑧：每刷新删旧 def + 建新 def。
                // 原位 SourceFileName 同步 + Unload→Load 真机实证不生效（像素停旧 → 背景随窗口比例拉伸），改走备案降级路径：重建保证像素/矩形恒同源。
                var dictId = RasterImageDef.GetImageDictionary(db);
                if (dictId.IsNull) dictId = RasterImageDef.CreateImageDictionary(db);
                var dict = (DBDictionary)tr.GetObject(dictId, OpenMode.ForWrite);
                var defName = defKey;
                if (dict.Contains(defName))
                {
                    var old = (RasterImageDef)tr.GetObject(dict.GetAt(defName), OpenMode.ForWrite);
                    try { old.Unload(false); } catch { }
                    try { old.Erase(); } catch { }
                    try { dict.Remove(defName); } catch { }
                }
                var def = new RasterImageDef { SourceFileName = jpgPath };
                dict.SetAt(defName, def);
                tr.AddNewlyCreatedDBObject(def, true);
                try { def.Load(); } catch { /* 保留至下次刷新重试 */ }

                // 实体（R3 A′ 修复 eInvalidInput）：每刷新重建实体，且 ImageDefId 必须在实体入库前赋值
                // （官方 Attach and Scale 样例与全部社区先例皆此序；AppendEntity 入库后再赋值真机实证 eInvalidInput）。
                // 旧实体同事务 Erase（失败不阻断：残骸由下次 MAPBG 开启的 CleanupStraysQuiet 清理）。
                // R5：显式模型空间（CurrentSpaceId 在布局标签页=图纸空间，背景误入纸空间）
                var bt = (BlockTable)tr.GetObject(db.BlockTableId, OpenMode.ForRead);
                var btr = (BlockTableRecord)tr.GetObject(bt[BlockTableRecord.ModelSpace], OpenMode.ForWrite);
                if (!existing.IsNull)
                {
                    try
                    {
                        var oldImg = tr.GetObject(existing, OpenMode.ForWrite) as RasterImage;
                        if (oldImg != null && !oldImg.IsErased) oldImg.Erase();
                    }
                    catch { /* 删旧失败不阻断新建 */ }
                }
                var img = new RasterImage();
                img.SetDatabaseDefaults();
                img.Layer = SessionLayerName;
                img.ImageDefId = def.ObjectId; // 入库前赋值（唯一可靠序）
                img.Rotation = 0;
                img.ShowImage = true;
                btr.AppendEntity(img);
                tr.AddNewlyCreatedDBObject(img, true);
                img.Orientation = new CoordinateSystem3d(
                    position,
                    new Vector3d(extent.X, 0, 0),
                    new Vector3d(0, extent.Y, 0));

                RasterImage.EnableReactors(true);
                img.AssociateRasterDef(def);

                // R3 ⑨：背景恒置绘图顺序最底（重建/原位更新后都执行，防遮挡已绘线路）
                try
                {
                    var dot = (DrawOrderTable)tr.GetObject(btr.DrawOrderTableId, OpenMode.ForWrite);
                    if (dot != null)
                    {
                        var ids = new ObjectIdCollection();
                        ids.Add(img.ObjectId);
                        dot.MoveToBottom(ids);
                    }
                }
                catch { /* 绘图顺序失败不阻断刷新（下次再试） */ }

                tr.Commit();
                return img.ObjectId;
            }
        }
    }
}
