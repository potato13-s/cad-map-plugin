# build-dist.ps1 — 从 GitHub 公开仓（匿名克隆）构建「零 token」分发 zip。
# 背景：本机源码 synced/config.ts 含真实天地图 token，直接打包 dist 会把它嵌进面板 JS；
#       公开 Release 附件必须零 token → 从公开仓 main 分支（已净化，token 为空占位）克隆构建。
# 这同时就是「外人从仓库下载构建」路径的端到端验证。
# 前置：AutoCAD 关闭；dotnet SDK 8 + Node.js 在 PATH。
# 输出：dist\CadMapPlugin-dist-<yyyyMMdd-HHmmss>.zip（含 CadMapPlugin.bundle/安装.bat/卸载.bat/说明.txt/教程）
# git/npm 原生命令的 stderr 进度会生成错误记录，Stop 偏好会误终止 → Continue + 逐条退出码检查（同 publish-github.ps1）
$ErrorActionPreference = 'Continue'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$repoRoot = Split-Path $PSScriptRoot -Parent
$pubUrl = 'https://github.com/potato13-s/cad-map-plugin.git'

# 0) AutoCAD 必须关闭（DLL 锁）
$acad = Get-Process acad -ErrorAction SilentlyContinue
if ($acad) {
    Write-Host '请先关闭 AutoCAD 再构建分发包。' -ForegroundColor Red
    exit 1
}

# 1) 从本机源码提取真实 token 作泄漏检测特征（公开仓构建产物里绝不允许出现它）
$localCfg = Get-Content (Join-Path $repoRoot 'panel\src\synced\config.ts') -Raw
$tokMatch = [regex]::Match($localCfg, "TIANDITU_TOKEN = '([0-9a-fA-F]{8,})'")
if (-not $tokMatch.Success) { throw '未在本机 synced/config.ts 找到天地图 token——检查源码格式' }
$realToken = $tokMatch.Groups[1].Value
Write-Host "泄漏检测特征已提取（长度 $($realToken.Length)，不回显）。"

# 2) 克隆公开仓 main（GitHub 直连常抖动 → 重试 2 次；仍失败回退克隆本地 public 分支——内容与 origin/main 逐字节相同）
$env:GIT_TERMINAL_PROMPT = '0'
$buildDir = Join-Path $env:TEMP 'opencode\dist-build'
if (Test-Path $buildDir) { Remove-Item $buildDir -Recurse -Force }
$cloned = $false
foreach ($tryNo in 1..2) {
    Write-Host "克隆公开仓（第 $tryNo 次）：$pubUrl …"
    git clone --depth 1 --branch main $pubUrl $buildDir 2>&1 | Out-Host
    if ($LASTEXITCODE -eq 0) { $cloned = $true; break }
    if (Test-Path $buildDir) { Remove-Item $buildDir -Recurse -Force }
    Start-Sleep -Seconds 3
}
if (-not $cloned) {
    Write-Host 'GitHub 直连失败——回退：克隆本地 public 分支（与 origin/main 同一提交）。' -ForegroundColor Yellow
    $localPublic = 'file:///' + ($repoRoot -replace '\\', '/')
    git clone --depth 1 --branch public $localPublic $buildDir 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "本地 public 分支克隆失败：exit=$LASTEXITCODE" }
}
$clonedCfg = Get-Content (Join-Path $buildDir 'panel\src\synced\config.ts') -Raw
if ($clonedCfg.Contains($realToken)) { throw '公开仓 main 仍含真实 token——净化失效，禁止分发！' }
Write-Host '公开仓 main 确认零 token。'

# 3) 构建：面板（npm install + build）→ 插件 Release
$env:PATH = "$env:LOCALAPPDATA\Microsoft\dotnet;C:\Program Files\nodejs;" + $env:PATH
Push-Location (Join-Path $buildDir 'panel')
try {
    Write-Host '面板 npm install …'
    npm.cmd install --silent 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'npm install 失败' }
    Write-Host '面板 npm run build …'
    npm.cmd run build 2>&1 | Out-Host
    if ($LASTEXITCODE -ne 0) { throw '面板构建失败' }
}
finally { Pop-Location }

$relBin = Join-Path $buildDir 'plugin\src\CadMapPlugin\bin\Release'
Write-Host '插件 dotnet build Release …'
dotnet build (Join-Path $buildDir 'plugin\src\CadMapPlugin\CadMapPlugin.csproj') -c Release --nologo -v q 2>&1 | Out-Host
if ($LASTEXITCODE -ne 0) { throw '插件构建失败' }

# 4) 组包：bundle + 安装/卸载 bat + 说明 + 教程（与 package.ps1 同规格：bat UTF-8 无 BOM + chcp 65001 + CRLF；说明 UTF-8 BOM）
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stage = Join-Path $env:TEMP "opencode\pkg-dist-$stamp"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

Copy-Item $relBin (Join-Path $stage 'CadMapPlugin.bundle\Contents') -Recurse -Force
Copy-Item (Join-Path $buildDir 'deploy\PackageContents.xml') (Join-Path $stage 'CadMapPlugin.bundle') -Force
$meta = Join-Path $buildDir 'panel\src\synced\.sync-meta.json'
if (Test-Path $meta) { Copy-Item $meta (Join-Path $stage 'CadMapPlugin.bundle') -Force }

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
function Write-Bat([string]$path, [string]$text)
{
    $crlf = ($text -replace "`r`n", "`n") -replace "`n", "`r`n"
    [System.IO.File]::WriteAllText($path, $crlf, $utf8NoBom)
}
$installBat = @"
@echo off
chcp 65001 >nul
setlocal
set "SRC=%~dp0CadMapPlugin.bundle"
set "DST=%APPDATA%\Autodesk\ApplicationPlugins\CadMapPlugin.bundle"
tasklist /FI "IMAGENAME eq acad.exe" 2>NUL | find /I "acad.exe" >NUL
if not errorlevel 1 (
  echo 请先关闭 AutoCAD 再安装。
  pause
  exit /b 1
)
if not exist "%DST%" mkdir "%DST%"
xcopy /E /I /Y /Q "%SRC%\*" "%DST%" >NUL
if errorlevel 1 (
  echo 复制失败——请确认 AutoCAD 已完全关闭后重试。
  pause
  exit /b 1
)
echo.
echo 安装完成：%DST%
echo 请重启 AutoCAD——启动后应即见浮动工具栏「地图工具」。
pause
"@
Write-Bat (Join-Path $stage '安装.bat') $installBat

$uninstallBat = @"
@echo off
chcp 65001 >nul
setlocal
set "DST=%APPDATA%\Autodesk\ApplicationPlugins\CadMapPlugin.bundle"
tasklist /FI "IMAGENAME eq acad.exe" 2>NUL | find /I "acad.exe" >NUL
if not errorlevel 1 (
  echo 请先关闭 AutoCAD 再卸载。
  pause
  exit /b 1
)
if exist "%DST%" rmdir /S /Q "%DST%"
echo 已卸载。（面板 Key 存于本机 localStorage，重装后免重录。）
pause
"@
Write-Bat (Join-Path $stage '卸载.bat') $uninstallBat

$readme = @"
CadMapPlugin 安装包（公开仓构建：$(Get-Date -Format 'yyyy-MM-dd HH:mm')）

【环境要求】
- AutoCAD 2022 完整版（LT 无 .NET 插件接口，不支持）
- Windows 10/11；WebView2 Runtime（近年系统/Edge 一般已内置）

【安装】
1. 关闭 AutoCAD。
2. 双击「安装.bat」——把 CadMapPlugin.bundle 复制到当前用户
   %APPDATA%\Autodesk\ApplicationPlugins\（免 UAC、免管理员）。
3. 重启 AutoCAD：启动即见浮动工具栏「地图工具」（定位/截图/背景/面板/搜索/层级）。

【卸载】双击「卸载.bat」（只删 bundle；面板 Key 在本机 localStorage，重装免重录）。

【教程】包内附「教程.docx」与「自定义源教程.docx」（Word/WPS 双击即开），另附同名 .md 源文件。

【使用要点】
- 图纸前提：永远北朝上、1 单位恒 1 米。
- 地图源：高德卫星默认免 Key 开箱即用；天地图源须在面板设置抽屉录自填 token
  （console.tianditu.gov.cn 免费申请；公开版内置为空占位，不填则天地图源不可用）。
- 搜索地点需高德 Web 服务 Key（面板内录入一次，存本机）。
- MAPBG 背景仅会话浏览：保存类命令执行前自动清除，交付 DWG 恒干净。
- MAPSHOT 截图存图纸同目录，交付时 DWG 与 JPG 必须同目录发送（或 eTransmit）。
"@
[System.IO.File]::WriteAllText((Join-Path $stage '说明.txt'), $readme, [System.Text.Encoding]::UTF8)

$utf8Bom = New-Object System.Text.UTF8Encoding($true)
foreach ($doc in @('教程.md', '自定义源教程.md')) {
    $srcDoc = Join-Path $buildDir "docs\$doc"
    if (Test-Path $srcDoc) {
        [System.IO.File]::WriteAllText((Join-Path $stage $doc), [System.IO.File]::ReadAllText($srcDoc, [System.Text.Encoding]::UTF8), $utf8Bom)
    } else {
        Write-Host "警告：克隆中未找到 docs\$doc，跳过。" -ForegroundColor Yellow
    }
}
foreach ($doc in @('教程.docx', '自定义源教程.docx')) {
    $srcDoc = Join-Path $buildDir "docs\$doc"
    if (Test-Path $srcDoc) {
        Copy-Item $srcDoc (Join-Path $stage $doc) -Force
    } else {
        Write-Host "警告：克隆中未找到 docs\$doc，跳过。" -ForegroundColor Yellow
    }
}

# 5) 压缩 → dist\
$dist = Join-Path $repoRoot 'dist'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Path $dist | Out-Null }
$zip = Join-Path $dist "CadMapPlugin-dist-$stamp.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
Remove-Item $stage -Recurse -Force

# 6) 泄漏终扫：解包搜真实 token（zip 内任何文件不得含它）
$verify = Join-Path $env:TEMP "opencode\dist-verify-$stamp"
if (Test-Path $verify) { Remove-Item $verify -Recurse -Force }
Expand-Archive -Path $zip -DestinationPath $verify
$leak = @(Get-ChildItem $verify -Recurse -File | Where-Object {
    (Get-Content $_.FullName -Raw -ErrorAction SilentlyContinue) -match [regex]::Escape($realToken)
})
Remove-Item $verify -Recurse -Force
if ($leak.Count -gt 0) {
    Write-Host 'token 泄漏进分发包！文件：' -ForegroundColor Red
    $leak | ForEach-Object { Write-Host $_.FullName }
    Remove-Item $zip -Force
    exit 1
}

$sizeMB = [Math]::Round((Get-Item $zip).Length / 1MB, 1)
Write-Host ''
Write-Host "分发包构建完成（零 token 复扫通过）：$zip（$sizeMB MB）" -ForegroundColor Green
Write-Host '此包可安全挂 GitHub Release 供任何人下载。' -ForegroundColor Green