const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { establishment, pricingValue, requireOwner, signedIn } = require("./access");

const PLANS = ["monthly", "annual", "launch"];
const TERMINAL = ["canceled", "incomplete_expired"];
const STRIPE_MIN_EXPIRY = 30 * 60;
// Persist one absolute expiry and leave a minute for the initial Stripe request.
const CHECKOUT_WINDOW = STRIPE_MIN_EXPIRY + 60;
const isId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const objectId = value => typeof value === "string" ? value : value?.id;
const invoiceSubscription = invoice => objectId(invoice.parent?.subscription_details?.subscription ?? invoice.subscription);
const latestInvoice = subscription => subscription.latest_invoice;
const isUnavailable = message => new HttpsError("failed-precondition", message);

function billingHandlers({ db, stripeClient, checkoutOrigin, now = Date.now, mode = "test" }) {
  const live = mode === "live";
  const test = !live;
  const collection = live ? "stripeLive" : "stripeTest";
  const licenseField = live ? "paidUntil" : "testPaidUntil";
  const planLabel = live ? "" : " (prueba)";
  const clock = () => Math.floor(now() / 1000);
  const documents = id => ({
    store: db.doc("establishments/" + id),
    bill: db.doc(collection + "Billing/" + id),
    lock: db.doc(collection + "CheckoutLocks/" + id),
  });
  const promotion = uid => db.doc(collection + "PromoClaims/" + uid);
  const counter = db.doc(collection + "Promo/counter");
  const priceRef = db.doc("commercial/pricing");

  async function owned(request, allowInactive = false) {
    const identity = signedIn(request);
    const store = await establishment(db, identity, request.data?.establishmentId, db, allowInactive);
    requireOwner(store, identity);
    return { identity, store, refs: documents(store.id) };
  }

  function checkoutIdentity(value) {
    const { warehouseId, ownerUid, attemptId, plan } = value?.metadata ?? {};
    if (value?.livemode !== live || value.metadata?.environment !== mode || !isId(warehouseId) || !isId(ownerUid) ||
        !isId(attemptId) || !PLANS.includes(plan)) return null;
    return { warehouseId, ownerUid, attemptId, plan };
  }

  function matches(lock, metadata) {
    return lock?.attemptId === metadata.attemptId &&
      lock.plan === metadata.plan && lock.ownerUid === metadata.ownerUid;
  }

  function validSession(session, id, lock) {
    const metadata = checkoutIdentity(session);
    return !!metadata && metadata.warehouseId === id && matches(lock, metadata) &&
      session.client_reference_id === id && (!lock.sessionId || lock.sessionId === session.id);
  }

  function usableSubscription(bill) {
    return !!bill && !TERMINAL.includes(bill.subscriptionStatus);
  }

  async function release(id, attempt) {
    const refs = documents(id);
    return db.runTransaction(async tx => {
      const current = (await tx.get(refs.lock)).data();
      if (current?.attemptId !== attempt.attemptId) return false;
      if (attempt.plan === "launch") {
        const promoRef = promotion(attempt.ownerUid);
        const [claim, used] = await Promise.all([tx.get(promoRef), tx.get(counter)]);
        if (claim.data()?.attemptId === attempt.attemptId && claim.data().state === "reserved") {
          tx.delete(promoRef);
          tx.set(counter, { used: Math.max(0, (used.data()?.used ?? 0) - 1) }, { merge: true });
        }
      }
      tx.delete(refs.lock);
      return true;
    });
  }

  async function reserve(store, identity, plan, origin) {
    const refs = documents(store.id);
    const created = clock();
    return db.runTransaction(async tx => {
      const currentStore = await establishment(db, identity, store.id, tx);
      requireOwner(currentStore, identity);
      const [l, b, p] = await Promise.all([tx.get(refs.lock), tx.get(refs.bill), tx.get(priceRef)]);
      if (l.exists) {
        if (l.data().ownerUid !== identity.uid || l.data().plan !== plan) {
          throw isUnavailable("Hay una contratación en curso. Reanúdala o cancélala antes de cambiar de tarifa.");
        }
        return l.data();
      }
      if (usableSubscription(b.data()) || b.data()?.paidUntil?.toMillis() > now()) {
        throw isUnavailable("Gestiona la suscripción existente desde el portal.");
      }
      const cfg = pricingValue(p.data());
      const attemptId = db.collection(collection + "CheckoutAttempts").doc().id;
      const attempt = {
        attemptId, plan, ownerUid: identity.uid, email: identity.email, origin,
        created, expires: created + CHECKOUT_WINDOW,
        cents: plan === "annual" ? cfg.annualCents : cfg.monthlyCents,
      };
      if (plan === "launch") {
        const promoRef = promotion(identity.uid);
        const [claim, count] = await Promise.all([tx.get(promoRef), tx.get(counter)]);
        const used = count.data()?.used ?? 0;
        if (!cfg.promoEnabled || claim.exists || !Number.isSafeInteger(used) || used < 0 || used >= cfg.promoLimit) {
          throw isUnavailable("No hay plazas de lanzamiento disponibles para este establecimiento.");
        }
        attempt.promoCents = cfg.promoCents;
        attempt.promoMonths = cfg.promoMonths;
        tx.create(promoRef, {
          warehouseId: store.id, attemptId, state: "reserved", promoCents: cfg.promoCents, months: cfg.promoMonths,
        });
        tx.set(counter, { used: used + 1 }, { merge: true });
      }
      tx.create(refs.lock, attempt);
      return attempt;
    });
  }

  async function findSession(stripe, id, attempt) {
    if (attempt.sessionId) {
      const session = await stripe.checkout.sessions.retrieve(attempt.sessionId);
      if (!validSession(session, id, attempt)) throw Error("Checkout metadata mismatch");
      return session;
    }
    // A response can be lost before the session ID is persisted. Reconcile against Stripe
    // using the attempt embedded in its metadata. An unsuccessful read never frees capacity.
    for await (const session of stripe.checkout.sessions.list({
      created: { gte: attempt.created - 120, lte: attempt.expires },
      limit: 100,
    })) {
      if (validSession(session, id, attempt)) return session;
    }
    return null;
  }

  async function createSession(stripe, id, attempt) {
    const { attemptId, plan, ownerUid, email, cents, origin, expires } = attempt;
    const metadata = { attemptId, warehouseId: id, plan, ownerUid, environment: mode };
    const coupon = plan === "launch" ? await stripe.coupons.create({
      amount_off: cents - attempt.promoCents,
      currency: "eur", duration: "repeating", duration_in_months: attempt.promoMonths,
      name: "PAKAY lanzamiento" + planLabel,
    }, { idempotencyKey: `pakay-${mode}-coupon-${attemptId}` }) : null;
    const session = await stripe.checkout.sessions.create({
      mode: "subscription", payment_method_types: ["card"],
      automatic_tax: { enabled: true }, tax_id_collection: { enabled: true },
      billing_address_collection: "required",
      client_reference_id: id, customer_email: email, metadata,
      subscription_data: { metadata },
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "eur", tax_behavior: "exclusive", unit_amount: cents,
          recurring: { interval: plan === "annual" ? "year" : "month" },
          product_data: { name: (plan === "annual" ? "PAKAY anual" : "PAKAY mensual") + planLabel },
        },
      }],
      ...(coupon && { discounts: [{ coupon: coupon.id }] }),
      success_url: origin + "/contratar.html?checkout=success",
      cancel_url: origin + "/contratar.html?checkout=cancelled",
      expires_at: expires,
    }, { idempotencyKey: `pakay-${mode}-checkout-${attemptId}` });
    if (!validSession(session, id, attempt)) throw Error("Checkout metadata mismatch");
    const { lock } = documents(id);
    await db.runTransaction(async tx => {
      if ((await tx.get(lock)).data()?.attemptId === attemptId) tx.update(lock, { sessionId: session.id });
    });
    return session;
  }

  async function persistSubscription(subscription, { invoice, event } = {}) {
    const metadata = checkoutIdentity(subscription);
    if (!metadata || !isId(subscription.id)) return false;
    const { warehouseId, ownerUid, attemptId, plan } = metadata;
    const refs = documents(warehouseId);
    const receipt = event && db.doc(collection + "Events/" + event.id);
    const items = invoice?.lines?.data ?? [];
    const periods = items.filter(line => {
      const details = line.parent?.subscription_item_details;
      return objectId(details?.subscription ?? line.subscription) === subscription.id &&
        (details ? details.proration === false : line.proration !== true) &&
        Number.isSafeInteger(line.period?.end) && line.period.end > 0;
    }).map(line => line.period.end * 1000);
    const paidThrough = invoice?.livemode === live && invoice.status === "paid" &&
      invoice.currency === "eur" && invoice.amount_paid > 0 &&
      invoiceSubscription(invoice) === subscription.id ? Math.max(0, ...periods) : 0;
    if (invoice && !paidThrough) return false;

    return db.runTransaction(async tx => {
      const [s, b, l, marked] = await Promise.all([
        tx.get(refs.store), tx.get(refs.bill), tx.get(refs.lock), receipt ? tx.get(receipt) : null,
      ]);
      if (marked?.exists) return true;
      if (!s.exists || s.data().ownerUid !== ownerUid) return false;
      const bill = b.data();
      const lock = l.data();
      const sameSubscription = bill?.subscriptionId === subscription.id && bill.attemptId === attemptId && bill.ownerUid === ownerUid;
      const currentAttempt = matches(lock, metadata);
      if ((!sameSubscription && !currentAttempt) ||
          (bill && !sameSubscription && usableSubscription(bill))) return false;
      const promoRef = promotion(ownerUid);
      const claim = plan === "launch" && paidThrough && currentAttempt ? await tx.get(promoRef) : null;
      if (claim && (claim.data()?.attemptId !== attemptId || claim.data().state !== "reserved")) {
        throw Error("Missing promotion reservation");
      }
      const stamp = FieldValue.serverTimestamp();
      const status = !sameSubscription || !event || event.created >= (bill.lastStatusEvent ?? 0)
        ? {
            subscriptionStatus: subscription.status,
            cancelAtPeriodEnd: subscription.cancel_at_period_end === true,
            lastStatusEvent: Math.max(sameSubscription ? bill.lastStatusEvent ?? 0 : 0, event?.created ?? 0),
          } : {};
      const previousPaid = bill?.paidUntil?.toMillis() ?? 0;
      tx.set(refs.bill, {
        subscriptionId: subscription.id, plan, ownerUid, attemptId, ...status,
        ...(paidThrough && { paidUntil: Timestamp.fromMillis(Math.max(previousPaid, paidThrough)) }),
        updatedAt: stamp,
      }, { merge: true });
      if (paidThrough) {
        const previousLicense = s.data()[licenseField]?.toMillis() ?? 0;
        if (paidThrough > previousLicense) tx.update(refs.store, { [licenseField]: Timestamp.fromMillis(paidThrough) });
        if (claim) tx.update(promoRef, { state: "redeemed", redeemedAt: stamp });
        if (currentAttempt) tx.delete(refs.lock);
      }
      if (receipt) tx.create(receipt, {
        warehouseId, eventType: event.type, ...(invoice && { invoiceId: invoice.id }), receivedAt: stamp,
      });
      return true;
    });
  }

  async function syncSession(stripe, id, attempt, session) {
    if (!session) {
      if (clock() >= attempt.expires) return (await release(id, attempt)) ? "expired" : "processing";
      return "processing";
    }
    if (session.status === "open" && session.url) return "open";
    if (session.status === "expired") {
      await release(id, attempt);
      return "expired";
    }
    if (session.status !== "complete" || !objectId(session.subscription)) return "processing";
    const sub = await stripe.subscriptions.retrieve(objectId(session.subscription), { expand: ["latest_invoice"] });
    const details = checkoutIdentity(sub);
    if (!details || !matches(attempt, details) || details.warehouseId !== id) {
      throw Error("Subscription metadata mismatch");
    }
    const invoice = latestInvoice(sub);
    if (invoice?.status === "paid" && await persistSubscription(sub, { invoice })) return "paid";
    await persistSubscription(sub);
    if (TERMINAL.includes(sub.status)) {
      await release(id, attempt);
      return "expired";
    }
    return "processing";
  }

  async function recoverExpiredLaunchAttempts(stripe) {
    const expired = await db.collection(collection + "CheckoutLocks")
      .where("plan", "==", "launch").where("expires", "<=", clock()).orderBy("expires").limit(50).get();
    for (let i = 0; i < expired.size; i += 5) {
      const outcomes = await Promise.allSettled(expired.docs.slice(i, i + 5).map(async doc => {
        const attempt = doc.data();
        await syncSession(stripe, doc.id, attempt, await findSession(stripe, doc.id, attempt));
      }));
      if (outcomes.some(outcome => outcome.status === "rejected")) {
        console.warn("Some expired Stripe sessions will be checked again.");
      }
    }
  }

  async function handleEvent(stripe, event) {
    if (event.livemode !== live) return;
    const object = event.data.object;
    if (event.type === "checkout.session.expired") {
      const metadata = checkoutIdentity(object);
      if (!metadata || object.status !== "expired") return;
      const attempt = (await documents(metadata.warehouseId).lock.get()).data();
      if (attempt && validSession(object, metadata.warehouseId, attempt)) await release(metadata.warehouseId, attempt);
      return;
    }
    if (["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"].includes(event.type)) {
      const metadata = checkoutIdentity(object);
      if (!metadata) return;
      const attempt = (await documents(metadata.warehouseId).lock.get()).data();
      if (attempt && validSession(object, metadata.warehouseId, attempt)) {
        await syncSession(stripe, metadata.warehouseId, attempt, await findSession(stripe, metadata.warehouseId, attempt));
      }
      return;
    }
    const invoiceEvent = ["invoice.paid", "invoice.payment_failed"].includes(event.type);
    if (!invoiceEvent && !["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"].includes(event.type)) return;
    const id = invoiceEvent ? invoiceSubscription(object) : object.id;
    if (!id) return;
    const sub = await stripe.subscriptions.retrieve(id, { expand: ["latest_invoice"] });
    if (event.type === "invoice.paid") {
      await persistSubscription(sub, { invoice: object, event });
    } else {
      await persistSubscription(sub, { event });
    }
    if (TERMINAL.includes(sub.status)) {
      const metadata = checkoutIdentity(sub);
      if (metadata) {
        const attempt = (await documents(metadata.warehouseId).lock.get()).data();
        if (matches(attempt, metadata)) {
          // A terminal subscription can still have a paid invoice. Reconcile it before releasing.
          if (!latestInvoice(sub) || !(await persistSubscription(sub, { invoice: latestInvoice(sub) }))) {
            await release(metadata.warehouseId, attempt);
          }
        }
      }
    }
  }

  return {
    handleEvent,
    async getTestBilling(request) {
      const { identity, refs } = await owned(request, true);
      const [l, b, c, p, n] = await Promise.all([
        refs.lock.get(), refs.bill.get(), promotion(identity.uid).get(), priceRef.get(), counter.get(),
      ]);
      const pricing = pricingValue(p.data());
      const attempt = l.data()?.ownerUid === identity.uid ? l.data() : null;
      const bill = b.data()?.ownerUid === identity.uid ? b.data() : null;
      return {
        test,
        pendingPlan: attempt?.plan ?? null,
        pendingExpiresAt: Number.isSafeInteger(attempt?.expires) ? attempt.expires * 1000 : null,
        subscriptionStatus: bill?.subscriptionStatus ?? null,
        paidUntil: bill?.paidUntil?.toMillis() ?? null,
        cancelAtPeriodEnd: bill?.cancelAtPeriodEnd ?? false,
        portalAvailable: !!bill?.subscriptionId,
        canSubscribe: !usableSubscription(bill) && !(bill?.paidUntil?.toMillis() > now()),
        launchEligible: !c.exists && pricing.promoEnabled,
        launchAvailable: !c.exists && pricing.promoEnabled && (n.data()?.used ?? 0) < pricing.promoLimit,
      };
    },

    async createTestCheckout(request) {
      const { identity, store, refs } = await owned(request);
      const plan = request.data?.plan;
      if (!PLANS.includes(plan)) throw new HttpsError("invalid-argument", "Tarifa inválida.");
      const stripe = stripeClient();
      const origin = checkoutOrigin();
      if (plan === "launch") await recoverExpiredLaunchAttempts(stripe);
      const existing = (await refs.lock.get()).data();
      if (existing?.expires <= clock()) {
        const prior = await findSession(stripe, store.id, existing);
        const state = await syncSession(stripe, store.id, existing, prior);
        if (state === "paid" || state === "processing") return { state, test };
      }
      const attempt = await reserve(store, identity, plan, origin);
      let session;
      if (attempt.sessionId || clock() >= attempt.expires - STRIPE_MIN_EXPIRY) {
        session = await findSession(stripe, store.id, attempt);
      } else {
        session = await createSession(stripe, store.id, attempt);
      }
      const state = await syncSession(stripe, store.id, attempt, session);
      return { state, ...(state === "open" && { url: session.url }), test };
    },

    async reconcileTestCheckout(request) {
      const { identity, store, refs } = await owned(request, true);
      const attempt = (await refs.lock.get()).data();
      if (attempt?.ownerUid !== identity.uid) return { state: "none", test };
      const stripe = stripeClient();
      const session = await findSession(stripe, store.id, attempt);
      return { state: await syncSession(stripe, store.id, attempt, session), test };
    },

    async cancelTestCheckout(request) {
      const { store, refs } = await owned(request, true);
      const attempt = (await refs.lock.get()).data();
      if (!attempt) return { state: "expired", test };
      const stripe = stripeClient();
      let session = await findSession(stripe, store.id, attempt);
      if (session?.status === "open") {
        try { session = await stripe.checkout.sessions.expire(session.id); }
        catch {
          session = await findSession(stripe, store.id, attempt);
          if (session?.status === "open") throw new HttpsError("unavailable", "No se pudo cancelar. Vuelve a intentarlo.");
        }
      }
      return { state: await syncSession(stripe, store.id, attempt, session), test };
    },

    async createTestBillingPortal(request) {
      const { identity, store, refs } = await owned(request, true);
      const bill = (await refs.bill.get()).data();
      if (bill?.ownerUid !== identity.uid || !bill.subscriptionId) throw isUnavailable("Todavía no hay una suscripción" + (test ? " de prueba." : "."));
      const stripe = stripeClient();
      const sub = await stripe.subscriptions.retrieve(bill.subscriptionId);
      const metadata = checkoutIdentity(sub);
      if (!metadata || metadata.warehouseId !== store.id || metadata.ownerUid !== identity.uid ||
          metadata.attemptId !== bill.attemptId || !objectId(sub.customer)) {
        throw new HttpsError("permission-denied", "Suscripción no disponible.");
      }
      const session = await stripe.billingPortal.sessions.create({
        customer: objectId(sub.customer), return_url: checkoutOrigin() + "/contratar.html?billing=returned",
      });
      return { url: session.url, test };
    },
  };
}

module.exports = { billingHandlers };
