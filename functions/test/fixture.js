const assert = require("node:assert/strict");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, Timestamp } = require("firebase-admin/firestore");
const { accessHandlers } = require("../access");
const { billingHandlers } = require("../billing");
const { warehouseHandler } = require("../inventory");

const projectId = "demo-pakay";
for (const name of ["FIRESTORE_EMULATOR_HOST", "FIREBASE_AUTH_EMULATOR_HOST"]) {
  assert.match(process.env[name] ?? "", /^(127\.0\.0\.1|localhost):\d+$/,
    "Run the suite against the local demo-pakay Firebase emulators.");
}
const app = initializeApp({ projectId });
const db = getFirestore(app);
const auth = getAuth(app);
const millis = Date.now();

function request(uid, data = {}, verified = true, email = uid + "@example.test") {
  return { auth: { uid, token: { email_verified: verified, email } }, data };
}

async function clearDatabase() {
  const response = await fetch("http://" + process.env.FIRESTORE_EMULATOR_HOST +
    "/emulator/v1/projects/" + projectId + "/databases/(default)/documents", { method: "DELETE" });
  assert.equal(response.status, 200);
}

async function seedStore(id, ownerUid, expiry = millis + 86_400_000, extra = {}) {
  const account = db.doc("accounts/" + ownerUid);
  const old = (await account.get()).data();
  await Promise.all([
    db.doc("establishments/" + id).set({
      name: id, ownerUid, active: true, license: "trial",
      startsAt: Timestamp.fromMillis(millis - 86_400_000), expiresAt: Timestamp.fromMillis(expiry), ...extra,
    }),
    account.set({
      email: ownerUid + "@example.test",
      establishmentId: old?.establishmentId ?? id,
      establishmentIds: [...new Set([...(old?.establishmentIds ?? []), id])],
    }),
  ]);
}

function stripeFixture(livemode = false) {
  const coupons = new Map(), sessions = new Map(), subscriptions = new Map(), idempotent = new Map();
  const calls = [];
  let failAfterCreate = false;
  let failBeforeCreate = false;
  let failRead = false;
  const stripe = {
    coupons: {
      async create(spec, { idempotencyKey }) {
        if (!coupons.has(idempotencyKey)) coupons.set(idempotencyKey, { id: "coupon_" + (coupons.size + 1), spec });
        return coupons.get(idempotencyKey);
      },
    },
    checkout: { sessions: {
      async create(params, { idempotencyKey }) {
        calls.push(params);
        if (failBeforeCreate) { failBeforeCreate = false; throw Error("Provider unavailable before create"); }
        if (!idempotent.has(idempotencyKey)) {
          const id = "cs_test_" + (sessions.size + 1);
          sessions.set(id, {
            id, livemode, status: "open", url: "https://checkout.stripe.com/" + id,
            metadata: params.metadata, client_reference_id: params.client_reference_id,
            expires_at: params.expires_at, subscription: null,
          });
          idempotent.set(idempotencyKey, id);
        }
        const session = sessions.get(idempotent.get(idempotencyKey));
        if (failAfterCreate) { failAfterCreate = false; throw Error("Response lost after create"); }
        return session;
      },
      async *list() {
        if (failRead) throw Error("Provider unavailable");
        yield* sessions.values();
      },
      async retrieve(id) {
        if (failRead) throw Error("Provider unavailable");
        return sessions.get(id);
      },
      async expire(id) {
        const session = sessions.get(id);
        if (session.status !== "open") throw Error("Session no longer open");
        session.status = "expired";
        return session;
      },
    } },
    subscriptions: { async retrieve(id) { return subscriptions.get(id); } },
    billingPortal: { sessions: {
      async create(spec) { return { url: "https://billing.stripe.com/session/" + spec.customer, spec }; },
    } },
  };

  function registerSubscription(session) {
    const id = "sub_test_" + (subscriptions.size + 1);
    const sub = {
      id, livemode, status: "active", customer: "cus_" + id,
      cancel_at_period_end: false, metadata: { ...session.metadata }, latest_invoice: null,
    };
    session.status = "complete";
    session.subscription = sub.id;
    subscriptions.set(sub.id, sub);
    return sub;
  }

  return {
    stripe, coupons, sessions, calls, registerSubscription,
    lostResponse() { failAfterCreate = true; },
    unavailableOnCreate() { failBeforeCreate = true; },
    unavailableOnRead(value) { failRead = value; },
  };
}

function fixture(mode = "test") {
  let time = millis;
  const stripe = stripeFixture(mode === "live");
  const common = { db, now: () => time, mode };
  return {
    ...stripe, time: () => time, advance: delta => { time += delta; },
    access: accessHandlers({ ...common, auth }),
    inventory: warehouseHandler(common),
    billing: billingHandlers({
      ...common, stripeClient: () => stripe.stripe, checkoutOrigin: () => "https://staging.example.test",
    }),
  };
}

module.exports = { auth, clearDatabase, db, fixture, millis, projectId, request, seedStore };
