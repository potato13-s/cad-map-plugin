using System;

namespace CadMapPlugin
{
    /// <summary>
    /// 保存类命令名匹配（R1）：Document.CommandWillStart 钩子仅对保存类命令删除背景实体，
    /// 保证交付 DWG 恒干净（背景=会话期临时下衬，不入库）。
    /// 规范化：trim → 去前导下划线/短横（跨语言前缀/命令行形态）→ 大写 → 精确匹配 {SAVE, QSAVE, SAVEAS}。
    /// 覆盖 Ctrl+S/菜单保存（QSAVE）与另存为（SAVEAS）；未保存图纸的 SAVE 表现为 SAVEAS，同覆盖。
    /// </summary>
    public static class SaveCommandMatcher
    {
        private static readonly string[] SaveCommands = { "SAVE", "QSAVE", "SAVEAS" };

        public static bool IsSaveCommand(string globalCommandName)
        {
            if (string.IsNullOrEmpty(globalCommandName)) return false;
            var name = globalCommandName.Trim();
            int i = 0;
            while (i < name.Length && (name[i] == '_' || name[i] == '-')) i++;
            name = name.Substring(i).ToUpperInvariant();
            foreach (var save in SaveCommands)
            {
                if (string.Equals(name, save, StringComparison.Ordinal)) return true;
            }
            return false;
        }
    }
}