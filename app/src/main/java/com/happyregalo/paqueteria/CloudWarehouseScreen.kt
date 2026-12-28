package com.happyregalo.paqueteria

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts

internal fun Modifier.submitOnEnter(submit: () -> Unit) = onPreviewKeyEvent { event ->
    if (event.key != Key.Enter && event.key != Key.NumPadEnter) return@onPreviewKeyEvent false
    if (event.type == KeyEventType.KeyUp) submit()
    true
}

@Composable
fun CloudWarehouseScreen(establishment: String, establishmentName: String, back: () -> Unit, logout: () -> Unit) {
    val warehouse = remember(establishment) { CloudWarehouse(establishment) }
    var screen by remember { mutableStateOf("home") }
    var packages by remember { mutableStateOf<List<Map<*, *>>>(emptyList()) }
    var cfg by remember { mutableStateOf(warehouse.config(null)) }
    var draft by remember { mutableStateOf(cfg) }
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var online by remember { mutableStateOf(false) }
    var inventoryAccessDenied by remember { mutableStateOf(false) }
    var licenseConfirmed by remember { mutableStateOf(false) }
    var suspended by remember { mutableStateOf(false) }
    var expiry by remember { mutableStateOf<Long?>(null) }
    var paidUntil by remember { mutableStateOf<Long?>(null) }
    var pilot by remember { mutableStateOf(false) }
    var start by remember { mutableStateOf<Long?>(null) }
    var clock by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { clock = System.currentTimeMillis(); kotlinx.coroutines.delay(1000) } }
    val licenseEnd = maxOf(
        if (start?.let { it <= clock } == true) expiry ?: 0L else 0L,
        paidUntil ?: 0L,
    )
    val licensed = licenseConfirmed && licenseEnd > clock
    DisposableEffect(establishment) {
        val listener = PakayFirebase.db.collection("establishments").document(establishment).addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) { doc, error ->
            val confirmed = error == null && doc != null && doc.exists() && !doc.metadata.isFromCache
            licenseConfirmed = confirmed && doc?.getBoolean("active") == true
            suspended = confirmed && doc?.getBoolean("active") == false
            expiry = doc?.getTimestamp("expiresAt")?.toDate()?.time
            start = doc?.getTimestamp("startsAt")?.toDate()?.time
            paidUntil = doc?.getTimestamp(PakayFirebase.paidLicenseField)?.toDate()?.time
            pilot = doc?.getString("license") == "pilot" &&
                doc.getString("ownerUid") == PakayFirebase.auth.currentUser?.uid
        }
        onDispose { listener.remove() }
    }
    var busy by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf("") }
    var recipient by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    var size by remember { mutableStateOf(1) }
    var selectedId by remember { mutableStateOf("") }
    var destination by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var duplicate by remember { mutableStateOf<String?>(null) }
    var confirm by remember { mutableStateOf("") }
    var scanMode by remember { mutableStateOf("") }
    var matches by remember { mutableStateOf<List<String>>(emptyList()) }
    fun id(p: Map<*, *>) = p["shipmentId"].toString()
    fun name(p: Map<*, *>) = p["recipient"] as? String ?: ""
    fun fold(s: String) = java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase(java.util.Locale.ROOT).trim()
    fun loc(p: Map<*, *>) = p["location"].toString()
    fun normalize(s: String) = s.trim().replace(" ", "").uppercase(java.util.Locale.ROOT)
    fun free(n: Int): String? {
        val used = packages.map { loc(it) }.toSet()
        return warehouse.locations(cfg[n-1]).firstOrNull { it !in used }
    }
    fun go(s: String) { if (s == "config") draft = cfg; screen = s; message = ""; confirm = "" }
    fun search(raw: String) {
        val q = normalize(raw)
        val exact = packages.filter { id(it) == q }
        val hits = if (q.isBlank()) emptyList() else exact.ifEmpty { packages.filter { id(it).endsWith(q) || shortPackageCode(id(it)) == q || fold(raw).split(Regex("\\s+")).all { token -> token.isNotBlank() && fold(name(it)).contains(token) } } }
        matches = hits.map { id(it) }
        if (hits.size == 1) { selectedId = id(hits[0]); go("result") }
        else message = if (hits.isEmpty()) "No encontrado" else "Hay ${hits.size} coincidencias. Selecciona el paquete."
    }
    fun entryRead(raw: String) {
        code = normalize(raw)
        val existing = packages.firstOrNull { id(it) == code }
        if (existing != null) { duplicate = loc(existing); go("entry") } else go("recipient")
    }
    fun execute(task: com.google.android.gms.tasks.Task<String>, success: (String) -> Unit) {
        busy = true
        task.addOnSuccessListener { result ->
            busy = false
            if (result.startsWith("DUPLICADO:")) { duplicate = result.removePrefix("DUPLICADO:"); go("entry") }
            else success(result)
        }.addOnFailureListener { busy = false; message = "Operación no confirmada: " + it.message }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) screen = "scan" else message = "Permiso de cámara necesario"
    }
    fun scan(mode: String) { scanMode = mode; permission.launch(android.Manifest.permission.CAMERA) }
    DisposableEffect(warehouse) {
        val registration = warehouse.observe { doc, error ->
            online = error == null && doc != null && !doc.metadata.isFromCache && !doc.metadata.hasPendingWrites()
            if (error?.code == com.google.firebase.firestore.FirebaseFirestoreException.Code.PERMISSION_DENIED) {
                inventoryAccessDenied = true
                packages = emptyList()
            }
            if (online && doc != null) {
                inventoryAccessDenied = false
                cfg = warehouse.config(doc.data)
                packages = (doc.get("packages") as? Map<*, *>)?.values?.mapNotNull { it as? Map<*, *> } ?: emptyList()
            }
        }
        onDispose { registration.remove() }
    }
    val historyAvailable = !suspended && !inventoryAccessDenied
    val returnScreen = if (screen == "history") "store" else "home"
    BackHandler {
        if (!busy) {
            when (screen) {
                "home" -> back()
                "scan" -> go(when (scanMode) {
                    "entry" -> "entry"
                    "name" -> "recipient"
                    else -> "find"
                })
                else -> go(returnScreen)
            }
        }
    }
    val selected = packages.firstOrNull { id(it) == selectedId }
    MaterialTheme(colorScheme = pakayColors()) {
        Surface(Modifier.fillMaxSize()) {
            if (screen == "scan") {
                Scanner(scanMode == "ocr" || scanMode == "name", nameOcr = scanMode == "name") { raw -> if (scanMode == "entry") entryRead(raw) else if (scanMode == "name") { recipient = raw.take(120); go("recipient") } else { go("find"); query = raw; search(raw) } }
            } else Column(Modifier.fillMaxSize().systemBarsPadding().padding(20.dp)) {
                if (!online) Text("SIN CONEXIÓN CONFIRMADA · Solo consulta", color = Color.Red)
                when {
                    suspended -> Text("Establecimiento suspendido.", color = Color.Red)
                    !licenseConfirmed -> Text("Verificando licencia…")
                    !licensed -> Text("LICENCIA NO VIGENTE · Puedes localizar y entregar paquetes.", color = Color.Red)
                    screen == "home" -> {
                        val until = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM)
                            .withLocale(Locale.forLanguageTag("es-ES"))
                            .withZone(ZoneId.of("Europe/Madrid"))
                            .format(Instant.ofEpochMilli(licenseEnd))
                        Text("Licencia vigente hasta el $until", color = Magenta)
                    }
                }
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                when (screen) {
                    "home" -> {
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text(establishmentName, Modifier.weight(1f), color = Green)
                            TextButton(back, enabled = !busy) { Text("ESTABLECIMIENTOS") }
                        }
                        Box(Modifier.weight(1f)) { Home(entryEnabled = licensed && online) { s -> go(s); if (s == "entry") { code = ""; recipient = ""; scan("entry") }; if (s == "find") { query = ""; matches = emptyList() } } }

                    }
                    "entry" -> {
                        Text("ENTRADA", fontSize = 28.sp)
                        Button({ scan("entry") }, Modifier.fillMaxWidth(), enabled = !busy) { Text("ESCANEAR") }
                        val submitCode = { if (!busy && code.isNotBlank()) entryRead(code) }
                        OutlinedTextField(code, { code = it }, label = { Text("Código completo") },
                            singleLine = true, modifier = Modifier.fillMaxWidth().submitOnEnter(submitCode),
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { submitCode() }))
                        Button({ entryRead(code) }, Modifier.fillMaxWidth(), enabled = !busy && code.isNotBlank()) { Text("CONTINUAR") }
                    }
                    "recipient" -> {
                        Text("DESTINATARIO", fontSize = 28.sp)
                        Text("Encuadra únicamente el nombre en la etiqueta.")
                        Button({ scan("name") }, Modifier.fillMaxWidth()) { Text("LEER NOMBRE") }
                        OutlinedTextField(recipient, { recipient = it.take(120) }, label = { Text("Nombre y apellidos (opcional)") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                        Button({ go("size") }, Modifier.fillMaxWidth()) { Text("CONTINUAR") }
                        TextButton({ recipient = ""; go("size") }, Modifier.fillMaxWidth()) { Text("OMITIR") }
                    }
                    "size" -> {
                        Text("¿QUÉ TAMAÑO TIENE?", fontSize = 24.sp)
                        (1..4).forEach { n -> Button({ size = n; go("place") }, Modifier.fillMaxWidth().padding(5.dp).height(64.dp)) { Text("$n - " + listOf("Muy pequeño / sobre","Pequeño","Mediano","Grande")[n-1]) } }
                    }
                    "place" -> {
                        Column(Modifier.weight(1f).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text("COLOCAR EN", fontSize = 25.sp)
                            Text(free(size) ?: "SIN HUECO", fontSize = 56.sp, color = Green)
                            Button({ execute(warehouse.enter(code,size,recipient)) { slot -> message = slot; screen = "placed" } }, enabled = licensed && online && !busy && free(size) != null) { Text("ACEPTAR") }
                            OutlinedButton({ go("size") }, enabled = !busy) { Text("CAMBIAR TAMAÑO") }
                        }
                    }
                    "placed" -> {
                        Column(Modifier.weight(1f).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text("UBICACIÓN CONFIRMADA", fontSize = 24.sp)
                            Text(message, fontSize = 80.sp, color = Green)
                            Button({ go("home") }) { Text("ACEPTAR") }
                        }
                    }
                    "find" -> {
                        Text("LOCALIZAR", fontSize = 28.sp)
                        Button({ scan("ocr") }, Modifier.fillMaxWidth()) { Text("🔍 LEER PANTALLA") }
                        OutlinedButton({ scan("barcode") }, Modifier.fillMaxWidth()) { Text("ESCANEAR CÓDIGO") }
                        val submitQuery = { if (query.isNotBlank()) search(query) }
                        OutlinedTextField(query, { query = it; matches = emptyList() },
                            label = { Text("Nombre, apellido o código") },
                            modifier = Modifier.fillMaxWidth().submitOnEnter(submitQuery), singleLine = true,
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            keyboardActions = KeyboardActions(onSearch = { submitQuery() }))
                        Button({ search(query) }, Modifier.fillMaxWidth()) { Text("BUSCAR") }
                        LazyColumn(Modifier.weight(1f)) { items(packages.filter { id(it) in matches }) { p ->
                            OutlinedButton({ selectedId = id(p); go("result") }, Modifier.fillMaxWidth()) { Column(Modifier.fillMaxWidth()) { Text(loc(p), fontSize = 26.sp, color = Green); Text(name(p).ifBlank { "Sin destinatario" }); Text(shortPackageCode(id(p))) } }
                        } }
                    }
                    "result" -> {
                        Column(Modifier.weight(1f).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text("UBICACIÓN", fontSize = 26.sp)
                            Text(selected?.let { loc(it) } ?: "NO DISPONIBLE", fontSize = 56.sp, color = Green)
                            Text(selected?.let { name(it) }.orEmpty(), fontSize = 20.sp)
                            Text(shortPackageCode(selectedId))
                            Button({ confirm = "deliver" }, enabled = online && !busy && selected != null) { Text("ENTREGADO") }
                        }
                    }
                    "store" -> {
                        Text("ALMACÉN", fontSize = 28.sp)
                        Text("${packages.size} paquetes")
                        OutlinedButton({ go("history") }, Modifier.fillMaxWidth(), enabled = !busy && historyAvailable) {
                            Text("HISTORIAL DE ENTREGAS")
                        }
                        LazyColumn(Modifier.weight(1f)) { items(packages.sortedBy { loc(it) }) { p ->
                            Card(Modifier.fillMaxWidth().padding(4.dp)) {
                                Row(Modifier.fillMaxWidth().padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(loc(p), fontSize = 22.sp, fontWeight = FontWeight.Bold)
                                        Text("T" + p["size"] + " • " + shortPackageCode(id(p)), color = Color.Gray)
                                        if (name(p).isNotBlank()) Text(name(p))
                                    }
                                    Column {
                                        Button({ selectedId = id(p); destination = free((p["size"] as Number).toInt()).orEmpty(); go("move") }, enabled = licensed && online && !busy) { Text("MOVER") }
                                        OutlinedButton({ selectedId = id(p); confirm = "remove" }, enabled = licensed && online && !busy) { Text("DAR DE BAJA") }
                                    }
                                }
                            }
                        } }
                    }
                    "history" -> {
                        if (historyAvailable) DeliveryHistory(warehouse, establishmentName, Modifier.weight(1f))
                        else Text("El historial no está disponible para esta sede.")
                    }
                    "move" -> {
                        Text("MOVER PAQUETE", fontSize = 28.sp, fontWeight = FontWeight.Bold)
                        Card(Modifier.fillMaxWidth().padding(vertical = 8.dp)) { Column(Modifier.padding(16.dp)) { Text("Ubicación actual"); Text(selected?.let { loc(it) } ?: "No disponible", fontSize = 26.sp, color = Green); Text("Tamaño T" + (selected?.get("size") ?: "?")) } }
                        Text("Nueva ubicación propuesta")
                        Text(destination.ifBlank { "SIN HUECO" }, fontSize = 28.sp, color = Green)
                        Button({ destination = selected?.let { free((it["size"] as Number).toInt()) }.orEmpty() }, Modifier.fillMaxWidth()) { Text("USAR UBICACIÓN PROPUESTA") }
                        OutlinedTextField(destination, { destination = it.uppercase().trim() }, label = { Text("Otra ubicación") }, modifier = Modifier.fillMaxWidth(), singleLine = true)
                        Button({ confirm = "move" }, Modifier.fillMaxWidth(), enabled = licensed && online && !busy && selected != null && destination.isNotBlank() && destination != selected?.let { loc(it) }) { Text("MOVER") }
                        OutlinedButton({ go("store") }, Modifier.fillMaxWidth(), enabled = !busy) { Text("CANCELAR") }
                    }
                    "config" -> {
                        Text("CONFIGURACIÓN", fontSize = 28.sp)
                        LazyColumn(Modifier.weight(1f)) {
                            items(4) { i ->
                                val item = draft[i]
                                Text("TAMAÑO ${i+1}", fontWeight = FontWeight.Bold)
                                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    OutlinedTextField(item.prefix, { v -> draft = draft.toMutableList().also { it[i] = item.copy(prefix = v.uppercase().filter { c -> c in 'A'..'Z' }.take(3)) } }, label = { Text("Prefijo") }, modifier = Modifier.weight(1f), singleLine = true)
                                    OutlinedTextField(item.count.toString(), { v -> draft = draft.toMutableList().also { it[i] = item.copy(count = v.filter(Char::isDigit).take(3).toIntOrNull() ?: 0) } }, label = { Text("Huecos") }, modifier = Modifier.weight(1f), singleLine = true)
                                }
                            }
                            item {
                                Button({ execute(warehouse.saveConfig(draft)) { message = it } }, Modifier.fillMaxWidth(), enabled = licensed && online && !busy) { Text("GUARDAR CONFIGURACIÓN") }
                                if (pilot && context.getDatabasePath("paqueteria.db").exists() && !context.getSharedPreferences("migration", 0).getBoolean(establishment, false)) OutlinedButton({ confirm = "import" }, Modifier.fillMaxWidth(), enabled = licensed && online && !busy) { Text("IMPORTAR ALMACÉN ORIGINAL") }
                            }
                        }
                        OutlinedButton({ confirm = "logout" }, Modifier.fillMaxWidth(), enabled = !busy) { Text("CERRAR SESIÓN") }
                    }
                }
                if (screen != "placed" && message.isNotBlank()) Text(message, color = if (message.startsWith("Operación no")) Color.Red else Green)
                if (screen != "home") {
                    if (screen in listOf("entry","recipient","size","move")) Spacer(Modifier.weight(1f))
                    TextButton({ go(returnScreen) }, Modifier.fillMaxWidth(), enabled = !busy) { Text("VOLVER") }
                }
            }
        }
        duplicate?.let { slot ->
            AlertDialog(onDismissRequest = { duplicate = null }, title = { Text("PAQUETE YA REGISTRADO", color = Color.Red) }, text = { Text("Ubicación actual: $slot", fontSize = 26.sp, color = Green) }, confirmButton = { TextButton({ duplicate = null; code = ""; go("home") }) { Text("ACEPTAR") } })
        }
        if (confirm == "import") {
            AlertDialog(onDismissRequest = { confirm = "" }, title = { Text("IMPORTAR PAQUETES") }, text = { Text("Se conservarán los códigos y ubicaciones originales. Si hay conflictos no se importará nada. Los datos locales no se borrarán.") }, confirmButton = { TextButton({
                confirm = ""; busy = true
                scope.launch {
                    try {
                        val db = AppDb.get(context)
                        val local = db.packages().activeNow()
                        val localCfg = db.config().all()
                        execute(warehouse.importLocal(local, localCfg)) { result ->
                            context.getSharedPreferences("migration", 0).edit().putBoolean(establishment, true).apply()
                            message = result
                        }
                    } catch (e: Exception) { busy = false; message = "Operación no confirmada: " + e.message }
                }
            }) { Text("IMPORTAR") } }, dismissButton = { TextButton({ confirm = "" }) { Text("CANCELAR") } })
        } else if (confirm == "logout") {
            AlertDialog(onDismissRequest = { confirm = "" }, title = { Text("CERRAR SESIÓN") }, text = { Text("¿Quieres cerrar la sesión de este dispositivo?") }, confirmButton = { TextButton({ logout() }) { Text("CONFIRMAR") } }, dismissButton = { TextButton({ confirm = "" }) { Text("CANCELAR") } })
        } else if (confirm.isNotBlank()) {
            val action = confirm
            AlertDialog(onDismissRequest = { if (!busy) confirm = "" }, title = { Text(when(action) { "move" -> "MOVER PAQUETE"; "remove" -> "DAR DE BAJA PAQUETE"; else -> "CONFIRMAR ENTREGA" }) },
                text = { Text("Ubicación: " + (selected?.let { loc(it) } ?: "No disponible") + if (action == "move") "\nDestino: $destination" else "\n¿Confirmas la salida del paquete?") },
                confirmButton = { TextButton({
                    confirm = ""
                    if (action == "move") execute(warehouse.move(selectedId,destination)) { slot -> go("store"); message = "PAQUETE MOVIDO A $slot" }
                    else if (action == "remove") execute(warehouse.remove(selectedId)) { slot -> go("store"); message = "HUECO $slot LIBERADO" }
                    else execute(warehouse.deliver(selectedId)) { slot -> go("home"); message = "HUECO $slot LIBERADO" }
                }, enabled = online && !busy && selected != null && (action == "deliver" || licensed)) { Text("CONFIRMAR") } },
                dismissButton = { TextButton({ confirm = "" }, enabled = !busy) { Text("CANCELAR") } })
        }
    }
}
