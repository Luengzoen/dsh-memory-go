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

Test-NoMatch -Label 'status 只有 active / superseded / archived' -Pattern "'disputed'|status\s*===?\s*'stale'|status\s*=\s*'stale'"
Test-NoMatch -Label 'fact.kind 不含 snapshot' -Pattern "kind\s*[:=]\s*'snapshot'" -IgnoreComments
Test-NoMatch -Label '零原生模块' -Pattern 'better-sqlite3|from ''sqlite3'''

# 系统提示只许有一段，且必须是固定策略——记忆条目永不进 system prompt。
# 判据不是「段数」，是「段文本不引用库」：唯一允许的 section 调用点里
# 不得出现 recall / 条目 / claim / fact 之类的内容拼接。
$sectionHits = $codeFiles |
    Select-String -Pattern 'systemPrompt\s*\.\s*section\s*\(' |
    Where-Object { $_.Line.Trim() -notmatch '^(//|\*|/\*)' }
if ($sectionHits.Count -ne 1) {
    $failures.Add("系统提示段必须恰好一处注册，实际 $($sectionHits.Count) 处")
    $sectionHits | ForEach-Object { Write-Host "  $($_.Path):$($_.LineNumber)" -ForegroundColor Red }
} else {
    Write-Host '  [ok] 系统提示段只有一处注册' -ForegroundColor Green
}

Test-NoMatch -Label '系统提示段不拼接记忆内容' -Pattern 'text:\s*\(\s*\)\s*=>\s*[^;]*(recall|claim|hit|facts)'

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

# 公开树不得出现内部痕迹。
# 词表不进仓库：它列出的正是不能公开的东西，写进来等于自己泄一次。
# 词表放 $root\.leak-patterns.txt（.gitignore 已拦），一行一条正则，# 开头为注释。
$leakList = Join-Path $root '.leak-patterns.txt'
$leakPatterns = @()
if (Test-Path -LiteralPath $leakList) {
    $leakPatterns = @(Get-Content -LiteralPath $leakList |
        Where-Object { $_.Trim() -ne '' -and -not $_.Trim().StartsWith('#') })
}

if ($leakPatterns.Count -eq 0) {
    Write-Host "  [skip] 内部痕迹词表未配置：$leakList" -ForegroundColor Yellow
} else {
    # 只扫已跟踪文件——未跟踪的本机文件（AGENTS.md、词表自身）不公开，不算泄漏。
    # 上一版用白名单，脚本自己不在名单里就永远查不到自己；git ls-files 没有这个洞。
    $publicLeaks = @()
    foreach ($f in (git ls-files)) {
        $p = Join-Path $root $f
        if (-not (Test-Path -LiteralPath $p)) { continue }
        $hits = Select-String -LiteralPath $p -Pattern $leakPatterns -ErrorAction SilentlyContinue
        foreach ($h in $hits) { $publicLeaks += "  ${f}:$($h.LineNumber) $($h.Line.Trim())" }
    }
    if ($publicLeaks) {
        $failures.Add('公开树出现内部痕迹')
        $publicLeaks | ForEach-Object { Write-Host $_ -ForegroundColor Red }
    } else {
        Write-Host '  [ok] 公开树无内部痕迹' -ForegroundColor Green
    }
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
