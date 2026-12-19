# install.ps1 — CadMapPlugin 一键安装/更新（当前用户 bundle，免 UAC）
# 前置：AutoCAD 2022 完整版（安装前先关闭 AutoCAD，DLL 被占用无法覆盖）；.NET SDK 8（用户级）；Node.js（面板构建）。
# 用法：powershell -ExecutionPolicy Bypass -File tools\install.ps1
# 流程：面板 npm build → 插件 Release build（先清旧输出防陈旧文件混入）→ 部署 bundle Contents → 清单 → .sync-meta 追溯。
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent
$bundle = Join-Path $env:APPDATA 'Autodesk\ApplicationPlugins\CadMapPlugin.bundle'

# 0) AutoCAD 必须关闭（运行中 DLL 被锁，复制必失败）
$acad = Get-Process acad -ErrorAction SilentlyContinue
if ($acad) {
    Write-Host '请先关闭 AutoCAD 再安装（运行中 DLL 被占用）。' -ForegroundColor Red
    exit 1
}

# 1) 面板构建（dist 必须新鲜：插件 csproj 的 CopyPanelDist 在构建时把 panel\dist 拷进输出）
$env:PATH = "$env:LOCALAPPDATA\Microsoft\dotnet;C:\Program Files\nodejs;" + $env:PATH
Push-Location (Join-Path $repoRoot 'panel')
try {
    if (-not (Test-Path 'node_modules')) {
        Write-Host '首次安装：npm install …'
        npm.cmd install
        if ($LASTEXITCODE -ne 0) { throw 'npm install 失败' }
    }
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw '面板构建失败（npm run build）' }
}
finally { Pop-Location }

# 2) 插件 Release 构建（先删旧输出目录——bin\Release 可能残留历史陈旧文件，如已弃用的 System.Text.Json）
$relBin = Join-Path $repoRoot 'plugin\src\CadMapPlugin\bin\Release'
if (Test-Path $relBin) { Remove-Item $relBin -Recurse -Force }
dotnet build (Join-Path $repoRoot 'plugin\src\CadMapPlugin\CadMapPlugin.csproj') -c Release --nologo -v q
if ($LASTEXITCODE -ne 0) { throw '插件构建失败（dotnet build Release）' }

# 3) 部署 bundle（当前用户 %APPDATA%，免 UAC）——Contents 先清空再全量拷，杜绝旧哈希资产孤儿滞留
if (-not (Test-Path $bundle)) { New-Item -ItemType Directory -Path $bundle | Out-Null }
$contents = Join-Path $bundle 'Contents'
if (Test-Path $contents) { Remove-Item $contents -Recurse -Force }
New-Item -ItemType Directory -Path $contents | Out-Null

# 通配全拷构建输出（不点名具体文件——点名会在依赖增删/历史孤儿文件上脆断，真机门 4 往返实测教训）：
# 顶层 dll/pdb/config（若有）、panel\、runtimes\ 一次收齐，与构建产物永远一致
Copy-Item (Join-Path $relBin '*') $contents -Recurse -Force

# 4) 清单 + 面板同步追溯
Copy-Item (Join-Path $repoRoot 'deploy\PackageContents.xml') $bundle -Force
$meta = Join-Path $repoRoot 'panel\src\synced\.sync-meta.json'
if (Test-Path $meta) { Copy-Item $meta $bundle -Force }

Write-Host ''
Write-Host "安装完成：$bundle" -ForegroundColor Green
Write-Host '请重启 AutoCAD——启动后应即见浮动工具栏「地图工具」（搜索/层级/四命令；✕ 隐藏后可 MAPTOOL 重显）。'