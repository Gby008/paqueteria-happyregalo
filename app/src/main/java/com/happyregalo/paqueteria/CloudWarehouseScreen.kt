package com.happyregalo.paqueteria

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts

@Composable
fun CloudWarehouseScreen(back: () -> Unit) {
    var screen by remember { mutableStateOf("home") }
    val warehouse = remember { CloudWarehouse() }
    var packages by remember { mutableStateOf<List<Map<*, *>>>(emptyList()) }
    var code by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    var destination by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf<Map<*, *>?>(null) }
    var duplicateLocation by remember { mutableStateOf<String?>(null) }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var scanning by remember { mutableStateOf(false) }
    var size by remember { mutableStateOf(1) }
    fun refresh() {
        busy = true
        warehouse.read().addOnSuccessListener { doc ->
            packages = (doc.get("packages") as? Map<*, *>)?.values?.mapNotNull { it as? Map<*, *> } ?: emptyList()
            busy = false
        }.addOnFailureListener { message = "Error de lectura: " + it.message; busy = false }
    }
    fun execute(task: com.google.android.gms.tasks.Task<String>) {
        busy = true
        task.addOnSuccessListener { result ->
            if (result.startsWith("DUPLICADO:")) {
                duplicateLocation = result.removePrefix("DUPLICADO:")
                message = "Paquete ya registrado"
                busy = false
            } else {
                message = "Operación confirmada: $result"; selected = null; code = ""; refresh()
            }
        }
            .addOnFailureListener { message = "Operación no confirmada: " + it.message; busy = false }
    }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { scanning = it }
    var online by remember { mutableStateOf(false) }
    DisposableEffect(warehouse) {
        val registration = warehouse.observe { doc, error ->
            online = error == null && doc != null && !doc.metadata.isFromCache && !doc.metadata.hasPendingWrites()
            if (online && doc != null) {
                packages = (doc.get("packages") as? Map<*, *>)?.values?.mapNotNull { it as? Map<*, *> } ?: emptyList()
            }
        }
        onDispose { registration.remove() }
    }
    LaunchedEffect(Unit) { refresh() }
    BackHandler { if (scanning) scanning = false else if (!busy) { if (screen == "home") back() else screen = "home" } }
    if (scanning) {
        Scanner(false) { code = it; scanning = false }
        return
    }
    if (screen == "home") {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(20.dp)) {
            Text("PAKAY 2.0 · PRUEBAS", color = Green)
            Box(Modifier.weight(1f)) { Home { screen = it } }
            TextButton(back, Modifier.fillMaxWidth()) { Text("CUENTA") }
        }
        return
    }
    Column(Modifier.fillMaxSize().systemBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(when(screen) { "entry" -> "ENTRADA"; "find" -> "LOCALIZAR"; "config" -> "CONFIGURACIÓN"; else -> "ALMACÉN" }, style = MaterialTheme.typography.headlineSmall, color = Green)
        Text(if (online) "Almacén de pruebas · Conectado" else "Sin confirmación del servidor · Solo consulta", color = if (online) Green else androidx.compose.ui.graphics.Color.Red)
        if (screen == "entry") {
        OutlinedTextField(code, { code = it }, label = { Text("Código de entrada") }, singleLine = true, modifier = Modifier.fillMaxWidth(), enabled = !busy)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button({ permission.launch(android.Manifest.permission.CAMERA) }, enabled = !busy) { Text("ESCANEAR") }
            Button({ execute(warehouse.enter(code, size)) }, enabled = online && !busy && code.isNotBlank()) { Text("ENTRADA") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            (1..4).forEach { n -> FilterChip(selected = size == n, onClick = { size = n }, label = { Text("T$n") }) }
        }
        }
        if (screen == "config") Text("Almacén piloto: A30 · B20 · C12 · D6. Configuración editable pendiente.")
        if (screen == "find") OutlinedTextField(query, { query = it }, label = { Text("Localizar por código o seis cifras") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        Text(message)
        if (screen == "find" || screen == "store") LazyColumn(Modifier.weight(1f)) {
            items(packages.filter { p ->
                val id = p["shipmentId"].toString()
                screen == "store" || query.isBlank() || id.contains(query.trim(), true) || shortPackageCode(id) == query.trim().uppercase()
            }.sortedBy { it["location"].toString() }) { p ->
                OutlinedButton({ selected = p; destination = "" }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                    Text(p["location"].toString() + " · " + shortPackageCode(p["shipmentId"].toString()) + " · " + p["shipmentId"])
                }
            }
        }
        if (screen == "entry" || screen == "config") Spacer(Modifier.weight(1f))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button({ refresh() }, enabled = !busy) { Text("ACTUALIZAR") }
            OutlinedButton({ screen = "home"; query = ""; message = "" }, enabled = !busy) { Text("VOLVER") }
        }
    }
    duplicateLocation?.let { location ->
        AlertDialog(onDismissRequest = { duplicateLocation = null },
            title = { Text("PAQUETE YA REGISTRADO", color = androidx.compose.ui.graphics.Color.Red) },
            text = { Text("Este paquete ya está en el almacén.\nUbicación actual: $location\nNo se ha creado otra entrada.") },
            confirmButton = { TextButton({ duplicateLocation = null; code = ""; refresh() }) { Text("ACEPTAR") } })
    }
    selected?.let { p ->
        AlertDialog(onDismissRequest = { if (!busy) selected = null }, title = { Text("Ubicación " + p["location"]) },
            text = { Column { Text(p["shipmentId"].toString()); OutlinedTextField(destination, { destination = it.uppercase() }, label = { Text("Nueva ubicación") }) } },
            confirmButton = { TextButton({ execute(warehouse.move(p["shipmentId"].toString(), destination.trim())) }, enabled = online && !busy && destination.isNotBlank()) { Text("MOVER") } },
            dismissButton = { TextButton({ execute(warehouse.deliver(p["shipmentId"].toString())) }, enabled = online && !busy) { Text("ENTREGADO") } })
    }
}
