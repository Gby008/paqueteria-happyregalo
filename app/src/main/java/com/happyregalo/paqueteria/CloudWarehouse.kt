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

    fun config(data: Map<String, Any>?): List<SlotConfig> {
        val raw = data?.get("slots") as? List<*>
        return (1..4).map { n ->
            val item = raw?.getOrNull(n-1) as? Map<*, *>
            SlotConfig(n, item?.get("prefix") as? String ?: listOf("A","B","C","D")[n-1], (item?.get("count") as? Number)?.toInt() ?: listOf(30,20,12,6)[n-1])
        }
    }
    fun locations(cfg: SlotConfig) = (1..cfg.count).map { cfg.prefix + it.toString().padStart(2,'0') }
    private fun validate(cfg: List<SlotConfig>, packages: Collection<Map<String, Any>>) {
        require(cfg.size == 4 && cfg.map { it.prefix }.distinct().size == 4 && cfg.all { it.prefix.matches(Regex("[A-Z]{1,3}")) && it.count in 1..300 } && cfg.sumOf { it.count } <= 300) { "Prefijos distintos de 1 a 3 letras y máximo 300 huecos en total" }
        require(packages.all { p -> p["location"] in locations(cfg[(p["size"] as Number).toInt()-1]) }) { "Hay paquetes en ubicaciones que desaparecerían" }
    }
    private fun encode(cfg: List<SlotConfig>) = cfg.map { mapOf("prefix" to it.prefix, "count" to it.count) }
    fun saveConfig(cfg: List<SlotConfig>) = db.runTransaction { tx ->
        val data = tx.get(ref).data
        val packages = inventory(data)
        validate(cfg, packages.values)
        tx.set(ref, mapOf("packages" to packages, "slots" to encode(cfg), "updatedAt" to FieldValue.serverTimestamp()))
        "Configuración guardada"
    }
    fun importLocal(local: List<PackageEntity>, localConfig: List<SlotConfig>) = db.runTransaction { tx ->
        val data = tx.get(ref).data
        val packages = inventory(data)
        val cfg = if (packages.isEmpty() && data?.get("slots") == null && localConfig.size == 4) localConfig.sortedBy { it.size } else config(data)
        var added = 0
        local.forEach { p ->
            val code = p.shipmentId.trim().replace(" ", "").uppercase(java.util.Locale.ROOT)
            require(code.isNotBlank() && code.length <= 256 && p.size in 1..4)
            val existing = packages[code]
            if (existing != null) {
                require(existing["location"] == p.location && (existing["size"] as Number).toInt() == p.size) { "Conflicto de código: $code" }
            } else {
                require(packages.values.none { it["location"] == p.location }) { "Ubicación ocupada: ${p.location}" }
                packages[code] = mapOf("shipmentId" to code, "size" to p.size, "location" to p.location, "shortCode" to shortPackageCode(code), "recipient" to "", "enteredAt" to p.enteredAt)
                added++
            }
        }
        require(packages.size <= 300)
        validate(cfg, packages.values)
        tx.set(ref, mapOf("packages" to packages, "slots" to encode(cfg), "updatedAt" to FieldValue.serverTimestamp()))
        "$added paquetes importados"
    }

    fun read() = ref.get(Source.SERVER)
    fun observe(listener: (com.google.firebase.firestore.DocumentSnapshot?, com.google.firebase.firestore.FirebaseFirestoreException?) -> Unit) = ref.addSnapshotListener(com.google.firebase.firestore.MetadataChanges.INCLUDE) { snapshot, error -> listener(snapshot, error) }

    fun enter(raw: String, size: Int, recipient: String = "") = db.runTransaction { tx ->
        require(size in 1..4)
        val code = raw.trim().replace(" ", "").uppercase(java.util.Locale.ROOT)
        require(code.isNotBlank() && code.length <= 256)
        val data = tx.get(ref).data
        val packages = inventory(data)
        packages[code]?.let { return@runTransaction "DUPLICADO:" + it["location"].toString() }
        require(packages.size < 300) { "Límite del almacén piloto" }
        val cfg = config(data)[size - 1]
        val used = packages.values.map { it["location"] }.toSet()
        val slot = locations(cfg)
            .firstOrNull { it !in used } ?: error("SIN HUECO")
        packages[code] = mapOf("shipmentId" to code, "size" to size.toLong(),
            "location" to slot, "shortCode" to shortPackageCode(code),
            "recipient" to recipient.trim().take(120), "enteredAt" to System.currentTimeMillis())
        tx.set(ref, mapOf("packages" to packages, "slots" to encode(config(data)), "updatedAt" to FieldValue.serverTimestamp()))
        slot
    }

    fun move(code: String, destination: String) = db.runTransaction { tx ->
        val data = tx.get(ref).data
        val packages = inventory(data)
        val p = packages[code] ?: error("Paquete no encontrado")
        val size = (p["size"] as Number).toInt()
        val cfg = config(data)[size - 1]
        require(destination in locations(cfg))
        require(packages.none { it.key != code && it.value["location"] == destination }) { "UBICACIÓN OCUPADA" }
        packages[code] = p + ("location" to destination)
        tx.set(ref, mapOf("packages" to packages, "slots" to encode(config(data)), "updatedAt" to FieldValue.serverTimestamp()))
        destination
    }

    fun deliver(code: String) = db.runTransaction { tx ->
        val data = tx.get(ref).data
        val packages = inventory(data)
        val p = packages.remove(code) ?: error("Paquete no encontrado")
        val history = ref.collection("deliveries").document()
        tx.set(history, (p - "recipient") + ("deliveredAt" to FieldValue.serverTimestamp()))
        tx.set(ref, mapOf("packages" to packages, "slots" to encode(config(data)), "updatedAt" to FieldValue.serverTimestamp()))
        p["location"].toString()
    }
}
