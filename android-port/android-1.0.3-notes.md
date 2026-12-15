# Fy1Sync Android 1.0.3 性能与交互

## 改动方向与参考

- Android 返回按层处理：弹层/全屏 → 播放页 → 「添加直播间」首页 → 退出确认。正在播放的画面与草稿不会因为从播放器回首页被清空。
- 参考 [FlClash 移动底栏](https://github.com/chen08209/FlClash/blob/main/lib/pages/home.dart) 的常驻导航与切换反馈，将动画集中在底栏选中指示和短暂按压，不改触控热区，不强制屏幕刷新率。尊重 Android 的减少动态效果设置。
- 参考 [NewPipe 播放器控件处理](https://github.com/TeamNewPipe/NewPipe/blob/dev/app/src/main/java/org/schabi/newpipe/fragments/detail/VideoDetailFragment.java)，把导航和控件可见性从媒体状态分离；不更换本项目的取流、回看或双路同步。
- 参考 [Now in Android 的启动基准](https://github.com/android/nowinandroid/blob/main/README.md) 和 [Android 启动时间定义](https://developer.android.com/topic/performance/vitals/launch-time)，分开观察首屏显示、首次可操作以及直播首帧。本项目是 WebView 搭配本地宿主，不照搬 Compose 或其预编译配置。

## 如何解读测量

APK 字节数、压缩包中重复数据和解压后的硬链接占用可核算。浏览器的布局、帧间隔与输入延迟只能比较网页工作，不等于实际手机刷新率、进程总内存（PSS）、温升或电池耗电。

实机可用相同直播、画质、解码方式、系统刷新模式与相同的 Wi-Fi 分别比较：首次安装后启动、正常关闭后再启动、首页可操作时间、横竖屏点按与返回、持续播放，以及息屏/后台期间的状态。对比前保留原画质和回看范围；先覆盖测试，不要删旧数据。

## 本次可核实的数据

- 签名 APK：77,268,780 → 62,810,637 字节，减少 18.71%。13 个原生库及 yt-dlp、识别模型和 WASM 内容不变。签名、16 KB 对齐和版本覆盖条件已复核。
- Python ZIP：24,054,687 → 14,184,256 字节。49 个字节和权限相同的别名不再重复装包。JVM 测试在支持硬链接和强制文件复制两种路径均还原全部 942 个条目。冷装直接读 APK，不在代码缓存另复制 ZIP。Linux JVM 的单独解包子步骤中位数 564 → 339 毫秒，不是安卓完整开屏时长。
- 渲染启动：固定 Chromium 测试中首屏资源请求 22 → 11，本机调用 21 → 9。九组交错试验的首页可操作中位数 632 → 630 毫秒，差距不明显，不据此声称开屏提速。旧配置读取失败时不会静默覆盖。
- 触控：底栏选中态改为一个可中断的平移动效，不缩小触控区。安卓设置关窗不再深复制面板，减少实时模糊。Chromium 中空白首页观察计时和不支持的桌面画中画轮询已停止；载入后恢复播放观察。
- 实机刷新率、整机 PSS、冷/暖启动时间和功耗均未在 K100PM 或小米平板 7 Ultra 测量。
