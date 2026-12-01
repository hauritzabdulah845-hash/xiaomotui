<#
  全域智营 · 注册 Windows 计划任务（每天自动备份）

  用法（PowerShell，普通权限即可）：
    powershell -ExecutionPolicy Bypass -File scripts\register-backup-task.ps1
    powershell -ExecutionPolicy Bypass -File scripts\register-backup-task.ps1 -Time "02:30" -BackupDir "D:\omnigrowth-backups"
    powershell -ExecutionPolicy Bypass -File scripts\register-backup-task.ps1 -Remove

  说明：
    server.js 默认已内置每天 03:00 的备份调度，二选一即可。
    若改用本计划任务（服务没开时也能备份），请在启动服务时设 BACKUP_ENABLED=0，
    否则一天会跑两次（不会出错，只是多一份备份）。
#>
param(
    [string]$Time = "03:00",
    [string]$TaskName = "OmniGrowth-DailyBackup",
    [string]$BackupDir = "",
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if ($Remove) {
    try {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "已删除计划任务：$TaskName"
    } catch {
        Write-Host "没有找到计划任务：$TaskName"
    }
    return
}

$nodeCmd = Get-Command node -ErrorAction Stop
$nodePath = $nodeCmd.Source

$argLine = '"' + (Join-Path $root 'scripts\backup.js') + '" --quiet'
if ($BackupDir) {
    $argLine += ' --dir "' + $BackupDir + '"'
}

$action = New-ScheduledTaskAction -Execute $nodePath -Argument $argLine -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
$settings = New-ScheduledTaskSettingsSet `
    -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Hours 1) `
    -DontStopIfGoingOnBatteries `
    -AllowStartIfOnBatteries

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
    -Settings $settings -Description "全域智营 OmniGrowth AI 每日数据库备份（SQLite 在线快照 + 审计归档）" -Force | Out-Null

Write-Host ""
Write-Host "已注册计划任务：$TaskName"
Write-Host "  执行时间 : 每天 $Time"
Write-Host "  Node     : $nodePath"
Write-Host "  工作目录 : $root"
Write-Host "  参数     : $argLine"
Write-Host "  备份目录 : $(if ($BackupDir) { $BackupDir } else { (Join-Path $root 'backups') })"
Write-Host ""
Write-Host "立即试跑一次："
Write-Host "  Start-ScheduledTask -TaskName '$TaskName'"
Write-Host "查看结果："
Write-Host "  Get-ScheduledTaskInfo -TaskName '$TaskName'"
Write-Host "  日志：$root\data\logs\backup.log（内置调度）或任务计划程序历史记录"
Write-Host ""
Write-Host "如服务常开且不想重复备份，启动时加环境变量 BACKUP_ENABLED=0。"
Write-Host ""
