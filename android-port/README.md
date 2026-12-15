# Fy1Sync Android 1.0.16-rc.7

[1.0.16-rc.7 更新「关于」的项目来源、实测范围与维护说明](./android-1.0.16-rc.7-notes.md)，仅供内部验收，未公开发布。

[1.0.16-rc.6 播放界面精简](./android-1.0.16-rc.6-notes.md)，仅供内部验收，未公开发布。

[1.0.16-rc.5 横屏播放与双路交换](./android-1.0.16-rc.5-notes.md)，仅供内部验收，未公开发布。

[1.0.16-rc.4 海外直播缓冲与播放网络说明](./android-1.0.16-rc.4-notes.md)，仅供内部验收，未公开发布。

[1.0.16-rc.3 安装包无损压缩及复现方法](./android-1.0.16-rc.3-notes.md)，仅供内部验收。

[1.0.16-rc.2 新增清理存储和首页分路导入](./android-1.0.16-rc.2-notes.md)，仅供内部验收。

[1.0.16-rc.1 为本地签名候选](./android-1.0.16-rc.1-notes.md)，未公开发布。


[1.0.15 为断流音画恢复内测](./android-1.0.15-notes.md)，未公开发布。
[1.0.14 为同档合轨内测](./android-1.0.14-notes.md)，未公开发布。

[1.0.13 为全平台单路音画内测](./android-1.0.13-notes.md)，未公开发布。

[1.0.12 为 YouTube 音画同步内测](./android-1.0.12-notes.md)，未公开发布。

[1.0.11 为平板与单路播放器内测](./android-1.0.11-notes.md)，未公开发布。

[1.0.10 是发布整改候选](./android-1.0.10-notes.md)，不是已经完成公开发包验证的版本。

1.0.9 两个片源菜单都能打开小画面，并修复 Android 触摸拖动。

1.0.8 按片源自动选声音，独立「声音」入口在「对齐」左侧。

1.0.7 放大宽屏首页和底栏，载入单路后可点右下角圆形播放键。窗口变窄会自动回到紧凑布局。

1.0.6 新增首页单路退出入口，默认桃粉排首位，并统一 A 款三色图标。见 [1.0.6 说明](./android-1.0.6-notes.md)。

1.0.5 让抖音使用通用搜索列表，并把安卓底栏的同级页面从返回路径移除。见 [1.0.5 验证记录](./android-1.0.5-notes.md)。

1.0.4 禁用应用界面的手势缩放，不影响系统辅助功能。抖音公开在播结果与本机历史分开显示；不把它标为全站或未开播搜索。见 [本版验证记录](./android-1.0.4-notes.md)。

1.0.3 改进 Android 返回、底栏和触控动效，并减少启动工作和 APK 体积。见 [本版验证记录](./android-1.0.3-notes.md)。

1.0.2 统一直播入口、增加本机播放历史、调整退出确认及点按清屏。保留 1.0.1 的应用名称、原项目署名与开源许可。

基于 [Fy1Sync 0.9.2](https://github.com/Fy1ng/Fy1Sync) 的安卓移植版，沿用 GPL-3.0-or-later 许可。可在同一台手机或平板上看直播，也可给主画面另配一路解说。不需要电脑同时运行。

**设备要求**：Android 8.0（API 26）及以上、64 位 ARM（arm64-v8a）。这只是安装门槛。实际播放还取决于系统 WebView、解码能力和网络。针对 K100PM 和小米平板 7 Ultra 的澎湃 OS 4 使用场景设计了触控、横竖屏和分屏布局；模拟窗口测试不等于两款设备的实机验证。

## 第一次观看

1. 在「画面」粘贴你有权观看的直播间链接，或输入房间号后选平台。抖音直播分享文字与链接可以粘贴到同一个输入框，不要用普通短视频链接。
2. 点「载入」，单路就绪后点右下角圆形播放键（▶）开始观看。如果没有画面，先在平台确认主播正在直播、当前网络和账号有权观看。安卓版暂不支持登录或导入平台账号；画质取决于平台开放的档位和设备能力。
3. **解说可选**。点「解说」添加同一场比赛的另一路直播。两路有相同画面时点「自动对齐」尝试同步；机位不同或偏差过大时，可在「播放 → 同步」开启手动调整。点「声音」可调节当前片源；只有一路时不显示「对齐」。两路就绪后显示「对齐」，也可以分别调节音量。默认单路听当前片源，两路听解说；解说退出时恢复画面。
4. 两路都就绪后，点「主副互换」仅切换主副画面的位置；如果把画面和解说的链接填反了，点「交换直播间」。
5. 横屏观看时自动收起系统栏（分屏等多窗口模式除外）。轻点一次显示控件，再点或静置约 3 秒收起。进度条只能在可回看范围内拖动，点「追新」回到直播。系统返回逐层关闭弹窗、退出全屏。播放时底部不再显示首页导航。点「更多 → 设置」即可打开配置面板；要重看引导，在首页或配置面板中选择「工具 → 使用指南」。

**分流与备份**：「网络」内的代理只用于 YouTube 和 Twitch，失败不会自行改为直连；其他平台仍可能受设备 VPN 影响。「工具 → 换机备份」可导出收藏和部分设置，再到新设备导入。备份文件未加密，不包含账号、代理地址、历史记录或带签名的直链，请妥善保存。更新前建议先备份，再用同包名、同签名的新版 APK 覆盖安装，不要先卸载。

早期正式试装基线的测试范围与未验证项目见 [Android 1.0.0 验证记录](./android-1.0.0-verification.md)。以下为移植过程的历史记录，包含早期测试版的界面、限制和开发命令。

## Historical checkpoint: Fy1Sync 0.9.2 Android compatibility port

This port retains the upstream UI (`src/main.tsx` and its CSS), playback engine, resolver modules, buffering, raw frame workers, and compiled Rust/WASM. It does not fork the feature design or require desktop software for the intended native layout. Original GPL-3.0-or-later notices and LICENSE apply. Pin the upstream v0.9.2 tag; these files overlay that checkout in `android-port/`.

### Verified locally at the initial checkpoint
- Upstream Rust/WASM and React build successful. The entry adds a transport for the same renderer contracts and imports the unmodified original UI.
- Node 24 host can start, its health request returns the actual 0.9.2 service, rejects unauthenticated and cross-origin IPC, and exposes only requested allow-listed methods. ffmpeg/gateway/buffer modules are from upstream; `app://app` resources preserve their internal guards.
- 417 upstream regression tests across six site resolver suites, source inputs and the visual frame matcher passed. They use fixtures where appropriate, not a guarantee that every live platform works.
- Real original-UI HLS playback in Chromium: seeded skew 3.006 s → 0.004 s on desktop-size viewport and 3.063 s → 0.019 s at 430×900 with touch enabled. Measurements are actual media playheads, not an algorithm estimate. Not Android hardware evidence.
- Dedicated TS type check and Android WebView shell Java compilation succeeded. A compatible native interpreter bundle and physical-device test remain required before release.

## Build/test on the host
1. Install upstream npm dependencies, with integrity from the lockfile (an equally pinned cache can use registry.npmjs.org for packages mirrored elsewhere).
2. Run `npm run build:wasm`.
3. Run `./node_modules/.bin/tsc -p android-port/tsconfig.json`, then `./node_modules/.bin/vite build --config android-port/vite.config.ts` and `./node_modules/.bin/vite build --ssr android-port/host.ts --outDir dist/android-host`.
4. To exercise the original UI locally, generate the synthetic HLS fixture with `android-port/make-smoke-fixture.sh`, then run `FY1_CHROME=/path/to/chromium node android-port/smoke.mjs`. Set FY1_MOBILE_VIEW=1 for a narrow layout check. The host's startup URL contains a per-process local capability; do not share or log it.
5. Native packager `android-port/build-dev.sh` deliberately refuses an incomplete native tool bundle. It expects Android Bionic Node >=22, FFmpeg and a yt-dlp runner plus their native dependencies for the ABI in signed APK assets; production signing keys stay outside this source overlay. It does not package desktop executable files or ask Android users to grant root or disable security. FFmpeg configuration, license notices, and the native bundle provenance must be recorded before distributing.

## Original desktop parity goals (not a claim of device verification)
- Actual playback and post-adjustment timestamp error on K100 Pro Max and Pad 7 Ultra, portrait and landscape, including moving video and live rewind. Check same-view automatic alignment, manual timing and rejection for different views.
- Use the same desktop input strings for YouTube, Twitch, Douyu, Bilibili, Huya, Douyin and direct formats. Run official/open public fixtures and live room playback with permitted accounts/regions, quality switching, reconnects and delayed danmaku. Existing HLS/FLV/RTMP handling still depends on the native media runtime. 'Recognized a room URL' is not synonymous with 'played'.
- Implement Android account login/credential storage with narrow origin scopes; no desktop browser-profile reading on Android, no uploading user cookies. Account and auxiliary features must map to actual Android implementations, not success shims. Implement or explicitly map desktop windowing, PiP, casting, notification and reporting UX.
- No stage marked a full parity release until the corresponding tests pass on the intended build.

### Verified development milestones

- Test10 saves the original player settings in app-private storage. A
  narrow-screen Chromium test toggles the manual alignment controls in
  the original UI, restarts the local host on a new port, and checks
  both the setting and the previous room are still restored. The local
  capability check remains required. Physical Android testing is pending.
- Test11 keeps the original onboarding and source controls reachable in
  narrow and short Android viewports, without immediately focusing the
  keyboard on slot selection. A failed main-picture import retains its
  original input and slot. Run `node android-port/layout-import-smoke.mjs`
  after rebuilding to check four viewport sizes using a controlled import
  failure. This is not a live-network or physical-device test.
- Test12 adapts the original player and settings to narrow phones:
  no desktop title-bar buttons, no idle warnings from unimplemented
  multi-stream/PiP state reads, error notices below the toolbar, and
  horizontal scrollable settings navigation over a full-width content pane.
- Test12 also keeps the controls visible after a touch is released and gives
  playback progress a 44 px touch target. The touch playback smoke test
  decodes a local live-like HLS manifest, drags to rewind and taps to return
  to the live edge using trusted Chromium touch events. This does not
  certify device-specific WebView, physical hardware, or external streams.
  The phone chat drawer opens on demand over the picture instead of
  squeezing the playback area or timeline when a room connects.
- Test13 gives mobile users a default empty source slot, a labeled load
  button, and opt-in URL paste with a keyboard fallback. Phones stack
  source entry and tools; 840px+ wide, tall viewports lay them out as
  independent panes. The original playback and alignment code stays in
  place. Design references: LibreTube (player visual hierarchy), NewPipe
  (streaming controls), and Now in Android (adaptive layout and tests).
- Test14 adds app-private, opt-in YouTube/Twitch playback proxy routing.
  Other supported platforms do not use this proxy; Android system/VPN
  routing is unchanged. TLS verification stays enabled and proxy failures
  never retry on the direct path. Use a reachable HTTP(S) or SOCKS5
  endpoint without embedded credentials.
- Five Android follow-up passes: playback-only native screen flag
  (browser wake lock for builds without the native shell), power-saver foreground/background lifecycle,
  lighter initial quality in power saver while preserving manual quality,
  stopped hidden diagnostics and slower non-visible danmaku updates, and
  validated danmaku reconnect. Power-saver backgrounding pauses decoding
  and the sync scheduler but does not stop every native buffer producer.
  No physical power measurement is claimed.
- Test15 adds a seek preview, a 10-second rewind button, and a clearer
  live status on Android. An aligned pair uses the original linked seek
  so a timeline seek or quick rewind preserves the pair's offset as far
  as both buffer windows allow. Android back first closes in-app panels.

- The signed Android 16 x86_64 fixture build plays two local HLS videos in the
  original v0.9.2 renderer. A controlled 3.063 s difference reached 0.018 s and
  the renderer showed the original aligned state. The fixture has no audio:
  this is not a live-program, audio or ARM64 device acceptance test.
- The app-private "restore previous sources" store survived force-stop and
  relaunched the test video through the original button.
- A signed-out YouTube public test reached the original resolver and once
  reported 8 HLS formats and ready buffering. This is not proof of decoded
  frames in the UI. Android now tries a public source without claiming the user
  is signed in; desktop still checks sign-in before resolving, and actual
  platform refusals are preserved. YouTube Android login is not implemented.
- Observed renderer timeout at 40 s while the native HLS extraction was still
  running at 60 s. The Android media-request timeout now allows the native
  extraction and buffer stages (210 s). Ordinary bridge calls keep the 40 s
  budget. This specific change has unit coverage, but live playback still
  requires the next device retest with the new build.
- A fixture-only build can enable WebView inspection with the explicit
  `fy1_fixture_debug` launch extra for `native-dual-smoke.js`. Do not use
  this build as a release: builds without fixtures compile the debug flag out.

### Test16: room discovery and decoder preference

- The Android bridge now exposes room search and favorites without enabling
  desktop account/writing APIs. Search uses the original five public platform
  providers, app-specific YouTube/Twitch routing, verified TLS, and local image
  references. Platform refusals are no longer displayed as a successful empty
  search. An Android search for all platforms shows results in groups instead
  of waiting for slower services to finish.
- The original favorites UI uses Android app-private storage. Adding a room
  does not depend on it being live or metadata being available, and a restart
  preserves saved rooms and the last six search terms. Users can clear that
  history. The app can refresh online status and show in-app notices in the
  foreground, but does not run background monitoring or send Android
  system notifications. RTMP and links/headers with credentials are not
  kept in the Android favorites store.
- Android explicitly enables WebView hardware acceleration. On Android 10+
  the shell enumerates the MediaCodec hardware decoder resolution/frame-rate
  tiers and combines that with WebView's declared MSE format support to rank
  suitable existing renditions. H.264/AVC and AAC are the compatibility
  baseline; supported HEVC, VP9 and AV1 remain eligible. No new conversion
  of video to these formats and no replacement of the sync or rewind pipeline.
  Hardware eligibility is not proof the stream is using a physical decoder.
- Run `FY1_CHROME=/path/to/chromium node android-port/search-favorites-smoke.mjs`
  for the mobile-size renderer/host regression with a controlled upstream
  reply. `FY1_TEST_RUNTIME=/path/to/unpacked/assets/runtime` runs it using
  the packaged renderer and host. Set `FY1_SEARCH_PUBLIC=1` for a separate
  optional real provider query; providers may rate-limit or be unreachable.
  These tests do not replace ARM64 playback or hardware measurements on
  HyperOS 4.

### Test17: original icon, appearance and mobile polish

- Launcher artwork is the byte-for-byte upstream `packaging/icon.png`.
  Android wraps it in an adaptive icon for launcher masks; alternate icon
  shapes may be determined by the launcher rather than the application.
- In Android settings, the appearance controls change the app accent without
  recoloring the video or changing platform, live or warning meanings.
  The preference uses the existing Android private settings. Reset restores
  the original appearance.
- The favorites form confirms a successful save and releases focus from its
  input without discarding a room the user started entering while saving.
  On Android, automatic Bilibili playback prefers hardware within the
  requested quality tier when an in-tier rendition is available. The
  highest-quality toggle and explicit quality selection remain available.
  The launcher resource can be verified with
  `ANDROID_BUILD_TOOLS=/path/to/build-tools node android-port/verify-launcher-icon.mjs Fy1Sync.apk`.
  `appearance-playback-smoke.mjs` uses a local HLS fixture to check that
  adjusting the theme does not replace the playing video.
- Android About shows the installed test version without invoking the desktop
  updater. It explains installing the next APK over the existing app.

### Test18: quality, available lines and playback network readout

- Android opens both picture and commentary using the highest playable quality
  by default. It ranks the advertised resolution/tier and frame rate among
  compatible options, preferring hardware decoding at comparable quality.
  Above-standard video is not auto-promoted solely from a generic WebView
  MIME check; Android's decoder capability is needed to rank that option as
  supported. Manual quality and the user's power-saving preference still
  apply. Providers may return a different actual quality or restrict a tier.
- For Douyu, Huya, Bilibili and Douyin, the quality menu also offers the
  alternatives explicitly returned for that exact active quality. Douyin's
  returned FLV/HLS alternatives are forms of the same source, not arbitrary
  proxy locations. Other platforms and single-source links are not given
  invented manual alternatives. Requests are scoped to the active producer
  and revalidated against fresh provider data before replacing the stream.
- Outside fullscreen, the network readout shows six-second playback download
  throughput (bytes/s) and recommended bandwidth (bits/s). It does not run a
  network speed test or count WebView reads of local buffers. The suggestion
  adds 30% headroom to recent sealed media bitrate; it is not a minimum
  guaranteed line speed or measurement of an internet subscription.
  A missing or partial measurement is shown as unknown. Two active streams
  receive one combined total. Sampling stops in fullscreen and when hidden.
- Generate test media using `android-port/make-playback-network-fixture.sh`
  into a temporary folder, then set `FY1_TEST_NETWORK_FIXTURES` to the folder
  and run `FY1_CHECK_STATS=1 node android-port/playback-network-smoke.mjs`.
  The actual Android host, local gateway and FFmpeg consume deterministic
  provider bytes; Chromium verifies the real fullscreen event and a change
  of decoded resolution. This is not physical Android or public-live acceptance.

### Test20: truthful playback quality

- The collapsed player control shows observed decoded quality; the menu
  reports intrinsic video dimensions and the source's tier label
  separately. Some providers omit a returned tier; their label is not a
  confirmation of the selected quality. Before an actual frame it shows that the resolution is unknown.
  Platform names such as 原画 and 蓝光 do not imply a pixel count. Numeric
  platform/decoded mismatches and in-stream drops are disclosed.
- With `FY1_MISLABEL_QUALITY=1` the network/player smoke uses a deliberately
  misleading HLS master. It checks the dock reports the decoded sizes and
  the menu identifies the incorrect advertised sizes. This does not call
  a live provider or access any user session. Android login remains separate
  and unimplemented.

### Test21: public quality and account boundaries

- No platform login is enabled in this build. Account authorization on a
  platform is not evidence that an independent player has an authorized
  viewer media API. The app does not extract or import browser sessions.
- Android quality panels for supported platform rooms can open a canonical
  public HTTPS room after an explicit tap. External login remains external;
  links exclude local capabilities, media URLs, credentials and extraneous queries.
- Android Douyu no longer treats a requested bitrate as confirmed when the
  response does not explicitly report the delivered rate. The automatic
  selection probes only a bounded number of eligible advertised tiers and
  stops on a platform refusal or transport failure. Room-entitlement tiers
  are not assumed unlocked by an ordinary login.

### Test22: memory and background work, preserving quality

- Android uses verified disk reads for sealed media instead of warming a
  second JavaScript copy. The live LL-HLS open segment remains available
  in memory until it is sealed; published past segments and byte-range
  reads remain accessible. Init/manifest handling and the security checks
  are unchanged. Disk and memory use trade off; this is not a battery claim.
- The Android local-HLS backward MSE cache targets 32 MiB before applying
  timing floors/caps (previous main-stream target 60 MiB). The forward
  buffer, source quality, codec choice and disk retention preference are
  unchanged. Old DVR segments can be fetched again when seeking.
- Offscreen and background network readouts do not poll. Empty-room
  danmaku does not schedule frame work; under dense traffic excess
  already-unrenderable candidates do not allocate transient render objects.
  Message history and normal in-room timing are preserved.
- The sync worker releases reconstructible distance caches after idle time
  without discarding the frame history, and reuses scratch storage. These
  changes do not reduce the video frame rate or the matching sample rate.
- `make-hls-perf-fixture.sh` and `hls-perf.mjs` compare signed APK browser
  bundles with real 1080p60 synthetic HLS. This measures desktop Chromium
  output, not phone PSS, the decoder's hardware state, thermals or watts.

### Test23: Android touch layout

- The layout responds to window width rather than the fact that a device
  calls itself a phone or tablet. Portrait-phone settings have a wide
  single content column, while expanded layouts can put categories on
  a narrow edge rail. Unimplemented desktop account/task/history pages
  are not active tabs on Android. Search, favorites and live danmaku are
  not those desktop tools and remain accessible.
- Mobile playback places frequent transport controls together. Advanced
  audio controls and secondary actions move to a labeled More panel.
  The Android intake prioritizes links, search and favorites; its guide
  follows those working paths rather than the desktop schedule.
- Design references: Google [Now in Android](https://github.com/android/nowinandroid)
  and [adaptive navigation guidance](https://developer.android.com/develop/adaptive-apps/guides/build-adaptive-navigation)
  for compact vs expanded navigation; [NewPipe player layout](https://github.com/TeamNewPipe/NewPipe/blob/dev/app/src/main/res/layout/player.xml)
  for giving transport controls visual priority over secondary tools. No
  third-party UI source was copied into this port.

### Test24: Notifications stay clear of Android playback controls

- Outside modal dialogs the player notification rack scrolls in the measured
  space between the header and the dock. Load confirmations and error details
  still appear, and dismiss buttons have a 44px touch target. The desktop
  notification layout is unchanged.
- After building the Android web UI and host, run
  `bash android-port/make-smoke-fixture.sh` and
  `node android-port/player-notice-smoke.mjs`. It exercises dual live HLS
  playback, a full-screen error, and drag-to-seek with the notices still present
  in short, portrait and tablet windows.

### Test25: Android fullscreen playback

- A picture tap toggles the playback chrome; roughly 3.2 seconds of inactivity
  hides it during playback. Dragging the seekbar and using a popover do not
  trigger a picture tap. The desktop pointer behavior remains separate.
- Fullscreen source chips and toolbar use more restrained graphics while
  keeping touch targets large enough for a phone or tablet. Notices are compact
  and centered above playback controls; routine source-ready confirmations are
  not drawn over fullscreen video, but errors and quality warnings still show.
- The native fullscreen view hides Android system bars, keeps system swipe
  gestures available and restores bars when leaving. Window padding and WebView
  insets no longer count the same cutout/system-bar clearance twice.
  See Android's [immersive mode](https://developer.android.com/develop/ui/views/layout/immersive)
  and [WebView insets](https://developer.android.com/develop/ui/views/layout/webapps/understand-window-insets)
  documentation.

### Test26: Android settings and touch guide

- Android 通用 replaces the desktop shortcut editor with 触控 instructions.
  Legacy navigation to shortcuts opens the guide; desktop shortcuts and
  stored keyboard preferences are preserved.
- Compact Android windows use a rounded floating settings dock with finger-sized
  targets and clearance below scrollable content. Expanded windows retain the
  side rail. Design reference: [FlClash's mobile dock and content-inset pattern](https://github.com/chen08209/FlClash/blob/main/lib/pages/home.dart).
  The HTML/CSS/React design is implemented independently.
- If the keyboard or rotation reduces space, the active text field is kept in
  view by scrolling only its settings pane. Its draft and focus are preserved.
- Use android-port/settings-layout-smoke.mjs for layout checks.
  Set FY1_OLD_RUNTIME and FY1_TEST_RUNTIME to unpacked APK runtime paths, then
  run android-port/settings-upgrade-smoke.mjs against a shared synthetic profile.

### Test27: Android system Back

- The system Back gesture dismisses one layer at a time. When Android delivers
  Back with the keyboard still visible the host hides the keyboard first.
  Settings returns to the previous settings page, and Back from Search or
  Favorites launched from More restores that panel. Closing a page explicitly
  with its X, or selecting a live stream, keeps its previous behavior.
- Open menus close before exiting fullscreen. The native player returns to
  windowed playback; at the app root a separate confirmation is needed to
  exit, rather than going through WebView browser history or stopping playback
  on one swipe. See [Android Back callback guidance](https://developer.android.com/guide/navigation/custom-back/predictive-back-gesture).
- android-port/back-stack-smoke.mjs exercises the actual renderer callback
  and a local HLS video. Run it with the test fixtures from
  android-port/make-smoke-fixture.sh. The web test does not simulate Android OS
  gesture dispatch, IME internals, or the native exit-confirmation dialog.

### Test28: Xiaomi Pad 7 Ultra and adaptive multi-window layout

- [Xiaomi Pad 7 Ultra specifications](https://www.mi.com/prod/xiaomi-pad-7-ultra/specs):
  14-inch OLED, 3200×2136 (about 3:2), up to 120 Hz, XRING O1. The panel
  resolution is not the web viewport: Android display scaling, system insets
  and multi-window determine the usable CSS width. No device-name override,
  forced video resolution/refresh rate or change to the decode path.
- Wide windows get roomier settings and larger playback touch controls.
  The chat drawer only sits beside video when at least 700 CSS px of theater
  can remain. In narrow split/floating windows it overlays instead, preserving
  the video dimensions and playback on resize.
- Use android-port/pad7-ultra-smoke.mjs after generating the HLS fixture.
  The test samples two CSS display scales, 3:2 landscape/portrait, half/third
  splits and a floating-window size. It is not a physical HyperOS test.

### Test29: Shared Android discovery surfaces

- Source entry, search, and favorites now use one Android-only hierarchy of
  page, grouped surface, and input. Explicit headings distinguish adding from
  finding; search and library actions keep the same underlying logic. Card
  ordering, storage, Android Back, and platform resolution are unchanged.
- References: [FlClash mobile layouts](https://github.com/chen08209/FlClash/blob/main/lib/pages/home.dart)
  for grouped surfaces and compact navigation; [Now in Android](https://github.com/android/nowinandroid)
  for adaptive window layouts; [NewPipe](https://github.com/TeamNewPipe/NewPipe/blob/dev/app/src/main/res/layout/player.xml)
  for the existing player hierarchy. No UI source is transplanted.
- android-port/discovery-layout-smoke.mjs checks touch targets, fit, shared
  styling and Back across phone, split, and 3:2 tablet viewports.

### Test30: Direct Android bottom configuration dock

- Android intake and regular playback link directly to 通用、画面匹配、外观、
  网络、关于 in the floating bottom dock, rather than through a top-right
  gear. Fullscreen keeps only its existing playback overlay. The same
  five categories remain in the configuration panels and sit at the bottom
  on both phones and tablets, including wide 3:2 windows.
- The selected pill gives a brief elastic response; it does not change the
  real touch target. Reduced-motion users get an instant selection and the
  same accessibility state. The desktop settings and shortcuts are unchanged.
- Based on the [FlClash dock arrangement](https://github.com/chen08209/FlClash/blob/main/lib/pages/home.dart)
  and [floating surface hierarchy](https://github.com/chen08209/FlClash/blob/main/.agents/surfaces.md).
  The CSS touch response is local; no Flutter or liquid-glass renderer was copied.
- android-port/config-dock-smoke.mjs checks the app entry and the actual
  local HLS player; android-port/config-motion-smoke.mjs checks selection and
  reduced motion. These are WebView-equivalent renderer tests, not a physical
  HyperOS 4 acceptance run.

### Test31: Four sections and local device transfer

- The Android dock has 播放、外观、网络、工具. Playback groups quality, sync,
  decode and frame matching; Tools starts with 换机备份 and also contains the
  gesture guide, extraction tools and version info. Existing desktop settings
  and Android legacy links still resolve.
- Export writes a versioned JSON document to a user-selected location through
  the Android document picker. Copy the unencrypted file to the new device
  and use Tools → 换机备份 → 导入备份. The preview shows counts before writing.
  Settings import replaces only the selected portable preferences. Favorites
  merge by platform, source role and room identity, keeping the destination
  device's existing labels, order and notification choices.
- The app does not upload backups. Login credentials, proxy addresses,
  search/playback history, private filters, request headers, unsafe/signed
  links and per-room recognition history are excluded. Limits: 512 KiB and
  100 favorites per backup. Keep exported files private even though these
  fields are excluded.
- android-port/backup-roundtrip-smoke.mjs uses separate synthetic profiles.
  Java compilation and simulated native save callbacks do not substitute
  for testing Android's actual document picker on a device.

### Test32: Original CS2 schedule and first-use guide

- Android lists the same CS2 data as the [upstream project](https://github.com/Fy1ng/Fy1Sync)
  via its existing schedule relay. Match status, times, events, team logos,
  and channel links use the upstream schedule parser. Liquipedia
  attribution is shown in the schedule. The schedule connection is direct;
  playing a channel still uses the player's existing Android network rules.
- Open CS2 赛程 from source discovery or the normal player's 更多 menu.
  One tap loads available channels as the main picture. No verified stream
  link means no play action. Availability and authentication are subject to
  the live platform; the app does not bypass verification.
- A first-use tour explains adding a link and finding streams; playback
  guidance is deferred until playback is ready. Skipping or completing the
  guide persists across restarts. 工具 → 使用指南 reopens it without resetting
  player or network settings. The desktop guide is unchanged.
- Run cs2-schedule-smoke.mjs and onboarding-android-smoke.mjs against the
  unpacked runtime to exercise live-like HLS and WebView-size viewports.
  Those results are not a physical-device or public channel acceptance test.
