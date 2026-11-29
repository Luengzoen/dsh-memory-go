# 一键检查：Node 版本闸门 → 全量测试 → 静态自检 → 清理临时区。
#
# 用法：pwsh -File scripts\check.ps1
# 退出码：0 全绿；1 有失败项。

if ($PSVersionTable.PSVersion.Major -lt 7) {
    throw "需要 pwsh 7+，当前为 $($PSVersionTable.PSVersion)"
}

[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$PSDefaultParameterValues['*:Encoding'] = 'utf8NoBOM'
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $root

$env:TEMP = Join-Path $root '.tmp'
$env:TMP = $env:TEMP
$env:TMPDIR = $env:TEMP

$failures = [System.Collections.Generic.List[string]]::new()

# ── 1. Node 版本闸门 ───────────────────────────────────────────────────────────
$nodeVersion = (& node -v) -replace '^v', ''
$major = [int]($nodeVersion -split '\.')[0]
$minor = [int](($nodeVersion -split '\.')[1])
Write-Host "node $nodeVersion"
if ($major -lt 22 -or ($major -eq 22 -and $minor -lt 5)) {
    Write-Host "FAIL: 需要 Node ≥ 22.5（node:sqlite），当前 $nodeVersion" -ForegroundColor Red
    exit 1
}

# ── 2. 测试 ────────────────────────────────────────────────────────────────────
Write-Host "`n== node --test test/*.test.js ==" -ForegroundColor Cyan
$testOut = & node --test "test/*.test.js" 2>&1
$testCode = $LASTEXITCODE
$testOut | Select-String -Pattern '^# (tests|pass|fail|duration)' | ForEach-Object { Write-Host $_ }
if ($testCode -ne 0) {
    $failures.Add("node --test 退出码 $testCode")
    $testOut | Select-String -Pattern '^not ok|error:' -Context 0,4 | ForEach-Object { Write-Host $_ -ForegroundColor Red }
}

# ── 3. 静态自检 ────────────────────────────────────────────────────────────────
Write-Host "`n== 静态自检 ==" -ForegroundColor Cyan

$scanned = @('src', 'plugin')
$codeFiles = Get-ChildItem -Recurse -File -Include *.js -Path $scanned -ErrorAction SilentlyContinue

function Test-NoMatch {
    param([string]$Label, [string]$Pattern, [switch]$IgnoreComments)

    $hits = $codeFiles | Select-String -Pattern $Pattern
    if ($IgnoreComments) {
        $hits = $hits | Where-Object { $_.Line.Trim() -notmatch '^(//|\*|/\*)' }
    }
    if ($hits) {
        $script:failures.Add($Label)
        $hits | ForEach-Object { Write-Host "  $($_.Path):$($_.LineNumber)" -ForegroundColor Red }
    } else {
        Write-Host "  [ok] $Label" -ForegroundColor Green
    }
}

Test-NoMatch -Label '不注册 systemPrompt 段' -Pattern 'systemPrompt\s*\.\s*section\s*\(' -IgnoreComments
Test-NoMatch -Label 'status 只有 active / superseded / archived' -Pattern "'disputed'|status\s*===?\s*'stale'|status\s*=\s*'stale'"
Test-NoMatch -Label 'fact.kind 不含 snapshot' -Pattern "kind\s*[:=]\s*'snapshot'" -IgnoreComments
Test-NoMatch -Label '零原生模块' -Pattern 'better-sqlite3|from ''sqlite3'''

# 阈值与枚举只在 src/const.js 定义
$magic = @(
    'CAP', 'SEG', 'RECENT_N', 'LAYERS', 'L1_MAX', 'L1_CLAIM_MAX', 'STALE_DAYS',
    'STATE_SHELF_DAYS', 'PROMOTE_MIN', 'CANDIDATES', 'LIMIT_MAX', 'LIMIT_DEFAULT',
    'PERSONA_SEG', 'PERSONA_FILE_MAX', 'NEAR_DUP_SIM', 'COVER_DUP_MIN', 'SUSPECT_SIM',
    'SUSPECT_TOP', 'CLAIM_MAX', 'SCHEMA_VERSION'
)
$leaks = @()
foreach ($name in $magic) {
    $pattern = "^(export )?const $name\s*="
    $hits = Get-ChildItem -Recurse -File -Include *.js -Path 'src' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ne 'const.js' } |
        Select-String -Pattern $pattern
    foreach ($h in $hits) { $leaks += "  $($h.Path):$($h.LineNumber) $name" }
}
if ($leaks) {
    $failures.Add('阈值被 const.js 之外重新定义')
    $leaks | ForEach-Object { Write-Host $_ -ForegroundColor Red }
} else {
    Write-Host "  [ok] 阈值与枚举只在 src/const.js" -ForegroundColor Green
}

# 公开文档与包元数据：不得出现内部称呼与治理规则
$publicFiles = @('README.md', 'README.en.md', 'plugin/README.zh.md', 'plugin/README.md',
                 'plugin/package.json', 'plugin/locale/zh.json', 'plugin/locale/en.json')
# 公开物禁词表：私有称呼、内部规则文件名、治理用语
$banName = -join ([char[]](0x9E3D, 0x4EEC))
$leakPatterns = @([regex]::Escape($banName), 'AGENTS\.md', '行为总纲', '铁律')
$publicLeaks = @()
foreach ($f in $publicFiles) {
    $p = Join-Path $root $f
    if (-not (Test-Path -LiteralPath $p)) { continue }
    $hits = Select-String -LiteralPath $p -Pattern $leakPatterns -ErrorAction SilentlyContinue
    foreach ($h in $hits) { $publicLeaks += "  ${f}:$($h.LineNumber)" }
}
if ($publicLeaks) {
    $failures.Add('公开文档出现内部称呼或治理规则')
    $publicLeaks | ForEach-Object { Write-Host $_ -ForegroundColor Red }
} else {
    Write-Host '  [ok] 公开文档无内部痕迹' -ForegroundColor Green
}

# ── 4. 清理临时区 ──────────────────────────────────────────────────────────────
$tmp = Join-Path $root '.tmp'
if (Test-Path -LiteralPath $tmp) {
    $leftover = Get-ChildItem -Force -LiteralPath $tmp
    if ($leftover) {
        Write-Host "`n清理 .tmp（$($leftover.Count) 项）" -ForegroundColor Cyan
        $leftover | ForEach-Object { Remove-Item -Recurse -Force -LiteralPath $_.FullName }
    }
    if ((Get-ChildItem -Force -LiteralPath $tmp | Measure-Object).Count -gt 0) {
        $failures.Add('.tmp 未能清空')
    } else {
        Write-Host '  [ok] .tmp 为空' -ForegroundColor Green
    }
}

# ── 结果 ───────────────────────────────────────────────────────────────────────
Write-Host ''
if ($failures.Count -gt 0) {
    Write-Host "失败 $($failures.Count) 项：" -ForegroundColor Red
    $failures | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
Write-Host '全绿。' -ForegroundColor Green
exit 0
