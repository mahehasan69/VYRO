plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
val tiazenTalkWebUrl = providers.gradleProperty("TIAZENTALK_WEB_URL")
    .orElse("https://tiazentalk-staging-preview.vyro-staging.pages.dev/login").get()
val vyroApiBaseUrl = providers.gradleProperty("VYRO_API_BASE_URL")
    .orElse("https://vyro-api-staging.mahehassan69.workers.dev").get()
android {
    namespace = "online.vyro.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "online.vyro.app"
        minSdk = 26
        targetSdk = 35
        versionCode = providers.gradleProperty("TIAZENTALK_VERSION_CODE").orElse("2").get().toInt()
        versionName = "2.1.0"
        buildConfigField("String", "TIAZENTALK_WEB_URL", "\"$tiazenTalkWebUrl\"")
        // Retained for the legacy API client while the WebView uses the shared web app.
        buildConfigField("String", "VYRO_API_BASE_URL", "\"$vyroApiBaseUrl\"")
    }
    signingConfigs {
        create("release") {
            storeFile = file(System.getenv("TIAZENTALK_KEYSTORE_FILE") ?: "missing-release-key.jks")
            storePassword = System.getenv("TIAZENTALK_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("TIAZENTALK_KEY_ALIAS")
            keyPassword = System.getenv("TIAZENTALK_KEY_PASSWORD")
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = false
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    debugImplementation("androidx.compose.ui:ui-tooling")
}
