# 打包：把插件整理成可独立发布的目录形态。
#
# 用法：pwsh -File scripts\pack.ps1
#
# 约定：
#   开发期 plugin/lib/index.js 直接 import '../../src/...'，改即生效（重启后）。
#   本脚本只读开发期目录，产出写到 .tmp\pack\，不回写 plugin/lib。
#   发布时把 .tmp\pack\ 里的内容拷出去即可。

if ($PSVersionTable.PSVersion.Major -lt 7) {
    throw "需要 pwsh 7+，当前为 $($PSVersionTable.PSVersion)（$($PSVersionTable.PSEdition)）"
}

[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$PSDefaultParameterValues['*:Encoding'] = 'utf8NoBOM'
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'src'
$plugin = Join-Path $root 'plugin'
$out = Join-Path $root '.tmp\pack'
Set-Location -LiteralPath $root

if (-not (Test-Path -LiteralPath $src)) { throw "缺 src/：$src" }
if (Test-Path -LiteralPath $out) { Remove-Item -Recurse -Force -LiteralPath $out }
New-Item -ItemType Directory -Force -Path $out | Out-Null

# ── 1. 清单、文案、图标原样带过去 ────────────────────────────────────────────────
foreach ($item in @('package.json', 'cordis.patch.yml', 'icon.svg', 'README.md', 'README.zh.md')) {
    Copy-Item -LiteralPath (Join-Path $plugin $item) -Destination (Join-Path $out $item) -Force
}
Copy-Item -LiteralPath (Join-Path $plugin 'locale') -Destination (Join-Path $out 'locale') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $plugin 'client') -Destination (Join-Path $out 'client') -Recurse -Force
New-Item -ItemType Directory -Force -Path (Join-Path $out 'lib') | Out-Null

# ── 2. 纯逻辑搬进 lib/ ────────────────────────────────────────────────────────
$files = @('const.js', 'log.js', 'memory.js')
$dirs = @('store', 'recall', 'score', 'inject', 'persona', 'paths')

foreach ($f in $files) {
    Copy-Item -LiteralPath (Join-Path $src $f) -Destination (Join-Path $out "lib\$f") -Force
}
foreach ($d in $dirs) {
    $target = Join-Path $out "lib\$d"
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $src $d) -Filter *.js -File | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $target $_.Name) -Force
    }
}

# 纯逻辑内部的相对 import 形如 '../const.js' / './schema.js'，在 lib/ 下层级一致，不用改。

# ── 3. 入口改写成自洽形态 ─────────────────────────────────────────────────────
$entry = Join-Path $out 'lib\index.js'
$text = Get-Content -LiteralPath (Join-Path $plugin 'lib\index.js') -Raw
$text = $text.Replace("'../../src/memory.js'", "'./memory.js'")
$text = $text.Replace("'../../src/log.js'", "'./log.js'")
$text = $text.Replace("'../../src/const.js'", "'./const.js'")
$text = $text.Replace("'../../src/persona/files.js'", "'./persona/files.js'")
$text = $text.Replace('"../../src/persona/files.js"', '"./persona/files.js"')

$leftover = [regex]::Matches($text, '\.\./\.\./src/')
if ($leftover.Count -gt 0) {
    throw "入口里还剩 $($leftover.Count) 处 ../../src/ 引用，打包形态不完整"
}
[IO.File]::WriteAllText($entry, $text, [Text.UTF8Encoding]::new($false))

# ── 4. 自检：每个文件都能被 Node 解析，且 lib/ 里没有 ../src/ 残留 ──────────────
$bad = 0
Get-ChildItem -LiteralPath $out -Recurse -Filter *.js -File | ForEach-Object {
    & node --check $_.FullName 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  FAIL 语法：$($_.FullName)" -ForegroundColor Red
        $bad += 1
    }
}
if ($bad -gt 0) { throw "打包后有 $bad 个文件语法不过" }

$outside = Get-ChildItem -LiteralPath (Join-Path $out 'lib') -Recurse -Filter *.js -File |
    Select-String -Pattern '\.\./\.\./src/' -SimpleMatch:$false
if ($outside) {
    throw "lib/ 里仍有指向仓库 src/ 的引用：$($outside[0].Path)"
}

# ── 5. 体积 ───────────────────────────────────────────────────────────────────
$size = (Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ("产出 .tmp\pack 共 {0:N1} KB" -f ($size / 1KB))
if ($size -gt 200KB) {
    Write-Warning '超过 200 KB（交付体积上限）'
}

Write-Host ''
Write-Host '打包完成：.tmp\pack\' -ForegroundColor Green
Write-Host '（不收尾清空——发布时自己拷走；跑 scripts\check.ps1 会把它清掉）'
