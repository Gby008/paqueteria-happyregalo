package com.happyregalo.paqueteria

fun shortPackageCode(raw: String): String {
    val code = raw.filterNot { it.isWhitespace() || it.isISOControl() }.uppercase(java.util.Locale.ROOT)
    val shipment = when {
        code.matches(Regex("[0-9]{28}")) && code.endsWith("024146760") -> code.dropLast(12)
        code.matches(Regex("[A-Z0-9]{12,}")) && code.endsWith("001") -> code.dropLast(3)
        else -> code
    }
    return shipment.takeLast(6)
}
