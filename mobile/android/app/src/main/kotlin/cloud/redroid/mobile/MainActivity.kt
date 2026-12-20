package cloud.redroid.mobile

import android.os.Build
import android.view.WindowManager
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.EventChannel
import io.flutter.plugin.common.MethodChannel

// FlutterFragmentActivity, not FlutterActivity: local_auth shows the system
// biometric prompt only from a FragmentActivity (LocalAuthPlugin refuses
// otherwise), and the app lock then had no way to unlock.
class MainActivity : FlutterFragmentActivity() {
    private val capture = CaptureRelay(this)
    private val wifi by lazy { LowLatencyWifi(this) }

    override fun onStart() {
        super.onStart()
        capture.start()
    }

    override fun onStop() {
        capture.stop()
        super.onStop()
    }

    override fun onDestroy() {
        wifi.release()
        super.onDestroy()
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "rc/low_latency_wifi")
            .setMethodCallHandler(wifi)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "cloud.redroid.mobile/device")
            .setMethodCallHandler { call, result ->
                if (call.method == "deviceName" || call.method == "deviceModel") {
                    result.success(Build.MODEL ?: "Android")
                } else if (call.method == "reportFullyDrawn") {
                    reportFullyDrawn()
                    result.success(null)
                } else {
                    result.notImplemented()
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "rc/secure_screen")
            .setMethodCallHandler { call, result ->
                if (call.method == "setSecure") {
                    val on = call.arguments as? Boolean ?: false
                    if (on) {
                        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    } else {
                        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
                    }
                    result.success(null)
                } else {
                    result.notImplemented()
                }
            }
        EventChannel(flutterEngine.dartExecutor.binaryMessenger, "rc/secure_screen/events")
            .setStreamHandler(capture)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "rc/installer")
            .setMethodCallHandler { call, result ->
                if (call.method != "installApk") {
                    result.notImplemented()
                    return@setMethodCallHandler
                }
                val path = call.argument<String>("path")
                if (path.isNullOrEmpty()) {
                    result.error("path", "missing apk path", null)
                    return@setMethodCallHandler
                }
                val file = java.io.File(path)
                val uri = androidx.core.content.FileProvider.getUriForFile(
                    this,
                    "$packageName.fileprovider",
                    file
                )
                val intent = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
                    setDataAndType(uri, "application/vnd.android.package-archive")
                    addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                startActivity(intent)
                result.success(null)
            }
    }
}
