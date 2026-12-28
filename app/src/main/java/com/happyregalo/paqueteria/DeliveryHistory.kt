package com.happyregalo.paqueteria

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

private val deliveryDate = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.MEDIUM, FormatStyle.SHORT)
    .withLocale(Locale.forLanguageTag("es-ES"))
    .withZone(ZoneId.of("Europe/Madrid"))

@Composable
internal fun DeliveryHistory(warehouse: CloudWarehouse, name: String, modifier: Modifier = Modifier) {
    val scope = rememberCoroutineScope()
    var deliveries by remember(warehouse) { mutableStateOf<List<WarehouseDelivery>?>(null) }
    var next by remember(warehouse) { mutableStateOf<DocumentSnapshot?>(null) }
    var loading by remember(warehouse) { mutableStateOf(false) }
    var failure by remember(warehouse) { mutableStateOf<String?>(null) }

    suspend fun load(reload: Boolean) {
        if (loading) return
        loading = true
        failure = null
        try {
            val page = warehouse.deliveriesAfter(if (reload) null else next)
            deliveries = if (reload) page.entries else deliveries.orEmpty() + page.entries
            next = page.next
        } catch (error: CancellationException) {
            throw error
        } catch (error: Exception) {
            val denied = (error as? FirebaseFirestoreException)?.code == FirebaseFirestoreException.Code.PERMISSION_DENIED
            if (denied) {
                deliveries = null
                next = null
            }
            failure = if (denied) "El historial no está disponible para esta sede."
                else "No se pudo cargar el historial. Comprueba la conexión y pulsa Actualizar."
        } finally {
            loading = false
        }
    }

    LaunchedEffect(warehouse) { load(reload = true) }
    Column(modifier.fillMaxWidth()) {
        Text("HISTORIAL DE ENTREGAS", style = MaterialTheme.typography.headlineSmall)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(name, Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
            TextButton({ scope.launch { load(reload = true) } }, enabled = !loading) { Text("Actualizar") }
        }
        if (loading) LinearProgressIndicator(Modifier.fillMaxWidth())
        failure?.let { Text(it, color = MaterialTheme.colorScheme.error) }
        if (deliveries?.isEmpty() == true && failure == null && !loading) Text("Todavía no hay entregas registradas.")
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(deliveries.orEmpty(), key = { it.id }) { item ->
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth().padding(12.dp)) {
                        Text(item.shortCode.ifBlank { item.code }.ifBlank { "Código no disponible" }, fontWeight = FontWeight.Bold)
                        if (item.code.isNotBlank() && item.code != item.shortCode) Text(item.code)
                        if (item.location.isNotBlank()) Text("Ubicación ${item.location}")
                        Text(item.deliveredAt?.let { deliveryDate.format(Instant.ofEpochMilli(it)) } ?: "Fecha no disponible")
                    }
                }
            }
            if (next != null) item {
                TextButton({ scope.launch { load(reload = false) } }, Modifier.fillMaxWidth(), enabled = !loading) {
                    Text("CARGAR MÁS")
                }
            }
        }
    }
}
