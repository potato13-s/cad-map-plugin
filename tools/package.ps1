# package.ps1 — 一键打包分发：把当前已部署的 bundle 压成 zip（含 安装.bat / 卸载.bat / 说明.txt）
# 用途：拷到别的机器双击「安装.bat」即装（目标机无需 .NET SDK / Node，bundle 已是成品）。
# 前置：先跑过 tools\install.ps1 部署成功；AutoCAD 关闭（DLL 被锁时复制失败）。
# 输出：dist\CadMapPlugin-<yyyyMMdd-HHmmss>.zip
$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path $PSScriptRoot -Parent

$acad = Get-Process acad -ErrorAction SilentlyContinue
if ($acad) {
    Write-Host '请先关闭 AutoCAD 再打包（运行中 DLL 被占用）。' -ForegroundColor Red
    exit 1
}
$srcBundle = Join-Path $env:APPDATA 'Autodesk\ApplicationPlugins\CadMapPlugin.bundle'
if (-not (Test-Path $srcBundle)) {
    Write-Host '未找到已部署 bundle——请先运行 tools\install.ps1。' -ForegroundColor Red
    exit 1
}

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stage = Join-Path $env:TEMP "opencode\pkg\CadMapPlugin-$stamp"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

# 1) bundle 原样入包（PackageContents.xml + Contents\）
Copy-Item $srcBundle (Join-Path $stage 'CadMapPlugin.bundle') -Recurse -Force

# 2) 安装/卸载 bat（UTF-8 无 BOM + 首行 chcp 65001 + CRLF 行尾——三重保证 cmd 解析正确：
#    GBK 尾字节会撞 cmd 特殊字符（0x40–0x7E 含 | " 等）致行截断；LF-only bat 解析亦不可靠）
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

# 3) 说明（UTF-8 BOM，记事本直接可读）
$readme = @"
CadMapPlugin 安装包（打包时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm')）

【环境要求】
- AutoCAD 2022 完整版（LT 无 .NET 插件接口，不支持）
- Windows 10/11；WebView2 Runtime（近年系统/Edge 一般已内置）

【安装】
1. 关闭 AutoCAD。
2. 双击「安装.bat」——把 CadMapPlugin.bundle 复制到当前用户
   %APPDATA%\Autodesk\ApplicationPlugins\（免 UAC、免管理员）。
3. 重启 AutoCAD：启动即见浮动工具栏「地图工具」（定位/截图/背景/面板/搜索/层级）。

【卸载】双击「卸载.bat」（只删 bundle；面板 Key 在本机 localStorage，重装免重录）。

【教程】包内附「教程.docx」（插件全流程）与「自定义源教程.docx」（自定义瓦片源填写指南），
Word/WPS 双击即开；另附同名 .md 源文件。含源速查表与坐标格式对照。

【使用要点】
- 图纸前提：永远北朝上、1 单位恒 1 米。
- 地图源：高德卫星默认免 Key 开箱即用；天地图源须在面板设置抽屉录自填 token（console.tianditu.gov.cn 免费申请）。
- 搜索地点需高德 Web 服务 Key（面板内录入一次，存本机）；天地图源免 Key。
- MAPBG 背景仅会话浏览：保存类命令执行前自动清除，交付 DWG 恒干净。
- MAPSHOT 截图存图纸同目录，交付时 DWG 与 JPG 必须同目录发送（或 eTransmit）。

【开发机更新】源码机器上跑 tools\install.ps1 后重新打包即可。
"@
[System.IO.File]::WriteAllText((Join-Path $stage '说明.txt'), $readme, [System.Text.Encoding]::UTF8)

# 3.5) 教程（docs 下 Markdown 源 + Word 版；md 用 UTF-8 BOM 保证记事本直读，docx 二进制复制）
$utf8Bom = New-Object System.Text.UTF8Encoding($true)
foreach ($doc in @('教程.md', '自定义源教程.md')) {
    $srcDoc = Join-Path $repoRoot "docs\$doc"
    if (Test-Path $srcDoc) {
        [System.IO.File]::WriteAllText((Join-Path $stage $doc), [System.IO.File]::ReadAllText($srcDoc, [System.Text.Encoding]::UTF8), $utf8Bom)
    } else {
        Write-Host "警告：未找到 $srcDoc，跳过。" -ForegroundColor Yellow
    }
}
foreach ($doc in @('教程.docx', '自定义源教程.docx')) {
    $srcDoc = Join-Path $repoRoot "docs\$doc"
    if (Test-Path $srcDoc) {
        Copy-Item $srcDoc (Join-Path $stage $doc) -Force
    } else {
        Write-Host "警告：未找到 $srcDoc（先跑 tools\md2docx_py.py 生成），跳过。" -ForegroundColor Yellow
    }
}

# 4) 压缩 → dist\
$dist = Join-Path $repoRoot 'dist'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Path $dist | Out-Null }
$zip = Join-Path $dist "CadMapPlugin-$stamp.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip
Remove-Item $stage -Recurse -Force

$sizeMB = [Math]::Round((Get-Item $zip).Length / 1MB, 1)
Write-Host ''
Write-Host "打包完成：$zip（$sizeMB MB）" -ForegroundColor Green