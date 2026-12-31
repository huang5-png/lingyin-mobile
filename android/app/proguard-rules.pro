# 聆音手机版 ProGuard / R8 规则
-keepattributes SourceFile,LineNumberTable

# 保留 Capacitor 插件与反射调用的方法
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.PluginMethod <methods>;
    @com.getcapacitor.annotation.ActivityCallback <methods>;
    @com.getcapacitor.annotation.PermissionCallback <methods>;
}

# 保留原生插件、主界面与媒体播放服务
-keep class com.lingyin.app.LingyinNativePlugin { *; }
-keep class com.lingyin.app.MainActivity { *; }
-keep class com.lingyin.app.MediaPlaybackService { *; }
