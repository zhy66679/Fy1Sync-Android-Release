# Fy1Sync Android 1.0.14 · 同档合轨内测

维护者：zhy。基于 Fy1ng 与贡献者的 Fy1Sync v0.9.2，独立 Android 移植，非官方，未公开发布。

参考 [Pure Live v3.1.19 的 YouTube 选源](https://github.com/liuchuancong/pure_live/blob/v3.1.19/lib/shared/platforms/youtube/youtube_api.dart#L287-L430)：仅当 YouTube 已提供同尺寸、同帧率、同视频编码与动态范围，报告总码率不低且可用的合轨 HLS 时，Android 自动模式改用该合轨输入，保留本地 DVR。不降档、不变更代理、手选档位与省流偏好保留；只有分轨时不猜时钟，也不改为固定音频延时。没有移植 Pure Live 代码或更换 WebView 内核。

更多 → 统计 → 复制摘要，加入实际选中的 HLS 合轨 / HLS 分轨 / DASH 分轨。它不是硬件解码证明，不含取流链接、账号、令牌或代理凭证。切源及重连只显示与当前本地播放匹配的来源。

测试涵盖自动选择、手选、尺寸/帧率/码率/动态范围不匹配、保存取流方式及摘要。实际直播和断流后的音画仍待澎湃 OS 4 真机验收；旧版连续时间轴断点的已知边界未宣称修复。
