# 从源码构建 Android 的 Python 播放辅助进程

这个目录只负责 Fy1Sync Android 的 **arm64-v8a / API 26** Python 运行库。它不签名、不发布 APK，也不获取或携带账号、Cookie、直播地址或私有证书。它不是桌面版 Python 安装器，也不是给手机另装一个 Python 应用。

## 输入和构建方式

按 [CPython Android 构建说明](https://github.com/python/cpython/blob/v3.14.10/Android/README.md) 的两阶段方式，先生成构建机解释器，再交叉编译 Android 目标。与上游默认脚本不同，这里不用预编译扩展包，不运行 SDK 安装器，并使用已安装的 NDK r28c。完整参数见 [build.sh](./build.sh)，下载地址与 SHA-256 锁定在 [stage.py](./stage.py) 的 `LOCK`。

| 源码 | 在运行库里的用途 |
| --- | --- |
| CPython 3.14.10 | 独立 PIE 进程、共享解释器、标准库及扩展 |
| OpenSSL 3.5.9 | 应用私有 `libssl.so`、`libcrypto.so`，供 TLS 和哈希扩展使用 |
| bzip2 1.0.8 | 静态编入 `_bz2` |
| XZ Utils 5.8.4 | 仅取 0BSD 的 liblzma，静态编入 `_lzma` |
| SQLite 3.55.0 | 静态编入 `_sqlite3`；禁用运行时加载外部扩展 |

zlib 调用 Android 平台库。未打包旧的 Python AAR、readline、GDBM、curl_cffi、pip 或第三方 site-packages。应用按原设计从 AndroidCAStore 导出证书，通过 `SSL_CERT_FILE` 提供给 Python；不关闭证书验证。独立的 yt-dlp zipapp、Node 和 FFmpeg 不属于这两个 Python 二进制产物。

## 复建

准备 Linux x86-64、Bash、Python 3.10+、GNU Make、宿主 C 工具链与标准开发头文件（含 zlib）、Perl、pkg-config、GNU binutils、tar、gzip、xz、unzip、curl，以及已取得的 Android NDK **28.2.13676358**。工作区和 NDK 路径请使用不含空格的 ASCII 路径。预留至少 2 GiB 临时空间，另计 NDK。

在仓库根目录执行。每次使用新的临时目录，不会改动已有运行库：

```bash
set -eu
recipe="$PWD/android-port/python-source"
export ANDROID_NDK_ROOT=/absolute/path/to/android-ndk-r28c
work=$(mktemp -d)
cd "$work"
# 仅此命令访问网络；已有五个同名源码档时可直接放入工作目录并跳过。
bash "$recipe/build.sh" --fetch
# 每份源码都在解包前重新校验；编译限 3 路并行。
bash "$recipe/build.sh"
sha256sum out/arm64-v8a/*
```

构建日志在工作目录，出错时查看对应阶段的 `configure-*.log`、`make-*.log` 或 `install-*.log`。保留五份**未修改的原始源码档**及匹配的构建脚本、版权许可、独立 yt-dlp 和其他组件的对应源码，分发时请勿把构建缓存、日志、临时目录、签名密钥或本地配置混入源码发布包。

### 接入

将 `out/arm64-v8a/` 中这三份文件一起放进**新的** ABI 暂存目录：`libfy1python.so`（Android linker64 启动的独立程序）、`python-runtime.zip`（原始档）、`python-build.json`（源档、构建脚本和输出摘要）。同目录另需按项目要求准备 Node、FFmpeg、ffprobe，以及[上游 2026.12.06 通用 yt-dlp](https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp)，后者另存为 `yt-dlp.pyz`，SHA-256 为 `72dc239eb5d7706361f166198753981d5353ef2d44672d0a5034a57ce595b26d`。不要再用旧 AAR 脚本覆盖该目录。

构建时 [pack-python.py](../pack-python.py) 再将原始 ZIP 转为 Android 解包协议。不要把 `out/python-packed-check.zip` 当作原始输入，或把整个输出目录复制进 APK。构建记录是可核对的摘要，不是审核签名，也不能代替对应源码。

### 验证边界

- 打包前验证独立程序、共享库和所有扩展的 ELF 类型、ARM64 架构、16 KiB LOAD 对齐、依赖、必要扩展、标准库路径和 ZIP 权限。依赖清单为 `out/python-dependencies.json`。
- 1.0.10 候选的一次本地构建包含 607 个 ZIP 条目、52 个扩展、3 个私有共享库和 1 个独立程序。ZIP 无重复别名，原始 9,377,969 字节，添加协议头后 9,378,079 字节，解包逻辑大小 27,269,815 字节。用户目录元数据规范化为 `/usr`。这是样本，不要求换宿主工具链后仍逐字节相同。
- 验证 Android 端解包时，返回仓库根目录，用 Java 17 和支持 Java 17 的 ECJ（将 `ECJ_JAR` 设为已验证的编译器路径），保留上述 `work` 变量，运行以下 JVM 测试。仅测试 Java 文件操作，不执行 Android ELF：

```bash
set -eu
src=android-port/shell/src/dev/fy1/port
tmp=$(mktemp -d)
java -jar "$ECJ_JAR" -17 -proc:none -encoding UTF-8 -d "$tmp/classes" "$src/PythonRuntime.java" \
  "$src/RuntimeInstall.java" android-port/tests/RuntimeInstallTest.java
mkdir "$tmp/state"
java -cp "$tmp/classes" dev.fy1.port.RuntimeInstallTest \
  "$work/out/arm64-v8a/python-runtime.zip" "$work/out/python-packed-check.zip" "$tmp/state"
```

- 真机仍需检查新装、覆盖安装和冷启动、系统 CA、Python 启动探针、yt-dlp 版本、Python 与 Node 的标准输入输出，以及真实直播解析、首帧和连续播放。构建机上的导入测试不代表平台可用性，也不代表所有安卓设备兼容。

