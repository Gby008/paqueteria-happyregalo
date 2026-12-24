plugins {
    id("com.google.gms.google-services") apply false
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

if (file("google-services.json").isFile) apply(plugin = "com.google.gms.google-services")

val emulatorHost = providers.gradleProperty("pakayEmulatorHost").orElse("10.0.2.2").get()
require(emulatorHost in setOf("10.0.2.2", "127.0.0.1", "localhost")) {
    "Use the Android emulator or adb reverse for the PAKAY Firebase emulators."
}
val testProjectId = providers.gradleProperty("pakayTestProjectId").orElse("").get()
require(testProjectId.isEmpty() || (testProjectId.matches(Regex("[a-z][a-z0-9-]{4,29}")) && testProjectId != "pakay-e8893"))

android {
    namespace = "com.happyregalo.paqueteria"
    compileSdk = 35

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    defaultConfig {
        applicationId = "com.happyregalo.paqueteria.comercial"
        minSdk = 26
        targetSdk = 35
        versionCode = 4
        versionName = "2.0-comercial"
        buildConfigField("String", "PAKAY_EMULATOR_HOST", "\"$emulatorHost\"")
        buildConfigField("String", "PAKAY_TEST_PROJECT_ID", "\"$testProjectId\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
        }
    }
}

dependencies {
    implementation("com.google.guava:guava:33.3.1-android")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-functions")
    implementation("com.google.firebase:firebase-firestore")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-tooling-preview")
    debugImplementation("androidx.compose.ui:ui-tooling")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")
    implementation("androidx.camera:camera-core:1.4.1")
    implementation("androidx.camera:camera-camera2:1.4.1")
    implementation("androidx.camera:camera-lifecycle:1.4.1")
    implementation("androidx.camera:camera-view:1.4.1")
    implementation("com.google.mlkit:barcode-scanning:17.3.0")
    implementation("com.google.mlkit:text-recognition:16.0.1")
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    ksp("androidx.room:room-compiler:2.6.1")
}
