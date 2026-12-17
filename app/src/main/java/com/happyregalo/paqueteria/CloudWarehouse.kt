package com.happyregalo.paqueteria

import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Source
import com.google.firebase.firestore.FieldValue

// Pilot inventory is isolated from the existing local database.
// A single document serializes allocation, movement and delivery.
class CloudWarehouse(establishment: String = "happyregalo") {
    private val db = FirebaseFirestore.getInstance()
    private val ref = db.collection("establishments").document(establishment)
        .collection("config").document("pilotInventory")

    private fun inventory(data: Map<String, Any>?): MutableMap<String, Map<String, Any>> {
        val raw = data?.get("packages") as? Map<*, *> ?: emptyMap<Any, Any>()
        return raw.entries.associate { entry ->
            val fields = entry.value as? Map<*, *> ?: error("Inventario inválido")
            entry.key.toString() to fields.entries.associate { it.key.toString() to (it.value ?: "") }
        }.toMutableMap()
    }

    fun read() = ref.get(Source.SERVER)
    fun observe(listener: (com.google.firebase.firestore.DocumentSnapshot?, com.google.firebase.firestore.FirebaseFirestoreException?) -> Unit) = ref.addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) { snapshot, error -> listener(snapshot, error) }

    fun enter(raw: String, size: Int, recipient: String = "") = db.runTransaction { tx ->
        require(size in 1..4)
        val code = raw.trim().replace(" ", "").uppercase(java.util.Locale.ROOT)
        require(code.isNotBlank() && code.length <= 256)
        val packages = inventory(tx.get(ref).data)
        packages[code]?.let { return@runTransaction "DUPLICADO:" + it["location"].toString() }
        require(packages.size < 300) { "Límite del almacén piloto" }
        val prefix = listOf("A", "B", "C", "D")[size - 1]
        val count = listOf(30, 20, 12, 6)[size - 1]
        val used = packages.values.map { it["location"] }.toSet()
        val slot = (1..count).map { prefix + it.toString().padStart(2, '0') }
            .firstOrNull { it !in used } ?: error("SIN HUECO")
        packages[code] = mapOf("shipmentId" to code, "size" to size.toLong(),
            "location" to slot, "shortCode" to shortPackageCode(code),
            "recipient" to recipient.trim().take(120), "enteredAt" to System.currentTimeMillis())
        tx.set(ref, mapOf("packages" to packages, "updatedAt" to FieldValue.serverTimestamp()))
        slot
    }

    fun move(code: String, destination: String) = db.runTransaction { tx ->
        val packages = inventory(tx.get(ref).data)
        val p = packages[code] ?: error("Paquete no encontrado")
        val size = (p["size"] as Number).toInt()
        val prefix = listOf("A", "B", "C", "D")[size - 1]
        val count = listOf(30, 20, 12, 6)[size - 1]
        require(destination in (1..count).map { prefix + it.toString().padStart(2, '0') })
        require(packages.none { it.key != code && it.value["location"] == destination }) { "UBICACIÓN OCUPADA" }
        packages[code] = p + ("location" to destination)
        tx.set(ref, mapOf("packages" to packages, "updatedAt" to FieldValue.serverTimestamp()))
        destination
    }

    fun deliver(code: String) = db.runTransaction { tx ->
        val packages = inventory(tx.get(ref).data)
        val p = packages.remove(code) ?: error("Paquete no encontrado")
        val history = ref.collection("deliveries").document()
        tx.set(history, (p - "recipient") + ("deliveredAt" to FieldValue.serverTimestamp()))
        tx.set(ref, mapOf("packages" to packages, "updatedAt" to FieldValue.serverTimestamp()))
        p["location"].toString()
    }
}
