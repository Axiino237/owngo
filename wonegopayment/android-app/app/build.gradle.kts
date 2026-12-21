import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

fun loadEnvProps(): Properties {
    val props = Properties()
    val envFile = rootProject.file(".env")
    if (envFile.exists()) {
        envFile.readLines().forEach { line ->
            val trimmed = line.trim()
            if (trimmed.isNotEmpty() && !trimmed.startsWith("#") && trimmed.contains("=")) {
                val idx = trimmed.indexOf("=")
                val key = trimmed.substring(0, idx).trim()
                val value = trimmed.substring(idx + 1).trim().trim('"', '\'')
                props.setProperty(key, value)
            }
        }
    }
    return props
}

val envProps = loadEnvProps()
val backendBaseUrl = envProps.getProperty("BACKEND_BASE_URL", "http://10.0.2.2:4000")
val fallbackUpiVpa = envProps.getProperty("FALLBACK_UPI_VPA", "owngo@icici")
val fallbackMerchantName = envProps.getProperty("FALLBACK_MERCHANT_NAME", "Owngo Wallet")

android {
    namespace = "com.owngo.wonegopayment"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.owngo.wonegopayment"
        minSdk = 26
        targetSdk = 34
        versionCode = 16
        versionName = "2.9.5"

        buildConfigField("String", "BACKEND_BASE_URL", "\"$backendBaseUrl\"")
        buildConfigField("String", "FALLBACK_UPI_VPA", "\"$fallbackUpiVpa\"")
        buildConfigField("String", "FALLBACK_MERCHANT_NAME", "\"$fallbackMerchantName\"")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        buildConfig = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")

    // Coroutines & Networking
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.code.gson:gson:2.11.0")

    // Razorpay QR Image Loader (Coil) & Offline UPI QR Generator (ZXing)
    implementation("io.coil-kt:coil:2.7.0")
    implementation("com.google.zxing:core:3.5.3")
}
