# 大存档流式备份：本地验证记录

日期：2026-10-22。本文区分解析器诊断、页面流程和设备证据；所有尚未执行的项目仍是验收缺口。

## 1. 逐层读取器的单个大对话诊断

环境：macOS，本机 Node v26.8.1，`--max-old-space-size=2048`；不是 Android/WebView 测量。

复现命令：

```sh
node --expose-gc --max-old-space-size=2048 tests/helpers/measure-backup-reader.mjs --mib 300
```

样本增量生成，不在仓库保存大文件。它包含一个对话、4,794 条带中文、emoji、转义字符和回复版本的消息，总长度 314,606,386 字节。每个标量小于 256 MiB，但整个对话大于该值。

脚本逐条验证恢复后的消息及回复版本，再流式重导出并与输入计算出的 SHA-256 比较。三次均一致：

`7630af51364a1aaf7db0ed85062003be891e92ec1087c05b418c4ad4b43baef8`

| 次数 | 解析用时（ms） | 重导出用时（ms） | 初始 RSS（字节） | 采样峰值 RSS（字节） | 采样峰值 JS 堆（字节） |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 849.75 | 672.19 | 54,771,712 | 552,075,264 | 558,188,624 |
| 2 | 775.79 | 606.00 | 54,034,432 | 592,248,832 | 561,177,416 |
| 3 | 719.43 | 598.58 | 54,345,728 | 681,787,392 | 558,055,808 |

解析中位数为 775.79 ms，范围 719.43–849.75 ms。这是读取器诊断，未包含磁盘读取、归一化、合并、持久化或重启；不用于承诺导入总耗时。内存按消息推入时采样，不代表精确进程高水位，且完整恢复对象仍占用大量内存。

对照：将 `efb441d` 的 `index.html` 导出到临时文件，通过脚本的 `--html` 参数读取同一样本，旧读取器抛出 `BACKUP_ENTRY_TOO_LARGE`，预算 268,435,456 字节，路径 `conversations[0]`。

## 2. 本批回归

- `npm run test:core`：69 项通过，0 失败。
- `node tests/full-backup-restore-browser.test.mjs`：通过。覆盖已有设置/草稿确认、恢复后刷新选择及保留未发送输入等页面行为，不包含 300 MiB 浏览器样本。
- `npm run build:check`：通过。
- `git -c core.whitespace=cr-at-eol diff --check`：通过；`index.html` 保持 CRLF，无裸 LF。

## 3. 尚缺的证据

- 真实 APK 从完整备份按钮导出大于 512 MiB 的存档。
- Android 空库及已有大库的恢复、持久化和重启比对。
- 目标机型、4 GB 级别真机及更高内存真机的资源测量。
- 取消、空间不足、复制/发布中断和覆盖安装的设备级检查。
- 记录化存储、直接写目标、压缩等后续阶段的条件判断及实施验收。

这些缺口不因本批解析测试通过而视为完成。

## 4. P2 Android 原生实际大文件写盘（2026-10-23）

使用 `Pixel_7_Android_15` AVD，以 `-read-only -no-snapshot -no-window -no-audio` 启动，不保存对原 AVD 的修改。测试包通过 `-PbackupInstrumentation=true` 使用独立的 `com.hajimides.opentavern.backuptest` applicationId，隔离日常应用及导出日志。

新增 `StreamingExportInstrumentedTest`，直接调用真实 `OtAndroidBridge`，执行 Base64 解码、临时文件写入、日志封存、MediaStore Downloads 复制与发布；没有模拟文件长度或写入计数。

复现步骤（从 `mobile/android` 构建，安装命令中的路径相对于仓库根目录）：

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home ./gradlew -PbackupInstrumentation=true :app:assembleDebug :app:assembleDebugAndroidTest
adb -s emulator-5554 install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb -s emulator-5554 install -r mobile/android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
adb -s emulator-5554 shell am instrument -w -r -e class com.hajimides.opentavern.StreamingExportInstrumentedTest com.hajimides.opentavern.backuptest.test/androidx.test.runner.AndroidJUnitRunner
```

初次编译发现 PSS 返回值应使用 `long`，已修正。Gradle 的 connected-test 调度未进入安装阶段，停止该任务后改为安装已生成 APK 并直接调用 AndroidJUnitRunner；以下为该执行结果，不宣称 Gradle connected-test 成功。

- AndroidJUnitRunner：3 项通过，总计 5.951 秒。
- 实际保存并读回 **545,341,527 字节**，超过 512 MiB；每次追加均检查实际 ACK 偏移，最终字节数与文件长度相等。
- SHA-256（Base64）：`XW+A8TzN/pFFY1sV3SkJbG3IGduwQ9sHiDor6KeD2ZQ=`，独立增量生成与 Downloads 读回一致。
- 传输 4,621 ms，封存及保存 756 ms；每块采样的进程 PSS 峰值 239,597 KiB。数字包括测试进程开销，只是本机模拟器的单次诊断，不能作为用户设备性能承诺。
- 保存前日志没有 `expected` 且未封存，完成后新日志读取器确认 `sealed=true` 及精确最终大小；Downloads 条目已发布，临时文件已删除。
- 取消未封存流、错误最终大小各一项通过，均检查终态及临时文件删除；成功输出由测试按本次创建的 URI 删除，未扫描删除其他文件。

此样本是原生传输测试用合成 JSON。没有经过页面按钮、MainActivity 的 WebView 消息分发或完整存档恢复，不替代 P3、P4 验收，也未覆盖 SAF、磁盘耗尽或进程被杀后的恢复。
