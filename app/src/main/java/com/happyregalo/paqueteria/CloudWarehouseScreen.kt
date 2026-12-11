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
    LaunchedEffect(Unit) { refresh() }
    BackHandler { if (scanning) scanning = false else if (!busy) back() }
    if (scanning) {
        Scanner(false) { code = it; scanning = false }
        return
    }
    Column(Modifier.fillMaxSize().systemBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("ALMACÉN PILOTO", style = MaterialTheme.typography.headlineSmall)
        Text("Solo paquetes de prueba · Firebase")
        OutlinedTextField(code, { code = it }, label = { Text("Código de entrada") }, singleLine = true, modifier = Modifier.fillMaxWidth(), enabled = !busy)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button({ permission.launch(android.Manifest.permission.CAMERA) }, enabled = !busy) { Text("ESCANEAR") }
            Button({ execute(warehouse.enter(code, size)) }, enabled = !busy && code.isNotBlank()) { Text("ENTRADA") }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            (1..4).forEach { n -> FilterChip(selected = size == n, onClick = { size = n }, label = { Text("T$n") }) }
        }
        OutlinedTextField(query, { query = it }, label = { Text("Localizar por código o seis cifras") }, singleLine = true, modifier = Modifier.fillMaxWidth())
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        Text(message)
        LazyColumn(Modifier.weight(1f)) {
            items(packages.filter { p ->
                val id = p["shipmentId"].toString()
                query.isBlank() || id.contains(query.trim(), true) || shortPackageCode(id) == query.trim().uppercase()
            }.sortedBy { it["location"].toString() }) { p ->
                OutlinedButton({ selected = p; destination = "" }, enabled = !busy, modifier = Modifier.fillMaxWidth()) {
                    Text(p["location"].toString() + " · " + shortPackageCode(p["shipmentId"].toString()) + " · " + p["shipmentId"])
                }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button({ refresh() }, enabled = !busy) { Text("ACTUALIZAR") }
            OutlinedButton(back, enabled = !busy) { Text("VOLVER") }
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
            confirmButton = { TextButton({ execute(warehouse.move(p["shipmentId"].toString(), destination.trim())) }, enabled = !busy && destination.isNotBlank()) { Text("MOVER") } },
            dismissButton = { TextButton({ execute(warehouse.deliver(p["shipmentId"].toString())) }, enabled = !busy) { Text("ENTREGADO") } })
    }
}
