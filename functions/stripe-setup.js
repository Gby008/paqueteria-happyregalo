const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseEnv } = require("node:util");

const webhookUrl = "http://127.0.0.1:5001/demo-pakay/europe-west1/stripeTestWebhook";
const webhookEvents = [
  "checkout.session.completed",
  "checkout.session.expired",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
  "invoice.paid",
  "invoice.payment_failed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
];

function localSecrets() {
  try {
    return parseEnv(readFileSync(join(__dirname, ".secret.local"), "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error("Crea functions/.secret.local a partir de functions/.secret.local.example.");
    }
    throw new Error("Revisa el formato y los permisos de functions/.secret.local.");
  }
}

async function checkSetting(label, read, isReady, instructions) {
  try {
    const ready = isReady(await read());
    return { label, ready, instructions };
  } catch (error) {
    const help = {
      401: "Comprueba la clave secreta en el sandbox de Stripe.",
      403: "La clave de prueba necesita permiso de lectura para este ajuste.",
    };
    return {
      label, ready: false,
      instructions: help[error.statusCode] ?? "Stripe no pudo responder. Vuelve a ejecutar la comprobación.",
    };
  }
}

async function checkSetup(key, signingSecret) {
  const Stripe = require("stripe");
  const stripe = new Stripe(key, { timeout: 10_000, maxNetworkRetries: 1 });
  const results = await Promise.all([
    checkSetting("Stripe Tax", () => stripe.tax.settings.retrieve(),
      settings => settings.status === "active" && Boolean(settings.head_office?.address?.country),
      "Completa el domicilio fiscal y la configuración de Stripe Tax del sandbox."),
    checkSetting("Registro fiscal de prueba", () => stripe.tax.registrations.list({ status: "active", limit: 1 }),
      registrations => registrations.data.length > 0,
      "Añade un registro fiscal de prueba activo para el escenario que quieras comprobar."),
    checkSetting("Portal de facturación", () => stripe.billingPortal.configurations.list({ active: true, is_default: true, limit: 1 }),
      configurations => configurations.data[0]?.features?.invoice_history?.enabled === true,
      "Activa la configuración predeterminada del portal y el historial de facturas."),
  ]);
  results.push({
    label: "Formato de la clave de firma del webhook",
    ready: /^whsec_[A-Za-z0-9_]+$/.test(signingSecret ?? ""),
    instructions: "Guarda la clave de firma que muestra stripe:listen en functions/.secret.local.",
  });
  for (const result of results) {
    console.log(result.ready ? `OK · ${result.label}` : `Pendiente · ${result.label}. ${result.instructions}`);
  }
  if (results.every(result => result.ready)) {
    console.log("Configuración lista para probar un pago y comprobar la entrega del webhook.");
  } else {
    process.exitCode = 1;
  }
}

function startListener(key) {
  const listener = spawn("stripe", ["listen", "--events", webhookEvents.join(","), "--forward-to", webhookUrl], {
    env: { ...process.env, STRIPE_API_KEY: key },
    stdio: "inherit",
  });
  listener.once("error", error => {
    console.error(error.code === "ENOENT" ? "Instala Stripe CLI y vuelve a ejecutar stripe:listen." : "No se pudo iniciar Stripe CLI.");
    process.exitCode = 1;
  });
  listener.once("exit", (code, signal) => {
    process.exitCode = signal === "SIGINT" ? 0 : (code ?? 1);
  });
}

async function main() {
  const mode = process.argv[2];
  const { STRIPE_TEST_SECRET_KEY: key, STRIPE_TEST_WEBHOOK_SECRET: signingSecret } = localSecrets();
  if (!/^(?:sk|rk|rkcs)_test_[A-Za-z0-9_]+$/.test(key ?? "")) {
    throw new Error("Guarda una clave secreta de Stripe de pruebas en functions/.secret.local.");
  }
  if (mode === "listen") startListener(key);
  else if (mode === "check") await checkSetup(key, signingSecret);
  else throw new Error("Usa npm run stripe:check o npm run stripe:listen desde functions.");
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
