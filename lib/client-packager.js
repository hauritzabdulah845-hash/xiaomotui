'use strict';
/**
 * 智讯云播 · 原生壳（Android / iOS）与 Windows 虚拟声卡（VB-CABLE）打包分发生成器
 * ─────────────────────────────────────────────────────────────
 * 供 HTTP API（/api/client/*）与 CLI 脚本（scripts/package-client.js）共用：
 *   1. 动态按当前站点域名与白标 OEM 品牌生成已预填好的 Android ShellConfig.kt / iOS ShellConfig.swift；
 *   2. 生成 Windows 一键检测 & 引导安装 VB-CABLE 虚拟声卡的 PowerShell 脚本 Setup-VirtualMic.ps1；
 *   3. 输出三端开播音频接声与上架自检清单。
 */

const fs = require('fs');
const path = require('path');

function sanitizeBaseUrl(baseUrl) {
  const s = String(baseUrl || 'https://live.example.com').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(s) ? s : ('https://' + s);
}

function extractHost(baseUrl) {
  try {
    return new URL(sanitizeBaseUrl(baseUrl)).hostname || 'live.example.com';
  } catch (e) {
    return 'live.example.com';
  }
}

function renderAndroidShellConfig({ baseUrl, brand }) {
  const url = sanitizeBaseUrl(baseUrl);
  const host = extractHost(url);
  const b = brand || {};
  const tag = String(b.code || 'ZhixunApp').replace(/[^a-zA-Z0-9_-]/g, '') || 'ZhixunApp';
  return `package com.zhixun.livecloud

/**
 * 壳工程配置 —— 已按「${b.name || '智讯云播'}」自动生成
 */
object ShellConfig {
    const val BASE_URL = ${JSON.stringify(url)}
    const val ENTRY_PATH = "/h5"
    val entryUrl: String get() = BASE_URL.trimEnd('/') + ENTRY_PATH
    const val UA_TAG = ${JSON.stringify(tag + '/1.0.0')}
    const val SHELL_VERSION = "1.0.0"
    val SHELL_VERSION_CODE: Int get() = BuildConfig.VERSION_CODE
    const val DEBUG_WEBVIEW = false
    val TRUSTED_HOSTS = listOf(${JSON.stringify(host)})
    const val ALLOW_TEXT_SELECTION = false
}
`;
}

function renderIosShellConfig({ baseUrl, brand }) {
  const url = sanitizeBaseUrl(baseUrl);
  const host = extractHost(url);
  const b = brand || {};
  const tag = String(b.code || 'ZhixunApp').replace(/[^a-zA-Z0-9_-]/g, '') || 'ZhixunApp';
  return `//
//  ShellConfig.swift — 已按「${b.name || '智讯云播'}」自动生成
//
import Foundation

enum ShellConfig {
    static let baseURL = ${JSON.stringify(url)}
    static let entryPath = "/h5"
    static var entryURL: URL? {
        URL(string: baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + entryPath)
    }
    static let uaTag = ${JSON.stringify(tag + '/1.0.0')}
    static let shellVersion = "1.0.0"
    static let trustedHosts = [${JSON.stringify(host)}]
    #if DEBUG
    static let inspectable = true
    #else
    static let inspectable = false
    #endif
    static let allowTextSelection = false
}
`;
}

function renderVbCableScript({ baseUrl, brand }) {
  const url = sanitizeBaseUrl(baseUrl);
  const b = brand || {};
  const bName = String(b.name || '智讯云播').replace(/'/g, '');
  const vbUrl = (b.downloadLinks && b.downloadLinks.vbCableUrl) || 'https://vb-audio.com/Cable/';
  return `# ${bName} — Windows 虚拟声卡（VB-CABLE）检测与开播路由向导
# 用法：右键「使用 PowerShell 运行」或在终端执行：powershell -ExecutionPolicy Bypass -File .\\Setup-VirtualMic.ps1

$ErrorActionPreference = 'SilentlyContinue'
Write-Host "=============================================" -ForegroundColor Cyan
Write-Host " ${bName} · Windows 虚拟麦克风路由自检" -ForegroundColor Cyan
Write-Host " 云播控入口: ${url}/player.html" -ForegroundColor Gray
Write-Host "=============================================" -ForegroundColor Cyan

$devices = Get-PnpDevice -Class AudioEndpoint | Where-Object { $_.Status -eq 'OK' }
$vb = $devices | Where-Object { $_.FriendlyName -match 'VB-Audio|CABLE' }

if ($vb) {
  Write-Host "[OK] 已检测到 VB-Audio 虚拟声卡设备：" -ForegroundColor Green
  $vb | ForEach-Object { Write-Host ("  - " + $_.FriendlyName) -ForegroundColor Green }
} else {
  Write-Host "[!] 未检测到 VB-Audio Virtual Cable 虚拟声卡。" -ForegroundColor Yellow
  Write-Host "    1) 请先下载并解压安装 VB-CABLE（管理员运行 VBCABLE_Setup_x64.exe）：" -ForegroundColor Yellow
  Write-Host "       ${vbUrl}" -ForegroundColor White
  Write-Host "    2) 安装完成并重启后，重新运行本脚本即可。" -ForegroundColor Yellow
  Start-Process "${vbUrl}"
}

Write-Host ""
Write-Host "推荐路由接法（无硬件声卡零成本方案）：" -ForegroundColor Cyan
Write-Host "  1. 打开系统「声音设置 -> 音量合成器」，将播放器浏览器的输出设备设为 [CABLE Input (VB-Audio)]；"
Write-Host "  2. 在抖音直播伴侣 / OBS / 快手直播伴侣 中，将麦克风输入设备设为 [CABLE Output (VB-Audio)]；"
Write-Host "  3. 若需真人随时插话：在浏览器播放器打开「真人插话避让」，说话时 AI 声音自动压低 90%。"
Write-Host ""
Write-Host "按回车键打开声音设置面板 (mmsys.cpl)..."
Read-Host | Out-Null
Start-Process "mmsys.cpl"
`;
}

function buildClientManifest({ baseUrl, brand, rootDir }) {
  const url = sanitizeBaseUrl(baseUrl);
  const b = brand || {};
  const dl = b.downloadLinks || {};
  const root = rootDir || path.join(__dirname, '..');
  const hasAndroidSource = fs.existsSync(path.join(root, 'mobile', 'android', 'app', 'build.gradle'));
  const hasIosSource = fs.existsSync(path.join(root, 'mobile', 'ios', 'ZhixunLiveCloud.xcodeproj'));

  return {
    brandName: b.name || '智讯云播',
    brandCode: b.code || 'default',
    baseUrl: url,
    h5Url: url + '/h5',
    playerUrl: url + '/player.html',
    clients: [
      {
        id: 'android',
        name: 'Android 直播壳 APP',
        status: dl.androidApkUrl ? 'ready' : (hasAndroidSource ? 'source-ready' : 'missing'),
        downloadUrl: dl.androidApkUrl || '',
        configUrl: '/api/client/android-config.kt',
        features: ['锁屏前台保活', '通知栏实时播报状态', '屏幕常亮控制', '麦克风音色克隆'],
        buildCmd: 'cd mobile/android && ./gradlew assembleRelease',
      },
      {
        id: 'ios',
        name: 'iOS 直播壳 APP',
        status: dl.iosTestflightUrl ? 'ready' : (hasIosSource ? 'source-ready' : 'missing'),
        downloadUrl: dl.iosTestflightUrl || '',
        configUrl: '/api/client/ios-config.swift',
        features: ['AVAudioSession .playback 静音键仍出声', '来电/闹钟打断自动恢复', '保活微音流防系统挂起'],
        buildCmd: 'open mobile/ios/ZhixunLiveCloud.xcodeproj',
      },
      {
        id: 'windows-vbcable',
        name: 'Windows 虚拟声卡开播套件 (VB-CABLE)',
        status: 'ready',
        downloadUrl: dl.windowsClientUrl || '',
        vbCableOfficialUrl: dl.vbCableUrl || 'https://vb-audio.com/Cable/',
        helperScriptUrl: '/api/client/vb-cable-helper.ps1',
        features: ['零硬件成本直连抖音直播伴侣 / OBS', 'Chrome 输出直通 CABLE Input', '配合播放器「真人插话避让」双轨混流'],
      },
    ],
    routingGuides: [
      {
        scene: 'PC 直播伴侣 / OBS（推荐零硬件）',
        steps: [
          '安装 VB-CABLE 并重启，打开「声音合成器」把浏览器输出指向 CABLE Input',
          '在抖音直播伴侣 / OBS 中把麦克风音频源设为 CABLE Output',
          '在云播放器 /player.html 中开启「真人插话避让」，真人拿麦随时插话',
        ],
      },
      {
        scene: '手机双机 / OTG 数字声卡内录（最稳防风控）',
        steps: [
          '用辅助手机安装 Android/iOS 壳打开 /h5，保持锁屏保活开播',
          '辅助机通过 3.5mm/OTG 直播声卡接入主开播手机麦克风输入',
          '辅助机插耳机监听，真人随时从声卡主麦切入交互',
        ],
      },
    ],
  };
}

module.exports = {
  sanitizeBaseUrl,
  extractHost,
  renderAndroidShellConfig,
  renderIosShellConfig,
  renderVbCableScript,
  buildClientManifest,
};
