# CadMapPlugin — AutoCAD 地图参照插件

AutoCAD 2022 完整版 .NET 插件：在 CAD 里看地图（天地图/高德）、把图纸坐标绑定到地球（定位）、框选范围抓一张卫星图插入图纸（截图）、以及地图背景铺满图纸直接画图（背景）。

![会话卫星背景铺图 + 图纸线划叠加概览](docs/img/overview.jpg)

**收件人不需要装插件**：交付物 = DWG + 截图 JPG（图片为外链，与 DWG 同目录发送，或用 AutoCAD eTransmit 打包）。

## 环境要求

- AutoCAD **2022 完整版**（LT 无 .NET 插件接口，不支持）
- Windows 10/11，WebView2 Runtime（近年的 Windows/Edge 一般已内置）
- 开发机构建：.NET SDK 8（用户级）、Node.js

## 安装 / 卸载

安装前**关闭 AutoCAD**（运行中 DLL 被占用）：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install.ps1     # 构建面板+插件并部署到当前用户 bundle（免 UAC）
powershell -ExecutionPolicy Bypass -File tools\uninstall.ps1    # 卸载：删 bundle + 会话临时文件
```

安装后重启 AutoCAD：ribbon 应即见**「地图参照」**页签（面板「地图工具」：定位 / 截图 / 背景 / 面板 四键）。卸载脚本不删除面板 localStorage——重装后免重录 Key。

## 使用流程

1. **打开图纸**。数学前提：图纸永远北朝上、1 单位恒 1 米（插件不做旋转纠正，图纸斜北不可直接用）。
2. **定位** `MAPLOCATE`（或 ribbon「定位」）：先在图纸上点一个已知地理意义的点 → 面板自动弹出，在地图同一位置点一下 → 完成。定位记录（XRecord）存进图纸本身，随 DWG 走。
3. **面板** `MAPPANEL`（或 ribbon「面板」）：浮动非模态。源切换：**高德卫星瓦片（默认，免 Key）** / 天地图（需自填 token，免费申请）/ 高德 JS API（需 Key，支持旋转）。搜索地点需高德 **Web 服务 Key**（与 JS API Key 是两个不同的 Key）。层级下拉可锁定缩放级别（背景/截图分辨率跟随）。
4. **地图背景** `MAPBG`：开 → 视口跟随刷新（缩放/平移停止约 1 秒后更新，可直接贴着背景画图）。背景**仅会话浏览**：保存类命令（Ctrl+S/SAVE/SAVEAS）执行前自动删除 → 交付 DWG 恒干净；`MAPBG` 关 = 背景即删。背景实体在未锁定图层「地图背景」。
5. **截图** `MAPSHOT`：先保存图纸（SAVEAS，截图存 DWG 同目录）→ 命令行框选两个角 → 自动拼合瓦片，生成 `{图纸名}_截图_{时间戳}.jpg`（JPEG 0.85、宽 2048px）并插入图纸（锁定图层「地图截图」，不可误动）。截图恒北朝上、纯地图不烧线路。
6. **交付**：DWG + 截图 JPG 同目录发对方（图片是外链引用，挪 DWG 必须带图片），或 AutoCAD `eTransmit` 打包。对方只看图，不装插件。

## Key 管理（不入代码库）

- 高德 JS API Key / 安全密钥、搜索用 Web 服务 Key：面板输入框录入一次，存本机 WebView2 localStorage（`%LOCALAPPDATA%\CadMapPlugin\EBWebView`）。
- 清除：删 `%LOCALAPPDATA%\CadMapPlugin` 整个目录（设置、Key 与瓦片缓存一起没，重装后重录）。
- 天地图 token：面板设置抽屉「天地图 token」输入框录入（存本机 localStorage，留空=用内置值）；开源版内置为空占位→用天地图源须自填。同步镜像 `panel/src/synced/config.ts` 的内置值经 vite alias 运行时覆盖层（`panel/src/tianditu-token.ts`）生效，勿手改同步文件。

## 瓦片缓存（离线可复用）

- 背景/截图用的瓦片存两层：**内存**（本次会话，1024 块）+ **硬盘**（IndexedDB，上限 1GB，按最久未用淘汰），硬盘层跨 AutoCAD 重启保留。
- 效果：同一片区域重看明显更快；**断网时已缓存过的区域仍能出背景/截图**。没缓存过的区域取不到图（面板底图需联网加载地图脚本，会白屏）。
- 瓦片 30 天过期：联网时自动重新下载保持影像新鲜，下载失败仍用旧的。
- 管理：面板 设置 →「瓦片缓存」显示已用容量与块数，可一键清空；删 `%LOCALAPPDATA%\CadMapPlugin` 目录同样清掉。

## 限制与假设

- 仅 AutoCAD 2022 完整版实测（其他版本未验证）。
- 图纸北朝上、1 单位=1 米为前提；大跨度东西向范围存在墨卡托投影的线性近似误差（城市中小范围可忽略）。
- 截图瓦片 ≤16×16/边、缩放级别上限 18：超大范围自动降级层级（分辨率下降），不报错不崩溃。
- 旋转浏览仅高德 JS API 源支持；天地图源与高德瓦片源不能旋转。
- 背景（MAPBG）是会话实体：保存即清、关文档即无——只用于浏览垫图；要进图纸的图一律走 MAPSHOT。
- 截图 JPG 为外链：DWG 与图片必须同目录（或 eTransmit），删图重开 DWG 图片显示为空属外链预期。

## 下载即用（非代码用户）

1. 仓库页 **Releases** 下载最新 zip（版本与变更见根目录 `CHANGELOG.md`）；
2. 关闭 AutoCAD → 双击解压后的「安装.bat」→ 重启 AutoCAD 即见工具栏；
3. 源选择：**高德卫星（默认，免 Key）**开箱即用；用天地图源须在面板设置抽屉录自填 token（console.tianditu.gov.cn 免费申请）；搜索地点需高德 Web 服务 Key（抽屉录入，存本机）。

## 开源与许可

- 本仓库（github.com/potato13-s/cad-map-plugin）为**非商业公开源码**：许可见根目录 `LICENSE`（PolyForm Noncommercial 1.0.0）——非商业目的自由使用/修改/分发，**商用须另行授权**。
- 开源快照为净化版：`panel/src/synced/config.ts` 的天地图 token 为空占位，使用者自填（同文件注释指引）；高德 Key/搜索 Key 一律面板内录入存本机 localStorage，不入库。
- **地图瓦片合规免责**：开源代码不授予任何地图数据权利。天地图/高德/腾讯/谷歌/Esri/OSM 等瓦片服务的使用与商用授权由使用者自行取得并遵守其服务条款（见《自定义源教程》坐标与搭配表）。
- 内部设计档（`docs/superpowers/`、`.superpowers/`）不随开源发布。

## 开发（维护者）

```powershell
# 插件（C#，net48）
cd plugin
dotnet build src/CadMapPlugin/CadMapPlugin.csproj
dotnet test tests/CadMapPlugin.Tests/CadMapPlugin.Tests.csproj   # 当前 122 用例

# 面板（Vite + TypeScript，WebView2 内运行）
cd panel
npm install
npm run dev        # 开发
npm run build      # 构建 dist（install.ps1 自动执行）
npm run test       # 当前 160 用例
npm run sync       # 从只读旧项目 cad-map-route-tool 同步复用模块
```

- **旧项目 `cad-map-route-tool` 只读参照，永不修改**。`npm run sync` 同步 9 个模块 + 3 个测试，`panel/src/synced/.sync-meta.json` 记录源 commit 防漂移。
- JSON 一律走手写 `MiniJson`——net48 进程内 Fusion 会优先加载 AutoCAD 自带旧版 System.Text.Json，静态构造必炸（真机排查结论），csproj 已注释说明。
- 桥接协议：C#→面板 `cmd=pick/compose/source/zoom-lock/toast`；面板→C# `ev=ready/pick-result/pick-cancel/compose-result/compose-error`。
- 图层口径：MAPSHOT 截图在**锁定**图层「地图截图」（持久交付物保护）；MAPBG 会话背景在**未锁定**图层「地图背景」——锁定图层禁止 API 编辑既有实体（Autodesk 文档），锁定会杀死背景的原位更新与保存钩子删除。
- 部署目标：`%APPDATA%\Autodesk\ApplicationPlugins\CadMapPlugin.bundle\`（当前用户，免 UAC）；清单源 `deploy/PackageContents.xml`（`LoadOnAutoCADStartup="True"` 启动即见页签）。

## 目录结构

```
plugin/    C# 插件（net48：命令/定位/背景/截图/ribbon/面板宿主）
panel/     面板前端（Vite + TS，地图源与瓦片拼合）
deploy/    bundle 清单源（PackageContents.xml）
tools/     install.ps1 / uninstall.ps1
docs/      设计文档（docs/superpowers/specs）与实施计划（plans）
```
