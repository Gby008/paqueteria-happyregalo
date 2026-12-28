const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const { after, beforeEach, test } = require("node:test");
const Stripe = require("stripe");
const { Timestamp } = require("firebase-admin/firestore");
const { deploymentMode, stripeKeyMatchesMode } = require("../deployment");
const { clearDatabase, db, fixture, millis, request, seedStore } = require("./fixture");

const DAY = 86_400_000;
const place = { establishmentId: "shop" };
const owner = data => request("owner", { ...place, ...data });
const account = async () => seedStore("shop", "owner", millis - 1000);

function event(type, object, seconds = 100, id = type.replaceAll(".", "_") + "_" + seconds) {
  return { id, type, created: seconds, livemode: false, data: { object } };
}

function invoice(sub, end, extra = {}) {
  return {
    id: "in_" + end, livemode: false, status: "paid", currency: "eur", amount_paid: 1803,
    parent: { subscription_details: { subscription: sub.id } },
    lines: { data: [{
      period: { end: Math.floor(end / 1000) },
      parent: { subscription_item_details: { subscription: sub.id, proration: false } },
    }] },
    ...extra,
  };
}

async function start(f, plan = "monthly") {
  const checkout = await f.billing.createTestCheckout(owner({ plan }));
  const sessionId = new URL(checkout.url).pathname.slice(1);
  return f.sessions.get(sessionId);
}

beforeEach(clearDatabase);
after(() => db.terminate());

test("checkout uses agreed server prices and collects tax and business details", async () => {
  const f = fixture();
  await account();
  const monthly = await start(f);
  assert.equal(f.calls[0].line_items[0].price_data.unit_amount, 1490);
  assert.equal(f.calls[0].line_items[0].price_data.recurring.interval, "month");
  assert.equal(f.calls[0].line_items[0].price_data.tax_behavior, "exclusive");
  assert.deepEqual(f.calls[0].automatic_tax, { enabled: true });
  assert.deepEqual(f.calls[0].tax_id_collection, { enabled: true });
  assert.equal(f.calls[0].billing_address_collection, "required");
  assert.equal(f.calls[0].success_url, "https://staging.example.test/contratar.html?checkout=success");
  assert.equal(f.calls[0].cancel_url, "https://staging.example.test/contratar.html?checkout=cancelled");
  assert.equal(monthly.livemode, false);
  assert.equal((await f.billing.cancelTestCheckout(owner())).state, "expired");
  await start(f, "annual");
  assert.equal(f.calls[1].line_items[0].price_data.unit_amount, 14900);
  assert.equal(f.calls[1].line_items[0].price_data.recurring.interval, "year");
});

test("regular retries resume the same checkout and a competing plan waits", async () => {
  const f = fixture();
  await account();
  const a = await start(f);
  const b = await start(f);
  assert.equal(a.id, b.id);
  assert.equal(f.sessions.size, 1);
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "annual" })), { code: "failed-precondition" });
});

test("lost Stripe response resumes once and keeps the original price snapshot", async () => {
  const f = fixture();
  await account();
  f.lostResponse();
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "launch" })), /Response lost/);
  const config = (await f.billing.getTestBilling(owner())).pendingPlan;
  assert.equal(config, "launch");
  await db.doc("commercial/pricing").set({
    monthlyCents: 1600, annualCents: 15000, promoCents: 1000, promoMonths: 6, promoLimit: 50, promoEnabled: true,
  });
  const session = await start(f, "launch");
  assert.equal(session.id, "cs_test_1");
  assert.equal(f.sessions.size, 1);
  assert.equal(f.coupons.size, 1);
  const coupon = [...f.coupons.values()][0].spec;
  assert.equal(coupon.amount_off, 500);
  assert.equal(coupon.duration, "repeating");
  assert.equal(coupon.duration_in_months, 12);
  assert.equal(f.calls[1].line_items[0].price_data.unit_amount, 1490);
});

test("lost response is reconciled from Stripe after the creation window", async () => {
  const f = fixture();
  await account();
  f.lostResponse();
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "monthly" })), /Response lost/);
  f.advance(90_000);
  const session = await start(f);
  assert.equal(session.id, "cs_test_1");
  assert.equal(f.calls.length, 1);
});

test("expired unknown attempts free a promotion once Stripe confirms no session", async () => {
  const f = fixture();
  await account();
  f.unavailableOnCreate();
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "launch" })), /Provider unavailable/);
  f.advance(32 * 60_000);
  const session = await start(f, "launch");
  assert.equal(session.id, "cs_test_1");
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 1);
  assert.equal((await db.doc("stripeTestPromoClaims/owner").get()).data().attemptId, session.metadata.attemptId);
});

test("a provider outage during recovery keeps the seat reserved until a successful check", async () => {
  const f = fixture();
  await account();
  f.unavailableOnCreate();
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "launch" })), /Provider unavailable/);
  f.advance(32 * 60_000);
  f.unavailableOnRead(true);
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "launch" })), /Provider unavailable/);
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 1);
  f.unavailableOnRead(false);
  assert.equal((await f.billing.cancelTestCheckout(owner())).state, "expired");
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 0);
});

test("only one of two concurrent customers can reserve the 50th launch seat", async () => {
  const f = fixture();
  await account();
  await seedStore("second", "another");
  await db.doc("stripeTestPromo/counter").set({ used: 49 });
  const outcomes = await Promise.allSettled([
    f.billing.createTestCheckout(owner({ plan: "launch" })),
    f.billing.createTestCheckout(request("another", { establishmentId: "second", plan: "launch" })),
  ]);
  assert.equal(outcomes.filter(item => item.status === "fulfilled").length, 1);
  assert.equal(outcomes.find(item => item.status === "rejected").reason.code, "failed-precondition");
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 50);
});

test("the launch discount is claimed once per customer across all their sites", async () => {
  const f = fixture();
  await account();
  await seedStore("second", "owner");
  await start(f, "launch");
  await assert.rejects(f.billing.createTestCheckout(owner({ establishmentId: "second", plan: "launch" })),
    { code: "failed-precondition" });
  assert.equal((await f.billing.getTestBilling(owner({ establishmentId: "second" }))).launchEligible, false);
  assert.equal((await f.billing.cancelTestCheckout(owner())).state, "expired");
  const checkout = await f.billing.createTestCheckout(owner({ establishmentId: "second", plan: "launch" }));
  assert.equal(checkout.state, "open");
  assert.equal((await db.doc("stripeTestPromoClaims/owner").get()).data().warehouseId, "second");
});

test("Stripe expiry frees a promotion without a stored session ID and is idempotent", async () => {
  const f = fixture();
  await account();
  f.lostResponse();
  await assert.rejects(f.billing.createTestCheckout(owner({ plan: "launch" })), /Response lost/);
  const session = f.sessions.get("cs_test_1");
  session.status = "expired";
  const expired = event("checkout.session.expired", session);
  await f.billing.handleEvent(f.stripe, expired);
  await f.billing.handleEvent(f.stripe, expired);
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 0);
  await start(f, "launch");
  await f.billing.handleEvent(f.stripe, expired);
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 1);
});

test("a paid invoice may arrive first and extends only the paying site's license", async () => {
  const f = fixture();
  await account();
  await seedStore("second", "owner", millis - 1000);
  const session = await start(f, "launch");
  const sub = f.registerSubscription(session);
  const payment = event("invoice.paid", invoice(sub, millis + 31 * DAY));
  await f.billing.handleEvent(f.stripe, payment);
  await f.billing.handleEvent(f.stripe, payment);
  await f.billing.handleEvent(f.stripe, event("checkout.session.completed", session, 101));
  assert.equal((await db.doc("stripeTestEvents/" + payment.id).get()).exists, true);
  assert.equal((await db.doc("stripeTestCheckoutLocks/shop").get()).exists, false);
  assert.equal((await db.doc("stripeTestPromoClaims/owner").get()).data().state, "redeemed");
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 1);
  assert.equal((await f.inventory(owner({ action: "enter", code: "AFTER-PAYMENT", size: 2 }))).result, "B01");
  await assert.rejects(f.inventory(owner({ establishmentId: "second", action: "enter", code: "AFTER-PAYMENT", size: 2 })),
    { code: "failed-precondition" });
});

test("completed Checkout without a paid invoice and failed payment cannot activate a license", async () => {
  const f = fixture();
  await account();
  const session = await start(f);
  const sub = f.registerSubscription(session);
  sub.status = "incomplete";
  sub.latest_invoice = invoice(sub, millis + 31 * DAY, { status: "open", amount_paid: 0 });
  await f.billing.handleEvent(f.stripe, event("checkout.session.completed", session));
  await f.billing.handleEvent(f.stripe, event("invoice.payment_failed", sub.latest_invoice));
  assert.equal((await db.doc("establishments/shop").get()).data().testPaidUntil, undefined);
  assert.equal((await f.billing.getTestBilling(owner())).subscriptionStatus, "incomplete");
  await assert.rejects(f.inventory(owner({ action: "enter", code: "UNPAID", size: 2 })), { code: "failed-precondition" });
});

test("the owner can confirm a paid Checkout while its webhook is delayed", async () => {
  const f = fixture();
  await account();
  await seedStore("second", "owner", millis - 1000);
  await db.doc("accounts/staff").set({ establishmentId: "shop" });
  const session = await start(f);
  const sub = f.registerSubscription(session);
  sub.status = "incomplete";
  const periodEnd = Math.floor((millis + 31 * DAY) / 1000) * 1000;
  sub.latest_invoice = invoice(sub, periodEnd, { status: "open", amount_paid: 0 });

  await assert.rejects(f.billing.reconcileTestCheckout(request("staff", place)), { code: "permission-denied" });
  assert.equal((await f.billing.reconcileTestCheckout(owner({ establishmentId: "second" }))).state, "none");
  assert.equal((await f.billing.reconcileTestCheckout(owner())).state, "processing");
  assert.equal((await f.billing.getTestBilling(owner())).paidUntil, null);
  await assert.rejects(f.inventory(owner({ action: "enter", code: "BEFORE-PAYMENT", size: 2 })), { code: "failed-precondition" });

  sub.status = "active";
  sub.latest_invoice = invoice(sub, periodEnd);
  f.unavailableOnRead(true);
  await assert.rejects(f.billing.reconcileTestCheckout(owner()), /Provider unavailable/);
  assert.equal((await f.billing.getTestBilling(owner())).pendingPlan, "monthly");
  f.unavailableOnRead(false);

  assert.equal((await f.billing.reconcileTestCheckout(owner())).state, "paid");
  assert.equal((await f.billing.reconcileTestCheckout(owner())).state, "none");
  assert.equal(f.calls.length, 1);
  const paid = event("invoice.paid", sub.latest_invoice);
  await f.billing.handleEvent(f.stripe, paid);
  const status = await f.billing.getTestBilling(owner());
  assert.equal(status.pendingPlan, null);
  assert.equal(status.paidUntil, periodEnd);
  assert.equal(status.portalAvailable, true);
  assert.equal((await f.inventory(owner({ action: "enter", code: "AFTER-PAYMENT", size: 2 }))).result, "B01");
  assert.equal((await f.billing.getTestBilling(owner({ establishmentId: "second" }))).paidUntil, null);
});

test("renewals extend the paid period; cancellation and old events preserve it", async () => {
  const f = fixture();
  await account();
  const session = await start(f);
  const sub = f.registerSubscription(session);
  await f.billing.handleEvent(f.stripe, event("invoice.paid", invoice(sub, millis + 31 * DAY)));
  await f.billing.handleEvent(f.stripe, event("invoice.paid", invoice(sub, millis + 62 * DAY), 300));
  sub.status = "canceled";
  sub.cancel_at_period_end = true;
  await f.billing.handleEvent(f.stripe, event("customer.subscription.deleted", sub, 400));
  await f.billing.handleEvent(f.stripe, event("invoice.paid", invoice(sub, millis + 31 * DAY), 200));
  const result = await f.billing.getTestBilling(owner());
  assert.equal(result.subscriptionStatus, "canceled");
  assert.equal(result.paidUntil, Math.floor((millis + 62 * DAY) / 1000) * 1000);
  assert.equal(result.canSubscribe, false);
  f.advance(63 * DAY);
  assert.equal((await f.billing.getTestBilling(owner())).canSubscribe, true);
});

test("an abandoned completed subscription is released when it expires without payment", async () => {
  const f = fixture();
  await account();
  const session = await start(f, "launch");
  const sub = f.registerSubscription(session);
  sub.status = "incomplete_expired";
  await f.billing.handleEvent(f.stripe, event("customer.subscription.deleted", sub));
  assert.equal((await db.doc("stripeTestCheckoutLocks/shop").get()).exists, false);
  assert.equal((await db.doc("stripeTestPromo/counter").get()).data().used, 0);
  assert.equal((await f.billing.getTestBilling(owner())).canSubscribe, true);
});

test("billing management belongs only to the verified owner of that subscription", async () => {
  const f = fixture();
  await account();
  await db.doc("accounts/staff").set({ establishmentId: "shop" });
  const session = await start(f);
  const sub = f.registerSubscription(session);
  await f.billing.handleEvent(f.stripe, event("invoice.paid", invoice(sub, millis + 31 * DAY)));
  await assert.rejects(f.billing.createTestBillingPortal(request("staff", place)), { code: "permission-denied" });
  await assert.rejects(f.billing.createTestBillingPortal(request("owner", place, false)), { code: "permission-denied" });
  assert.equal((await f.billing.createTestBillingPortal(owner())).url, "https://billing.stripe.com/session/" + sub.customer);
});

test("noncommercial or live events leave test license data unchanged", async () => {
  const f = fixture();
  await account();
  const session = await start(f);
  const sub = f.registerSubscription(session);
  const value = event("invoice.paid", invoice(sub, millis + DAY));
  await f.billing.handleEvent(f.stripe, { ...value, livemode: true });
  sub.metadata.environment = "another";
  await f.billing.handleEvent(f.stripe, value);
  assert.equal((await db.doc("establishments/shop").get()).data().testPaidUntil, undefined);
});

test("live billing accepts only its own paid invoices and ignores sandbox licenses", async () => {
  const f = fixture("live");
  await seedStore("shop", "owner", millis - 1000, { testPaidUntil: Timestamp.fromMillis(millis + DAY) });
  await seedStore("second", "owner", millis - 1000);
  const enter = code => f.inventory(owner({ action: "enter", code, size: 2 }));
  await assert.rejects(enter("BEFORE-LIVE-PAYMENT"), { code: "failed-precondition" });

  const session = await start(f);
  assert.equal(session.livemode, true);
  assert.equal(session.metadata.environment, "live");
  assert.equal(f.calls[0].line_items[0].price_data.product_data.name, "PAKAY mensual");
  assert.equal((await db.doc("stripeTestCheckoutLocks/shop").get()).exists, false);
  const sub = f.registerSubscription(session);
  const periodEnd = Math.floor((millis + 31 * DAY) / 1000) * 1000;
  const billing = () => f.billing.getTestBilling(owner());

  const payment = event("invoice.paid", invoice(sub, periodEnd, { livemode: true }));
  await f.billing.handleEvent(f.stripe, payment);
  assert.equal((await billing()).paidUntil, null);
  await f.billing.handleEvent(f.stripe, { ...payment, livemode: true, data: { object: invoice(sub, periodEnd) } });
  assert.equal((await billing()).paidUntil, null);
  sub.metadata.environment = "test";
  await f.billing.handleEvent(f.stripe, { ...payment, livemode: true });
  assert.equal((await billing()).paidUntil, null);

  sub.metadata.environment = "live";
  await f.billing.handleEvent(f.stripe, { ...payment, livemode: true });
  const status = await billing();
  assert.equal(status.test, false);
  assert.equal(status.paidUntil, periodEnd);
  assert.equal((await enter("AFTER-LIVE-PAYMENT")).result, "B01");
  assert.equal((await db.doc("establishments/second").get()).data().paidUntil, undefined);
  const data = (await db.doc("establishments/shop").get()).data();
  assert.equal(data.paidUntil.toMillis(), periodEnd);
  assert.equal(data.testPaidUntil.toMillis(), millis + DAY);
});

test("commercial billing requires a distinct project and live credentials", () => {
  const env = {
    PAKAY_BILLING_MODE: "live",
    PAKAY_COMMERCIAL_PROJECT_ID: "pakay-real-fixture",
    PAKAY_TEST_PROJECT_ID: "pakay-test-fixture",
  };
  assert.equal(deploymentMode("pakay-real-fixture", env), "live");
  assert.equal(deploymentMode("pakay-test-fixture", env), null);
  assert.equal(deploymentMode("pakay-e8893", { ...env, PAKAY_COMMERCIAL_PROJECT_ID: "pakay-e8893" }), null);
  assert.equal(deploymentMode("pakay-real-fixture", { ...env, PAKAY_TEST_PROJECT_ID: "pakay-real-fixture" }), null);
  const emulator = { ...env, FUNCTIONS_EMULATOR: "true", FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" };
  assert.equal(deploymentMode("demo-pakay", emulator), null);
  assert.equal(deploymentMode("demo-pakay", { ...emulator, PAKAY_BILLING_MODE: "test" }), "test");
  assert.equal(stripeKeyMatchesMode("sk_test_fixture", "live"), false);
  assert.equal(stripeKeyMatchesMode("sk_live_fixture", "test"), false);
  assert.equal(stripeKeyMatchesMode("rk_live_fixture", "live"), true);
});

test("Firebase can discover both billing groups before project configuration is loaded", () => {
  const env = { ...process.env };
  delete env.PAKAY_BILLING_MODE;
  const discovered = execFileSync(process.execPath, ["-e", `
    const api = require("./index");
    const secretNames = endpoint => endpoint.__endpoint.secretEnvironmentVariables.map(secret => secret.key);
    process.stdout.write(JSON.stringify({
      test: secretNames(api.stripeTestWebhook),
      live: secretNames(api.stripeLiveWebhook),
    }));
  `], { cwd: path.join(__dirname, ".."), env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(discovered), {
    test: ["STRIPE_TEST_SECRET_KEY", "STRIPE_TEST_WEBHOOK_SECRET"],
    live: ["STRIPE_LIVE_SECRET_KEY", "STRIPE_LIVE_WEBHOOK_SECRET"],
  });
});

test("the Stripe SDK verifies raw webhook signatures in test mode", () => {
  const stripe = new Stripe("sk_test_fixture");
  const secret = "whsec_local_fixture";
  const payload = JSON.stringify(event("checkout.session.expired", { id: "cs_test_fixture" }));
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret });
  const verified = stripe.webhooks.constructEvent(Buffer.from(payload), header, secret);
  assert.equal(verified.livemode, false);
  assert.throws(() => stripe.webhooks.constructEvent(Buffer.from(payload), header, "whsec_other"));
});
