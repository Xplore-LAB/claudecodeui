# CloudCLI Android 0.9.19

Android 8.0+ 的本地安装测试版，使用 Android 系统 WebView 连接已有 CloudCLI 服务。Claude/Codex 和项目文件仍在服务器运行。首次启动填写手机可访问的完整网址，例如 `https://example.com/cloudcli/`，然后使用现有网页账号登录。`localhost` 指手机本身；访问本机服务器时使用电脑的局域网地址或既有远程访问地址。

包括网页登录状态保存、刷新、系统返回、附件文件选择、系统语音输入、键盘窗口缩放和原生任务通知。聊天、草稿和状态由连接的服务器提供。支持 HTTP 局域网服务以及 HTTPS，使用 Android 原有证书校验。这是本地安装测试版。

网络不可用或服务器无法访问时，APK 可显示本机保存的服务器配置和上次会话标题。可以查看或编辑服务器、测试连接，并在恢复网络后重试。会话正文和模型执行仍需要连接服务器。

在侧栏点「cpolar 站点」，可在工作台弹层中操作允许内嵌的站点。关闭弹层即可回到原会话。

## 切换服务器

在工作台侧栏点「切换服务器」打开安卓服务器列表。上次使用的服务器置顶，每台服务器点「更多信息」查看主机名、显卡型号和温度、内存与根分区的已用、总量及剩余空间、版本和检测时间。延迟达到 150 ms 或使用率达到 90% 时显示琥珀色。启动时自动检测已保存的网址和已确认指纹的 SSH 服务器。卡片显示在线状态、健康检查往返耗时（ms）、CloudCLI 版本和检测时间。延迟单独计算，SSH 建连和性能采样耗时另计。已登录的工作台所有者可查看 CPU、GPU、显卡温度、内存和根分区使用率，缺失指标显示“—”。返回首页时 30 秒内复用结果，也可点「测试连接」立即重测。自动检查使用临时隧道，只读取状态。如果这台手机访问过服务器上的会话，卡片会显示上次会话的标题。会话标题保存在应用私有空间，在工作台退出账号时清除。

添加服务器时可以选择「网址（HTTP / HTTPS）」或「SSH 连接」。点列表中的一项即可切换。菜单支持编辑和移除，下次启动先显示原生连接页，点「打开工作台」进入。旧版已保存的服务器地址会加入列表。

连接到尚未提供侧栏按钮的旧版工作台时，可按返回键回到网页入口，再按一次返回键打开列表。建议不同实例使用不同的域名或端口，方便 WebView 分别记住各实例的登录状态。App 一次显示一个服务器的工作台。

### SSH 连接

从原生连接页点「添加 SSH 服务器」填写 SSH 主机名或 IP、端口和用户名，选择 SSH 密码，或导入与服务器授权公钥对应的 SSH 私钥。私钥有口令时一并填写。密码、私钥和口令由 Android Keystore 加密后保存在应用私有空间，移除服务器配置时同步清除。

可以预填可信的 `SHA256:…` 主机指纹，也可以留空，在首次连接时核对弹窗中的指纹。服务器使用 Ed25519 主机密钥时，可在服务器上运行 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`。核对一致并确认后，App 记住该指纹。后续指纹不符时会拒绝连接，需重新核对后在编辑页手动更新。手机需要能访问 SSH 端口，例如连接同一个局域网或 VPN。SSH 服务需要允许本地端口转发。

「CloudCLI HTTP 端口」和「CloudCLI 路径」填写服务器上可用的网页入口。默认使用 `8080` 和 `/cloudcli/`，目标是 SSH 服务器自己的 `127.0.0.1`。打开服务器或点「测试连接」时，卡片会显示连接主机、校验指纹、SSH 认证、端口转发和 CloudCLI 检查的进度。SSH 连通后，如该入口尚无有效的 CloudCLI 登录状态，工作台会全屏显示访问密钥或登录表单。一个 SSH 配置对应独立的网页登录和最近会话记录。

添加或编辑时可在保存前点「测试连接」。测试使用临时隧道，按需启动开启时也会启动远端服务。CloudCLI 端口、路径、主机指纹和启动设置在「高级设置」中。

新建 SSH 主机默认开启「按需启动 CloudCLI」。如果隧道内已有健康服务，直接复用。如果无法连接 HTTP 服务，App 在已认证的 SSH 会话中执行 `systemctl --user --no-ask-password --no-block start cloudcli.service`，等待健康检查通过后打开工作台。需提前在对应 SSH 用户下安装并配置该服务，端口和路径应与 App 一致。退出 App 不停止该服务。关闭按需启动即可连接自行管理的实例，已有配置默认使用这一方式。

选中 SSH 服务器时 App 自动建立隧道。检测到已连接的隧道断开时，工作台保留当前页面并提示进度。App 会逐步延长等待时间，最多尝试五次。遇到指纹或凭据问题会提示检查配置，重试结束后也可手动重连。切换服务器或结束 App 会取消重连并关闭原隧道。SSH 后台任务提醒依赖 App 内的活动隧道。

SSH 工作台顶部的「服务器浏览器」通过当前 SSH 连接打开同一台服务器的 noVNC 页面。服务器需要在回环地址提供 `127.0.0.1:6096/vnc.html`。点击「返回工作台」关闭远程画面和本次浏览器转发，原聊天页面继续保留。

## 任务通知

升级服务器和 APK 后，进入“设置 → 通知”，点击开启并允许安卓系统通知权限。可分别选择任务结束、需要确认和失败提醒，再点击“发送测试通知”。通知标题显示会话名称，正文提示“任务已完成”或“需要你确认”；点击后打开对应会话。

开启后系统通知栏保留“CloudCLI 后台提醒”连接状态，即使切换到别的应用也可继续接收。可在设置或常驻通知中关闭。退出账号或切换服务器会停止原接收服务；凭据只保存在应用私有空间，不拼到 URL。重新登录、回到前台时会同步认证状态。

0.9.0 增加「任务实况」通知渠道。开启后台提醒后，支持 Android Live Updates 或已放行小米焦点通知的设备会显示一条静默实况。待确认优先于运行中，多会话显示活跃数量，点实况返回对应会话。运行中的计时使用系统时钟，同一状态每四分钟续期，十分钟未续期则自动收起。可识别的结束状态最多保留 15 秒。设备关闭「任务实况」渠道后，完成、待确认等常规通知仍按原开关发送。实际是否在系统岛显示取决于设备系统和对应权限。

此通道使用前台服务中的认证长轮询。强行停止应用、系统结束服务、断网或省电限制会影响接收；重启手机后需重新打开应用。Android 13+ 要求通知权限；面向 Android 15+ 的 dataSync 服务存在后台运行时长限制。首次开启以服务器返回的游标为起点，不弹出历史任务；连接恢复时最多补收保留范围内的通知。没有保证任意断网时长或强行停止后仍能即时提醒。

网页端使用浏览器 Web Push，每个浏览器分别开启，支持根路径和 `/cloudcli/` 子路径。浏览器需要支持通知/推送并允许权限，推送服务需网络可达。部分手机浏览器需要先把网页安装到主屏幕。原生 APK 使用独立接收通道。

任务结束依据明确的执行记录；SDK 审批、已记录的交互提问及 Claude 原生 Notification Hook 可产生待确认提醒。Claude Hook 安装由本版宿主激活脚本完成，已有会话是否加载新 Hook 需在该会话 `/hooks` 中核对。原生 Codex 中没有写入结构化事件的权限弹窗尚未覆盖，不通过屏幕文字猜测。

依据：[安卓通知权限](https://developer.android.com/develop/ui/compose/notifications/notification-permission)、[前台服务时长限制](https://developer.android.com/develop/background-work/services/fgs/timeout)、[Claude Notification Hook](https://code.claude.com/docs/en/hooks#notification)。

## 语音输入

点击聊天输入框旁的麦克风，安卓会打开系统语音识别界面。说完确认，识别文字回填到当前草稿，检查后手动发送。取消识别不会改动草稿；切换服务器或会话后，旧识别结果会被丢弃。手机需要安装支持 `ACTION_RECOGNIZE_SPEECH` 的语音服务，是否联网及语言支持取决于该服务。不可用时可使用输入法自带的麦克风。

网页版在支持 Web Speech API 的安全浏览器环境下提供听写；已有服务端转写配置仍可使用。未配置转写服务时也可尝试浏览器识别，无需新增 API Key。浏览器识别的可用性和网络连接依赖浏览器提供方。

实现依据：[Android WebView 文档](https://developer.android.com/develop/ui/views/layout/webapps/webview)、[WebChromeClient 文件选择接口](https://developer.android.com/reference/android/webkit/WebChromeClient)、[APK 签名工具](https://developer.android.com/tools/apksigner)。

在聊天消息里长按选中文字后，点输入框上方的「引用选中文字」，选区会追加到当前草稿。检查后手动发送。

## 选择附件

点聊天输入框旁的相册图标可打开 Android 系统照片选择器。系统照片选择器不可用时，应用会尝试设备的相册，再回退到文件选择器。点回形针可浏览文件。选中的照片会先加入草稿，可检查后再发送。

## 构建

需要 JDK 17+、Python 3、curl、Android SDK Platform 34 和 Build Tools 34.0.0。构建首次从 Maven Central 下载固定版本的 JSch 和 Bouncy Castle，核对 SHA256 后缓存到 `android/build/dependencies`。APK 包含依赖许可证。[JSch](https://github.com/mwiede/jsch/releases/tag/jsch-2.28.8)，[Bouncy Castle](https://www.bouncycastle.org/download/bouncy-castle-java/)。

```bash
export JAVA_HOME=/path/to/jdk
export ANDROID_SDK_ROOT=/path/to/Android/Sdk
./android/build-debug.sh
```

输出 `release/android/cloudcli-debug.apk`，使用 `android/build/debug.keystore` 本地调试签名。保留这个密钥才能覆盖更新已有安装；`android/build` 和 `release` 均不提交版本库。可通过 `AAPT`、`ANDROID_BUILD_TOOLS`、`ANDROID_JAR` 和 `D8_JAR` 指定工具位置。旧 D8 配合较新 JDK 时可能崩溃，本机使用 Google Maven 的 R8/D8 8.7.18。

语音实现参考：[Android RecognizerIntent](https://developer.android.com/reference/android/speech/RecognizerIntent)、[Web Speech API](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition)。

## 手机验收

1. 安装 APK，输入完整服务地址，确认登录、切换项目和流式聊天。
2. 弹出/收起键盘，切换横竖屏，确认输入区、抽屉和滚动位置。
3. 点相册图标选择一张或多张照片。取消后重新选择，确认照片加入草稿。点回形针选择普通文件。
4. 测试系统返回、刷新、断网恢复，以及外部链接跳转。
5. 点击麦克风，确认听写回填；测试取消、没有语音服务、切换会话后返回的情况。
6. 新建 SSH 配置并留空指纹。点「测试连接」，核对弹窗指纹，分别验证取消和确认。确认后，重新打开同一服务器应直接进入认证。验证错误指纹会阻止打开网页。
7. 通过 SSH 打开会话。临时断开手机网络，待出现重连提示后恢复网络，确认回到同一页。重连期间切换到 HTTPS 配置，确认 SSH 重连已取消。

网页布局回归覆盖 320×640、390×844 和 844×390，截图在 `release/mobile`。浏览器验证使用隔离的模拟 API；没有向实际项目发送聊天消息或创建会话。键盘视口事件另有自动化回归测试，实体手机键盘行为仍需按上述步骤验证。

2026-11-05 附件修复：系统文件选择器显式传递多选模式，并读取相册通过 ClipData 返回的照片列表；取消仍清理回调。网页补充大于10MB或超出附件数量时的拒绝提示。构建通过不等于实体手机相册验收。

### 应用内更新

如需启用固定更新源和站点白名单，请在构建前将项目根目录的 `config/sites.example.json` 复制为 `config/sites.local.json`。在 `sites` 中逐项填写主机名，网页构建使用相同的站点配置。将 `androidUpdateBase` 设为以斜杠结尾的更新地址，建议使用 HTTPS。留空时关闭应用内更新。该本地文件由 Git 忽略，内容会写入构建产物，请勿填写凭据。

从 0.9.18 起，在「我的服务器 → ⋯ → 检查更新」进入更新流程。固定更新源是部署入口下的 `assets/android-updates/`，手机需要能访问该入口。首次从 CloudCLI 发起安装时，按 Android 的提示授权，然后返回重新检查更新。

发布新版时递增 Manifest 的 `versionCode`，使用与已安装版本相同的密钥签名。先发布 `cloudcli-<versionCode>.apk`，再原子替换 `latest.json`。清单字段为 `versionCode`（整数）、`versionName`（三段数字）和 `sha256`（小写十六进制）。重建或迁移前端部署产物时保留 `dist/assets/android-updates/`，并通过实际部署地址验证清单和 APK 回读。客户端下载后核对哈希、应用 ID、版本与签名，再把文件交给 Android 安装器。
