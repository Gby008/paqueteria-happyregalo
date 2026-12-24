import { initializeApp } from "firebase/app";
import { connectAuthEmulator, getAuth } from "firebase/auth";
import { connectFirestoreEmulator, getFirestore } from "firebase/firestore";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";

export const byId = id => document.getElementById(id);
export const setStatus = message => { byId("status").textContent = message; };
const loopback = ["localhost", "127.0.0.1"].includes(location.hostname);

export async function connect(appName) {
  let options;
  if (loopback) {
    options = { projectId: "demo-pakay", apiKey: "fake-api-key", appId: "1:123456789:web:1a2b3c4d5e6f" };
  } else {
    const path = "/firebase-config.js";
    const { firebaseConfig, expectedTestProjectId } = await import(path);
    if (!expectedTestProjectId || expectedTestProjectId === "pakay-e8893" ||
        expectedTestProjectId !== firebaseConfig?.projectId) {
      throw Error("Configura el proyecto independiente de pruebas.");
    }
    options = firebaseConfig;
  }
  const app = initializeApp(options, appName);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const functions = getFunctions(app, "europe-west1");
  if (loopback) {
    connectAuthEmulator(auth, "http://" + location.hostname + ":9099", { disableWarnings: true });
    connectFirestoreEmulator(db, location.hostname, 8080);
    connectFunctionsEmulator(functions, location.hostname, 5001);
  }
  return { auth, db, call: async (name, data) => (await httpsCallable(functions, name, { timeout: 125_000 })(data)).data };
}

export function message(error) {
  switch (error.code) {
    case "auth/email-already-in-use": return "El correo ya está registrado. Inicia sesión o recupera la contraseña.";
    case "auth/weak-password": return "Usa al menos seis caracteres en la contraseña.";
    case "auth/invalid-credential": return "Comprueba el correo y la contraseña.";
    case "auth/too-many-requests": return "Se han realizado varios intentos. Prueba de nuevo en unos minutos.";
    case "auth/network-request-failed": return "No se pudo conectar. Comprueba tu conexión.";
    case "functions/internal": return "PAKAY no pudo confirmar la operación. Vuelve a intentarlo.";
    default: return error.message || "Operación no disponible.";
  }
}

export function option(value, label) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

export const currency = cents => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(cents / 100);
export const date = value => new Intl.DateTimeFormat("es-ES", { dateStyle: "medium", timeZone: "Europe/Madrid" }).format(value);
