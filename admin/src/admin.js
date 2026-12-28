import { onAuthStateChanged, sendPasswordResetEmail, signInWithEmailAndPassword, signOut } from "firebase/auth";
import { collection, doc, getDocFromServer, getDocsFromServer } from "firebase/firestore";
import { byId as $, connect, date, message, option, setStatus } from "./shared";

const dayInMadrid = time => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid" }).format(time);

function midnightInMadrid(day) {
  // Start with UTC midnight and find the corresponding local midnight for the calendar day.
  const utc = Date.parse(day + "T00:00:00Z");
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Europe/Madrid", timeZoneName: "longOffset",
  }).formatToParts(utc);
  const match = /^GMT([+-])(\d\d):(\d\d)$/.exec(parts.find(part => part.type === "timeZoneName")?.value);
  if (!match) throw Error("Fecha inválida.");
  const offset = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === "+" ? 1 : -1);
  return utc - offset * 60_000;
}

async function start() {
  const { auth, db, call, billingMode } = await connect("pakay-admin");
  const paidLicenseField = billingMode === "live" ? "paidUntil" : "testPaidUntil";
  let editing = false;
  let busy = false;

  async function run(work) {
    if (busy) return;
    busy = true;
    const buttons = [...document.querySelectorAll("button")].filter(button => !button.disabled);
    buttons.forEach(button => { button.disabled = true; });
    setStatus("");
    try { await work(); }
    catch (error) { setStatus(message(error)); }
    finally { busy = false; buttons.forEach(button => { button.disabled = false; }); }
  }

  function form(id, handler) {
    $(id).onsubmit = event => {
      event.preventDefault();
      run(handler);
    };
  }

  function edit(store) {
    editing = !!store;
    $("store-form").reset();
    $("editor-title").textContent = editing ? "Editar establecimiento" : "Alta de establecimiento";
    $("store-id").readOnly = editing;
    $("reset-editor").hidden = !editing;
    if (!store) return;
    $("store-id").value = store.id;
    $("store-name").value = store.name;
    $("license-type").value = store.license;
    $("active").checked = store.active;
    $("starts").value = store.startsAt ? dayInMadrid(store.startsAt.toMillis()) : "";
    $("expires").value = store.expiresAt ? dayInMadrid(store.expiresAt.toMillis() - 1) : "";
    $("store-name").focus();
  }

  async function listStores() {
    const preferred = $("customer-store").value;
    const data = await getDocsFromServer(collection(db, "establishments"));
    const stores = data.docs.map(snap => ({ id: snap.id, ...snap.data() }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
    const now = Date.now();
    const rows = stores.map(store => {
      const row = document.createElement("tr");
      const manual = store.startsAt?.toMillis() <= now ? store.expiresAt?.toMillis() ?? 0 : 0;
      const paid = store[paidLicenseField]?.toMillis() ?? 0;
      const until = Math.max(manual, paid);
      const values = [store.name, { trial: "Prueba", paid: "Comercial", pilot: "Piloto" }[store.license],
        until ? date(until === manual ? until - 1 : until) : "—",
        !store.active ? "Suspendido" : until > now ? "Vigente" : "Sin licencia vigente",
      ];
      for (const value of values) {
        const cell = document.createElement("td");
        cell.textContent = value ?? "—";
        row.append(cell);
      }
      const cell = document.createElement("td");
      const button = document.createElement("button");
      button.className = "text-button";
      button.textContent = "Editar";
      button.setAttribute("aria-label", "Editar " + store.name);
      button.onclick = () => edit(store);
      cell.append(button);
      row.append(cell);
      return row;
    });
    $("rows").replaceChildren(...rows);
    $("customer-store").replaceChildren(...stores.map(store => option(store.id, store.name)));
    if (stores.some(store => store.id === preferred)) $("customer-store").value = preferred;
    $("store-total").textContent = stores.length === 1 ? "1 establecimiento" : stores.length + " establecimientos";
  }

  async function loadPricing() {
    const p = await call("getPricing");
    $("monthly").value = p.monthlyCents / 100;
    $("annual").value = p.annualCents / 100;
    $("promo").value = p.promoCents / 100;
    $("promo-months").value = p.promoMonths;
    $("promo-limit").value = p.promoLimit;
    $("promo-enabled").checked = p.promoEnabled;
  }

  async function listDeletionRequests() {
    const snapshot = await getDocsFromServer(collection(db, "accountDeletionRequests"));
    const requests = snapshot.docs.map(record => ({ uid: record.id, ...record.data() }))
      .sort((a, b) => a.requestedAt.toMillis() - b.requestedAt.toMillis());
    $("no-deletions").hidden = requests.length > 0;
    $("deletion-requests").hidden = requests.length === 0;
    $("deletion-rows").replaceChildren(...requests.map(request => {
      const row = document.createElement("tr");
      for (const value of [request.email, request.uid, date(request.requestedAt.toMillis())]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      const action = document.createElement("td");
      const close = document.createElement("button");
      close.type = "button";
      close.className = "text-button";
      close.textContent = "Cerrar solicitud";
      close.onclick = () => {
        if (!window.confirm("Confirma que ya se ha eliminado la cuenta y se han tratado sus datos asociados.")) return;
        run(async () => {
          await call("closeAccountDeletion", { customerUid: request.uid });
          await listDeletionRequests();
          setStatus("Solicitud de eliminación cerrada.");
        });
      };
      action.append(close);
      row.append(action);
      return row;
    }));
  }

  form("login-form", async () => {
    try { await signInWithEmailAndPassword(auth, $("email").value.trim(), $("password").value); }
    finally { $("password").value = ""; }
  });
  form("store-form", async () => {
    const nextDay = new Date(Date.parse($("expires").value + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10);
    await call("saveEstablishment", {
      establishmentId: $("store-id").value, name: $("store-name").value, license: $("license-type").value,
      startsAt: midnightInMadrid($("starts").value), expiresAt: midnightInMadrid(nextDay),
      active: $("active").checked, editing,
    });
    edit(null);
    await listStores();
    setStatus("Establecimiento guardado.");
  });
  form("customer-form", async () => {
    const action = $("customer-action").value;
    const payload = {
      email: $("customer-email").value.trim(), establishmentId: $("customer-store").value,
      role: $("customer-role").value, action,
    };
    if (action === "create") {
      const result = await call("createCustomer", payload);
      try {
        await sendPasswordResetEmail(auth, payload.email);
        setStatus("Cuenta creada. Se solicitó el enlace para crear la contraseña.");
      } catch {
        setStatus("Cuenta creada (" + result.uid + "). Puede solicitar el enlace desde Recuperar contraseña.");
      }
    } else {
      await call("assignCustomer", payload);
      setStatus(action === "remove" ? "Acceso a la sede retirado." : "Acceso a la sede guardado.");
    }
    $("customer-email").value = "";
  });
  form("pricing-form", async () => {
    const cents = id => Math.round(Number($(id).value) * 100);
    await call("savePricing", {
      monthlyCents: cents("monthly"), annualCents: cents("annual"), promoCents: cents("promo"),
      promoMonths: Number($("promo-months").value), promoLimit: Number($("promo-limit").value),
      promoEnabled: $("promo-enabled").checked,
    });
    setStatus("Tarifas guardadas.");
  });
  $("reset-editor").onclick = () => edit(null);
  $("refresh").onclick = () => run(listStores);
  $("refresh-deletions").onclick = () => run(listDeletionRequests);
  $("logout").onclick = () => run(() => signOut(auth));

  onAuthStateChanged(auth, async user => {
    $("panel").hidden = true;
    $("login").hidden = !!user;
    if (!user) return;
    try {
      await user.reload();
      if (!user.emailVerified) throw Error("Verifica el correo de la cuenta de administración.");
      await user.getIdToken(true);
      const admin = await getDocFromServer(doc(db, "admins", user.uid));
      if (!admin.exists()) throw Error("Esta cuenta no tiene acceso de administración.");
      await Promise.all([listStores(), loadPricing(), listDeletionRequests()]);
      if (auth.currentUser?.uid === user.uid) $("panel").hidden = false;
    } catch (error) {
      await signOut(auth);
      setStatus(message(error));
    }
  });
}

start().catch(error => setStatus(message(error)));
