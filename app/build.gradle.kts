import groovy.json.JsonSlurper

plugins {
    id("com.google.gms.google-services") apply false
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.devtools.ksp")
}

val firebaseConfig = file("google-services.json")
if (firebaseConfig.isFile) apply(plugin = "com.google.gms.google-services")

val emulatorHost = providers.gradleProperty("pakayEmulatorHost").orElse("10.0.2.2").get()
require(emulatorHost in setOf("10.0.2.2", "127.0.0.1", "localhost")) {
    "Use the Android emulator or adb reverse for the PAKAY Firebase emulators."
}
val testProjectId = providers.gradleProperty("pakayTestProjectId").orElse("").get()
val commercialProjectId = providers.gradleProperty("pakayCommercialProjectId").orElse("").get()
val hostedProjectId = commercialProjectId.ifBlank { testProjectId }
require(listOf(testProjectId, commercialProjectId).filter(String::isNotEmpty).all {
    it.matches(Regex("[a-z][a-z0-9-]{4,29}")) && it != "pakay-e8893" && !it.startsWith("demo-")
} && (commercialProjectId.isBlank() || commercialProjectId != testProjectId)) {
    "Use independent Firebase project IDs for commercial and test builds."
}

val releaseKeystore = providers.environmentVariable("PAKAY_COMERCIAL_KEYSTORE_PATH").orNull
val releaseStorePassword = providers.environmentVariable("PAKAY_COMERCIAL_STORE_PASSWORD").orNull
val releaseKeyAlias = providers.environmentVariable("PAKAY_COMERCIAL_KEY_ALIAS").orNull
val releaseKeyPassword = providers.environmentVariable("PAKAY_COMERCIAL_KEY_PASSWORD").orNull
val signingValues = listOf(releaseKeystore, releaseStorePassword, releaseKeyAlias, releaseKeyPassword)
val signRelease = signingValues.any { !it.isNullOrBlank() }
if (signRelease) {
    require(signingValues.none { it.isNullOrBlank() } && file(requireNotNull(releaseKeystore)).isFile) {
        "Set all four PAKAY_COMERCIAL signing variables and provide the commercial keystore."
    }
    require(hostedProjectId.isNotBlank() && firebaseConfig.isFile) {
        "Provide the Firebase configuration and project ID for the independent commercial app."
    }
    val config = JsonSlurper().parse(firebaseConfig) as? Map<*, *>
    val projectInfo = config?.get("project_info") as? Map<*, *>
    require(projectInfo?.get("project_id") == hostedProjectId) {
        "The Firebase configuration must match the independent commercial project."
    }
}

android {
    namespace = "com.happyregalo.paqueteria"
    compileSdk = 36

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
        targetSdk = 36
        versionCode = 4
        versionName = "2.0-comercial"
        buildConfigField("String", "PAKAY_EMULATOR_HOST", "\"$emulatorHost\"")
        buildConfigField("String", "PAKAY_TEST_PROJECT_ID", "\"$testProjectId\"")
        buildConfigField("String", "PAKAY_COMMERCIAL_PROJECT_ID", "\"$commercialProjectId\"")
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }

    signingConfigs {
        if (signRelease) create("commercial") {
            storeFile = file(requireNotNull(releaseKeystore))
            storePassword = releaseStorePassword
            keyAlias = releaseKeyAlias
            keyPassword = releaseKeyPassword
        }
    }

    buildTypes {
        getByName("debug") {
            applicationIdSuffix = ".debug"
        }
        getByName("release") {
            signingConfig = signingConfigs.findByName("commercial")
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
