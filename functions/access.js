const { createHash } = require("node:crypto");
const { FieldValue, Timestamp } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");

const DAY_MS = 86_400_000;
const DEFAULT_PRICING = Object.freeze({
  monthlyCents: 1490, annualCents: 14900, promoCents: 990,
  promoMonths: 12, promoLimit: 50, promoEnabled: true,
});

function signedIn(request) {
  const { uid, token } = request.auth ?? {};
  if (!uid || token?.email_verified !== true || typeof token.email !== "string") {
    throw new HttpsError("permission-denied", "Verifica tu correo electrónico.");
  }
  return { uid, email: token.email.trim().toLowerCase() };
}

function storeId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new HttpsError("invalid-argument", "Identificador de establecimiento inválido.");
  }
  return value;
}

function accountStores(account) {
  const others = Array.isArray(account?.establishmentIds) ? account.establishmentIds : [];
  return [...new Set([account?.establishmentId, ...others]
    .filter(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)))];
}

async function establishment(db, identity, requested, reader = db, allowInactive = false) {
  const accountRef = db.doc("accounts/" + identity.uid);
  const account = (await (reader === db ? accountRef.get() : reader.get(accountRef))).data();
  const ids = accountStores(account);
  const id = requested == null && ids.length === 1 ? ids[0] : storeId(requested);
  if (!ids.includes(id)) {
    throw new HttpsError("permission-denied", "No tienes acceso a este establecimiento.");
  }
  const ref = db.doc("establishments/" + id);
  const data = (await (reader === db ? ref.get() : reader.get(ref))).data();
  if (!data || (!allowInactive && data.active !== true)) {
    throw new HttpsError("permission-denied", "Establecimiento no disponible.");
  }
  return { id, ref, data };
}

function requireOwner(store, identity) {
  if (store.data.ownerUid !== identity.uid) {
    throw new HttpsError("permission-denied", "Esta acción corresponde al titular.");
  }
}

function licenseIsActive(data, now, mode = "test") {
  const paidUntil = mode === "live" ? data.paidUntil : data.testPaidUntil;
  return data.active === true &&
    ((data.startsAt?.toMillis() <= now && data.expiresAt?.toMillis() > now) ||
     paidUntil?.toMillis() > now);
}

function pricingValue(value = DEFAULT_PRICING) {
  const { monthlyCents, annualCents, promoCents, promoMonths, promoLimit, promoEnabled } = value ?? {};
  const isAmount = cents => Number.isSafeInteger(cents) && cents >= 1 && cents <= 99_999_999;
  if (![monthlyCents, annualCents, promoCents].every(isAmount) || promoCents > monthlyCents ||
      !Number.isInteger(promoMonths) || promoMonths < 1 || promoMonths > 12 ||
      !Number.isInteger(promoLimit) || promoLimit < 0 || promoLimit > 10_000 ||
      typeof promoEnabled !== "boolean" ||
      (promoEnabled && (promoCents === monthlyCents || promoLimit === 0))) {
    throw new HttpsError("invalid-argument", "Revisa los importes y los límites de la promoción.");
  }
  return { monthlyCents, annualCents, promoCents, promoMonths, promoLimit, promoEnabled };
}

function nameValue(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (name.length < 2 || name.length > 100) {
    throw new HttpsError("invalid-argument", "Introduce un nombre de entre 2 y 100 caracteres.");
  }
  return name;
}

function accessHandlers({ db, auth, now = Date.now, mode = "test" }) {
  const stripeCollection = mode === "live" ? "stripeLive" : "stripeTest";
  async function requireAdmin(request, transaction) {
    const identity = signedIn(request);
    const ref = db.doc("admins/" + identity.uid);
    const admin = await (transaction ? transaction.get(ref) : ref.get());
    if (!admin.exists) throw new HttpsError("permission-denied", "Acceso de administración restringido.");
    return identity;
  }

  function audit(transaction, actor, action, fields = {}) {
    transaction.create(db.collection("adminAudit").doc(), {
      ...fields, actor, action, at: FieldValue.serverTimestamp(),
    });
  }

  async function findUser(uid) {
    try { return await auth.getUser(uid); }
    catch (error) {
      if (error.code !== "auth/user-not-found") throw error;
      return null;
    }
  }

  return {
    async requestAccountDeletion(request) {
      const uid = request.auth?.uid;
      if (!uid) throw new HttpsError("unauthenticated", "Inicia sesión con la cuenta que deseas eliminar.");
      const user = await findUser(uid);
      if (!user?.email || user.disabled) {
        throw new HttpsError("permission-denied", "Esta cuenta no está disponible.");
      }
      const ref = db.doc("accountDeletionRequests/" + uid);
      return db.runTransaction(async tx => {
        if (!(await tx.get(ref)).exists) {
          tx.create(ref, { email: user.email, requestedAt: FieldValue.serverTimestamp() });
        }
        return { requested: true };
      });
    },

    async closeAccountDeletion(request) {
      await requireAdmin(request);
      const customerUid = request.data?.customerUid;
      if (typeof customerUid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(customerUid)) {
        throw new HttpsError("invalid-argument", "Identificador de usuario inválido.");
      }
      if (await findUser(customerUid)) {
        throw new HttpsError("failed-precondition", "La cuenta todavía existe en Authentication.");
      }
      const ref = db.doc("accountDeletionRequests/" + customerUid);
      const account = db.doc("accounts/" + customerUid);
      const ownedSites = db.collection("establishments").where("ownerUid", "==", customerUid).limit(1);
      return db.runTransaction(async tx => {
        const { uid } = await requireAdmin(request, tx);
        const [pending, assigned, owned] = await Promise.all([tx.get(ref), tx.get(account), tx.get(ownedSites)]);
        if (!pending.exists) return { closed: true };
        if (assigned.exists || !owned.empty) {
          throw new HttpsError("failed-precondition", "Resuelve los accesos y la titularidad antes de cerrar la solicitud.");
        }
        tx.delete(ref);
        audit(tx, uid, "closeAccountDeletion");
        return { closed: true };
      });
    },

    registerTrial(request) {
      const { uid, email } = signedIn(request);
      const name = nameValue(request.data?.name);
      const emailKey = createHash("sha256").update(email, "utf8").digest("hex");
      const account = db.doc("accounts/" + uid);
      const trial = db.doc("trialClaims/" + uid);
      const emailTrial = db.doc("trialEmails/" + emailKey);
      // A random Firestore ID works with both new and pre-existing account identifiers.
      const store = db.collection("establishments").doc();
      return db.runTransaction(async tx => {
        const [accountDoc, trialDoc, emailTrialDoc] = await Promise.all([
          tx.get(account), tx.get(trial), tx.get(emailTrial),
        ]);
        if (accountDoc.exists) return { establishmentId: accountStores(accountDoc.data())[0] ?? null };
        if (trialDoc.exists || emailTrialDoc.exists) {
          throw new HttpsError("already-exists", "Este correo ya ha utilizado la prueba.");
        }
        const start = now();
        tx.create(store, {
          name, ownerUid: uid, active: true, license: "trial",
          startsAt: Timestamp.fromMillis(start), expiresAt: Timestamp.fromMillis(start + 30 * DAY_MS),
        });
        tx.create(account, { establishmentId: store.id, email });
        tx.create(trial, { establishmentId: store.id, createdAt: FieldValue.serverTimestamp() });
        tx.create(emailTrial, { establishmentId: store.id, createdAt: FieldValue.serverTimestamp() });
        return { establishmentId: store.id };
      });
    },

    async saveEstablishment(request) {
      const { establishmentId, name, license, active, startsAt, expiresAt, editing } = request.data ?? {};
      const id = storeId(establishmentId);
      const cleanName = nameValue(name);
      if (!["trial", "paid", "pilot"].includes(license) || typeof active !== "boolean" ||
          typeof editing !== "boolean" || !Number.isSafeInteger(startsAt) ||
          !Number.isSafeInteger(expiresAt) || startsAt < 0 || expiresAt <= startsAt ||
          expiresAt > 253402300799999) {
        throw new HttpsError("invalid-argument", "Revisa el estado, la licencia y sus fechas.");
      }
      const ref = db.doc("establishments/" + id);
      return db.runTransaction(async tx => {
        const { uid } = await requireAdmin(request, tx);
        const current = await tx.get(ref);
        if (editing !== current.exists) {
          throw new HttpsError("failed-precondition", "Actualiza la lista y vuelve a seleccionar el establecimiento.");
        }
        tx.set(ref, {
          name: cleanName, license, active,
          startsAt: Timestamp.fromMillis(startsAt), expiresAt: Timestamp.fromMillis(expiresAt),
          ownerUid: current.data()?.ownerUid ?? "",
        }, { merge: true });
        audit(tx, uid, editing ? "updateEstablishment" : "createEstablishment", { establishmentId: id });
        return { establishmentId: id };
      });
    },

    savePricing(request) {
      const value = pricingValue(request.data);
      return db.runTransaction(async tx => {
        const { uid } = await requireAdmin(request, tx);
        tx.set(db.doc("commercial/pricing"), value);
        audit(tx, uid, "updatePricing");
        return value;
      });
    },

    async assignCustomer(request) {
      await requireAdmin(request);
      const { customerUid, email, establishmentId, role, action = "add" } = request.data ?? {};
      const id = storeId(establishmentId);
      const byUid = typeof customerUid === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(customerUid);
      const byEmail = typeof email === "string" && email.trim().length <= 254 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
      if ((!byUid && !byEmail) || !["add", "remove"].includes(action) || !["owner", "staff"].includes(role)) {
        throw new HttpsError("invalid-argument", "Revisa el usuario, el establecimiento y su función.");
      }
      let user;
      try { user = byUid ? await auth.getUser(customerUid) : await auth.getUserByEmail(email.trim()); }
      catch (error) {
        if (error.code !== "auth/user-not-found") throw error;
        throw new HttpsError("not-found", "No existe esa cuenta.");
      }
      if (!user.email) throw new HttpsError("failed-precondition", "La cuenta necesita un correo electrónico.");
      await assign(request, user, id, role, action);
      return { uid: user.uid };
    },

    async createCustomer(request) {
      await requireAdmin(request);
      const { email, establishmentId, role } = request.data ?? {};
      const id = storeId(establishmentId);
      if (typeof email !== "string" || email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
          !["owner", "staff"].includes(role)) {
        throw new HttpsError("invalid-argument", "Revisa el correo y la función del cliente.");
      }
      if (!(await db.doc("establishments/" + id).get()).exists) {
        throw new HttpsError("not-found", "Establecimiento inexistente.");
      }
      let user;
      try { user = await auth.createUser({ email: email.trim().toLowerCase() }); }
      catch (error) {
        if (error.code !== "auth/email-already-exists") throw error;
        throw new HttpsError("already-exists", "El correo ya está registrado. Usa Asignar cuenta.");
      }
      try { await assign(request, user, id, role, "add"); }
      catch (error) {
        // A newly created account has no password and cannot be used until its setup email is sent.
        await auth.deleteUser(user.uid).catch(() => undefined);
        throw error;
      }
      return { uid: user.uid };
    },
  };

  function assign(request, user, id, role, action) {
    const account = db.doc("accounts/" + user.uid);
    const store = db.doc("establishments/" + id);
    return db.runTransaction(async tx => {
      const { uid } = await requireAdmin(request, tx);
      const [a, s] = await Promise.all([tx.get(account), tx.get(store)]);
      if (!s.exists) throw new HttpsError("not-found", "Establecimiento inexistente.");
      const owner = s.data().ownerUid;
      const previous = accountStores(a.data());
      let ids;
      if (action === "remove") {
        if (owner === user.uid) {
          throw new HttpsError("failed-precondition", "Transfiere primero la titularidad.");
        }
        ids = previous.filter(value => value !== id);
      } else {
        if (role === "owner" && owner && owner !== user.uid) {
          // A Stripe customer owns their own invoices. Never hand those records to a different account.
          const [bill, lock] = await Promise.all([
            tx.get(db.doc(stripeCollection + "Billing/" + id)), tx.get(db.doc(stripeCollection + "CheckoutLocks/" + id)),
          ]);
          if (bill.exists || lock.exists) {
            throw new HttpsError("failed-precondition", "Resuelve la facturación antes de transferir la titularidad.");
          }
        }
        ids = [...new Set([...previous, id])];
        if (role === "owner" && owner !== user.uid) tx.update(store, { ownerUid: user.uid });
      }
      tx.set(account, {
        email: user.email,
        establishmentId: ids[0] ?? "",
        establishmentIds: ids,
      }, { merge: true });
      audit(tx, uid, action === "remove" ? "removeCustomer" : "assignCustomer", {
        establishmentId: id, customerUid: user.uid, role,
      });
    });
  }
}

module.exports = {
  accessHandlers, accountStores, DEFAULT_PRICING, establishment, licenseIsActive,
  pricingValue, requireOwner, signedIn, storeId,
};
