# publish-github.ps1 — 开源发布：从 master 生成净化快照并强推 GitHub 公开仓（公开仓单提交历史）。
# 净化：panel/src/synced/config.ts 天地图 token 替换为空占位；排除内部设计档（docs/superpowers/、.superpowers/）。
# 前置：工作树干净（先提交）。首推触发 GCM 浏览器一次性登录授权。
# 用法：powershell -ExecutionPolicy Bypass -File tools\publish-github.ps1 -Tag v1.0.0 -Message "release v1.0.0"
param(
    [string]$Tag = '',
    [string]$Message = 'open-source sanitized snapshot'
)
$ErrorActionPreference = 'Continue' # git 原生命令 stderr 会生成错误记录，Stop 偏好会误终止 → Continue + 逐条退出码检查
# PS5.1 默认用系统 ANSI 码页解码原生命令 stdout → 中文路径 mojibake；强制 UTF-8 保证 ls-tree 列表正确
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }
function Assert-Git([string]$what) {
    if ($LASTEXITCODE -ne 0) { throw "git 命令失败（$what）：exit=$LASTEXITCODE" }
}
$repo = Split-Path $PSScriptRoot -Parent
Push-Location $repo
try {
    # 1) 工作树必须干净
    $dirty = git status --porcelain
    if ($dirty) {
        Write-Host '工作树不干净，请先提交再发布：' -ForegroundColor Red
        Write-Host $dirty
        exit 1
    }
    # 2) origin
    $remote = @(git remote | Where-Object { $_ -eq 'origin' })
    if ($remote.Count -eq 0) {
        git remote add origin 'https://github.com/potato13-s/cad-map-plugin.git'
        Assert-Git 'remote add origin'
        Write-Host 'origin 已配置：https://github.com/potato13-s/cad-map-plugin.git'
    }
    # 3) 临时索引：master 全部跟踪文件，排除内部设计档
    $idxDir = Join-Path $env:TEMP 'opencode'
    if (-not (Test-Path $idxDir)) { New-Item -ItemType Directory -Path $idxDir -Force | Out-Null }
    $idx = Join-Path $idxDir 'publish.index'
    if (Test-Path $idx) { Remove-Item $idx -Force }
    $env:GIT_INDEX_FILE = $idx
    git read-tree --empty | Out-Null
    Assert-Git 'read-tree'
    $files = @(git -c core.quotepath=false ls-tree -r --name-only master | Where-Object { $_ -notmatch '^(docs/superpowers/|\.superpowers/)' })
    if ($files.Count -eq 0) { throw '文件列表为空' }
    # 中文路径防转义/防参数码页：NUL 分隔列表文件直给 git add
    $listFile = Join-Path $idxDir 'publish-files.txt'
    [System.IO.File]::WriteAllText($listFile, ($files -join "`0"), (New-Object System.Text.UTF8Encoding($false)))
    git add --pathspec-from-file=$listFile --pathspec-file-nul
    Assert-Git 'add'
    # 4) 净化：token 空占位；全索引复扫确认无残留
    $cfg = 'panel/src/synced/config.ts'
    $tokMatch = [regex]::Match((git show "master:$cfg" | Out-String), "TIANDITU_TOKEN = '([0-9a-fA-F]+)'")
    if ($tokMatch.Success) {
        # PS5.1 Get-Content 对无 BOM 文件按系统 ANSI（GBK）解码 → UTF-8 中文必 mojibake，且非法字节对会吞换行
        # （实锤：公开面 config.ts 注释与 export 被并成一行 → AMAP_KEY 导出消失）。必须显式 UTF-8 读取。
        $content = [System.IO.File]::ReadAllText((Join-Path $repo $cfg), [System.Text.Encoding]::UTF8)
        $san = $content -replace "TIANDITU_TOKEN = '[0-9a-fA-F]+'", "TIANDITU_TOKEN = '' // 开源占位：自填天地图 token"
        if ($san -eq $content) { throw 'token 替换失败，检查 config.ts 格式' }
        $tmp = Join-Path $idxDir 'config-sanitized.ts'
        [System.IO.File]::WriteAllText($tmp, $san, (New-Object System.Text.UTF8Encoding($false)))
        $sha = (git hash-object -w -- $tmp).Trim()
        Assert-Git 'hash-object'
        git update-index --cacheinfo 100644,$sha,$cfg | Out-Null
        Assert-Git 'update-index'
        $left = @(git grep --cached -F $tokMatch.Groups[1].Value --)
        if ($left) { throw "token 残留于其他文件：$left" }
    }
    # 5) 单提交对象
    $tree = (git write-tree).Trim()
    Assert-Git 'write-tree'
    $commit = (git commit-tree $tree -m $Message).Trim()
    Assert-Git 'commit-tree'
    git update-ref refs/heads/public $commit
    Assert-Git 'update-ref'
    if ($Tag) { git tag -f $Tag $commit; Assert-Git 'tag' }
    # 6) 强推（首推弹 GCM 浏览器授权）
    Write-Host '推送公开快照（首推可能弹 GitHub 登录授权窗，点同意）...'
    git push origin refs/heads/public:main --force
    Assert-Git 'push main'
    if ($Tag) { git push origin "refs/tags/$Tag" --force; Assert-Git 'push tag' }
    # 7) 公开后复扫：公开面无 token、无设计档
    git fetch origin main | Out-Null
    Assert-Git 'fetch'
    $pubFiles = @(git ls-tree -r --name-only origin/main)
    if ($pubFiles -match '^docs/superpowers/' -or $pubFiles -match '^\.superpowers/') { throw '设计档泄漏到公开面！' }
    $pubCfg = git show origin/main:$cfg | Out-String
    if ($tokMatch.Success -and $pubCfg.Contains($tokMatch.Groups[1].Value)) { throw 'token 泄漏到公开面！' }
    Write-Host "公开面复扫通过：$($pubFiles.Count) 文件、无 token、无设计档。" -ForegroundColor Green
    if ($Tag) { Write-Host "已发布：github.com/potato13-s/cad-map-plugin（tag $Tag）" -ForegroundColor Green }
} finally {
    Remove-Item env:GIT_INDEX_FILE -ErrorAction SilentlyContinue
    Pop-Location
}