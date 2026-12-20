package cloud.redroid.mobile

import android.app.Activity
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import io.flutter.plugin.common.EventChannel
import java.util.function.Consumer

/**
 * Feeds `rc/secure_screen/events`: true while the screen is being recorded
 * (API 35 recording callback) and for [SCREENSHOT_HOLD_MS] after a screenshot
 * (API 34 capture callback). Older systems have neither callback and only
 * ever report false.
 *
 * Both callbacks are registered between onStart and onStop, as the platform
 * requires; the Dart side subscribes only while the policy asks for it.
 */
class CaptureRelay(private val activity: Activity) : EventChannel.StreamHandler {
    private val main = Handler(Looper.getMainLooper())
    private var sink: EventChannel.EventSink? = null
    private var started = false
    private var recording = false
    private var screenshot = false
    private var reported: Boolean? = null

    private val clearScreenshot = Runnable {
        screenshot = false
        emit()
    }

    private val screenshotCallback: Any? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            Activity.ScreenCaptureCallback {
                main.post {
                    screenshot = true
                    main.removeCallbacks(clearScreenshot)
                    main.postDelayed(clearScreenshot, SCREENSHOT_HOLD_MS)
                    emit()
                }
            }
        } else {
            null
        }

    private val recordingCallback: Any? =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            Consumer<Int> { state ->
                main.post {
                    recording = state == WindowManager.SCREEN_RECORDING_STATE_VISIBLE
                    emit()
                }
            }
        } else {
            null
        }

    fun start() {
        if (started) return
        started = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            activity.registerScreenCaptureCallback(
                activity.mainExecutor,
                screenshotCallback as Activity.ScreenCaptureCallback,
            )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            @Suppress("UNCHECKED_CAST")
            val initial = activity.windowManager.addScreenRecordingCallback(
                activity.mainExecutor,
                recordingCallback as Consumer<Int>,
            )
            recording = initial == WindowManager.SCREEN_RECORDING_STATE_VISIBLE
        }
        emit()
    }

    fun stop() {
        if (!started) return
        started = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            activity.unregisterScreenCaptureCallback(
                screenshotCallback as Activity.ScreenCaptureCallback,
            )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            @Suppress("UNCHECKED_CAST")
            activity.windowManager.removeScreenRecordingCallback(
                recordingCallback as Consumer<Int>,
            )
        }
    }

    override fun onListen(arguments: Any?, events: EventChannel.EventSink?) {
        sink = events
        reported = null
        emit()
    }

    override fun onCancel(arguments: Any?) {
        sink = null
    }

    private fun emit() {
        val captured = recording || screenshot
        if (reported == captured) return
        val target = sink ?: return
        reported = captured
        target.success(captured)
    }

    private companion object {
        const val SCREENSHOT_HOLD_MS = 3000L
    }
}
