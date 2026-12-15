# Fy1Sync Android 1.0.4：页面缩放与抖音直播发现

修改日期：2026-12-14。基于 Fy1ng 及贡献者的 Fy1Sync 0.9.2；这是非官方安卓移植，按 GPL-3.0-or-later 分发，不作适用性保证。对应源码包保留原署名、许可证、Android 构建脚本、组件版本与第三方声明。

## 双指缩放

- 旧 APK 的页面层在移动 Chromium 触摸测试中可放大到 5 倍。新版在 Android 专用页面声明固定缩放，并在 Android WebView 原生设置中关闭页面缩放。没有拦截全部触摸，也不修改系统的辅助放大或字体设置；Windows 页面未改。
- 回归测试 `page-zoom-smoke.mjs` 覆盖手机、平板横竖屏，测试首页、抖音搜索、普通播放和全屏，并检查单指滚动、搜索输入和正常播放器触控。测试环境不是澎湃 OS 4 真机。

## 抖音

- 公开分区结果来自抖音官方公开页面的实际在播卡片。没有预置主播或房间号；不会将任何未出现在公开列表里的主播推断为未开播。公开分区、本机历史和官网搜索是不同来源。
- 普通匿名网页请求可读取[金铲铲之战公开分区](https://live.douyin.com/categorynew/4_103_1_1010055)上的真实卡片；站内直播关键词网页在本测试网络只返回动态页面壳。公开接口见[抖音开放平台](https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/list)。公开搜索接口只列视频和图文；[Android 直播 SDK](https://developer.open-douyin.com/docs/resource/zh-CN/dop/ability/douyin-live-sdk/douyin-live-sdk/interface-and-function) 的房间及开关播能力也不等于任意关键词搜索主播及真实未开播状态。
- 参考 [Simple Live 官方站内搜索页交互](https://github.com/xiaoyaocz/dart_simple_live/blob/master/simple_live_app/lib/modules/search/douyin/douyin_search_controller.dart) 区分站内页面与原生列表，不引入私有签名、转发用户凭据、或以外部登录替代权限。官网搜索能否返回内容由平台和当前网络决定，不算 Fy1Sync 已实现斗鱼、虎牙同等的站内结果。

## 上游声明

- [上游许可](https://github.com/Fy1ng/Fy1Sync/blob/v0.9.2/LICENSE) 与 [原版说明](https://github.com/Fy1ng/Fy1Sync/blob/v0.9.2/README.md#许可) 适用于本移植版。分发 APK 时应把该版本对应源码放在同等可获取的位置，保留署名、许可和修改说明。
- [上游贡献规则](https://github.com/Fy1ng/Fy1Sync/blob/main/CONTRIBUTING.md) 对回提 Pull Request 要求先在 Issue 与作者达成一致。原项目名称或图标不传达作者背书；公开上架前应另行核对品牌与第三方素材授权。
- 作者在 [Issue #19](https://github.com/Fy1ng/Fy1Sync/issues/19#issuecomment-7577869533) 说明移动端是长线计划，可能迁移到 Qt 6，因返工风险建议先别以当前架构启动移植。它针对技术路线，不是 GPL 的附加限制，也不是对这个移植版的认可。

## 安装

ARM64、Android 8.0 及以上。包名及发布签名不变，可覆盖原安装。看直播及解码行为没有为禁用页面缩放而改动。
