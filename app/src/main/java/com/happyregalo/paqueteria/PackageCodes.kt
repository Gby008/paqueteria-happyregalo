package com.happyregalo.paqueteria

// Initial rules derived from the supplied label samples. Unknown payloads
// remain unchanged until their equivalence to a shipment is verified.
fun shortPackageCode(raw: String): String {
    val code = raw.trim().replace(" ", "").uppercase(java.util.Locale.ROOT)
    val shipment = when {
        code.matches(Regex("[0-9]{28}")) && code.endsWith("024146760") -> code.dropLast(12)
        code.matches(Regex("[0-9]{25}")) && code.startsWith("004638") -> code.dropLast(3)
        code.matches(Regex("[0-9]{11}[A-Z][0-9]{9}")) -> code.dropLast(3)
        else -> return "Formato pendiente de verificar"
    }
    return shipment.takeLast(6)
}
