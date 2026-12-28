const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore } = require("firebase-admin/firestore");
const Stripe = require("stripe");
const { accessHandlers, pricingValue } = require("./access");
const { billingHandlers } = require("./billing");
const { warehouseHandler } = require("./inventory");
const { deploymentMode, stripeKeyMatchesMode, billingFunctionNames } = require("./deployment");

const app = initializeApp();
const region = "europe-west1";
const db = getFirestore();
const auth = getAuth();
const access = { test: accessHandlers({ db, auth }), live: accessHandlers({ db, auth, mode: "live" }) };
const warehouse = { test: warehouseHandler({ db }), live: warehouseHandler({ db, mode: "live" }) };

function guardProject(expectedMode) {
  const project = process.env.GCLOUD_PROJECT || app.options.projectId;
  const mode = deploymentMode(project, process.env);
  if (!mode || (expectedMode && mode !== expectedMode)) {
    throw new HttpsError("failed-precondition", "Configura un proyecto independiente para este entorno de PAKAY Comercial.");
  }
  return mode;
}

function stripeClient(secret, mode) {
  const key = secret.value();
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

function callable(handler, secrets = [], expectedMode) {
  return onCall({ region, secrets, timeoutSeconds: 120 }, async request => {
    const mode = guardProject(expectedMode);
    try { return await handler(request, mode); }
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

for (const name of Object.keys(access.test)) exports[name] = callable((request, mode) => access[mode][name](request));
exports.getPricing = callable(async () => pricingValue((await db.doc("commercial/pricing").get()).data()));
exports.changeInventory = callable((request, mode) => warehouse[mode](request));

// Firebase discovers functions before supplying project environment variables.
for (const mode of ["test", "live"]) {
  const names = billingFunctionNames(mode);
  const key = defineSecret(`STRIPE_${mode.toUpperCase()}_SECRET_KEY`);
  const signature = defineSecret(`STRIPE_${mode.toUpperCase()}_WEBHOOK_SECRET`);
  const client = () => stripeClient(key, mode);
  const billing = billingHandlers({ db, stripeClient: client, checkoutOrigin, mode });

  exports[names.status] = callable(billing.getTestBilling, [], mode);
  exports[names.checkout] = callable(billing.createTestCheckout, [key], mode);
  exports[names.reconcile] = callable(billing.reconcileTestCheckout, [key], mode);
  exports[names.cancel] = callable(billing.cancelTestCheckout, [key], mode);
  exports[names.portal] = callable(billing.createTestBillingPortal, [key], mode);

  exports[names.webhook] = onRequest({ region, secrets: [key, signature], timeoutSeconds: 120 }, async (req, res) => {
    if (req.method !== "POST") return res.status(405).send("Method not allowed");
    let stripe;
    let secret;
    try {
      guardProject(mode);
      stripe = client();
      secret = signature.value();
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
}
