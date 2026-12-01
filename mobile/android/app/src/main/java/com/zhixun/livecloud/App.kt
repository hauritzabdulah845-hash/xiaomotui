package com.zhixun.livecloud

import android.app.Application

/**
 * 应用入口：目前只做一件事 —— 记住进程是否处于前台，
 * 供后续埋点 / 推送唤醒时判断是否需要恢复直播态。
 */
class App : Application() {

    override fun onCreate() {
        super.onCreate()
        instance = this
    }

    companion object {
        lateinit var instance: App
            private set
    }
}
