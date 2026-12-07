package com.zhixun.livecloud

import android.app.Activity
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

/**
 * APP 升级检查：启动时异步拉 {BASE_URL}/api/app/version，与 BuildConfig.VERSION_CODE 比较。
 * - 有新版 → 原生弹窗（更新说明 + 立即升级/稍后）；forceUpdate 或低于最低支持版本时不可取消。
 * - 升级走系统 DownloadManager 下载 APK，完成后 FileProvider 调起安装；失败 Toast 并可重试。
 * - 任何异常（网络/接口/解析）一律静默跳过，绝不阻塞正常使用。
 * - 同一进程只检查一次：「稍后」后本次启动不再弹（下次启动再查）。
 */
object AppUpdater {

    private const val APK_FILE_PREFIX = "zhixun-update"
    private const val APK_MIME = "application/vnd.android.package-archive"

    private val started = AtomicBoolean(false)
    private val checking = AtomicBoolean(false)
    private var downloadReceiver: BroadcastReceiver? = null
    private var pendingDownloadId: Long = -1L
    private var pendingDownloadCode: Int = 0
    private var pendingInstallCode: Int = -1
    private var activityRef: WeakReference<Activity>? = null

    /**
     * 检查 APP 壳更新。
     * - manual = false（MainActivity.onCreate 启动调用）：同进程仅查一次，异常或无新版静默跳过。
     * - manual = true（H5「设置 → 检查更新」经 ShellBridge 触发）：允许重查，已是最新或失败给 Toast。
     */
    fun checkForUpdate(activity: Activity, manual: Boolean = false) {
        if (!manual && !started.compareAndSet(false, true)) return
        if (!checking.compareAndSet(false, true)) {
            if (manual) {
                activity.runOnUiThread {
                    Toast.makeText(activity, "正在检查更新，请稍候…", Toast.LENGTH_SHORT).show()
                }
            }
            return
        }
        activityRef = WeakReference(activity)
        Thread {
            try {
                val info = fetchVersionInfo()
                if (info == null) {
                    if (manual) showToast(activity, "检查更新失败，请检查网络后重试")
                    return@Thread
                }
                val remoteCode = info.optInt("versionCode", 0)
                val apkUrl = info.optString("apkUrl").trim()
                val hasNew = info.optBoolean("enabled", false) &&
                    remoteCode > BuildConfig.VERSION_CODE &&
                    apkUrl.isNotEmpty()
                if (!hasNew) {
                    // 已装上新版后顺手清理历史残留安装包，释放空间
                    cleanupOldApks(activity.applicationContext, "")
                    if (manual) showToast(activity, "当前已是最新版本 v${BuildConfig.VERSION_NAME}")
                    return@Thread
                }
                val versionName = info.optString("versionName").trim()
                val changelog = info.optString("changelog").trim()
                val force = info.optBoolean("forceUpdate", false) ||
                    BuildConfig.VERSION_CODE < info.optInt("minSupportedVersionCode", 0)
                activity.runOnUiThread {
                    if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                    showUpdateDialog(
                        activity,
                        versionCode = remoteCode,
                        versionName = versionName,
                        changelog = changelog,
                        apkUrl = apkUrl,
                        force = force
                    )
                }
            } catch (e: Exception) {
                if (manual) showToast(activity, "检查更新失败，请检查网络后重试")
            } finally {
                checking.set(false)
            }
        }.start()
    }

    /** 由 ShellBridge（H5「立即升级」按钮）直接发起下载安装。 */
    fun startUpgradeFromBridge(
        activity: Activity,
        versionCode: Int,
        apkUrl: String,
        versionName: String = "",
        changelog: String = "",
        force: Boolean = false
    ) {
        val url = apkUrl.trim()
        if (!url.startsWith("https://", ignoreCase = true) && !url.startsWith("http://", ignoreCase = true)) {
            Toast.makeText(activity, "安装包地址无效", Toast.LENGTH_SHORT).show()
            return
        }
        activityRef = WeakReference(activity)
        startUpgrade(activity, versionCode, versionName, changelog, url, force)
    }

    /** MainActivity.onResume 调用：用户从「允许安装未知应用」设置页返回后自动继续安装。 */
    fun onResume(activity: Activity) {
        val code = pendingInstallCode
        if (code < 0) return
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
            !activity.packageManager.canRequestPackageInstalls()
        ) {
            return
        }
        pendingInstallCode = -1
        val file = apkFile(activity, code)
        if (file != null && file.exists() && file.length() > 0L) {
            installApk(activity, file, code)
        }
    }

    /** MainActivity.onDestroy 调用：注销下载完成监听（下载本身由系统继续，下次启动可复用同版本已下载文件）。 */
    fun cleanup(activity: Activity) {
        downloadReceiver?.let {
            try { activity.applicationContext.unregisterReceiver(it) } catch (e: Exception) { /* 已注销 */ }
        }
        downloadReceiver = null
        pendingDownloadId = -1L
        pendingDownloadCode = 0
        activityRef = null
    }

    private fun showToast(activity: Activity, msg: String) {
        activity.runOnUiThread {
            if (!activity.isFinishing && !activity.isDestroyed) {
                Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun fetchVersionInfo(): JSONObject? {
        val url = URL(ShellConfig.BASE_URL.trimEnd('/') + "/api/app/version")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 5000
            readTimeout = 5000
            setRequestProperty("Accept", "application/json")
        }
        try {
            if (conn.responseCode != HttpURLConnection.HTTP_OK) return null
            val body = conn.inputStream.bufferedReader(Charsets.UTF_8).readText()
            return JSONObject(body).optJSONObject("data")
        } finally {
            conn.disconnect()
        }
    }

    private fun showUpdateDialog(
        activity: Activity,
        versionCode: Int,
        versionName: String,
        changelog: String,
        apkUrl: String,
        force: Boolean
    ) {
        val title = if (versionName.isNotEmpty()) "发现新版本 v$versionName" else "发现新版本"
        val message = changelog.ifEmpty { "新版本已发布，建议升级后使用。" }
        val builder = AlertDialog.Builder(activity)
            .setTitle(title)
            .setMessage(message)
            .setCancelable(!force)
            .setPositiveButton("立即升级") { _, _ ->
                startUpgrade(activity, versionCode, versionName, changelog, apkUrl, force)
            }
        if (!force) {
            builder.setNegativeButton("稍后", null)
        }
        builder.show()
    }

    private fun startUpgrade(
        activity: Activity,
        versionCode: Int,
        versionName: String,
        changelog: String,
        apkUrl: String,
        force: Boolean
    ) {
        try {
            if (pendingDownloadId >= 0L && pendingDownloadCode == versionCode) {
                Toast.makeText(activity, "新版本正在下载中，请在通知栏查看进度…", Toast.LENGTH_SHORT).show()
                return
            }
            val targetName = apkFileName(versionCode)
            // 清理其它旧版本安装包，避免误装历史缓存包
            cleanupOldApks(activity.applicationContext, targetName)
            val file = apkFile(activity, versionCode)
            // 仅当存在「同 versionCode」且非空的安装包时直接安装（如刚开完未知来源权限返回）
            if (versionCode > 0 && file != null && file.exists() && file.length() > 0L) {
                installApk(activity, file, versionCode)
                return
            }
            downloadApk(activity, versionCode, versionName, changelog, apkUrl, force)
        } catch (e: Exception) {
            Toast.makeText(activity, "升级启动失败，请稍后重试", Toast.LENGTH_LONG).show()
        }
    }

    private fun apkFileName(versionCode: Int): String =
        if (versionCode > 0) "${APK_FILE_PREFIX}-v${versionCode}.apk" else "${APK_FILE_PREFIX}.apk"

    private fun apkFile(context: Context, versionCode: Int): File? {
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.cacheDir
        return File(dir, apkFileName(versionCode))
    }

    private fun cleanupOldApks(context: Context, keepFileName: String) {
        val dirs = listOfNotNull(
            context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS),
            context.cacheDir
        )
        for (dir in dirs) {
            val files = try { dir.listFiles() } catch (e: Exception) { null } ?: continue
            for (f in files) {
                if (f.isFile &&
                    f.name.startsWith(APK_FILE_PREFIX) &&
                    f.name.endsWith(".apk") &&
                    f.name != keepFileName
                ) {
                    try { f.delete() } catch (e: Exception) { /* 忽略 */ }
                }
            }
        }
    }

    private fun downloadApk(
        activity: Activity,
        versionCode: Int,
        versionName: String,
        changelog: String,
        apkUrl: String,
        force: Boolean
    ) {
        val ctx = activity.applicationContext
        val fileName = apkFileName(versionCode)
        val file = apkFile(ctx, versionCode) ?: run {
            Toast.makeText(activity, "无法创建下载目录，请稍后重试", Toast.LENGTH_LONG).show()
            return
        }
        // DownloadManager 对同名文件会改名，预先删掉旧文件保持路径可预期
        try { if (file.exists()) file.delete() } catch (e: Exception) { /* 忽略 */ }

        val label = if (versionName.isNotEmpty()) "智讯云播 v$versionName" else "智讯云播更新"
        val request = DownloadManager.Request(Uri.parse(apkUrl)).apply {
            setTitle(label)
            setDescription("正在下载新版本安装包")
            setMimeType(APK_MIME)
            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) != null) {
                setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, fileName)
            } else {
                setDestinationUri(Uri.fromFile(file))
            }
        }
        val dm = ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        pendingDownloadId = dm.enqueue(request)
        pendingDownloadCode = versionCode
        Toast.makeText(activity, "正在下载更新，请稍候…", Toast.LENGTH_SHORT).show()
        registerDownloadReceiver(activity, versionCode, versionName, changelog, apkUrl, force)
    }

    private fun registerDownloadReceiver(
        activity: Activity,
        versionCode: Int,
        versionName: String,
        changelog: String,
        apkUrl: String,
        force: Boolean
    ) {
        val ctx = activity.applicationContext
        downloadReceiver?.let {
            try { ctx.unregisterReceiver(it) } catch (e: Exception) { /* 已注销 */ }
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
                if (id != pendingDownloadId) return
                pendingDownloadId = -1L
                pendingDownloadCode = 0
                try { ctx.unregisterReceiver(this) } catch (e: Exception) { /* 已注销 */ }
                downloadReceiver = null
                val dm = ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
                val cursor = dm.query(DownloadManager.Query().setFilterById(id))
                var success = false
                cursor?.use {
                    if (it.moveToFirst()) {
                        val status = it.getInt(it.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
                        success = status == DownloadManager.STATUS_SUCCESSFUL
                    }
                }
                val act = activityRef?.get()
                if (success) {
                    val f = apkFile(ctx, versionCode)
                    if (f != null && f.exists() && f.length() > 0L) {
                        installApk(act ?: ctx, f, versionCode)
                    } else {
                        Toast.makeText(ctx, "安装包不存在，请重试升级", Toast.LENGTH_LONG).show()
                    }
                } else {
                    // 删除可能损坏的半截文件，防止下次误判复用
                    val broken = apkFile(ctx, versionCode)
                    try { if (broken != null && broken.exists()) broken.delete() } catch (e: Exception) { /* 忽略 */ }
                    Toast.makeText(ctx, "更新下载失败，请检查网络后重试", Toast.LENGTH_LONG).show()
                    // 可重试：回到升级弹窗（保留原版本号与更新说明）
                    if (act != null && !act.isFinishing && !act.isDestroyed) {
                        showUpdateDialog(act, versionCode, versionName, changelog, apkUrl, force)
                    }
                }
            }
        }
        downloadReceiver = receiver
        val filter = IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // 下载完成广播由系统下载服务发出，按 EXPORTED 注册确保能收到
            ctx.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            ctx.registerReceiver(receiver, filter)
        }
    }

    private fun installApk(context: Context, file: File, versionCode: Int) {
        // Android 8+ 需要「允许安装未知应用」权限
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            pendingInstallCode = versionCode
            Toast.makeText(context, "请允许「安装未知应用」，返回后将自动继续安装", Toast.LENGTH_LONG).show()
            try {
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.packageName)
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
            } catch (e: Exception) { /* 无设置页则仅提示 */ }
            return
        }
        pendingInstallCode = -1
        try {
            val uri = FileProvider.getUriForFile(
                context,
                BuildConfig.APPLICATION_ID + ".fileprovider",
                file
            )
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, APK_MIME)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(intent)
        } catch (e: Exception) {
            Toast.makeText(context, "无法打开安装包，请到下载页手动安装", Toast.LENGTH_LONG).show()
        }
    }
}
