package com.happyregalo.paqueteria

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat

class ReaderCheckActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme(colorScheme = pakayColors()) { ReaderCheck() } }
    }

    private enum class Check(val label: String, val expected: String) {
        BARCODE("Código con cámara", "73156248"),
        SCREEN("Número con OCR", "85261743"),
        NAME("Nombre con OCR", "NOMBRE DE PRUEBA"),
        KEYBOARD("Lector externo", "73156248"),
    }

    @Composable
    private fun ReaderCheck() {
        var current by remember { mutableStateOf<Check?>(null) }
        var pending by remember { mutableStateOf<Check?>(null) }
        var status by remember { mutableStateOf("") }
        val readings = remember { mutableStateMapOf<Check, String>() }
        val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) current = pending
            else status = "Acepta el permiso de cámara para hacer esta prueba."
            pending = null
        }
        fun start(check: Check) {
            status = ""
            if (check == Check.KEYBOARD ||
                ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
            ) {
                current = check
            } else {
                pending = check
                permission.launch(Manifest.permission.CAMERA)
            }
        }
        fun record(check: Check, value: String) {
            readings[check] = value.trim()
            current = null
        }
        BackHandler(enabled = current != null) { current = null }

        Surface(Modifier.fillMaxSize()) {
            when (val check = current) {
                null -> Column(
                    Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(24.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text("Prueba de lector", style = MaterialTheme.typography.headlineSmall)
                    Text("Usa la etiqueta de pruebas que acompaña al APK.")
                    Check.entries.forEach { option ->
                        Button({ start(option) }, Modifier.fillMaxWidth()) { Text(option.label) }
                        readings[option]?.let { value ->
                            Text(
                                if (value.equals(option.expected, ignoreCase = true)) "${option.label} correcto"
                                else "${option.label} con lectura distinta",
                                style = MaterialTheme.typography.labelLarge,
                            )
                            Text(value)
                        }
                    }
                    if (readings.isNotEmpty()) OutlinedButton({
                        val report = buildString {
                            appendLine("PAKAY · ${Build.MODEL} · Android ${Build.VERSION.RELEASE}")
                            Check.entries.forEach { option ->
                                val value = readings[option]
                                val outcome = when {
                                    value == null -> "pendiente"
                                    value.equals(option.expected, ignoreCase = true) -> "correcto"
                                    else -> "lectura distinta"
                                }
                                appendLine("${option.label} · $outcome" + if (value == null) "" else " · $value")
                            }
                        }
                        val clipboard = getSystemService(ClipboardManager::class.java)
                        if (clipboard != null) {
                            clipboard.setPrimaryClip(ClipData.newPlainText("Pruebas PAKAY", report))
                            status = "Resultados copiados."
                        } else status = "No se pudo copiar el resultado."
                    }) { Text("Copiar resultados") }
                    if (status.isNotBlank()) Text(status)
                }
                Check.KEYBOARD -> ScanByKeyboard { value -> record(check, value) }
                else -> Scanner(ocr = check != Check.BARCODE, nameOcr = check == Check.NAME) { value ->
                    record(check, value)
                }
            }
        }
    }

    @Composable
    private fun ScanByKeyboard(onRead: (String) -> Unit) {
        val focus = remember { FocusRequester() }
        var code by remember { mutableStateOf("") }
        val submit = { if (code.isNotBlank()) onRead(code) }
        Column(
            Modifier.fillMaxSize().systemBarsPadding().padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("Lector externo", style = MaterialTheme.typography.headlineSmall)
            Text("Escanea el código de barras con el lector conectado al móvil. El lector debe enviar Enter al terminar.")
            OutlinedTextField(
                code, { code = it },
                modifier = Modifier.fillMaxWidth().focusRequester(focus).submitOnEnter(submit),
                label = { Text("Código del lector") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { submit() }),
            )
        }
        LaunchedEffect(Unit) { focus.requestFocus() }
    }
}
