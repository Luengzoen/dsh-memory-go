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
foreach ($item in @('package.json', 'cordis.patch.yml', 'icon.svg', 'LICENSE', 'README.md', 'README.zh.md')) {
    Copy-Item -LiteralPath (Join-Path $plugin $item) -Destination (Join-Path $out $item) -Force
}
Copy-Item -LiteralPath (Join-Path $plugin 'locale') -Destination (Join-Path $out 'locale') -Recurse -Force
Copy-Item -LiteralPath (Join-Path $plugin 'client') -Destination (Join-Path $out 'client') -Recurse -Force
New-Item -ItemType Directory -Force -Path (Join-Path $out 'lib') | Out-Null

# ── 2. 纯逻辑搬进 lib/ ────────────────────────────────────────────────────────
# 直接枚举 src/ 顶层的 .js，避免新增模块时漏拷。
$files = Get-ChildItem -LiteralPath $src -Filter *.js -File | Select-Object -ExpandProperty Name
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

# ── 3. Host 面入口与旁路模块搬进 lib/，并把 ../../src/ 改写成 lib/ 内自洽形态 ─────
foreach ($f in @('index.js', 'browse.js')) {
    Copy-Item -LiteralPath (Join-Path $plugin "lib\$f") -Destination (Join-Path $out "lib\$f") -Force
}

# lib/index.js 与 lib/browse.js 都从开发期的 ../../src/ 取业务代码；发布形态里这些
# 文件已平铺进 lib/，所以统一把 '../../src/' 前缀换成 './'——路径后缀（memory.js、
# persona/files.js …）在两种形态下相同，不需要逐个枚举。
$rewritten = 0
Get-ChildItem -LiteralPath (Join-Path $out 'lib') -Recurse -Filter *.js -File | ForEach-Object {
    $text = Get-Content -LiteralPath $_.FullName -Raw
    if ($text -notmatch '\.\./\.\./src/') { return }
    $rewritten += [regex]::Matches($text, '\.\./\.\./src/').Count
    [IO.File]::WriteAllText($_.FullName, $text.Replace('../../src/', './'), [Text.UTF8Encoding]::new($false))
}
if ($rewritten -eq 0) { throw '打包形态异常：没有找到任何 ../../src/ 引用，入口可能已不是开发期形态' }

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

# 相对 import 必须都能落到产物里的真实文件：漏拷一个模块，装上去就是启动即崩。
$missing = @()
Get-ChildItem -LiteralPath (Join-Path $out 'lib') -Recurse -Filter *.js -File | ForEach-Object {
    $file = $_
    $text = Get-Content -LiteralPath $file.FullName -Raw
    foreach ($m in [regex]::Matches($text, "from\s+'(\.[^']+)'")) {
        $spec = $m.Groups[1].Value
        $resolved = [IO.Path]::GetFullPath((Join-Path $file.DirectoryName $spec))
        if (-not (Test-Path -LiteralPath $resolved)) {
            $missing += "$($file.Name) -> $spec"
        }
    }
}
if ($missing.Count -gt 0) {
    throw "产物缺模块（相对 import 落不到文件）：$($missing[0])；共 $($missing.Count) 处"
}

# ── 5. 体积 ───────────────────────────────────────────────────────────────────
$size = (Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host ("产出 .tmp\pack 共 {0:N1} KB" -f ($size / 1KB))
# 只拦异常膨胀（例如误把 node_modules 或构建产物带进来），正常增长不报警。
if ($size -gt 1MB) {
    Write-Warning '超过 1 MB：检查是否混入了非源码文件'
}

Write-Host ''
Write-Host '打包完成：.tmp\pack\' -ForegroundColor Green
Write-Host '（不收尾清空——发布时自己拷走；跑 scripts\check.ps1 会把它清掉）'
