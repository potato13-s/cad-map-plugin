# uninstall.ps1 — 卸载 CadMapPlugin（删当前用户 bundle + 会话临时文件，免 UAC）
# 用法：powershell -ExecutionPolicy Bypass -File tools\uninstall.ps1
# 说明：面板用户数据（%LOCALAPPDATA%\CadMapPlugin，含高德 Key 的 localStorage）不删除——重装后免重录。
$ErrorActionPreference = 'Stop'
$bundle = Join-Path $env:APPDATA 'Autodesk\ApplicationPlugins\CadMapPlugin.bundle'

$acad = Get-Process acad -ErrorAction SilentlyContinue
if ($acad) {
    Write-Host '请先关闭 AutoCAD 再卸载（运行中 DLL 被占用）。' -ForegroundColor Red
    exit 1
}

if (Test-Path $bundle) {
    Remove-Item $bundle -Recurse -Force
    Write-Host "已卸载：$bundle" -ForegroundColor Green
} else {
    Write-Host 'bundle 不存在，无需卸载。'
}

$tmp = Join-Path $env:TEMP 'CadMapPlugin'
if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }

Write-Host '重启 AutoCAD 即完成卸载。'