package com.happyregalo.paqueteria

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreSettings
import com.google.firebase.firestore.MemoryCacheSettings
import com.google.firebase.functions.FirebaseFunctions

object PakayFirebase {
    private val commercial by lazy { !BuildConfig.DEBUG && BuildConfig.PAKAY_COMMERCIAL_PROJECT_ID.isNotBlank() }
    private val hostedProjectId get() = if (commercial) BuildConfig.PAKAY_COMMERCIAL_PROJECT_ID else BuildConfig.PAKAY_TEST_PROJECT_ID
    val paidLicenseField: String get() = if (commercial) "paidUntil" else "testPaidUntil"
    val privacyUrl: String get() = if (BuildConfig.DEBUG) "http://${BuildConfig.PAKAY_EMULATOR_HOST}:5000/privacidad.html"
        else "https://$hostedProjectId.web.app/privacidad.html"
    lateinit var auth: FirebaseAuth
        private set
    lateinit var db: FirebaseFirestore
        private set
    lateinit var functions: FirebaseFunctions
        private set

    fun configure(context: Context): Boolean {
        if (::auth.isInitialized) return true
        val app = if (BuildConfig.DEBUG) {
            val options = FirebaseOptions.Builder()
                .setProjectId("demo-pakay")
                .setApplicationId("1:123456789:android:1a2b3c4d5e6f")
                // Functions validates the API key format before calling the local emulator.
                .setApiKey("AIzaSy" + "0".repeat(33))
                .build()
            FirebaseApp.initializeApp(context, options, "pakay-local")
        } else {
            val configured = FirebaseApp.initializeApp(context) ?: return false
            val allowed = hostedProjectId
            if (allowed.isBlank() || allowed == "pakay-e8893" || configured.options.projectId != allowed) return false
            configured
        }
        auth = FirebaseAuth.getInstance(app)
        db = FirebaseFirestore.getInstance(app)
        functions = FirebaseFunctions.getInstance(app, "europe-west1")
        db.firestoreSettings = FirebaseFirestoreSettings.Builder()
            .setLocalCacheSettings(MemoryCacheSettings.newBuilder().build())
            .build()
        if (BuildConfig.DEBUG) {
            val host = BuildConfig.PAKAY_EMULATOR_HOST
            auth.useEmulator(host, 9099)
            db.useEmulator(host, 8080)
            functions.useEmulator(host, 5001)
        }
        return true
    }
}
