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
    val auth = remember { FirebaseAuth.getInstance() }
    var registering by remember { mutableStateOf(false) }
    var storeName by remember { mutableStateOf("") }
    var needsSetup by remember { mutableStateOf(false) }
    var warehouseOpen by remember { mutableStateOf(false) }
    var establishment by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var signedIn by remember { mutableStateOf(auth.currentUser != null) }
    fun logout() { auth.signOut(); signedIn = false; warehouseOpen = false; password = ""; status = "" }
    fun verify() {
        busy = true
        val uid = auth.currentUser?.uid ?: run { busy = false; return }
        val db = FirebaseFirestore.getInstance()
        db.collection("accounts").document(uid).get(Source.SERVER)
            .continueWithTask { task ->
                val account = task.result
                if (!account.exists()) { needsSetup = true; throw IllegalStateException("Cuenta pendiente de alta") }
                needsSetup = false
                establishment = account.getString("establishmentId").orEmpty()
                require(establishment.matches(Regex("[a-z0-9_-]{1,64}"))) { "Cuenta sin establecimiento" }
                db.collection("establishments").document(establishment).get(Source.SERVER)
            }
            .addOnSuccessListener { doc ->
                busy = false
                if (doc.exists() && doc.getBoolean("active") == true && doc.getTimestamp("expiresAt")?.toDate()?.after(java.util.Date()) == true) warehouseOpen = true
                else status = "Establecimiento no disponible"
            }.addOnFailureListener { busy = false; status = "No se pudo verificar el acceso. Comprueba conexión y permisos." }
    }
    LaunchedEffect(Unit) { if (signedIn) verify() }
    if (warehouseOpen) { CloudWarehouseScreen(establishment = establishment, back = { warehouseOpen = false }, logout = { logout() }); return }
    MaterialTheme(colorScheme = pakayColors()) {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(24.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            androidx.compose.foundation.Image(
                painter = androidx.compose.ui.res.painterResource(R.drawable.pakay_logo),
                contentDescription = "PAKAY",
                modifier = Modifier.fillMaxWidth().height(120.dp)
            )
            if (!signedIn) {
                if (registering) Text("Prueba gratuita de 30 días")
                OutlinedTextField(email, { email = it }, label = { Text("Correo electrónico") }, singleLine = true)
                OutlinedTextField(password, { password = it }, label = { Text("Contraseña") }, visualTransformation = PasswordVisualTransformation(), singleLine = true)
                Button({
                    busy = true
                    if (registering) {
                        auth.createUserWithEmailAndPassword(email.trim(), password).addOnSuccessListener { result ->
                            password = ""; signedIn = true; needsSetup = true; busy = false
                            result.user?.sendEmailVerification()?.addOnSuccessListener { status = "Revisa tu correo y verifica la cuenta." }?.addOnFailureListener { status = "No se pudo enviar el correo. Puedes reenviarlo." }
                        }.addOnFailureListener { busy = false; status = "No se pudo crear la cuenta." }
                    } else auth.signInWithEmailAndPassword(email.trim(), password).addOnSuccessListener { password = ""; signedIn = true; verify() }
                        .addOnFailureListener { busy = false; status = "No se pudo iniciar sesión. Comprueba tus datos." }
                }, enabled = !busy && email.isNotBlank() && password.isNotBlank()) { Text(if (registering) "CREAR CUENTA" else "INICIAR SESIÓN") }
                TextButton({ registering = !registering }, enabled = !busy) { Text(if (registering) "Ya tengo cuenta" else "Crear cuenta gratuita") }
            } else {
                if (needsSetup) {
                    OutlinedTextField(storeName, { storeName = it }, label = { Text("Nombre del establecimiento") })
                    Button({
                        busy = true
                        val user = auth.currentUser
                        if (user == null) { busy = false } else user.reload().addOnSuccessListener {
                            if (!user.isEmailVerified) { busy = false; status = "Verifica primero tu correo." }
                            else {
                                val functions = com.google.firebase.functions.FirebaseFunctions.getInstance("europe-west1")
                                user.getIdToken(true).continueWithTask { token ->
                                    token.result
                                    functions.getHttpsCallable("registerTrial").call(mapOf("name" to storeName.trim()))
                                }.addOnSuccessListener { needsSetup = false; verify() }
                                 .addOnFailureListener { busy = false; status = "No se pudo activar la prueba." }
                            }
                        }.addOnFailureListener { busy = false; status = "No se pudo verificar el correo." }
                    }, enabled = !busy && storeName.trim().length >= 2) { Text("ACTIVAR PRUEBA") }
                    TextButton({ auth.currentUser?.sendEmailVerification()?.addOnSuccessListener { status = "Correo solicitado" }?.addOnFailureListener { status = "No se pudo enviar el correo" } }, enabled = !busy) { Text("REENVIAR VERIFICACIÓN") }
                } else Button({ verify() }, enabled = !busy) { Text("ABRIR ALMACÉN") }
                OutlinedButton({ logout() }, enabled = !busy) { Text("CERRAR SESIÓN") }
            }
            if (busy) CircularProgressIndicator()
            Text(status)
        }
    }
}
