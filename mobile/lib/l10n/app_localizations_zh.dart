// ignore: unused_import
import 'package:intl/intl.dart' as intl;

import 'app_localizations.dart';

// ignore_for_file: type=lint

/// The translations for Chinese (`zh`).
class AppLocalizationsZh extends AppLocalizations {
  AppLocalizationsZh([String locale = 'zh']) : super(locale);

  @override
  String get appTitle => '云手机';

  @override
  String get loginPlatformAddress => '平台地址';

  @override
  String get loginRestoreDefault => '恢复默认';

  @override
  String get loginUsername => '账号';

  @override
  String get loginPassword => '密码';

  @override
  String get loginSubmit => '登录';

  @override
  String get loginShowPassword => '显示密码';

  @override
  String get loginHidePassword => '隐藏密码';

  @override
  String get loginAddressInvalid => '平台地址必须是 https';

  @override
  String get devicesTitle => '设备';

  @override
  String get devicesSearch => '搜索设备';

  @override
  String get logoutNotRevoked => '已在本机退出。平台上的这次登录未能注销，可在网页控制台「登录设备」中移除。';

  @override
  String get devicesLogout => '退出登录';

  @override
  String get devicesEmptyTitle => '还没有分配给你的云手机';

  @override
  String get devicesEmptyBody => '请联系管理员分配设备';

  @override
  String get devicesRetry => '重试';

  @override
  String get devicesLoading => '正在加载云手机';

  @override
  String get devicesRestoring => '正在恢复登录';

  @override
  String get deviceIdle => '空闲';

  @override
  String deviceAndroidIdle(String release) {
    return 'Android $release · 空闲';
  }

  @override
  String deviceOccupied(String user) {
    return '被 $user 使用中';
  }

  @override
  String get deviceOccupiedUnknown => '被其他用户使用中';

  @override
  String get deviceStopped => '未运行';

  @override
  String get deviceSelfElsewhere => '你正在其他终端使用';

  @override
  String get deviceReleaseElsewhere => '这台设备正被你在其他终端使用。释放后在本机连接？';

  @override
  String get deviceReleaseElsewhereAck => '取消';

  @override
  String get deviceReleaseAndConnect => '释放并连接';

  @override
  String get deviceSelfHere => '你正在使用';

  @override
  String get connectAcquire => '取得控制';

  @override
  String get connectNegotiate => '建立连接';

  @override
  String get connectWait => '等待画面';

  @override
  String get connectRetry => '重试';

  @override
  String get connectBack => '返回列表';

  @override
  String connectReconnecting(int attempt) {
    return '网络不稳定，正在重连（$attempt/3）';
  }

  @override
  String get connectHeld => '已断开，控制仍保留';

  @override
  String get connectContinue => '继续';

  @override
  String streamFirstFrame(int milliseconds) {
    return '首帧 $milliseconds ms';
  }

  @override
  String get navKeyboard => '键盘';

  @override
  String get navBack => '返回';

  @override
  String get navHome => '主页';

  @override
  String get navRecents => '多任务';

  @override
  String get navMore => '工具';

  @override
  String get qualitySmooth => '流畅';

  @override
  String get qualityStandard => '标清';

  @override
  String get qualityHigh => '高清';

  @override
  String qualityAuto(String profile) {
    return '自动 · $profile';
  }

  @override
  String get qualityAutomatic => '自动';

  @override
  String get switchDevice => '切换设备';

  @override
  String switchConfirm(String current, String target) {
    return '释放 $current 并连接 $target？';
  }

  @override
  String get switchEmpty => '没有可切换的设备';

  @override
  String get toolScreenshot => '截图';

  @override
  String get toolClipboard => '剪贴板';

  @override
  String get toolLink => '打开链接';

  @override
  String get toolLinkHint => 'https://';

  @override
  String get toolReboot => '重启';

  @override
  String get toolRebootBody => '重启这台云手机？';

  @override
  String get toolRebootConfirm => '重启';

  @override
  String get toolChannelClosed => '工具通道已断开，点击重试';

  @override
  String get toolPasteLocal => '把本机剪贴板粘贴到云手机';

  @override
  String get toolClipboardEmpty => '还没有云端复制';

  @override
  String get toolCopy => '复制';

  @override
  String toolUploadPercent(int percent) {
    return '上传 $percent%';
  }

  @override
  String toolSavedTo(String path) {
    return '已保存到 $path';
  }

  @override
  String get toolInstall => '安装';

  @override
  String get toolUpload => '上传';

  @override
  String get toolApps => '应用';

  @override
  String get toolLaunch => '启动';

  @override
  String get toolStop => '停止';

  @override
  String get toolUninstall => '卸载';

  @override
  String toolUninstallBody(String name) {
    return '卸载 $name？';
  }

  @override
  String get toolClearData => '清除数据';

  @override
  String toolClearTitle(String name) {
    return '清除 $name 的数据？';
  }

  @override
  String get toolClearConsequence => '应用会回到刚安装时的状态，账号、设置和缓存都会删除，不可撤销';

  @override
  String get toolUninstallConsequence => '应用和它的数据会从云手机上移除';

  @override
  String toolLaunched(String name) {
    return '已启动 $name';
  }

  @override
  String toolStopped(String name) {
    return '已停止 $name';
  }

  @override
  String toolCleared(String name) {
    return '已清除 $name 的数据';
  }

  @override
  String toolUninstalled(String name) {
    return '已卸载 $name';
  }

  @override
  String toolAppCount(int count) {
    return '$count 个应用';
  }

  @override
  String get toolAppSearch => '搜索应用';

  @override
  String get toolAppsEmpty => '云手机上还没有安装应用';

  @override
  String get moreSound => '声音';

  @override
  String get moreVolumeUp => '音量加';

  @override
  String get moreVolumeDown => '音量减';

  @override
  String get morePower => '电源键';

  @override
  String get morePaste => '粘贴到云手机';

  @override
  String get moreDebug => '调试面板';

  @override
  String get moreDisconnect => '断开';

  @override
  String get moreRelease => '释放设备';

  @override
  String get moreReleaseBody => '释放后这台云手机可以给其他人使用';

  @override
  String get moreReleaseConfirm => '释放';

  @override
  String get moreCancel => '取消';

  @override
  String controlRevoked(String reason) {
    return '控制已被收回：$reason';
  }

  @override
  String debugFirstFrameFromTap(int milliseconds) {
    return '首帧(点击起) $milliseconds ms';
  }

  @override
  String debugRtt(int p50, int p95) {
    return 'RTT $p50/$p95';
  }

  @override
  String debugVideo(int width, int height, int fps, int kbps, int target) {
    return '视频 $width×$height ${fps}fps ${kbps}kbps（目标 ${target}kbps）';
  }

  @override
  String debugLoss(int count) {
    return '丢包 $count';
  }

  @override
  String debugJitter(int milliseconds) {
    return 'jitter ${milliseconds}ms';
  }

  @override
  String debugDecoder(String name) {
    return '解码器 $name';
  }

  @override
  String debugEpoch(int epoch) {
    return 'epoch $epoch';
  }

  @override
  String get debugCopy => '复制';

  @override
  String statusDelay(int milliseconds) {
    return '${milliseconds}ms';
  }

  @override
  String get qualitySwitching => '正在切换画质';

  @override
  String get apiInvalidCredentials => '账号或密码错误';

  @override
  String get apiPasswordChangeRequired => '需要先在网页控制台修改密码';

  @override
  String get apiNotPermitted => '你的账号没有远程控制权限';

  @override
  String apiDeviceOccupied(String user) {
    return '设备正被 $user 使用';
  }

  @override
  String get apiDeviceOccupiedUnknown => '设备正被其他用户使用';

  @override
  String get apiJobActive => '设备正在执行自动化任务，请稍后再试';

  @override
  String get apiCapabilityUnsupported => '这台设备暂不支持手机端控制';

  @override
  String get apiCapacityExhausted => '当前连接数已满，请稍后再试';

  @override
  String get apiStreamTimeout => '画面启动超时，请重试';

  @override
  String get apiDeviceUnavailable => '设备未运行或已离线';

  @override
  String get apiReleased => '控制已释放';

  @override
  String get apiHoldExpired => '断开超过 90 秒，控制已自动释放';

  @override
  String get apiReconnectExhausted => '网络不稳定，重连失败，请重新连接';

  @override
  String get apiScrcpyExited => '云手机画面服务已停止，请重新连接';

  @override
  String get apiBackpressure => '网络拥塞，连接已断开，请重新连接';

  @override
  String get apiGatewayShutdown => '服务正在更新，请稍后重新连接';

  @override
  String get apiRevoked => '控制已被管理员收回';

  @override
  String apiUnknown(String code) {
    return '出错了（$code），请重试';
  }

  @override
  String get apiTlsUntrusted => '平台证书不受信任，请使用内测包重新安装';

  @override
  String get apiUnreachable => '连不上平台，请确认手机和平台在同一网络';

  @override
  String get tabDevices => '设备';

  @override
  String get tabTasks => '任务';

  @override
  String get tabInbox => '消息';

  @override
  String get tabMe => '我的';

  @override
  String get tasksEmptyBody => '脚本和 Agent 任务会显示在这里';

  @override
  String get taskActive => '进行中';

  @override
  String get taskEnded => '已结束';

  @override
  String get taskQueued => '排队';

  @override
  String get taskRunning => '运行中';

  @override
  String get taskPartial => '部分失败';

  @override
  String get taskSucceeded => '成功';

  @override
  String get taskFailed => '失败';

  @override
  String get taskCancelled => '已取消';

  @override
  String taskRunCount(int count) {
    return '运行（$count 台）';
  }

  @override
  String get taskTakeover => '接管';

  @override
  String get taskNeedsTakeover => '需要接管';

  @override
  String get inboxEmptyBody => '作业结果和公告会显示在这里';

  @override
  String get inboxEmpty => '暂无消息';

  @override
  String get inboxJobFinished => '作业已完成';

  @override
  String get inboxAgentTakeover => '需要接管';

  @override
  String get inboxAgentFinished => 'Agent 任务已完成';

  @override
  String get inboxLicenseExpiring => '授权即将到期';

  @override
  String get inboxLicenseGrace => '授权已进入宽限期';

  @override
  String get inboxLicenseExpired => '授权已过期';

  @override
  String get meEmptyBody => '账号、安全和关于会显示在这里';

  @override
  String get reloginForFeatures => '重新登录以启用新功能';

  @override
  String get placeholderTitle => '即将推出';

  @override
  String get trustFingerprintMismatch => '证书指纹不一致，已停止连接。请确认二维码来自你的平台';

  @override
  String get welcomeBody => '在手机上使用公司的云手机';

  @override
  String get scanPair => '扫码接入';

  @override
  String get addServerManually => '手动添加服务器';

  @override
  String get consentLead => '我已阅读并同意';

  @override
  String get consentAnd => '和';

  @override
  String get termsTitle => '用户协议';

  @override
  String get privacyTitle => '隐私政策';

  @override
  String get scanHint => '扫描网页控制台上的接入二维码';

  @override
  String get cameraRequired => '需要相机权限来扫码';

  @override
  String get openSettings => '去设置';

  @override
  String get notPairQr => '不是接入二维码';

  @override
  String get qrUnsupported => '二维码版本不受支持，请升级 App';

  @override
  String get qrMalformed => '二维码不完整，请重新扫描';

  @override
  String get connectVerify => '校验证书';

  @override
  String get connectLogin => '登录';

  @override
  String get connectDone => '完成';

  @override
  String get rescan => '重新扫码';

  @override
  String get goBack => '返回';

  @override
  String get nextStep => '下一步';

  @override
  String get fingerprintTitle => '核对证书指纹';

  @override
  String get fingerprintBody => '请向管理员确认以下指纹与网页控制台「系统管理 → 移动端」中显示的一致';

  @override
  String get fingerprintMatch => '一致，继续';

  @override
  String get fingerprintReject => '不一致';

  @override
  String get setNewPassword => '设置新密码';

  @override
  String get newPassword => '新密码';

  @override
  String get confirmPassword => '确认密码';

  @override
  String get firstLoginPassword => '首次登录需要设置新密码';

  @override
  String get passwordTooShort => '新密码至少 8 位';

  @override
  String get passwordMismatch => '两次输入的密码不一致';

  @override
  String get passwordUnchanged => '新密码不能与当前密码相同';

  @override
  String biometricTitle(String product) {
    return '使用 Face ID 解锁 $product？';
  }

  @override
  String get biometricEnable => '开启';

  @override
  String get biometricLater => '以后再说';

  @override
  String get biometricRequired => '管理员要求开启';

  @override
  String get apiPairingInvalid => '二维码已失效，请在网页上重新生成';

  @override
  String get apiTrustUnavailable => '平台未配置证书信息，请联系管理员';

  @override
  String get meAccount => '账号与安全';

  @override
  String get meChangePassword => '修改密码';

  @override
  String get meLoginDevices => '登录设备';

  @override
  String get meAppLock => '应用锁';

  @override
  String get meIdleLock => '闲置锁定';

  @override
  String meIdleMinutes(int minutes) {
    return '$minutes 分钟';
  }

  @override
  String get mePrefs => '偏好';

  @override
  String get meQuality => '默认画质';

  @override
  String get meNavMode => '导航模式';

  @override
  String get meNavBar => '底栏';

  @override
  String get meNavSide => '侧栏';

  @override
  String get meNavBall => '悬浮球';

  @override
  String get meNavImmersive => '沉浸';

  @override
  String get meHaptics => '震动反馈';

  @override
  String get meLanguage => '语言';

  @override
  String get meFollowSystem => '跟随系统';

  @override
  String get languageNameZh => '中文';

  @override
  String get meAppearance => '外观';

  @override
  String get meAppearanceLight => '浅色';

  @override
  String get meAppearanceDark => '深色';

  @override
  String get meSupport => '支持';

  @override
  String get meDiagnostics => '上传诊断包';

  @override
  String get meDiagnosticsNote => '备注';

  @override
  String get meDiagnosticsSend => '上传';

  @override
  String get meDiagnosticsShare => '分享';

  @override
  String get meDiagnosticsSent => '诊断包已上传';

  @override
  String get meDiagnosticsTooBig => '诊断包超过 5 MB，请联系管理员';

  @override
  String get meContact => '联系支持';

  @override
  String get meContactBody => '请联系管理员';

  @override
  String get meAbout => '关于';

  @override
  String get meServers => '服务器';

  @override
  String get meAddServer => '添加服务器';

  @override
  String get meAdmin => '管理概览';

  @override
  String get adminInstances => '实例';

  @override
  String get adminMobile => '移动端设备';

  @override
  String get adminForceRelease => '强制释放';

  @override
  String get adminForceBody => '强制释放该会话？对方会立刻断开。';

  @override
  String get compatiblePlatform => '平台版本较旧，部分功能不可用';

  @override
  String get meThisDevice => '本机';

  @override
  String get meRevoke => '吊销';

  @override
  String get meNoDevices => '没有其他登录设备';

  @override
  String get meDeleteServer => '正在使用的服务器不能删除';

  @override
  String get mePlatformVersion => '平台版本';

  @override
  String get meLicense => '授权';

  @override
  String get meCheckUpdate => '检查更新';

  @override
  String get meUpToDate => '已是最新版本';

  @override
  String get meOpenSource => '开源许可';

  @override
  String get mePasswordChanged => '密码已更新';

  @override
  String get meCrashTitle => '上次异常退出';

  @override
  String get meCrashBody => '是否上传诊断包';

  @override
  String get meCrashUpload => '上传';

  @override
  String get meCrashSkip => '以后再说';

  @override
  String get lockUnlock => '解锁';

  @override
  String get lockReason => '解锁以继续使用云手机';

  @override
  String get screenCaptured => '录屏时隐藏画面';

  @override
  String forceUpdateTitle(String version) {
    return '需要更新到 $version 才能继续使用';
  }

  @override
  String get forceUpdateAction => '更新';

  @override
  String get forceUpdateTestFlight => '前往 TestFlight';

  @override
  String get updateChecksumFailed => '更新包校验失败，请重试';

  @override
  String get filterAll => '全部';

  @override
  String get filterIdle => '空闲';

  @override
  String get filterMine => '我的';

  @override
  String get filterElsewhere => '其他终端';

  @override
  String get filterBusy => '使用中';

  @override
  String get filterStopped => '未运行';

  @override
  String get filterOffline => '离线';

  @override
  String get filterEmpty => '没有符合条件的设备';

  @override
  String get filterClear => '清除筛选';

  @override
  String get groupAll => '全部分组';

  @override
  String get pinDevice => '收藏';

  @override
  String get unpinDevice => '取消收藏';

  @override
  String get renameDevice => '设置别名';

  @override
  String get saveAlias => '保存';

  @override
  String get detailConnect => '连接';

  @override
  String get detailResume => '继续使用';

  @override
  String detailInUse(String user) {
    return '$user 使用中';
  }

  @override
  String get detailQuick => '快捷操作';

  @override
  String get detailInstall => '安装应用';

  @override
  String get detailUpload => '上传文件';

  @override
  String get detailApps => '应用管理';

  @override
  String get detailReboot => '重启';

  @override
  String get detailInfo => '信息';

  @override
  String get detailAndroid => 'Android 版本';

  @override
  String get detailSpec => '规格';

  @override
  String get detailResolution => '分辨率';

  @override
  String get detailGroups => '分组';

  @override
  String get detailInstance => '实例 ID';

  @override
  String get detailUptime => '运行时长';

  @override
  String get detailSession => '会话';

  @override
  String get detailRelease => '释放';

  @override
  String get detailMissing => '—';

  @override
  String get connectCaption => '局域网 · 自动画质';

  @override
  String get coachNav => '底栏是云手机的导航键';

  @override
  String get coachTools => '更多工具在这里';

  @override
  String get coachStatus => '点屏幕顶部显示状态';

  @override
  String get coachSkip => '跳过';

  @override
  String get coachNext => '下一步';

  @override
  String deviceCount(int count) {
    return '$count 台';
  }

  @override
  String get viewCards => '卡片视图';

  @override
  String get viewGrid => '网格视图';

  @override
  String get sectionPinned => '收藏';

  @override
  String get sectionAllDevices => '全部设备';

  @override
  String get deviceDetails => '查看详情';

  @override
  String deviceLastUsed(String when) {
    return '上次使用 $when';
  }

  @override
  String get timeJustNow => '刚刚';

  @override
  String timeMinutesAgo(int minutes) {
    return '$minutes 分钟前';
  }

  @override
  String timeYesterday(String time) {
    return '昨天 $time';
  }

  @override
  String timeMonthDay(int month, int day) {
    return '$month月$day日';
  }

  @override
  String get filterGroup => '分组';

  @override
  String get reloginAction => '重新登录';

  @override
  String get reloginBody => '当前登录来自旧版本，工具、任务和管理功能未开启';

  @override
  String get deviceReleaseMine => '释放';

  @override
  String get loginTitle => '登录';

  @override
  String get loginSubtitle => '使用公司平台的账号';

  @override
  String get loginForgot => '忘记密码请联系管理员重置';

  @override
  String get loginOtherServer => '接入其他服务器';

  @override
  String get meTitle => '我的';

  @override
  String get meSwitchServer => '切换';

  @override
  String get meAdminSummary => '授权、容量与活跃会话';

  @override
  String get toolCopied => '已复制';

  @override
  String get apiBadResponse => '服务器返回的数据无法识别，请确认平台版本';

  @override
  String biometricTitleAndroid(String product) {
    return '使用指纹解锁 $product？';
  }

  @override
  String get coachDone => '知道了';

  @override
  String coachStep(int step, int total) {
    return '$step/$total';
  }

  @override
  String get moreDisconnectHint => '保留控制 90 秒';

  @override
  String get toolQuality => '画质';

  @override
  String get connectBackToList => '返回设备列表';

  @override
  String get toolInstalling => '安装中…';

  @override
  String get toolInstalled => '安装完成';

  @override
  String toolFailed(String reason) {
    return '失败：$reason';
  }

  @override
  String get toolRebooting => '云手机正在重启，约 1 分钟后再连接';

  @override
  String jobStarted(int count) {
    return '已在 $count 台设备上开始运行';
  }

  @override
  String get inboxToday => '今天';

  @override
  String get inboxYesterday => '昨天';

  @override
  String get inboxEarlier => '更早';

  @override
  String get adminLicense => '授权';

  @override
  String get adminCapacity => '宿主容量';

  @override
  String get adminSessions => '活跃会话';

  @override
  String get adminNoSessions => '当前没有人在使用设备';

  @override
  String get adminCpu => 'CPU';

  @override
  String get adminMemory => '内存';

  @override
  String get adminDisk => '磁盘';

  @override
  String adminCores(String used, String total) {
    return '$used / $total 核';
  }

  @override
  String adminGb(String used, String total) {
    return '$used / $total GB';
  }

  @override
  String adminCount(int used, int total) {
    return '$used / $total';
  }

  @override
  String adminExpires(String date) {
    return '$date 到期';
  }

  @override
  String get adminNoExpiry => '永久有效';

  @override
  String get adminEditionStandard => '标准版';

  @override
  String get adminEditionProfessional => '专业版';

  @override
  String get adminEditionEnterprise => '企业版';

  @override
  String get adminUnlicensed => '未导入授权';

  @override
  String get adminStateValid => '有效';

  @override
  String get adminStateExpiring => '即将到期';

  @override
  String get adminStateGrace => '宽限期';

  @override
  String get adminStateExpired => '已过期';

  @override
  String get adminStateInvalid => '授权无效';

  @override
  String adminSessionYou(String duration) {
    return '你 · $duration';
  }

  @override
  String adminSessionOther(String duration) {
    return '其他用户 · $duration';
  }

  @override
  String adminMinutes(int minutes) {
    return '$minutes 分钟';
  }

  @override
  String adminHours(int hours, int minutes) {
    return '$hours 小时 $minutes 分';
  }

  @override
  String get adminReleased => '已释放';

  @override
  String get taskNew => '新建';

  @override
  String get taskNewScript => '运行脚本';

  @override
  String get taskNewAgent => 'Agent 任务';

  @override
  String get taskEmptyActive => '没有进行中的任务';

  @override
  String get taskEmptyEnded => '还没有已结束的任务';

  @override
  String taskDevices(int count) {
    return '$count 台设备';
  }

  @override
  String taskOkCount(int count) {
    return '$count 成功';
  }

  @override
  String taskFailedCount(int count) {
    return '$count 失败';
  }

  @override
  String taskCancelledCount(int count) {
    return '$count 已取消';
  }

  @override
  String taskPendingCount(int count) {
    return '$count 等待中';
  }

  @override
  String taskRunningCount(int count) {
    return '$count 运行中';
  }

  @override
  String get taskScriptJob => '脚本作业';

  @override
  String get taskBudgetExhausted => '预算耗尽';

  @override
  String get jobActionInstall => '安装应用';

  @override
  String get jobActionUninstall => '卸载应用';

  @override
  String get jobActionLaunch => '启动应用';

  @override
  String get jobActionStop => '停止应用';

  @override
  String get jobActionFilePush => '推送文件';

  @override
  String get jobActionSettings => '修改设置';

  @override
  String get jobActionScreenshot => '截图';

  @override
  String get jobActionReboot => '重启设备';

  @override
  String get jobDevices => '设备';

  @override
  String get jobCancel => '取消作业';

  @override
  String get jobCancelTitle => '取消这个作业？';

  @override
  String get jobCancelBody => '还没开始的设备不再运行，正在运行的会在当前步骤结束后停止';

  @override
  String get jobCancelDone => '已取消作业';

  @override
  String jobStartedAt(String time) {
    return '开始于 $time';
  }

  @override
  String get jobNotStarted => '未开始';

  @override
  String get jobLoadFailed => '作业读取失败';

  @override
  String durationSeconds(int seconds) {
    return '$seconds 秒';
  }

  @override
  String durationMinutes(int minutes, int seconds) {
    return '$minutes 分 $seconds 秒';
  }

  @override
  String get taskErrDeviceBusy => '设备正被人使用';

  @override
  String get taskErrLeaseTimeout => '等待设备超时';

  @override
  String get taskErrForbidden => '没有权限';

  @override
  String get taskErrUnsupported => '设备不支持这个操作';

  @override
  String get taskErrTimeout => '执行超时';

  @override
  String get taskErrStepFailed => '有步骤失败';

  @override
  String get runStepScript => '选择脚本';

  @override
  String get runStepDevices => '选择设备';

  @override
  String get runSearchScripts => '搜索脚本';

  @override
  String get runNoScripts => '还没有已发布的脚本';

  @override
  String get runNoScriptsBody => '在网页控制台创建并发布脚本后会出现在这里';

  @override
  String get runNext => '下一步';

  @override
  String get runSelectAll => '全选';

  @override
  String get runClearAll => '全不选';

  @override
  String get runNoDevices => '没有空闲的设备';

  @override
  String scriptVersion(int version) {
    return 'v$version';
  }

  @override
  String get agentGoalLabel => '想让它做什么？';

  @override
  String get agentGoalHint => '打开设置，把语言改成英文';

  @override
  String get agentPickDevice => '在哪台设备上';

  @override
  String get agentModel => '模型';

  @override
  String get agentStart => '开始';

  @override
  String get agentNoModels => '管理员还没有配置 Agent 模型，或平台版本过旧';

  @override
  String get agentStarted => 'Agent 已开始';

  @override
  String get agentSteps => '步骤';

  @override
  String get agentNoSteps => 'Agent 还没有开始操作';

  @override
  String get agentCancel => '停止任务';

  @override
  String get agentCancelTitle => '停止这个 Agent 任务？';

  @override
  String get agentCancelBody => 'Agent 会在当前步骤结束后停止';

  @override
  String get agentCancelConfirm => '停止';

  @override
  String agentTokens(int count) {
    return '$count tokens';
  }

  @override
  String get agentLoadFailed => 'Agent 任务读取失败';

  @override
  String get durationUnderSecond => '不到 1 秒';

  @override
  String toolClearBody(String name) {
    return '清除 $name 的数据？此操作不可撤销';
  }

  @override
  String get screenshotShare => '分享截图';

  @override
  String updateNewVersion(String version) {
    return '新版本 $version';
  }

  @override
  String updateAvailableTitle(String version) {
    return '发现新版本 $version';
  }

  @override
  String get updateLater => '以后再说';

  @override
  String get agentThinking => '思考';

  @override
  String get lockFailed => '没有通过验证，请再试一次';

  @override
  String get lockLockedOut => '尝试次数过多，请稍后再试或退出登录';

  @override
  String get lockNotSetUp => '这台手机没有设置锁屏密码或指纹，无法使用应用锁';

  @override
  String get lockUnavailable => '无法调起系统验证，可以先退出登录';

  @override
  String get meLanguageChinese => '中文';

  @override
  String get meLanguageEnglish => 'English';
}
