package com.happyregalo.paqueteria

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.google.firebase.firestore.Source
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

private data class Establishment(val id: String, val name: String, val active: Boolean)

@Composable
fun CloudConnectionTest() {
    val auth = PakayFirebase.auth
    val db = PakayFirebase.db
    val scope = rememberCoroutineScope()
    val uriHandler = LocalUriHandler.current
    var registering by remember { mutableStateOf(false) }
    var storeName by remember { mutableStateOf("") }
    var needsSetup by remember { mutableStateOf(false) }
    var stores by remember { mutableStateOf<List<Establishment>>(emptyList()) }
    var selected by remember { mutableStateOf<Establishment?>(null) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var status by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var signedIn by remember { mutableStateOf(auth.currentUser != null) }
    var verified by remember { mutableStateOf(auth.currentUser?.isEmailVerified == true) }
    var confirmDeletion by remember { mutableStateOf(false) }

    fun run(fallback: String, work: suspend () -> Unit) {
        if (busy) return
        busy = true
        status = ""
        scope.launch {
            try { work() }
            catch (error: CancellationException) { throw error }
            catch (error: Exception) {
                if (BuildConfig.DEBUG) android.util.Log.w("PakayComercial", fallback, error)
                status = (error as? com.google.firebase.functions.FirebaseFunctionsException)?.message ?: fallback
            } finally { busy = false }
        }
    }

    suspend fun refresh(openOnlyStore: Boolean = false) {
        val user = auth.currentUser ?: return
        user.reload().await()
        verified = user.isEmailVerified
        if (!verified) {
            status = "Verifica tu correo para acceder al almacén."
            return
        }
        user.getIdToken(true).await()
        val account = db.collection("accounts").document(user.uid).get(Source.SERVER).await()
        needsSetup = !account.exists()
        if (needsSetup) return
        val idPattern = Regex("[A-Za-z0-9_-]{1,128}")
        val ids = (listOf(account.getString("establishmentId")) +
            (account.get("establishmentIds") as? List<*>)?.filterIsInstance<String>().orEmpty())
            .filterNotNull().distinct().filter { it.matches(idPattern) }
        stores = coroutineScope {
            ids.map { id ->
                async {
                    val doc = db.collection("establishments").document(id).get(Source.SERVER).await()
                    Establishment(id, doc.getString("name") ?: id, doc.getBoolean("active") == true)
                }
            }.awaitAll().sortedBy { it.name }
        }
        if (stores.none { it.active }) status = "Tu cuenta no tiene establecimientos activos."
        if (openOnlyStore && stores.size == 1) selected = stores.single().takeIf { it.active }
    }

    fun logout() {
        auth.signOut()
        signedIn = false
        verified = false
        selected = null
        stores = emptyList()
        password = ""
        storeName = ""
        status = ""
        needsSetup = false
    }

    LaunchedEffect(Unit) {
        if (signedIn) run("No se pudo verificar el acceso. Comprueba la conexión.") { refresh(true) }
    }
    selected?.let { store ->
        key(store.id) {
            CloudWarehouseScreen(
                establishment = store.id, establishmentName = store.name,
                back = { selected = null }, logout = ::logout,
            )
        }
        return
    }

    MaterialTheme(colorScheme = pakayColors()) {
        Column(
            Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Image(painterResource(R.drawable.pakay_logo), "PAKAY", Modifier.fillMaxWidth().height(114.dp))
            if (!signedIn) {
                if (registering) Text("Prueba gratuita de 30 días sin tarjeta", style = MaterialTheme.typography.titleLarge)
                OutlinedTextField(email, { email = it }, label = { Text("Correo electrónico") }, singleLine = true)
                OutlinedTextField(password, { password = it }, label = { Text("Contraseña") },
                    visualTransformation = PasswordVisualTransformation(), singleLine = true)
                Button({
                    if (registering) run("No se pudo completar el alta. Revisa el correo y la contraseña.") {
                        val result = auth.createUserWithEmailAndPassword(email.trim(), password).await()
                        password = ""
                        signedIn = true
                        result.user?.sendEmailVerification()?.await()
                        status = "Revisa tu correo y verifica la cuenta."
                    } else run("No se pudo iniciar sesión. Comprueba tus datos y la conexión.") {
                        auth.signInWithEmailAndPassword(email.trim(), password).await()
                        password = ""
                        signedIn = true
                        refresh(true)
                    }
                }, enabled = !busy && email.isNotBlank() && password.isNotBlank()) {
                    Text(if (registering) "CREAR CUENTA" else "INICIAR SESIÓN")
                }
                TextButton({ registering = !registering }, enabled = !busy) {
                    Text(if (registering) "Ya tengo cuenta" else "Crear cuenta gratuita")
                }
                if (!registering) TextButton({
                    run("No se pudo solicitar la recuperación.") {
                        auth.sendPasswordResetEmail(email.trim()).await()
                        status = "Revisa tu correo para recuperar la contraseña."
                    }
                }, enabled = !busy && email.isNotBlank()) { Text("RECUPERAR CONTRASEÑA") }
            } else {
                if (!verified) {
                    Text("Verifica tu correo electrónico")
                    Button({ run("No se pudo comprobar el correo.") { refresh(true) } }, enabled = !busy) {
                        Text("YA HE VERIFICADO MI CORREO")
                    }
                    TextButton({
                        run("No se pudo enviar el correo.") {
                            auth.currentUser?.sendEmailVerification()?.await()
                            status = "Correo de verificación solicitado."
                        }
                    }, enabled = !busy) { Text("REENVIAR VERIFICACIÓN") }
                } else if (needsSetup) {
                    OutlinedTextField(storeName, { storeName = it.take(100) },
                        label = { Text("Nombre del establecimiento") }, singleLine = true)
                    Button({
                        run("No se pudo activar la prueba.") {
                            PakayFirebase.functions.getHttpsCallable("registerTrial")
                                .call(mapOf("name" to storeName.trim())).await()
                            refresh(true)
                        }
                    }, enabled = !busy && storeName.trim().length >= 2) { Text("ACTIVAR PRUEBA") }
                } else {
                    Text("Establecimientos", style = MaterialTheme.typography.titleLarge)
                    stores.forEach { store ->
                        Button({ selected = store }, Modifier.fillMaxWidth(), enabled = !busy && store.active) {
                            Text(if (store.active) store.name else store.name + " · Suspendido")
                        }
                    }
                    TextButton({ run("No se pudo actualizar la lista.") { refresh() } }, enabled = !busy) {
                        Text("ACTUALIZAR ESTABLECIMIENTOS")
                    }
                }
                TextButton({ confirmDeletion = true }, enabled = !busy) { Text("ELIMINAR CUENTA") }
                OutlinedButton(::logout, enabled = !busy) { Text("CERRAR SESIÓN") }
            }
            TextButton({
                try { uriHandler.openUri(PakayFirebase.privacyUrl) }
                catch (_: IllegalArgumentException) { status = "No se pudo abrir la política de privacidad." }
            }) { Text("POLÍTICA DE PRIVACIDAD") }
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (status.isNotBlank()) Text(status)
        }
        if (confirmDeletion) {
            AlertDialog(
                onDismissRequest = { confirmDeletion = false },
                title = { Text("Eliminar cuenta") },
                text = { Text("Enviaremos la solicitud de eliminación de tu cuenta y sus datos asociados a administración.") },
                confirmButton = {
                    TextButton({
                        confirmDeletion = false
                        run("No se pudo registrar la solicitud.") {
                            PakayFirebase.functions.getHttpsCallable("requestAccountDeletion").call().await()
                            status = "Solicitud de eliminación registrada."
                        }
                    }) { Text("SOLICITAR ELIMINACIÓN") }
                },
                dismissButton = { TextButton({ confirmDeletion = false }) { Text("CANCELAR") } },
            )
        }
    }
}
