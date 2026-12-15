# Android 许可原文的离线检查

本目录用于检查候选构建中是否原样保留已收集的文本。**检查通过不代表公开发布条件已经满足。** 脚本使用 Python 3 标准库，不下载依赖，不上传文件，不执行归档内容。

在工程根目录运行：

```sh
python3 android-port/licensing/bundle.py verify
python3 android-port/licensing/bundle.py stage --output "$work/assets/licenses/android"
python3 android-port/licensing/bundle.py verify --staged "$work/assets/licenses/android"
python3 android-port/licensing/bundle.py verify --apk "$apk"
```

`work` 是构建脚本创建的临时目录，`apk` 是待查安装包的完整路径。单独运行时应先指定这两个值。暂存只写入空目录，不复用上次构建。如备齐本版许可清单所列原始归档，可运行 `verify --archives "$archive_dir"` 与归档成员逐字节复核；文件名和 SHA-256 见 `manifest.json` 的 `archives`。普通构建不需要原始归档。

## 证据范围

- 随包许可原文以本版 manifest.json 的 files 列表为准。保留同文不同来源的文件。文件名做了 ASCII 适配；Rust 标准库的原始 HTML 以 `.html.txt` 保存，内容未转码。FFmpeg 下载记录不是许可正文，未作为许可打包。
- 清单记录每份原文的来源归档、成员路径（`!` 分隔嵌套包）、长度、摘要和用途。45 份 Cargo 候选文件及 13 份 Rust 工具链资料不证明实际 WASM 链接了哪些依赖；上游许可样本不能替代具体组件的版权声明。两个 Python 包的文本也不能证明原生运行时或任何扩展的源码对应。
- 脚本检查清单固定摘要、原文集合及每项摘要、清单列出的 npm 包版本与完整性字段、Cargo.lock 的 LF 规范化摘要。APK 检查同时比对指定目录、原项目 GPL 正文、上游第三方声明和 5 份字体许可。它不会验证 APK 的签名、对齐或实际运行。
- 更新依赖时，应先从实装产物识别版本、核实权利及适用声明，复核新增或变更的原文和对应源码，再更新清单与脚本中的固定摘要。不要通过跳过检查或只改摘要解决不匹配。新运行时、实际链接范围、对应源码供应和外部服务权限须另行审查。
