using System;
using System.Collections.Generic;

namespace CadMapPlugin
{
    // C#↔面板桥接协议（单一事实来源：计划「桥接协议」表；TS 侧镜像见 panel/src/bridge.ts）。
    // C#→面板 cmd=pick/compose/source/zoom-lock/toast；面板→C# ev=ready/pick-result/compose-result/compose-error。
    // 传输全部 JSON 字符串；两端各自防御解析（Review Focus #10）。
    // JSON 实现：MiniJson（手写零依赖）。根因：AutoCAD 2022 进程内 Fusion 加载其自带旧版
    // System.Text.Json，静态构造抛 TypeInitializationException（真机门 2 排查结论），故禁用 STJ。
    public static class Bridge
    {
        // ---- C#→面板：构建消息 JSON 字符串 ----

        public static string BuildPick(long reqId, long count, string hint)
        {
            var d = new Dictionary<string, object> { ["cmd"] = "pick", ["reqId"] = reqId, ["count"] = count };
            if (hint != null) d["hint"] = hint;
            return Serialize(d);
        }

        public static string BuildCompose(long reqId, double west, double south, double east, double north, long widthPx)
        {
            var d = new Dictionary<string, object>
            {
                ["cmd"] = "compose",
                ["reqId"] = reqId,
                ["bbox"] = new Dictionary<string, object>
                {
                    ["west"] = west,
                    ["south"] = south,
                    ["east"] = east,
                    ["north"] = north,
                },
                ["widthPx"] = widthPx,
            };
            return Serialize(d);
        }

        public static string BuildSource(string provider)
        {
            return Serialize(new Dictionary<string, object> { ["cmd"] = "source", ["provider"] = provider });
        }

        public static string BuildZoomLock(long? level)
        {
            // level:null 必须显式输出（TS 端 parse 要求字段存在且为 null）
            var d = new Dictionary<string, object> { ["cmd"] = "zoom-lock" };
            d["level"] = level.HasValue ? (object)level.Value : null;
            return Serialize(d);
        }

        public static string BuildToast(string text)
        {
            return Serialize(new Dictionary<string, object> { ["cmd"] = "toast", ["text"] = text ?? "" });
        }

        public static string BuildSearch(long reqId, string kw)
        {
            // R2 块⑧：工具栏搜索框 → 面板执行搜索（面板持有搜索 Key）。
            return Serialize(new Dictionary<string, object> { ["cmd"] = "search", ["reqId"] = reqId, ["kw"] = kw ?? "" });
        }

        // ---- 面板→C#：解析来信（非法 → null）----

        /// <summary>解析面板来信 JSON 字符串；非法（非 JSON / 未知 cmd/ev / 类型错）返回 null。</summary>
        public static PanelMessage Parse(string json)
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
            var dict = root as Dictionary<string, object>;
            if (dict == null) return null; // 根必须是对象（数组/字符串/数字/null 字面量均视为非法）

            var msg = new PanelMessage();
            if (!TryMapFields(dict, msg)) return null; // 类型错 → null（对齐原 STJ 行为，Review Focus #10）

            var cmd = msg.Cmd;
            var ev = msg.Ev;
            if (!string.IsNullOrEmpty(cmd))
            {
                switch (cmd)
                {
                    case "pick":
                    case "compose":
                    case "source":
                    case "zoom-lock":
                    case "toast":
                    case "search":
                        return msg;
                    default:
                        return null;
                }
            }
            if (!string.IsNullOrEmpty(ev))
            {
                switch (ev)
                {
                    case "ready":
                    case "pick-result":
                    case "pick-cancel":
                    case "compose-result":
                    case "compose-error":
                    case "search-results":
                    case "search-error":
                    case "panel-state":
                    case "zoom-state":
                    case "coord-jump": // R3 C：面板坐标直跳信号（经纬度回车 → C# 直接跳转+标记）
                    case "debounce": // MAPBG 背景刷新防抖时间（面板设置窗口调整 → C# 即时生效）
                        return msg;
                    default:
                        return null;
                }
            }
            return null;
        }

        private static string Serialize(Dictionary<string, object> d)
        {
            return MiniJson.Serialize(d);
        }

        // ---- 字段映射（字段缺失 → 默认值；JSON null → 默认值；错类型 → false 使整条消息判非法）----

        private static bool TryMapFields(Dictionary<string, object> d, PanelMessage msg)
        {
            string str;
            long lng;
            if (!TryGetString(d, "cmd", out str)) return false;
            msg.Cmd = str;
            if (!TryGetString(d, "ev", out str)) return false;
            msg.Ev = str;
            if (!TryGetLong(d, "reqId", out lng)) return false;
            msg.ReqId = lng;
            if (!TryGetLong(d, "count", out lng)) return false;
            msg.Count = lng;
            if (!TryGetString(d, "hint", out str)) return false;
            msg.Hint = str;
            BboxPayload bbox;
            if (!TryGetBbox(d, out bbox)) return false;
            msg.Bbox = bbox;
            if (!TryGetLong(d, "widthPx", out lng)) return false;
            msg.WidthPx = lng;
            if (!TryGetLong(d, "debounceMs", out lng)) return false;
            msg.DebounceMs = lng;
            if (!TryGetString(d, "provider", out str)) return false;
            msg.Provider = str;
            long? level;
            if (!TryGetNullableLong(d, "level", out level)) return false;
            msg.Level = level;
            if (!TryGetString(d, "text", out str)) return false;
            msg.Text = str;
            double dbl;
            if (!TryGetDouble(d, "lat", out dbl)) return false;
            msg.Lat = dbl;
            if (!TryGetDouble(d, "lng", out dbl)) return false;
            msg.Lng = dbl;
            if (!TryGetString(d, "dataUrl", out str)) return false;
            msg.DataUrl = str;
            if (!TryGetString(d, "message", out str)) return false;
            msg.Message = str;
            if (!TryGetString(d, "kw", out str)) return false;
            msg.Kw = str;
            List<SearchHitPayload> hits;
            if (!TryGetHits(d, out hits)) return false;
            msg.Hits = hits;
            List<string> customs;
            if (!TryGetStrings(d, "customs", out customs)) return false;
            msg.Customs = customs;
            return true;
        }

        /// <summary>字符串数组字段：缺失或 JSON null → null（合法）；非数组或元素非字符串 → false（整条消息判非法）。</summary>
        private static bool TryGetStrings(Dictionary<string, object> d, string key, out List<string> val)
        {
            val = null;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return true;
            var arr = v as List<object>;
            if (arr == null) return false;
            var list = new List<string>(arr.Count);
            foreach (var item in arr)
            {
                var s = item as string;
                if (s == null) return false;
                list.Add(s);
            }
            val = list;
            return true;
        }

        private static bool TryGetString(Dictionary<string, object> d, string key, out string val)
        {
            val = null;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return true; // 缺失或 JSON null → null
            val = v as string;
            return val != null;
        }

        private static bool TryGetLong(Dictionary<string, object> d, string key, out long val)
        {
            val = 0;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return true;
            if (v is double num) { val = (long)num; return true; }
            return false; // 错类型
        }

        private static bool TryGetNullableLong(Dictionary<string, object> d, string key, out long? val)
        {
            val = null;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return true;
            if (v is double num) { val = (long)num; return true; }
            return false;
        }

        private static bool TryGetDouble(Dictionary<string, object> d, string key, out double val)
        {
            val = 0;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return true;
            if (v is double num) { val = num; return true; }
            return false;
        }

        private static bool TryGetBbox(Dictionary<string, object> d, out BboxPayload bbox)
        {
            bbox = null;
            object v;
            if (!d.TryGetValue("bbox", out v) || v == null) return true; // 缺失或 null → null
            var o = v as Dictionary<string, object>;
            if (o == null) return false; // 错类型
            var b = new BboxPayload();
            double num;
            if (!TryGetDouble(o, "west", out num)) return false;
            b.West = num;
            if (!TryGetDouble(o, "south", out num)) return false;
            b.South = num;
            if (!TryGetDouble(o, "east", out num)) return false;
            b.East = num;
            if (!TryGetDouble(o, "north", out num)) return false;
            b.North = num;
            bbox = b;
            return true;
        }

        /// <summary>解析 hits 数组（search-results）：缺失/null → null（可选）；非数组或元素非对象 → false（整条非法）。</summary>
        private static bool TryGetHits(Dictionary<string, object> d, out List<SearchHitPayload> hits)
        {
            hits = null;
            object v;
            if (!d.TryGetValue("hits", out v) || v == null) return true;
            var list = v as List<object>;
            if (list == null) return false; // 错类型（如字符串冒充数组）
            var result = new List<SearchHitPayload>(list.Count);
            string str;
            double num;
            foreach (var item in list)
            {
                var o = item as Dictionary<string, object>;
                if (o == null) return false; // 元素非对象 → 整条非法
                var h = new SearchHitPayload();
                if (!TryGetString(o, "name", out str)) return false;
                h.Name = str;
                if (!TryGetString(o, "address", out str)) return false;
                h.Address = str;
                if (!TryGetDouble(o, "lat", out num)) return false;
                h.Lat = num;
                if (!TryGetDouble(o, "lng", out num)) return false;
                h.Lng = num;
                result.Add(h);
            }
            hits = result;
            return true;
        }
    }

    /// <summary>面板来信的扁平形状（cmd/ev 判别，字段宽松）。字段映射在 Bridge.Parse 手工完成（原 JSON 注解已移除）。</summary>
    public sealed class PanelMessage
    {
        public string Cmd { get; set; }

        public string Ev { get; set; }

        public long ReqId { get; set; }

        public long Count { get; set; }

        public string Hint { get; set; }

        public BboxPayload Bbox { get; set; }

        public long WidthPx { get; set; }

        /// <summary>debounce 消息携带的防抖毫秒值（面板设置窗口 → BackgroundController）。</summary>
        public long DebounceMs { get; set; }

        public string Provider { get; set; }

        public long? Level { get; set; }

        public string Text { get; set; }

        public double Lat { get; set; }

        public double Lng { get; set; }

        public string DataUrl { get; set; }

        public string Message { get; set; }

        /// <summary>search 消息的关键词（R2 块⑧：工具栏搜索框 → 面板）。</summary>
        public string Kw { get; set; }

        /// <summary>search-results 消息的命中列表（WGS-84）；无 hits 字段 → null。</summary>
        public List<SearchHitPayload> Hits { get; set; }

        /// <summary>R6：panel-state 携带的自定义源名称列表（工具栏地图切换下拉据此重建自定义项）；无 customs 字段 → null。</summary>
        public List<string> Customs { get; set; }
    }

    /// <summary>搜索结果命中（R2 块⑧：search-results）。坐标一律 WGS-84（面板侧边界转换）。</summary>
    public sealed class SearchHitPayload
    {
        public string Name { get; set; }

        public string Address { get; set; }

        public double Lat { get; set; }

        public double Lng { get; set; }
    }

    /// <summary>compose 消息的地理包围盒（WGS-84 度）。</summary>
    public sealed class BboxPayload
    {
        public double West { get; set; }

        public double South { get; set; }

        public double East { get; set; }

        public double North { get; set; }
    }
}