const { Timestamp } = require("firebase-admin/firestore");
const { auth, db, millis, seedStore } = require("./fixture");

const email = "android.qa@example.test";

async function seedExpiredSite() {
  const { uid } = await auth.getUserByEmail(email);
  const site = "android-expired";
  await seedStore(site, uid, millis - 60_000, { name: "Sede QA caducada" });
  const inventory = db.doc(`establishments/${site}/config/pilotInventory`);
  const batch = db.batch();
  const code = "ANDROID-TEST-100";
  batch.set(inventory, { packages: {
    [code]: { shipmentId: code, shortCode: code.slice(-6), location: "B01", size: 2, enteredAt: millis - 300_000 },
  } });
  for (let index = 0; index < 30; index++) {
    const number = String(index).padStart(2, "0");
    const shipmentId = "HISTORY-EARLIER-" + number;
    batch.create(inventory.collection("deliveries").doc("earlier-" + number), {
      shipmentId, shortCode: shipmentId.slice(-6), location: "B03", size: 2,
      enteredAt: millis - 900_000, deliveredAt: Timestamp.fromMillis(millis - 600_000),
    });
  }
  await batch.commit();
}

async function main() {
  if (process.argv[2] === "--expired-site") await seedExpiredSite();
  else await auth.createUser({ email, password: "ExamplePassword2500", emailVerified: true });
}

main().finally(() => db.terminate()).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
