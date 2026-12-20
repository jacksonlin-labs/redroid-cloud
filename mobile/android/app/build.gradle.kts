import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "cloud.redroid.mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "cloud.redroid.mobile"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = 29
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    // Public releases are signed with the release key, whose properties file
    // (storeFile, storePassword, keyAlias, keyPassword) lives outside the
    // repository: RC_ANDROID_SIGNING=<path> tool/build-apk.sh --public.
    // Without it a release build is debug-signed (LAN and local builds).
    val releaseSigning = System.getenv("RC_ANDROID_SIGNING")?.takeIf { it.isNotBlank() }?.let { path ->
        val file = file(path)
        require(file.isFile) { "RC_ANDROID_SIGNING points to a missing file: $path" }
        Properties().apply { file.inputStream().use { load(it) } }
    }
    signingConfigs {
        if (releaseSigning != null) {
            create("release") {
                storeFile = file(releaseSigning.getProperty("storeFile"))
                storePassword = releaseSigning.getProperty("storePassword")
                keyAlias = releaseSigning.getProperty("keyAlias")
                keyPassword = releaseSigning.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName(if (releaseSigning != null) "release" else "debug")
            // One arm64 APK whose versionCode is the pubspec build (tool/build-apk.sh).
            // --target-platform only trims Flutter's own libs; plugin .so files
            // (WebRTC, ML Kit) need this filter.
            ndk {
                abiFilters.clear()
                abiFilters += "arm64-v8a"
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
