package cloud.redroid.mobile

import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel

/**
 * Serves `rc/low_latency_wifi`: holds a Wi-Fi lock while the control page is
 * up, so power save does not park the radio between beacons (LAN: ICMP p95
 * 93 ms without it, MC-T6-fix-4).
 *
 * LOW_LATENCY exists from API 29 and is honoured only while the App is in the
 * foreground with the screen on - the platform drops it by itself otherwise,
 * so onStop needs no handling. Older systems get HIGH_PERF, which only keeps
 * the radio from being turned off. Not reference counted: acquire and release
 * are idempotent, and a page that is rebuilt cannot leak a count.
 */
class LowLatencyWifi(context: Context) : MethodChannel.MethodCallHandler {
    private val lock: WifiManager.WifiLock? =
        (context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager)
            ?.createWifiLock(mode(), "redroid:control")
            ?.apply { setReferenceCounted(false) }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "acquire" -> {
                lock?.acquire()
                result.success(null)
            }
            "release" -> {
                release()
                result.success(null)
            }
            else -> result.notImplemented()
        }
    }

    fun release() {
        if (lock?.isHeld == true) lock.release()
    }

    private companion object {
        @Suppress("DEPRECATION")
        fun mode(): Int =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
    }
}
