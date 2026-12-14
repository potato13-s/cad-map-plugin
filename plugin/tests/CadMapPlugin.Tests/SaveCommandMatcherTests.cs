using CadMapPlugin;
using Xunit;

namespace CadMapPlugin.Tests
{
    // R1：保存命令名规范化契约——Document.CommandWillStart 钩子仅对保存类命令删背景实体。
    // 规范化=trim→去前导下划线/短横（跨语言前缀/命令行形态）→大写→精确匹配 {SAVE,QSAVE,SAVEAS}。
    public class SaveCommandMatcherTests
    {
        [Theory]
        [InlineData("SAVE")]
        [InlineData("QSAVE")]
        [InlineData("SAVEAS")]
        public void 保存类命令_命中(string name)
        {
            Assert.True(SaveCommandMatcher.IsSaveCommand(name));
        }

        [Theory]
        [InlineData("_SAVEAS")]   // 跨语言前缀：下划线
        [InlineData("_QSAVE")]
        [InlineData("qsave")]     // 大小写不敏感
        [InlineData(" SaveAs ")] // trim+大小写
        public void 前缀或大小写变体_命中(string name)
        {
            Assert.True(SaveCommandMatcher.IsSaveCommand(name));
        }

        [Theory]
        [InlineData("MAPBG")]
        [InlineData("MAPLOCATE")]
        [InlineData("MAPSHOT")]
        [InlineData("SAVEALL")]  // 非本期范围：精确匹配集合外
        [InlineData("")]
        [InlineData(null)]
        public void 非保存命令_不命中(string name)
        {
            Assert.False(SaveCommandMatcher.IsSaveCommand(name));
        }
    }
}