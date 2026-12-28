package com.happyregalo.paqueteria

import com.google.android.gms.tasks.Task
import com.google.android.gms.tasks.Tasks
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.MetadataChanges
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.Source
import kotlinx.coroutines.tasks.await

private const val DELIVERY_PAGE_SIZE = 30

internal data class WarehouseDelivery(
    val id: String,
    val code: String,
    val shortCode: String,
    val location: String,
    val deliveredAt: Long?,
)

internal data class WarehouseDeliveryPage(
    val entries: List<WarehouseDelivery>,
    val next: DocumentSnapshot?,
)

class CloudWarehouse(private val establishment: String) {
    private val ref = PakayFirebase.db.collection("establishments").document(establishment)
        .collection("config").document("pilotInventory")

    fun config(data: Map<String, Any>?): List<SlotConfig> {
        val raw = data?.get("slots") as? List<*>
        val defaultPrefixes = listOf("A", "B", "C", "D")
        val defaultCounts = listOf(30, 20, 12, 6)
        return (1..4).map { size ->
            val item = raw?.getOrNull(size - 1) as? Map<*, *>
            SlotConfig(size, item?.get("prefix") as? String ?: defaultPrefixes[size - 1],
                (item?.get("count") as? Number)?.toInt() ?: defaultCounts[size - 1])
        }
    }

    fun locations(cfg: SlotConfig) =
        (1..cfg.count).map { cfg.prefix + it.toString().padStart(2, '0') }

    fun observe(listener: (DocumentSnapshot?, FirebaseFirestoreException?) -> Unit) =
        ref.addSnapshotListener(MetadataChanges.INCLUDE, listener)

    internal suspend fun deliveriesAfter(cursor: DocumentSnapshot?): WarehouseDeliveryPage {
        val ordered = ref.collection("deliveries").orderBy("deliveredAt", Query.Direction.DESCENDING)
        val query = if (cursor == null) ordered else ordered.startAfter(cursor)
        val documents = query.limit((DELIVERY_PAGE_SIZE + 1).toLong()).get(Source.SERVER).await().documents
        val page = documents.take(DELIVERY_PAGE_SIZE)
        return WarehouseDeliveryPage(
            entries = page.map { doc ->
                val code = doc.getString("shipmentId").orEmpty()
                WarehouseDelivery(
                    id = doc.id,
                    code = code,
                    shortCode = doc.getString("shortCode")?.takeIf { it.isNotBlank() } ?: shortPackageCode(code),
                    location = doc.getString("location").orEmpty(),
                    deliveredAt = doc.getTimestamp("deliveredAt")?.toDate()?.time,
                )
            },
            next = page.lastOrNull()?.takeIf { documents.size > DELIVERY_PAGE_SIZE },
        )
    }

    private fun encode(config: List<SlotConfig>) =
        config.sortedBy { it.size }.map { mapOf("prefix" to it.prefix, "count" to it.count) }

    private fun change(action: String, data: Map<String, Any> = emptyMap()): Task<String> =
        PakayFirebase.functions.getHttpsCallable("changeInventory")
            .call(data + mapOf("establishmentId" to establishment, "action" to action))
            .onSuccessTask { response ->
                val result = (response.getData() as? Map<*, *>)?.get("result") as? String
                if (result != null) Tasks.forResult(result)
                else Tasks.forException(IllegalStateException("Respuesta de almacén no disponible"))
            }

    fun saveConfig(config: List<SlotConfig>) = change("configure", mapOf("config" to encode(config)))

    fun importLocal(packages: List<PackageEntity>, config: List<SlotConfig>) = change(
        "import", mapOf("items" to packages.map { item ->
            mapOf("shipmentId" to item.shipmentId, "size" to item.size,
                "location" to item.location, "enteredAt" to item.enteredAt)
        }) + if (config.size == 4) mapOf("config" to encode(config)) else emptyMap(),
    )

    fun enter(code: String, size: Int, recipient: String) =
        change("enter", mapOf("code" to code, "size" to size, "recipient" to recipient))

    fun move(code: String, destination: String) =
        change("move", mapOf("code" to code, "location" to destination))

    fun deliver(code: String) = change("deliver", mapOf("code" to code))

    fun remove(code: String) = change("remove", mapOf("code" to code))
}
