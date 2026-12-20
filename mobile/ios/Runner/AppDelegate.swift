import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  private let secureCapture = SecureCaptureRelay()

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    RCInstallTextInputFrameFix()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    RCInstallTextInputFrameFix()
    RCRegisterLoginTextField(engineBridge.pluginRegistry)
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    let channel = FlutterMethodChannel(
      name: "cloud.redroid.mobile/device",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    channel.setMethodCallHandler { call, result in
      if call.method == "deviceName" {
        result(UIDevice.current.name)
      } else if call.method == "deviceModel" {
        // Hardware identifier (e.g. iPhone14,5), not the user-chosen name.
        var info = utsname()
        uname(&info)
        let machine = withUnsafeBytes(of: &info.machine) { raw in
          String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
        result(machine)
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
    let secure = FlutterMethodChannel(
      name: "rc/secure_screen",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    secure.setMethodCallHandler { call, result in
      if call.method == "setSecure" {
        result(nil)
      } else {
        result(FlutterMethodNotImplemented)
      }
    }
    let events = FlutterEventChannel(
      name: "rc/secure_screen/events",
      binaryMessenger: engineBridge.applicationRegistrar.messenger()
    )
    events.setStreamHandler(secureCapture)
  }
}

final class SecureCaptureRelay: NSObject, FlutterStreamHandler {
  private var sink: FlutterEventSink?

  func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? {
    sink = events
    NotificationCenter.default.addObserver(
      self,
      selector: #selector(capturedChanged),
      name: UIScreen.capturedDidChangeNotification,
      object: nil
    )
    events(UIScreen.main.isCaptured)
    return nil
  }

  func onCancel(withArguments arguments: Any?) -> FlutterError? {
    NotificationCenter.default.removeObserver(self)
    sink = nil
    return nil
  }

  @objc private func capturedChanged() {
    sink?(UIScreen.main.isCaptured)
  }
}
