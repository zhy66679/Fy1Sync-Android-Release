# 安卓启动与 Python 运行库核验

## 启动顺序

- 首帧只显示当前阶段的文字。解压、设备解码能力探测、系统证书导出、子进程启动都在后台；本机服务给出有效地址后才在界面线程初始化 WebView。页面提交时移除提示，网页在 React 首次挂载前继续显示同色背景和启动文字。
- 每次重新启动本机服务都会从 AndroidCAStore 重新读取系统证书，不复用过期证书，不关闭 TLS 校验。证书准备与资源安装、设备能力探测并行。服务就绪后终止启动看门狗线程。亮屏标记只在前台播放状态发生改变时更新，不锁定刷新率。
- 同一进程的多个 Activity 串行检查同一个版本的缓存。只有完整安装并核对必要入口文件后才创建 `.ready`；启动中断或入口文件缺失时，下次重新安装。命中缓存不再解压。不清理用户收藏、历史或设置。
- 调试时只看 `Fy1Native` 的 `Startup` 阶段日志。`assets-installed` / `assets-cached` 为安装或命中，`runtime-ready` 为启动准备完成，`service-ready` 为本地服务已启动，`web-commit` 为页面提交。时间从 Activity 创建后开始计，页面提交不代表已显示直播首帧。请勿分享包含私人直播地址的完整日志。

## 无损打包

新版通过 [python-source](python-source/README.md) 从锁定源码构建 ARM64 Python 3.14.10。旧 `stage-python.py` 是 1.0.9 的 AAR 提取路径，仅保留历史参考，不得用于公开发包。构建脚本调用 `pack-python.py`，只将 **usr/lib 下文件内容完全相同、权限同为 0600 的库** 记为别名。构建时逐项回读，校验名称、模式和原始字节，不修改原运行库。签名 APK 的内层 ZIP 不是直接可用的 Python 目录：

- 首项 `_fy1_v1/文件数/别名数/逻辑总字节数`。普通文件保留原路径；别名项 `_fy1_copy/来源文件名/目标文件名/字节数/CRC32` 不含数据。
- 原生端直接从 APK 流式读取。别名只能指向本次已经安装的普通库，不能指向符号链接、其他别名或任意路径。能建硬链接时复用数据块；不支持时按相同权限还原为普通文件。缺失、重复、超限、长度或校验不符会中断安装。
- 新 ARM64 构建以运行时清单记录文件数、逻辑字节和原始／打包 ZIP 哈希；当前候选有 607 个文件、无重复库别名。旧包的 942 文件 / 49 别名数据不再适用。资源大小不是应用总磁盘占用或运行内存。

## 可复测命令

在项目根目录运行，需要已验证的运行库、Python 3、JDK 17+ 和支持 Java 17 的 ECJ。测试仅操作临时目录；不会执行这些动态库、访问设备账户或签名应用。

```bash
set -eu
work=$(mktemp -d)
src=android-port/shell/src/dev/fy1/port
java -jar "$ECJ_JAR" -17 -proc:none -d "$work/classes" \
  "$src/PythonRuntime.java" "$src/RuntimeInstall.java" android-port/tests/RuntimeInstallTest.java
for abi in arm64-v8a; do
  base="$FY1_NATIVE_ROOT/$abi/python-runtime.zip"
  python3 android-port/pack-python.py "$base" "$work/$abi.zip"
  mkdir "$work/$abi"
  java -Xmx128m -cp "$work/classes" dev.fy1.port.RuntimeInstallTest \
    "$base" "$work/$abi.zip" "$work/$abi"
done
```

检查项包括逐字节和 0600 权限比对、强制复制回退、并发重复启动、热缓存、失败重试和异常路径。宿主 JVM 的测试不能替代澎湃 OS 真机上的首次启动、热启动、手势流畅度、功耗及硬件解码验证。
