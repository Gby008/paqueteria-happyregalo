const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const Stripe = require("stripe");
const { accessHandlers, pricingValue } = require("./access");
const { billingHandlers } = require("./billing");
const { warehouseHandler } = require("./inventory");
const { deploymentMode, stripeKeyMatchesMode } = require("./deployment");

const app = initializeApp();
const region = "europe-west1";
const mode = process.env.PAKAY_BILLING_MODE === "live" ? "live" : "test";
const billingTag = mode === "live" ? "Live" : "Test";
const stripeKey = defineSecret(`STRIPE_${billingTag.toUpperCase()}_SECRET_KEY`);
const stripeWebhookSecret = defineSecret(`STRIPE_${billingTag.toUpperCase()}_WEBHOOK_SECRET`);

function guardProject() {
  const project = process.env.GCLOUD_PROJECT || app.options.projectId;
  if (deploymentMode(project, process.env) !== mode) {
    throw new HttpsError("failed-precondition", "Configura un proyecto independiente para este entorno de PAKAY Comercial.");
  }
}

function stripeClient() {
  const key = stripeKey.value();
  if (!stripeKeyMatchesMode(key, mode)) {
    throw new HttpsError("failed-precondition", "La clave de Stripe debe corresponder al entorno de PAKAY.");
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

const access = accessHandlers({ db: getFirestore(), auth: getAuth(), mode });
const warehouse = warehouseHandler({ db: getFirestore(), mode });
const billing = billingHandlers({ db: getFirestore(), stripeClient, checkoutOrigin, mode });

function callable(handler, secrets = []) {
  return onCall({ region, secrets, timeoutSeconds: 120 }, async request => {
    guardProject();
    try { return await handler(request); }
    catch (error) {
      if (error instanceof HttpsError) throw error;
      if (error.type?.startsWith("Stripe")) {
        console.warn("Stripe request incomplete", error.type, error.code);
        throw new HttpsError("unavailable", "Stripe no pudo confirmar la operación. Puedes volver a intentarlo.");
      }
      throw error;
    }
  });
}

for (const [name, handler] of Object.entries(access)) exports[name] = callable(handler);
exports.getPricing = callable(async () => pricingValue((await getFirestore().doc("commercial/pricing").get()).data()));
exports.changeInventory = callable(warehouse);
exports[`get${billingTag}Billing`] = callable(billing.getTestBilling);
exports[`create${billingTag}Checkout`] = callable(billing.createTestCheckout, [stripeKey]);
exports[`reconcile${billingTag}Checkout`] = callable(billing.reconcileTestCheckout, [stripeKey]);
exports[`cancel${billingTag}Checkout`] = callable(billing.cancelTestCheckout, [stripeKey]);
exports[`create${billingTag}BillingPortal`] = callable(billing.createTestBillingPortal, [stripeKey]);

exports[`stripe${billingTag}Webhook`] = onRequest({
  region, secrets: [stripeKey, stripeWebhookSecret], timeoutSeconds: 120,
}, async (req, res) => {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");
  let stripe;
  let secret;
  try {
    guardProject();
    stripe = stripeClient();
    secret = stripeWebhookSecret.value();
    if (!secret?.startsWith("whsec_")) throw Error("Missing webhook secret");
  } catch {
    return res.status(503).send("Billing environment unavailable");
  }
  let event;
  try { event = stripe.webhooks.constructEvent(req.rawBody, req.get("stripe-signature"), secret); }
  catch { return res.status(400).send("Invalid signature"); }
  if (event.livemode !== (mode === "live")) return res.status(400).send("Billing mode mismatch");
  try {
    await billing.handleEvent(stripe, event);
    return res.status(200).send("Received");
  } catch (error) {
    console.error("Stripe webhook needs retry", event.id, error.code ?? error.name);
    return res.status(500).send("Retry");
  }
});
