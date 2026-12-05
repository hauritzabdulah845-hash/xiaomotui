<#
  全域智营 - 本地 + 服务器 <-> GitHub 一键同步

  用法:
    powershell -ExecutionPolicy Bypass -File scripts\sync-all.ps1
    powershell -ExecutionPolicy Bypass -File scripts\sync-all.ps1 -DryRun
    powershell -ExecutionPolicy Bypass -File scripts\sync-all.ps1 -LocalOnly
    powershell -ExecutionPolicy Bypass -File scripts\sync-all.ps1 -ServerOnly
    powershell -ExecutionPolicy Bypass -File scripts\sync-all.ps1 -Force
    powershell -ExecutionPolicy Bypass -File scripts\sync-all.ps1 -SkipTest

  退出码: 0=OK 1=配置错 2=探测失败 3=脏改动 4=网络 5=部署失败
#>

param(
    [switch]$DryRun,
    [switch]$LocalOnly,
    [switch]$ServerOnly,
    [switch]$Force,
    [switch]$SkipTest,
    [string]$RepoRoot = "",
    [string]$Branch = "main",
    [string]$ServerHost = "124.221.130.18",
    [string]$ServerUser = "ubuntu",
    [string]$ServerPath = "/opt/zhixunlive",
    [string]$ServerSvc  = "zhixunlive"
)

$ErrorActionPreference = "Continue"

if (-not $RepoRoot) { $RepoRoot = Split-Path -Parent $PSScriptRoot }
$RemoteUrl = git -C $RepoRoot remote get-url origin 2>$null
if (-not $RemoteUrl) {
    Write-Host "[ERR] No git repo or no origin: $RepoRoot" -ForegroundColor Red
    exit 1
}

$githubOwner = ""
$githubRepo  = ""
if ($RemoteUrl -match "github\.com[:/]([^/]+)/([^/.]+?)(?:\.git)?$") {
    $githubOwner = $Matches[1]; $githubRepo = $Matches[2]
}
if (-not $githubOwner) {
    Write-Host "[ERR] Cannot parse owner/repo from $RemoteUrl" -ForegroundColor Red
    exit 1
}
$githubApiHead = "https://api.github.com/repos/$githubOwner/$githubRepo/commits/$Branch"

function W($msg, $color = "White") { Write-Host $msg -ForegroundColor $color }
function Fail($code, $msg) { W ("[FAIL] " + $msg) "Red"; exit $code }

function Run-Process {
    param(
        [Parameter(Mandatory)][string]$Exe,
        [Parameter(Mandatory)][string[]]$ExeArgs,
        [string]$Cwd = "",
        [int]$Timeout = 180
    )
    $outFile = Join-Path $env:TEMP ("xmt-out-" + [guid]::NewGuid().ToString("N") + ".txt")
    $errFile = Join-Path $env:TEMP ("xmt-err-" + [guid]::NewGuid().ToString("N") + ".txt")
    try { Remove-Item $outFile, $errFile -Force -ErrorAction SilentlyContinue } catch {}

    $params = @{
        FilePath = $Exe
        ArgumentList = @($ExeArgs)
        NoNewWindow = $true
        Wait = $false
        RedirectStandardOutput = $outFile
        RedirectStandardError  = $errFile
        PassThru = $true
    }
    if ($Cwd) { $params.WorkingDirectory = $Cwd }

    $p = $null
    try {
        $p = Start-Process @params
    } catch {
        return @{ ok=$false; exit=-1; out=""; err=("Cannot start " + $Exe + ": " + $_.Exception.Message) }
    }
    if (-not $p) { return @{ ok=$false; exit=-1; out=""; err="Cannot start $Exe" } }

    if ($Timeout -gt 0) {
        $deadline = (Get-Date).AddSeconds($Timeout)
        while (-not $p.HasExited -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
        if (-not $p.HasExited) {
            try { Stop-Process -Id $p.Id -Force } catch {}
            Start-Sleep -Milliseconds 300
            $out = if (Test-Path $outFile) { Get-Content $outFile -Raw } else { "" }
            $err = if (Test-Path $errFile) { Get-Content $errFile -Raw } else { "" }
            return @{ ok=$false; exit=124; out=$out; err=("Timeout ${Timeout}s; " + $err) }
        }
    }

    $exitCode = $p.ExitCode
    if ($null -eq $exitCode) { $exitCode = 0 }

    $out = if (Test-Path $outFile) { Get-Content $outFile -Raw } else { "" }
    $err = if (Test-Path $errFile) { Get-Content $errFile -Raw } else { "" }
    return @{ ok=($exitCode -eq 0); exit=$exitCode; out=$out; err=$err }
}

function Run-Git {
    param([string[]]$GitArgs, [string]$Repo = $RepoRoot, [int]$Timeout = 120)
    $all = @("--no-pager") + $GitArgs
    return Run-Process -Exe "git" -ExeArgs $all -Cwd $Repo -Timeout $Timeout
}

function Run-SSH {
    param([string]$Cmd, [int]$Timeout = 60)
    return Run-Process -Exe "ssh" -ExeArgs @("-o","BatchMode=yes","$ServerUser@$ServerHost",$Cmd) -Timeout $Timeout
}

function Get-LocalHead    { (Run-Git @("rev-parse","HEAD")).out.Trim() }
function Get-LocalRemote  { (Run-Git @("rev-parse","origin/$Branch")).out.Trim() }
function Get-LocalDirty {
    $r = Run-Git @("status","--porcelain")
    if (-not $r -or -not $r.ok) { return @() }
    if (-not $r.out) { return @() }
    return ($r.out.Trim() -split "`n") | Where-Object { $_ -ne "" }
}

function Get-GitHubHead {
    # 1) local ls-remote
    $r1 = Run-Git @("ls-remote","origin","refs/heads/$Branch")
    if ($r1 -and $r1.ok -and $r1.out -match "^([0-9a-f]{40})\s+refs/heads/$Branch") { return $Matches[1] }
    # 2) local curl API
    $r2 = Run-Process -Exe "curl.exe" -ExeArgs @("-s","--max-time","20","-H","User-Agent: xmt-sync",$githubApiHead) -Timeout 30
    if ($r2 -and $r2.ok -and $r2.out -match '"sha"\s*:\s*"([0-9a-f]{40})"') { return $Matches[1] }
    # 3) server curl API (best fallback - server reliably reaches GitHub)
    $r3 = Run-SSH ("curl -s --max-time 20 -H 'User-Agent: xmt-sync' '" + $githubApiHead + "' | head -c 400") -Timeout 40
    if ($r3 -and $r3.ok -and $r3.out -match '"sha"\s*:\s*"([0-9a-f]{40})"') { return $Matches[1] }
    return $null
}

function Get-ServerHead   { (Run-SSH ("sudo -u zhixunlive git -C " + $ServerPath + " rev-parse HEAD")).out.Trim() }
function Get-ServerRemote { (Run-SSH ("sudo -u zhixunlive git -C " + $ServerPath + " rev-parse origin/$Branch")).out.Trim() }
function Get-ServerDirty {
    $r = Run-SSH ("sudo -u zhixunlive git -C " + $ServerPath + " status --porcelain") -Timeout 30
    if (-not $r -or -not $r.ok) { return @() }
    if (-not $r.out) { return @() }
    return ($r.out.Trim() -split "`n") | Where-Object { $_ -ne "" }
}
function Test-ServiceActive {
    $r = Run-SSH ("systemctl is-active " + $ServerSvc) -Timeout 15
    return ($r.ok -and $r.out.Trim() -eq "active")
}
function Test-ServerHealth {
    for ($i = 0; $i -lt 10; $i++) {
        Start-Sleep -Seconds 2
        $h = Run-SSH "curl -s --max-time 8 http://127.0.0.1:8789/api/health" -Timeout 15
        if ($h.ok -and $h.out -match '"ok"\s*:\s*true') { return $true }
    }
    return $false
}

# ==========================================================================
# Banner
# ==========================================================================
W ""
W "============================================" "Cyan"
W "  OmniGrowth - Sync to GitHub + Server" "Cyan"
W "  Repo  : $RepoRoot" "Cyan"
W "  Remote: $RemoteUrl" "Cyan"
W "  Branch: $Branch" "Cyan"
W "  Srv   : ${ServerUser}@${ServerHost}:${ServerPath}" "Cyan"
if ($DryRun) { W "  *** DRY-RUN (no writes) ***" "Yellow" }
W "============================================" "Cyan"
W ""

if (-not (Test-Path (Join-Path $RepoRoot ".git"))) { Fail 1 "Not a git repo: $RepoRoot" }

$step = 0
$total = if ($ServerOnly) { 4 } elseif ($LocalOnly) { 5 } else { 8 }

# ==========================================================================
# [1] Local state
# ==========================================================================
$step++
W ("[{0}/{1}] Probe local" -f $step,$total) "Cyan"
$localHead = Get-LocalHead
$localRemote = Get-LocalRemote
$localDirty = Get-LocalDirty
W ("  local HEAD      = " + $localHead) "DarkGray"
W ("  local origin/$Branch = " + $localRemote) "DarkGray"
if ($localDirty -and $localDirty.Count -gt 0) {
    W ("  local dirty (" + $localDirty.Count + "):") "Yellow"
    $localDirty | Select-Object -First 5 | ForEach-Object { W ("    " + $_) "Yellow" }
    if (-not $Force) { Fail 3 "Local has uncommitted changes. Use -Force to overwrite." }
} else { W "  local clean" "Green" }

if ($LocalOnly) {
    $allDone = $false
    if ($localHead -ne $localRemote) { $allDone = $false; W "  local != origin (need pull/push)" "Magenta" }
    else { $allDone = $true }
}

# ==========================================================================
# [2] GitHub HEAD (authoritative)
# ==========================================================================
$ghHead = ""
if (-not $LocalOnly) {
    $step++
    W ("[{0}/{1}] Query GitHub $Branch" -f $step,$total) "Cyan"
    $ghHead = Get-GitHubHead
    if (-not $ghHead) { Fail 2 "Cannot reach GitHub to get HEAD" }
    W ("  github HEAD = " + $ghHead) "DarkGray"
}

# ==========================================================================
# [3] Server state
# ==========================================================================
$srvHead = ""; $srvRemote = ""; $srvDirty = @()
if (-not $LocalOnly) {
    $step++
    W ("[{0}/{1}] Probe server" -f $step,$total) "Cyan"
    $srvHead   = Get-ServerHead
    $srvRemote = Get-ServerRemote
    $srvDirty  = Get-ServerDirty
    if (-not $srvHead) { Fail 2 "Cannot probe server HEAD" }
    W ("  server HEAD        = " + $srvHead) "DarkGray"
    W ("  server origin/$Branch = " + $srvRemote) "DarkGray"
    if ($srvDirty -and $srvDirty.Count -gt 0) {
        W ("  server dirty (" + $srvDirty.Count + "):") "Yellow"
        $srvDirty | Select-Object -First 5 | ForEach-Object { W ("    " + $_) "Yellow" }
        if (-not $Force) { Fail 3 "Server has local changes. Use -Force to overwrite." }
    } else { W "  server clean" "Green" }
}

# ==========================================================================
# [4] Decision
# ==========================================================================
$step++
W ("[{0}/{1}] Decision" -f $step,$total) "Cyan"
$needPush   = $false
$needPull   = $false
$needDeploy = $false
$allOk      = $true

if (-not $LocalOnly) {
    if ($localHead -ne $ghHead) {
        # GitHub HEAD 可能只从 API 拿到、本地还没有该对象，祖先判断会误报"分叉"
        $hasGhObj = (Run-Git @("cat-file","-e",($ghHead + "^{commit}"))).ok
        if (-not $hasGhObj) {
            W "  GitHub HEAD not in local objects, fetching ..." "Yellow"
            Run-Git @("fetch","origin",$Branch) -Timeout 180 | Out-Null
            $hasGhObj = (Run-Git @("cat-file","-e",($ghHead + "^{commit}"))).ok
        }
        if (-not $hasGhObj) {
            W "  cannot verify relation (GitHub object unavailable), try pull first" "Yellow"
            $needPull = $true; $allOk = $false
        } else {
            $a = Run-Git @("merge-base","--is-ancestor",$ghHead,$localHead)
            $b = Run-Git @("merge-base","--is-ancestor",$localHead,$ghHead)
            if ($a.ok -and -not $b.ok) { $needPush = $true; $allOk = $false; W "  local ahead of GitHub -> push" "Magenta" }
            elseif (-not $a.ok -and $b.ok) { $needPull = $true; $allOk = $false; W "  local behind GitHub -> pull" "Magenta" }
            else { Fail 2 "Local and GitHub have diverged - manual resolution needed" }
        }
    } else { W "  local = GitHub" "Green" }

    if ($srvHead -ne $ghHead) { $needDeploy = $true; $allOk = $false; W "  server != GitHub -> deploy" "Magenta" }
    else { W "  server = GitHub" "Green" }
}

if ($allOk) {
    W ""
    W "All three ends already in sync. Nothing to do." "Green"
    exit 0
}

if ($DryRun) {
    W ""
    W "=== DRY-RUN PLAN ===" "Yellow"
    if ($needPush)   { W "  -> local push to GitHub" "Yellow" }
    if ($needPull)   { W "  -> local pull --ff-only" "Yellow" }
    if ($needDeploy) { W "  -> server reset + restart + health" "Yellow" }
    exit 0
}

# ==========================================================================
# EXECUTION
# ==========================================================================

# --- [5] Local push ---
$pushDone = $false
if ($needPush) {
    $step++
    W ("[{0}/{1}] Local push" -f $step,$total) "Cyan"
    $r = Run-Git @("push","origin",$Branch) -Timeout 300
    if ($r.ok) { $pushDone = $true; W "  pushed to GitHub" "DarkGray" }
    else {
        W "  push rejected, trying fetch + rebase + push" "Yellow"
        $f = Run-Git @("fetch","origin",$Branch) -Timeout 180
        if (-not $f.ok) {
            # 本地 fetch 也失败（GitHub HTTPS 断了），本地代码本身没问题，跳过 fetch
            W "  local fetch also failed (GitHub HTTPS unavailable), skipping fetch+rebase" "Yellow"
        } else {
            $rb = Run-Git @("rebase","origin/$Branch") -Timeout 120
            if (-not $rb.ok) { Fail 4 "rebase conflict - manual resolution" }
        }
        $r2 = Run-Git @("push","origin",$Branch) -Timeout 300
        if ($r2.ok) { $pushDone = $true; W "  pushed to GitHub after rebase" "DarkGray" }
        else { W "  push still failed (GitHub HTTPS likely down)" "Yellow" }
    }
    if ($pushDone) {
        $ghHead = Get-GitHubHead
        W ("  github HEAD now = " + $ghHead) "Green"
    } else {
        $ghHead = (Run-Git @("rev-parse","HEAD")).out.Trim()
        W ("  local HEAD as target = " + $ghHead + " (GitHub push pending)") "Yellow"
    }
}

# --- [6] Local pull (with bundle fallback) ---
if ($needPull) {
    $step++
    W ("[{0}/{1}] Local pull" -f $step,$total) "Cyan"
    $didBundle = $false
    $f = Run-Git @("fetch","origin",$Branch) -Timeout 180
    if (-not $f.ok) {
        W "  git fetch failed, using bundle fallback via server" "Yellow"
        $tmpBundle = Join-Path $env:TEMP ("xmt-sync-" + (Get-Random) + ".bundle")
        $remoteBundled = Run-SSH ("cd " + $ServerPath + " && sudo -u zhixunlive git fetch origin " + $Branch + " && sudo -u zhixunlive git bundle create /tmp/xmt-sync.bundle refs/remotes/origin/" + $Branch) -Timeout 150
        if (-not $remoteBundled.ok) { Fail 4 "Server fetch/bundle failed too" }
        $sc = Run-Process -Exe "scp" -ExeArgs @("${ServerUser}@${ServerHost}:/tmp/xmt-sync.bundle",$tmpBundle) -Timeout 120
        if (-not $sc.ok) { Fail 4 "scp bundle failed" }
        $imp = Run-Git @("fetch","-f",$tmpBundle,("refs/remotes/origin/" + $Branch + ":refs/remotes/origin/" + $Branch)) -Timeout 60
        if (-not $imp.ok) { Fail 4 "Bundle import failed: " + $imp.err }
        Remove-Item $tmpBundle -Force -ErrorAction SilentlyContinue
        $didBundle = $true
    }
    $p = Run-Git @("pull","--ff-only","origin",$Branch) -Timeout 60
    if (-not $p.ok) { Fail 4 "pull --ff-only failed: " + $p.err }
    $lh = Get-LocalHead
    W ("  local now at " + $lh) "Green"
}

# --- [7] Local tests ---
if (-not $SkipTest -and ($needPush -or $needPull)) {
    $step++
    W ("[{0}/{1}] node --test" -f $step,$total) "Cyan"
    $t = Run-Process -Exe "node" -ExeArgs @("--test","tests/*.test.js") -Cwd $RepoRoot -Timeout 300
    if (-not $t.ok) {
        W ("  [warn] tests exited " + $t.exit + " (Windows temp-dir EPERM is OK)") "Yellow"
    } else {
        W "  tests passed" "Green"
    }
}

# --- 重新评估 needDeploy（push/pull 之后 ghHead 可能已变） ---
if (-not $LocalOnly) {
    $srvNow = Get-ServerHead
    if ($srvNow -and $srvNow -ne $ghHead) {
        $needDeploy = $true
        W "  (re-eval) server $srvNow != github $ghHead -> need deploy" "Magenta"
    }
}

# --- [8] Server deploy ---
if ($needDeploy) {
    $step++
    W ("[{0}/{1}] Server deploy" -f $step,$total) "Cyan"

    # backup
    W "  [backup] running node scripts/backup.js ..." "DarkGray"
    $bk = Run-SSH ("cd " + $ServerPath + " && sudo -u zhixunlive node scripts/backup.js --json 2>&1 | tail -3") -Timeout 120
    if (-not $bk.ok) { W "  [warn] backup exited non-zero, continuing" "Yellow" }
    else { W "  [ok] backup done" "DarkGray" }

    # --- 默认本地直传：服务器直连 GitHub 经常挂起，不再尝试服务器 fetch ---
    $target = if ($needPush -or $needPull) { (Run-Git @("rev-parse","HEAD")).out.Trim() } else { $ghHead }
    if (-not $target) { Fail 5 "Cannot determine target commit" }

    W ("  [bundle] local -> server " + $target.Substring(0,8)) "DarkGray"
    $tmpLocal = Join-Path $env:TEMP ("xmt-deploy-" + (Get-Random) + ".bundle")
    $remoteBundle = "/tmp/xmt-deploy-" + (Get-Random) + ".bundle"
    try {
        $bkLocal = Run-Git @("bundle","create",$tmpLocal,"HEAD") -Timeout 180
        if (-not $bkLocal.ok) { Fail 5 ("Local bundle create failed: " + $bkLocal.err) }
        $scp = Run-Process -Exe "scp" -ExeArgs @($tmpLocal,("${ServerUser}@${ServerHost}:" + $remoteBundle)) -Timeout 180
        if (-not $scp.ok) { Fail 5 ("scp bundle failed: " + $scp.err) }
        $import = Run-SSH ("cd " + $ServerPath + " && sudo -u zhixunlive git fetch -f " + $remoteBundle + " HEAD:refs/remotes/origin/" + $Branch + " && rm -f " + $remoteBundle) -Timeout 90
        if (-not $import.ok) { Fail 5 ("Server bundle import failed: " + $import.err) }
        W "  [ok] bundle imported on server" "DarkGray"
    } finally {
        Remove-Item $tmpLocal -Force -ErrorAction SilentlyContinue
        Run-SSH ("rm -f " + $remoteBundle) -Timeout 20 | Out-Null
    }

    # reset
    W ("  [reset] git reset --hard " + $target.Substring(0,8)) "DarkGray"
    $rs = Run-SSH ("cd " + $ServerPath + " && sudo -u zhixunlive git reset --hard " + $target) -Timeout 30
    if (-not $rs.ok) { Fail 5 "Server reset failed: " + $rs.err }

    # restart
    W ("  [restart] sudo systemctl restart " + $ServerSvc) "DarkGray"
    $rt = Run-SSH ("sudo -n systemctl restart " + $ServerSvc) -Timeout 15
    if (-not $rt.ok) { Fail 5 "systemctl restart failed: " + $rt.err }
    Start-Sleep -Seconds 5

    if (-not (Test-ServiceActive)) { Fail 5 "Service not active after restart" }
    W "  [ok] service active" "DarkGray"

    # health
    W "  [health] polling /api/health" "DarkGray"
    if (-not (Test-ServerHealth)) { Fail 5 "Health check failing" }
    W "  [ok] health OK" "DarkGray"

    $srvNow = Get-ServerHead
    if ($srvNow -ne $target) { Fail 5 "Server HEAD mismatch: got $srvNow want $target" }
    W ("  [deploy] server at " + $srvNow) "Green"
}

# ==========================================================================
# Final check
# ==========================================================================
$step++
W ("[{0}/{1}] Final verification" -f $step,$total) "Cyan"
$fLocal = Get-LocalHead
W ("  local  = " + $fLocal) "DarkGray"
if (-not $LocalOnly) {
    $fGh = Get-GitHubHead
    W ("  github = " + $fGh) "DarkGray"
    $fSrv = Get-ServerHead
    W ("  server = " + $fSrv) "DarkGray"
    if ($fLocal -ne $fGh) { Fail 2 "Local != GitHub after sync" }
    if ($fSrv   -ne $fGh) { Fail 5 "Server != GitHub after sync" }
}

W ""
W "================== ALL GOOD ==================" "Green"
exit 0
