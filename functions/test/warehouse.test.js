const assert = require("node:assert/strict");
const { after, beforeEach, test } = require("node:test");
const { initializeTestEnvironment, assertFails, assertSucceeds } = require("@firebase/rules-unit-testing");
const { collection, doc, getDoc, getDocs, setDoc } = require("firebase/firestore");
const { auth, clearDatabase, db, fixture, millis, projectId, request, seedStore } = require("./fixture");

beforeEach(clearDatabase);
after(() => db.terminate());

test("verified self-registration starts one 30-day trial without payment", async () => {
  const f = fixture();
  const name = { name: "Comercio de prueba" };
  assert.throws(() => f.access.registerTrial(request("onboarding", name, false)),
    { code: "permission-denied" });
  const a = await f.access.registerTrial(request("onboarding", name));
  const b = await f.access.registerTrial(request("onboarding", name));
  assert.equal(a.establishmentId, b.establishmentId);
  const store = (await db.doc("establishments/" + a.establishmentId).get()).data();
  assert.equal(store.expiresAt.toMillis() - store.startsAt.toMillis(), 30 * 86_400_000);
  assert.equal(store.ownerUid, "onboarding");
  await assert.rejects(f.access.registerTrial(request("seconduid", name, true, "ONBOARDING@example.test")),
    { code: "already-exists" });
});

test("admin links independent sites to the same account and keeps an audit record", async () => {
  const f = fixture();
  await auth.createUser({ uid: "owner", email: "multi@example.test", emailVerified: true });
  await db.doc("admins/operator").set({});
  const draft = { name: "Tienda", startsAt: millis, expiresAt: millis + 86_400_000, active: true, license: "pilot", editing: false };
  await assert.rejects(f.access.saveEstablishment(request("owner", { ...draft, establishmentId: "first" })),
    { code: "permission-denied" });
  for (const establishmentId of ["first", "second"]) {
    await f.access.saveEstablishment(request("operator", { ...draft, establishmentId }));
    await f.access.assignCustomer(request("operator", { establishmentId, email: "multi@example.test", role: "owner" }));
  }
  await assert.rejects(f.access.saveEstablishment(request("operator", { ...draft, establishmentId: "first" })),
    { code: "failed-precondition" });
  const account = (await db.doc("accounts/owner").get()).data();
  assert.deepEqual(account.establishmentIds, ["first", "second"]);
  assert.equal((await db.doc("establishments/first").get()).data().ownerUid, "owner");
  assert.equal((await db.doc("establishments/second").get()).data().ownerUid, "owner");
  assert.equal((await db.collection("adminAudit").get()).size, 4);
});

test("admin creates a manual customer and can revoke one staff assignment", async () => {
  const f = fixture();
  await db.doc("admins/operator").set({});
  await seedStore("manual", "owner");
  const payload = { email: "manual@example.test", establishmentId: "manual", role: "staff" };
  const created = await f.access.createCustomer(request("operator", payload));
  await assert.rejects(f.access.createCustomer(request("operator", payload)), { code: "already-exists" });
  await f.access.assignCustomer(request("operator", { ...payload, action: "remove" }));
  const account = (await db.doc("accounts/" + created.uid).get()).data();
  assert.deepEqual(account.establishmentIds, []);
});

test("account deletion requests belong to the caller and can only be closed after removal", async () => {
  const f = fixture();
  const uid = "delete-account-fixture";
  const email = "delete-account@example.test";
  await auth.createUser({ uid, email });
  await db.doc("admins/operator").set({});
  const subject = { customerUid: uid };
  const pending = db.doc("accountDeletionRequests/" + uid);

  await assert.rejects(f.access.requestAccountDeletion({ data: subject }), { code: "unauthenticated" });
  const customer = request(uid, { customerUid: "other" }, false, email);
  assert.deepEqual(await f.access.requestAccountDeletion(customer), { requested: true });
  const original = (await pending.get()).data();
  await f.access.requestAccountDeletion(customer);
  assert.equal((await pending.get()).data().requestedAt.toMillis(), original.requestedAt.toMillis());
  assert.equal(original.email, email);
  assert.equal((await db.doc("accountDeletionRequests/other").get()).exists, false);

  await assert.rejects(f.access.closeAccountDeletion(request(uid, subject)), { code: "permission-denied" });
  await assert.rejects(f.access.closeAccountDeletion(request("operator", subject)), { code: "failed-precondition" });
  await seedStore("deletion-site", uid);
  await auth.deleteUser(uid);
  await assert.rejects(f.access.requestAccountDeletion(customer), { code: "permission-denied" });
  await assert.rejects(f.access.closeAccountDeletion(request("operator", subject)), { code: "failed-precondition" });

  await db.doc("establishments/deletion-site").update({ ownerUid: "replacement" });
  await db.doc("accounts/" + uid).delete();
  assert.deepEqual(await f.access.closeAccountDeletion(request("operator", subject)), { closed: true });
  assert.deepEqual(await f.access.closeAccountDeletion(request("operator", subject)), { closed: true });
  assert.equal((await pending.get()).exists, false);
  assert.equal((await db.collection("adminAudit").get()).size, 1);
});

test("two devices receive distinct slots and a duplicate returns the original slot", async () => {
  const f = fixture();
  await seedStore("first", "owner");
  const enter = code => f.inventory(request("owner", { establishmentId: "first", action: "enter", code, size: 1 }));
  const results = await Promise.all([enter("SH0000042"), enter("SH0000043")]);
  assert.deepEqual(new Set(results.map(r => r.result)), new Set(["A01", "A02"]));
  assert.equal((await enter(" SH0000042 ")).result, "DUPLICADO:" + results[0].result);
  await f.inventory(request("owner", { establishmentId: "first", action: "move", code: "SH0000042", location: "A03" }));
  await assert.rejects(f.inventory(request("owner", {
    establishmentId: "first", action: "move", code: "SH0000043", location: "A03",
  })), { code: "failed-precondition" });
});

test("the same shipment code is independent across two sites", async () => {
  const f = fixture();
  await seedStore("first", "owner");
  await seedStore("second", "owner");
  const enter = establishmentId => f.inventory(request("owner", { establishmentId, action: "enter", code: "B123456001", size: 2 }));
  assert.equal((await enter("first")).result, "B01");
  assert.equal((await enter("second")).result, "B01");
  await assert.rejects(f.inventory(request("other", { establishmentId: "first", action: "deliver", code: "B123456001" })),
    { code: "permission-denied" });
});

test("slot configuration is shared and preserves occupied slots and carrier short codes", async () => {
  const f = fixture();
  await seedStore("first", "owner");
  const warehouse = (action, data) => f.inventory(request("owner", { establishmentId: "first", action, ...data }));
  const config = [{ prefix: "XA", count: 1 }, { prefix: "Y", count: 10 }, { prefix: "Z", count: 10 }, { prefix: "D", count: 5 }];
  await warehouse("configure", { config });
  const code = "1234567890123456789024146760";
  assert.equal(code.length, 28);
  assert.equal((await warehouse("enter", { code, size: 1, recipient: "Destinataria de prueba" })).result, "XA01");
  await assert.rejects(warehouse("enter", { code: "OTHER", size: 1 }), { code: "failed-precondition" });
  await assert.rejects(warehouse("configure", { config: [{ prefix: "NA", count: 2 }, ...config.slice(1)] }),
    { code: "failed-precondition" });
  const packages = (await db.doc("establishments/first/config/pilotInventory").get()).data().packages;
  assert.equal(packages[code].shortCode, code.slice(10, 16));
  await warehouse("remove", { code });
  assert.equal((await db.collection("establishments/first/config/pilotInventory/deliveries").get()).size, 0);
});

test("expired license allows delivery and blocks intake, movement and configuration", async () => {
  const f = fixture();
  await seedStore("first", "owner", millis + 100);
  const warehouse = (action, data) => f.inventory(request("owner", { establishmentId: "first", action, ...data }));
  await warehouse("enter", { code: "BEFORE", size: 1, recipient: "Test" });
  f.advance(100);
  for (const [action, data] of [["enter", { code: "AFTER", size: 1 }], ["move", { code: "BEFORE", location: "A02" }], ["configure", { config: [] }]]) {
    await assert.rejects(warehouse(action, data), { code: "failed-precondition" });
  }
  assert.equal((await warehouse("deliver", { code: "BEFORE" })).result, "A01");
  const history = await db.collection("establishments/first/config/pilotInventory/deliveries").get();
  assert.equal(history.size, 1);
  assert.equal(history.docs[0].data().recipient, undefined);
  assert.deepEqual((await db.doc("establishments/first/config/pilotInventory").get()).data().packages, {});
});

test("pilot import is atomic and repeatable and stays tied to the pilot owner", async () => {
  const f = fixture();
  await seedStore("pilot", "owner", millis + 7_200_000, { license: "pilot" });
  const item = { shipmentId: "LEGACY", size: 3, location: "C01", enteredAt: millis };
  const data = { establishmentId: "pilot", action: "import", items: [item] };
  await assert.rejects(f.inventory(request("unknown", data)), { code: "permission-denied" });
  assert.equal((await f.inventory(request("owner", data))).result, "1 paquetes importados");
  assert.equal((await f.inventory(request("owner", data))).result, "0 paquetes importados");
  const items = [{ ...item, shipmentId: "DIFFERENT" }, { ...item, shipmentId: "ANOTHER", location: "C02" }];
  await assert.rejects(f.inventory(request("owner", { ...data, items })), { code: "failed-precondition" });
  const snapshot = await db.doc("establishments/pilot/config/pilotInventory").get();
  assert.deepEqual(Object.keys(snapshot.data().packages), ["LEGACY"]);
});

test("emulated Firestore rules isolate tenants, reject client mutations and permit expired reads", async () => {
  await seedStore("old", "owner", millis - 1000);
  await seedStore("suspended", "owner", millis + 1000, { active: false });
  await seedStore("foreign", "other");
  await db.doc("admins/operator").set({});
  const path = id => "establishments/" + id + "/config/pilotInventory";
  await Promise.all(["old", "suspended", "foreign"].map(id => db.doc(path(id)).set({ packages: {} })));
  const env = await initializeTestEnvironment({ projectId });
  try {
    const owner = env.authenticatedContext("owner", { email_verified: true }).firestore();
    const unverified = env.authenticatedContext("owner", { email_verified: false }).firestore();
    const admin = env.authenticatedContext("operator", { email_verified: true }).firestore();
    await assertSucceeds(getDoc(doc(owner, path("old"))));
    await assertSucceeds(getDocs(collection(owner, path("old") + "/deliveries")));
    await assertFails(getDocs(collection(owner, path("suspended") + "/deliveries")));
    await assertFails(getDocs(collection(owner, path("foreign") + "/deliveries")));
    await assertFails(getDocs(collection(unverified, path("old") + "/deliveries")));
    await assertFails(getDoc(doc(owner, path("suspended"))));
    await assertFails(getDoc(doc(owner, path("foreign"))));
    await assertFails(getDoc(doc(unverified, path("old"))));
    await assertFails(getDocs(collection(owner, "establishments")));
    await assertFails(setDoc(doc(owner, path("old")), { packages: {} }));
    await assertFails(getDoc(doc(owner, "stripeTestBilling/old")));
    await assertFails(getDocs(collection(owner, "accountDeletionRequests")));
    await assertFails(setDoc(doc(owner, "accountDeletionRequests/owner"), { email: "owner@example.test" }));
    await assertSucceeds(getDocs(collection(admin, "accountDeletionRequests")));
    await assertSucceeds(getDocs(collection(admin, "establishments")));
    await assertFails(setDoc(doc(admin, "establishments/old"), { testPaidUntil: new Date() }, { merge: true }));
  } finally { await env.cleanup(); }
});
