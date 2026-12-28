const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const Stripe = require("stripe");
const { accessHandlers, pricingValue } = require("./access");
const { billingHandlers } = require("./billing");
const { warehouseHandler } = require("./inventory");

const app = initializeApp();
const region = "europe-west1";
const stripeTestKey = defineSecret("STRIPE_TEST_SECRET_KEY");
const stripeWebhookSecret = defineSecret("STRIPE_TEST_WEBHOOK_SECRET");

function guardProject() {
  const project = process.env.GCLOUD_PROJECT || app.options.projectId;
  const local = process.env.FUNCTIONS_EMULATOR === "true";
  if (local && project === "demo-pakay" && process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST) return;
  if (!local && project && project !== "pakay-e8893" && project === process.env.PAKAY_TEST_PROJECT_ID) return;
  throw new HttpsError("failed-precondition", "PAKAY comercial requiere un proyecto independiente de pruebas.");
}

function stripeClient() {
  const key = stripeTestKey.value();
  if (typeof key !== "string" || !/^(?:sk|rk|rkcs)_test_/.test(key)) {
    throw new HttpsError("failed-precondition", "Stripe de prueba aún no está configurado.");
  }
  return new Stripe(key, { maxNetworkRetries: 2, timeout: 10_000 });
}

function checkoutOrigin() {
  const origin = process.env.BILLING_RETURN_ORIGIN ??
    (process.env.FUNCTIONS_EMULATOR === "true" ? "http://127.0.0.1:5000" : undefined);
  if (!origin || !URL.canParse(origin)) throw new HttpsError("failed-precondition", "Configura el origen de retorno de Stripe.");
  const value = new URL(origin);
  const local = process.env.FUNCTIONS_EMULATOR === "true" &&
    value.protocol === "http:" && ["localhost", "127.0.0.1"].includes(value.hostname);
  if ((!local && value.protocol !== "https:") || value.username || value.password ||
      value.pathname !== "/" || value.search || value.hash) {
    throw new HttpsError("failed-precondition", "Origen de retorno de Stripe no válido.");
  }
  return value.origin;
}

const access = accessHandlers({ db: getFirestore(), auth: getAuth() });
const warehouse = warehouseHandler({ db: getFirestore() });
const billing = billingHandlers({ db: getFirestore(), stripeClient, checkoutOrigin });

function callable(handler, secrets = []) {
  return onCall({ region, secrets, timeoutSeconds: 120 }, async request => {
    guardProject();
    try { return await handler(request); }
    catch (error) {
      if (error instanceof HttpsError) throw error;
      if (error.type?.startsWith("Stripe")) {
        console.warn("Stripe test request incomplete", error.type, error.code);
        throw new HttpsError("unavailable", "Stripe de prueba no pudo confirmar la operación. Puedes volver a intentarlo.");
      }
      throw error;
    }
  });
}

for (const [name, handler] of Object.entries(access)) exports[name] = callable(handler);
exports.getPricing = callable(async () => pricingValue((await getFirestore().doc("commercial/pricing").get()).data()));
exports.changeInventory = callable(warehouse);
exports.getTestBilling = callable(billing.getTestBilling);
exports.createTestCheckout = callable(billing.createTestCheckout, [stripeTestKey]);
exports.reconcileTestCheckout = callable(billing.reconcileTestCheckout, [stripeTestKey]);
exports.cancelTestCheckout = callable(billing.cancelTestCheckout, [stripeTestKey]);
exports.createTestBillingPortal = callable(billing.createTestBillingPortal, [stripeTestKey]);

exports.stripeTestWebhook = onRequest({
  region, secrets: [stripeTestKey, stripeWebhookSecret], timeoutSeconds: 120,
}, async (req, res) => {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");
  let stripe;
  let secret;
  try {
    guardProject();
    stripe = stripeClient();
    secret = stripeWebhookSecret.value();
    if (!secret?.startsWith("whsec_")) throw Error("Missing test webhook secret");
  } catch {
    return res.status(503).send("Test mode required");
  }
  let event;
  try { event = stripe.webhooks.constructEvent(req.rawBody, req.get("stripe-signature"), secret); }
  catch { return res.status(400).send("Invalid signature"); }
  if (event.livemode !== false) return res.status(400).send("Test mode required");
  try {
    await billing.handleEvent(stripe, event);
    return res.status(200).send("Received");
  } catch (error) {
    console.error("Stripe test webhook needs retry", event.id, error.code ?? error.name);
    return res.status(500).send("Retry");
  }
});
