# WebView 桥接：@JavascriptInterface 标注的方法不能被混淆掉
-keepclassmembers class com.zhixun.livecloud.ShellBridge {
    public *;
}
-keepattributes JavascriptInterface
-keepattributes *Annotation*
