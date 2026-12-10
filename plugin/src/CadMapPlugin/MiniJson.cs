using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace CadMapPlugin
{
    /// <summary>
    /// 手写最小 JSON（零第三方依赖）。根因（真机门 2 排查结论）：AutoCAD 2022 进程内
    /// Fusion 优先加载 AutoCAD 自带的旧版 System.Text.Json，其静态构造在 net48 宿主里抛
    /// TypeInitializationException，插件内一切 STJ 调用必炸（离线单测全绿、真机必挂）。
    /// 故插件彻底移除 System.Text.Json 依赖，桥接消息与 NOD 记录 JSON 全部走本类。
    /// 只实现协议所需子集：对象/数组/字符串/数字/true/false/null；
    /// 解析失败统一抛 <see cref="ParseException"/>（调用方 Bridge.Parse / GeoRefRecord.TryParse
    /// 按其防御契约捕获后返回 null，Review Focus #10）。
    /// </summary>
    public static class MiniJson
    {
        /// <summary>解析失败统一异常。</summary>
        public sealed class ParseException : Exception
        {
            public ParseException(string message) : base(message) { }
        }

        /// <summary>嵌套深度上限，防恶意/损坏输入打爆栈。</summary>
        private const int MaxDepth = 64;

        /// <summary>
        /// 解析 JSON 文本 → Dictionary&lt;string,object&gt; / List&lt;object&gt; / string / double / bool / null。
        /// 非法输入（尾随内容、非法转义、深度超限等）→ <see cref="ParseException"/>。
        /// </summary>
        public static object Parse(string text)
        {
            if (text == null) throw new ParseException("输入为 null");
            var p = new Parser(text);
            var value = p.ParseValue(0);
            p.SkipWs();
            if (!p.AtEnd) throw new ParseException("值之后存在多余内容");
            return value;
        }

        /// <summary>
        /// 序列化受支持的值（null/string/bool/long/int/double/Dictionary&lt;string,object&gt;/IEnumerable）→ JSON 文本。
        /// 不支持的类型 → NotSupportedException（调用方不应产生；真出现说明协议改动漏改这里）。
        /// </summary>
        public static string Serialize(object value)
        {
            var sb = new StringBuilder();
            WriteValue(sb, value);
            return sb.ToString();
        }

        // ---- 序列化 ----

        private static void WriteValue(StringBuilder sb, object value)
        {
            if (value == null) { sb.Append("null"); return; }
            if (value is string s) { WriteString(sb, s); return; }
            if (value is bool b) { sb.Append(b ? "true" : "false"); return; }
            if (value is long l) { sb.Append(l.ToString(CultureInfo.InvariantCulture)); return; }
            if (value is int i) { sb.Append(i.ToString(CultureInfo.InvariantCulture)); return; }
            if (value is double d) { sb.Append(NumberToText(d)); return; }
            if (value is IDictionary<string, object> dict)
            {
                sb.Append('{');
                var first = true;
                foreach (var kv in dict)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteString(sb, kv.Key);
                    sb.Append(':');
                    WriteValue(sb, kv.Value);
                }
                sb.Append('}');
                return;
            }
            if (value is IEnumerable enumerable)
            {
                sb.Append('[');
                var first = true;
                foreach (var item in enumerable)
                {
                    if (!first) sb.Append(',');
                    first = false;
                    WriteValue(sb, item);
                }
                sb.Append(']');
                return;
            }
            throw new NotSupportedException("MiniJson 不支持序列化的类型: " + value.GetType().FullName);
        }

        private static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < ' ' || c == '\u007F')
                            sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else
                            sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }

        /// <summary>double → 可往返文本（"R" 格式，InvariantCulture）；NaN/Infinity 非 JSON → 抛。</summary>
        private static string NumberToText(double v)
        {
            if (double.IsNaN(v) || double.IsInfinity(v))
                throw new NotSupportedException("JSON 无法表示 NaN/Infinity（数据异常，请检查定位输入）");
            return v.ToString("R", CultureInfo.InvariantCulture);
        }

        // ---- 解析（递归下降）----

        private sealed class Parser
        {
            private readonly string _s;
            private int _i;

            public Parser(string s) { _s = s; }

            public bool AtEnd => _i >= _s.Length;

            public void SkipWs()
            {
                while (_i < _s.Length)
                {
                    var c = _s[_i];
                    if (c == ' ' || c == '\t' || c == '\n' || c == '\r') _i++;
                    else break;
                }
            }

            public object ParseValue(int depth)
            {
                if (depth > MaxDepth) throw new ParseException("嵌套过深");
                SkipWs();
                if (AtEnd) throw new ParseException("意外结束");
                var c = _s[_i];
                switch (c)
                {
                    case '{': return ParseObject(depth);
                    case '[': return ParseArray(depth);
                    case '"': return ParseString();
                    case 't': ExpectLiteral("true"); return true;
                    case 'f': ExpectLiteral("false"); return false;
                    case 'n': ExpectLiteral("null"); return null;
                    default: return ParseNumber();
                }
            }

            private Dictionary<string, object> ParseObject(int depth)
            {
                _i++; // '{'
                var d = new Dictionary<string, object>(StringComparer.Ordinal);
                SkipWs();
                if (!AtEnd && _s[_i] == '}') { _i++; return d; }
                while (true)
                {
                    SkipWs();
                    if (AtEnd || _s[_i] != '"') throw new ParseException("对象键必须是字符串");
                    var key = ParseString();
                    SkipWs();
                    if (AtEnd || _s[_i] != ':') throw new ParseException("对象缺少冒号");
                    _i++;
                    d[key] = ParseValue(depth + 1);
                    SkipWs();
                    if (AtEnd) throw new ParseException("对象未闭合");
                    if (_s[_i] == ',') { _i++; continue; }
                    if (_s[_i] == '}') { _i++; return d; }
                    throw new ParseException("对象格式错误");
                }
            }

            private List<object> ParseArray(int depth)
            {
                _i++; // '['
                var list = new List<object>();
                SkipWs();
                if (!AtEnd && _s[_i] == ']') { _i++; return list; }
                while (true)
                {
                    list.Add(ParseValue(depth + 1));
                    SkipWs();
                    if (AtEnd) throw new ParseException("数组未闭合");
                    if (_s[_i] == ',') { _i++; continue; }
                    if (_s[_i] == ']') { _i++; return list; }
                    throw new ParseException("数组格式错误");
                }
            }

            private string ParseString()
            {
                _i++; // 开引号
                var sb = new StringBuilder();
                while (true)
                {
                    if (AtEnd) throw new ParseException("字符串未闭合");
                    var c = _s[_i];
                    if (c == '"') { _i++; return sb.ToString(); }
                    if (c != '\\')
                    {
                        if (c < ' ') throw new ParseException("字符串含未转义控制字符");
                        sb.Append(c);
                        _i++;
                        continue;
                    }
                    // 转义
                    _i++;
                    if (AtEnd) throw new ParseException("转义不完整");
                    var e = _s[_i];
                    _i++; // 吃掉转义符本身
                    switch (e)
                    {
                        case '"': sb.Append('"'); break;
                        case '\\': sb.Append('\\'); break;
                        case '/': sb.Append('/'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'u':
                            var hi = ReadHex4();
                            if (hi >= 0xD800 && hi <= 0xDBFF
                                && _i + 5 < _s.Length && _s[_i] == '\\' && _s[_i + 1] == 'u')
                            {
                                var save = _i;
                                _i += 2;
                                int lo;
                                try { lo = ReadHex4(); }
                                catch (ParseException) { _i = save; lo = -1; }
                                if (lo >= 0xDC00 && lo <= 0xDFFF)
                                {
                                    sb.Append(char.ConvertFromUtf32(((hi - 0xD800) << 10) + (lo - 0xDC00) + 0x10000));
                                    break;
                                }
                                _i = save; // 非合法代理对，按孤立高位代理原样保留
                            }
                            sb.Append((char)hi);
                            break;
                        default: throw new ParseException("非法转义字符");
                    }
                }
            }

            private int ReadHex4()
            {
                if (_i + 4 > _s.Length) throw new ParseException("\\u 转义不完整");
                var v = 0;
                for (var k = 0; k < 4; k++)
                {
                    var c = _s[_i + k];
                    int digit;
                    if (c >= '0' && c <= '9') digit = c - '0';
                    else if (c >= 'a' && c <= 'f') digit = c - 'a' + 10;
                    else if (c >= 'A' && c <= 'F') digit = c - 'A' + 10;
                    else throw new ParseException("非法 \\u 转义");
                    v = (v << 4) | digit;
                }
                _i += 4;
                return v;
            }

            private double ParseNumber()
            {
                var start = _i;
                if (!AtEnd && _s[_i] == '-') _i++;
                var any = false;
                while (!AtEnd && _s[_i] >= '0' && _s[_i] <= '9') { _i++; any = true; }
                if (!AtEnd && _s[_i] == '.')
                {
                    _i++;
                    while (!AtEnd && _s[_i] >= '0' && _s[_i] <= '9') { _i++; any = true; }
                }
                if (any && !AtEnd && (_s[_i] == 'e' || _s[_i] == 'E'))
                {
                    _i++;
                    if (!AtEnd && (_s[_i] == '-' || _s[_i] == '+')) _i++;
                    var expAny = false;
                    while (!AtEnd && _s[_i] >= '0' && _s[_i] <= '9') { _i++; expAny = true; }
                    if (!expAny) throw new ParseException("指数缺失数字");
                }
                if (!any) throw new ParseException("非法数字");
                var text = _s.Substring(start, _i - start);
                try
                {
                    return double.Parse(text, CultureInfo.InvariantCulture);
                }
                catch (OverflowException)
                {
                    throw new ParseException("数字溢出: " + text);
                }
            }

            private void ExpectLiteral(string literal)
            {
                if (_i + literal.Length > _s.Length
                    || string.CompareOrdinal(_s, _i, literal, 0, literal.Length) != 0)
                    throw new ParseException("非法字面量");
                _i += literal.Length;
            }
        }
    }
}