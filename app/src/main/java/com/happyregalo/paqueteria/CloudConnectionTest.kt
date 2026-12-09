package com.happyregalo.paqueteria

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Source

@Composable
fun CloudConnectionTest() {
    var warehouseOpen by remember { mutableStateOf(false) }
    if (warehouseOpen) { CloudWarehouseScreen { warehouseOpen = false }; return }
    var scan by remember { mutableStateOf(false) }
    var scanned by remember { mutableStateOf("") }
    val context = androidx.compose.ui.platform.LocalContext.current
    val permission = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestPermission()) { granted -> scan = granted }
    if (scan) {
        androidx.activity.compose.BackHandler { scan = false }
        Scanner(false) { scanned = it; scan = false }
        return
    }
    val auth = remember { FirebaseAuth.getInstance() }
    var signedIn by remember { mutableStateOf(auth.currentUser != null) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var establishment by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    fun verify() {
        busy = true
        FirebaseFirestore.getInstance().collection("establishments")
            .document("happyregalo").get(Source.SERVER)
            .addOnSuccessListener { doc ->
                establishment = if (doc.exists() && doc.getBoolean("active") == true) doc.getString("name").orEmpty() else ""
                status = if (establishment.isNotEmpty()) "Conexión verificada con el servidor" else "Establecimiento no disponible"
                busy = false
            }.addOnFailureListener {
                establishment = ""
                status = "No se pudo verificar el acceso. Comprueba conexión y permisos."
                busy = false
            }
    }
    LaunchedEffect(Unit) { if (auth.currentUser != null) verify() }
    MaterialTheme(colorScheme = lightColorScheme(primary = Green)) {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("PAKAY TEST", style = MaterialTheme.typography.headlineMedium)
            Text("Prueba de conexión · Sin gestión de paquetes")
            if (!signedIn) {
                OutlinedTextField(email, { email = it }, label = { Text("Correo electrónico") }, singleLine = true)
                OutlinedTextField(password, { password = it }, label = { Text("Contraseña") }, visualTransformation = PasswordVisualTransformation(), singleLine = true)
                Button(onClick = {
                    busy = true
                    auth.signInWithEmailAndPassword(email.trim(), password)
                        .addOnSuccessListener { password = ""; signedIn = true; verify() }
                        .addOnFailureListener { busy = false; status = "Error de acceso: " + ((it as? com.google.firebase.auth.FirebaseAuthException)?.errorCode ?: it.javaClass.simpleName) }
                }, enabled = !busy && email.isNotBlank() && password.isNotBlank()) { Text("INICIAR SESIÓN") }
            } else {
                Text(establishment)
                Button(onClick = { warehouseOpen = true }, enabled = establishment.isNotEmpty()) { Text("ALMACÉN PILOTO") }
                Button(onClick = { permission.launch(android.Manifest.permission.CAMERA) }) { Text("PROBAR LECTOR") }
                if (scanned.isNotEmpty()) { Text("Código leído: $scanned"); Text("Código corto: ${shortPackageCode(scanned)}") }
                Button(onClick = { verify() }, enabled = !busy) { Text("COMPROBAR CONEXIÓN") }
                OutlinedButton(onClick = { auth.signOut(); signedIn = false; establishment = ""; status = ""; password = "" }, enabled = !busy) { Text("CERRAR SESIÓN") }
            }
            if (busy) CircularProgressIndicator()
            Text(status)
        }
    }
}
