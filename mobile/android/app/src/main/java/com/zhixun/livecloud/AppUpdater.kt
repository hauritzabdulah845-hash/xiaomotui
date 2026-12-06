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

    private const val APK_FILE_NAME = "zhixun-update.apk"
    private const val APK_MIME = "application/vnd.android.package-archive"

    private val started = AtomicBoolean(false)
    private var downloadReceiver: BroadcastReceiver? = null
    private var pendingDownloadId: Long = -1L
    private var activityRef: WeakReference<Activity>? = null

    /** MainActivity.onCreate 调用；失败静默。 */
    fun checkForUpdate(activity: Activity) {
        if (!started.compareAndSet(false, true)) return
        activityRef = WeakReference(activity)
        Thread {
            try {
                val info = fetchVersionInfo() ?: return@Thread
                val remoteCode = info.optInt("versionCode", 0)
                if (!info.optBoolean("enabled", false)) return@Thread
                if (remoteCode <= BuildConfig.VERSION_CODE) return@Thread
                val apkUrl = info.optString("apkUrl").trim()
                if (apkUrl.isEmpty()) return@Thread
                val force = info.optBoolean("forceUpdate", false) ||
                    BuildConfig.VERSION_CODE < info.optInt("minSupportedVersionCode", 0)
                activity.runOnUiThread {
                    if (activity.isFinishing || activity.isDestroyed) return@runOnUiThread
                    showUpdateDialog(
                        activity,
                        versionName = info.optString("versionName").trim(),
                        changelog = info.optString("changelog").trim(),
                        apkUrl = apkUrl,
                        force = force
                    )
                }
            } catch (e: Exception) {
                // 静默：升级检查失败不影响正常使用
            }
        }.start()
    }

    /** MainActivity.onDestroy 调用：注销下载完成监听（下载本身由系统继续，下次启动可复用已下载文件）。 */
    fun cleanup(activity: Activity) {
        downloadReceiver?.let {
            try { activity.applicationContext.unregisterReceiver(it) } catch (e: Exception) { /* 已注销 */ }
        }
        downloadReceiver = null
        pendingDownloadId = -1L
        activityRef = null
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
            .setPositiveButton("立即升级") { _, _ -> startUpgrade(activity, apkUrl, force) }
        if (!force) {
            builder.setNegativeButton("稍后", null)
        }
        builder.show()
    }

    private fun startUpgrade(activity: Activity, apkUrl: String, force: Boolean) {
        try {
            val file = apkFile(activity)
            // 之前已下载完成（或用户刚在设置里开启安装权限回来）→ 直接安装，不重复下载
            if (file != null && file.exists() && file.length() > 0L) {
                installApk(activity, file)
                return
            }
            downloadApk(activity, apkUrl, force)
        } catch (e: Exception) {
            Toast.makeText(activity, "升级启动失败，请稍后重试", Toast.LENGTH_LONG).show()
        }
    }

    private fun apkFile(context: Context): File? {
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.cacheDir
        return File(dir, APK_FILE_NAME)
    }

    private fun downloadApk(activity: Activity, apkUrl: String, force: Boolean) {
        val ctx = activity.applicationContext
        val file = apkFile(ctx) ?: run {
            Toast.makeText(activity, "无法创建下载目录，请稍后重试", Toast.LENGTH_LONG).show()
            return
        }
        // DownloadManager 对同名文件会改名，预先删掉旧文件保持路径可预期
        try { if (file.exists()) file.delete() } catch (e: Exception) { /* 忽略 */ }

        val request = DownloadManager.Request(Uri.parse(apkUrl)).apply {
            setTitle("智讯云播更新")
            setDescription("正在下载新版本安装包")
            setMimeType(APK_MIME)
            setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            if (ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) != null) {
                setDestinationInExternalFilesDir(ctx, Environment.DIRECTORY_DOWNLOADS, APK_FILE_NAME)
            } else {
                setDestinationUri(Uri.fromFile(file))
            }
        }
        val dm = ctx.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        pendingDownloadId = dm.enqueue(request)
        Toast.makeText(activity, "正在下载更新，请稍候…", Toast.LENGTH_SHORT).show()
        registerDownloadReceiver(activity, apkUrl, force)
    }

    private fun registerDownloadReceiver(activity: Activity, apkUrl: String, force: Boolean) {
        val ctx = activity.applicationContext
        downloadReceiver?.let {
            try { ctx.unregisterReceiver(it) } catch (e: Exception) { /* 已注销 */ }
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L)
                if (id != pendingDownloadId) return
                pendingDownloadId = -1L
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
                    val f = apkFile(ctx)
                    if (f != null && f.exists()) {
                        installApk(act ?: ctx, f)
                    } else {
                        Toast.makeText(ctx, "安装包不存在，请重试升级", Toast.LENGTH_LONG).show()
                    }
                } else {
                    Toast.makeText(ctx, "更新下载失败，请检查网络后重试", Toast.LENGTH_LONG).show()
                    // 可重试：回到升级弹窗（Activity 还在时）
                    if (act != null && !act.isFinishing && !act.isDestroyed) {
                        showUpdateDialog(act, "", "", apkUrl, force)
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

    private fun installApk(context: Context, file: File) {
        // Android 8+ 需要「允许安装未知应用」权限
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            Toast.makeText(context, "请允许「安装未知应用」后再次点击升级", Toast.LENGTH_LONG).show()
            try {
                val intent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.packageName)
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent)
            } catch (e: Exception) { /* 无设置页则仅提示 */ }
            return
        }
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
