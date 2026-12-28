import {
  createUserWithEmailAndPassword, sendEmailVerification, signInWithEmailAndPassword,
  onAuthStateChanged, signOut, sendPasswordResetEmail,
} from "firebase/auth";
import { doc, getDocFromServer } from "firebase/firestore";
import { byId as $, connect, currency, date, message, option, setStatus } from "./shared";

async function start() {
  const { auth, db, call, billingMode } = await connect("pakay-portal");
  const live = billingMode === "live";
  const billingTag = live ? "Live" : "Test";
  const paidLicenseField = live ? "paidUntil" : "testPaidUntil";
  const payment = live ? "pago" : "pago de prueba";
  const paymentConfirmed = live ? "Pago confirmado." : "Pago de prueba confirmado.";
  const mode = new URLSearchParams(location.search);
  const deletingAccount = mode.get("cuenta") === "eliminar";
  const pricing = deletingAccount ? null : await call("getPricing");
  if (deletingAccount) {
    $("page-title").textContent = "Eliminar tu cuenta de PAKAY";
    $("page-description").textContent = "Inicia sesión con la cuenta que quieres eliminar y envía la solicitud desde esta página.";
    $("switch-mode").hidden = true;
    $("pricing").hidden = true;
    $("deletion-link").href = "/contratar.html";
    $("deletion-link").textContent = "Volver a mi cuenta";
  }
  let returningFromCheckout = mode.get("checkout") === "success";
  let registering = false;
  let stores = [];
  let billing = null;
  let pending = false;
  let busy = false;

  function activeStore() { return stores.find(store => store.id === $("store").value); }

  function renderPlans() {
    if (deletingAccount) return;
    const store = activeStore();
    const owner = store?.ownerUid === auth.currentUser?.uid && store?.active === true;
    const plans = [
      { id: "monthly", title: "Mensual", price: currency(pricing.monthlyCents), term: "/ mes" },
      { id: "annual", title: "Anual", price: currency(pricing.annualCents), term: "/ año" },
    ];
    if (pricing.promoEnabled) plans.push({
      id: "launch", title: "Lanzamiento", price: currency(pricing.promoCents), term: "/ mes",
      detail: pricing.promoMonths + " meses. Después " + currency(pricing.monthlyCents) +
        "/mes. Primeras " + pricing.promoLimit + " clientes.",
    });
    $("plans").replaceChildren(...plans.map(plan => {
      const card = document.createElement("article");
      card.className = "plan";
      const title = document.createElement("h3");
      title.textContent = plan.title;
      const price = document.createElement("p");
      price.className = "price";
      const value = document.createElement("strong");
      value.textContent = plan.price;
      price.append(value, " " + plan.term);
      card.append(title, price);
      if (plan.detail) {
        const description = document.createElement("p");
        description.className = "detail";
        description.textContent = plan.detail;
        card.append(description);
      }
      if (owner && billing?.canSubscribe && !billing.pendingPlan &&
          (plan.id !== "launch" || billing.launchEligible)) {
        const button = document.createElement("button");
        button.disabled = busy || pending;
        button.textContent = plan.id === "launch" && !billing.launchAvailable ? "Comprobar plaza" : "Contratar";
        button.onclick = () => run(() => checkout(plan.id));
        card.append(button);
      }
      return card;
    }));
  }

  function renderBilling() {
    $("subscription").hidden = !billing?.subscriptionStatus;
    const labels = {
      active: "Activa", trialing: "En prueba", incomplete: "Pendiente de pago",
      past_due: "Pago pendiente", canceled: "Cancelada", unpaid: "Impagada",
      paused: "Pausada", incomplete_expired: "Intento caducado",
    };
    if (billing?.subscriptionStatus) $("subscription").textContent =
      (live ? "Suscripción: " : "Suscripción de prueba: ") + (labels[billing.subscriptionStatus] ?? billing.subscriptionStatus) +
      (billing.paidUntil ? ". Periodo pagado hasta " + date(billing.paidUntil) : "") +
      (billing.cancelAtPeriodEnd ? ". Se cancelará al finalizar el periodo" : "") + ".";
    $("manage-billing").hidden = !billing?.portalAvailable;
    $("resume-checkout").hidden = !billing?.pendingPlan || !activeStore()?.active;
    $("cancel-checkout").hidden = !billing?.pendingPlan;
    renderPlans();
  }

  function renderLicense(store) {
    const now = Date.now();
    const expiry = Math.max(store.startsAt?.toMillis() <= now ? store.expiresAt?.toMillis() ?? 0 : 0,
      store[paidLicenseField]?.toMillis() ?? 0, billing?.paidUntil ?? 0);
    $("license").textContent = !store.active ? "Establecimiento suspendido" :
      expiry > now ? "Licencia vigente hasta el " + date(expiry) :
        "Licencia caducada. Puedes consultar y entregar los paquetes existentes.";
  }

  async function loadStore({ checkPayment = false } = {}) {
    const store = activeStore();
    billing = null;
    renderBilling();
    if (!store) return;
    renderLicense(store);
    if (store.ownerUid === auth.currentUser?.uid) {
      const checkReturn = returningFromCheckout;
      returningFromCheckout = false;
      const selection = { establishmentId: store.id };
      pending = true;
      try {
        let info = await call(`get${billingTag}Billing`, selection);
        let confirmation = "";
        if (checkReturn || (checkPayment && info.pendingPlan)) {
          let state;
          if (info.pendingPlan) {
            setStatus(`Comprobando el ${payment}…`);
            try {
              const result = await call(`reconcile${billingTag}Checkout`, selection);
              state = result.state;
              info = await call(`get${billingTag}Billing`, selection);
            } catch (error) { confirmation = message(error); }
          }
          if (!confirmation) {
            if (info.pendingPlan) confirmation = "El pago sigue pendiente. Pulsa Actualizar para volver a comprobarlo.";
            else if (info.paidUntil > Date.now()) confirmation = paymentConfirmed;
            else if (state === "expired") confirmation = "La sesión de pago ha caducado. Puedes iniciar otra.";
            else confirmation = `Todavía no hay un ${payment} confirmado.`;
          }
        }
        if (activeStore()?.id === store.id && auth.currentUser?.uid === store.ownerUid) {
          billing = info;
          renderLicense(store);
          if (confirmation) setStatus(confirmation);
        }
      } finally { pending = false; renderBilling(); }
    }
  }

  async function refreshUser(user, { reload = false, checkPayment = false } = {}) {
    const preferred = $("store").value || sessionStorage.getItem("pakayStore");
    $("login").hidden = !!user;
    $("logout").hidden = !user;
    $("account-deletion").hidden = !deletingAccount || !user;
    if (deletingAccount) return;
    for (const id of ["verification", "trial", "business"]) $(id).hidden = true;
    billing = null;
    stores = [];
    renderBilling();
    if (!user) return;
    if (reload) await user.reload();
    if (!user.emailVerified) { $("verification").hidden = false; return; }
    await user.getIdToken(reload);
    const account = await getDocFromServer(doc(db, "accounts", user.uid));
    if (auth.currentUser?.uid !== user.uid) return;
    if (!account.exists()) { $("trial").hidden = false; return; }
    const ids = [...new Set([account.data().establishmentId, ...(account.data().establishmentIds ?? [])])]
      .filter(id => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id));
    stores = (await Promise.all(ids.map(id => getDocFromServer(doc(db, "establishments", id)))))
      .filter(snap => snap.exists()).map(snap => ({ id: snap.id, ...snap.data() }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
    if (auth.currentUser?.uid !== user.uid) return;
    if (!stores.length) { setStatus("Tu cuenta no tiene establecimientos asignados."); return; }
    $("store").replaceChildren(...stores.map(store => option(store.id, store.name)));
    if (stores.some(store => store.id === preferred)) $("store").value = preferred;
    $("business").hidden = false;
    await loadStore({ checkPayment });
  }

  function goToStripe(url) {
    const target = new URL(url);
    if (target.protocol !== "https:" || !["checkout.stripe.com", "billing.stripe.com"].includes(target.hostname)) {
      throw Error("Stripe devolvió un enlace inválido.");
    }
    sessionStorage.setItem("pakayStore", $("store").value);
    location.assign(target.href);
  }

  async function checkout(plan) {
    const response = await call(`create${billingTag}Checkout`, { establishmentId: $("store").value, plan });
    if (response.url) { goToStripe(response.url); return; }
    await loadStore();
    setStatus(response.state === "expired" ? "La sesión ha caducado. Puedes iniciar otra." :
      response.state === "paid" ? paymentConfirmed : "Stripe está comprobando la sesión. Puedes volver a consultar el estado.");
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    const controls = [...document.querySelectorAll("button, select")].filter(element => !element.disabled);
    controls.forEach(element => { element.disabled = true; });
    setStatus("");
    try { await work(); }
    catch (error) { setStatus(message(error)); }
    finally { busy = false; controls.forEach(element => { element.disabled = false; }); renderPlans(); }
  }

  $("switch-mode").onclick = () => {
    registering = !registering;
    $("login-title").textContent = registering ? "Crea tu cuenta" : "Inicia sesión";
    $("submit-auth").textContent = registering ? "Crear cuenta" : "Entrar";
    $("switch-mode").textContent = registering ? "Ya tengo cuenta" : "Crear cuenta";
    $("password").autocomplete = registering ? "new-password" : "current-password";
    $("reset-password").hidden = registering;
  };
  $("login-form").onsubmit = event => {
    event.preventDefault();
    run(async () => {
      const email = $("email").value.trim();
      const password = $("password").value;
      if (registering) {
        const { user } = await createUserWithEmailAndPassword(auth, email, password);
        await sendEmailVerification(user);
        setStatus("Enlace de verificación solicitado.");
      } else await signInWithEmailAndPassword(auth, email, password);
      $("password").value = "";
    });
  };
  $("reset-password").onclick = () => run(async () => {
    if (!$("email").reportValidity()) return;
    await sendPasswordResetEmail(auth, $("email").value.trim());
    setStatus("Revisa tu correo para recuperar la contraseña.");
  });
  $("check-verification").onclick = () => run(() => refreshUser(auth.currentUser, { reload: true }));
  $("resend-verification").onclick = () => run(async () => {
    await sendEmailVerification(auth.currentUser);
    setStatus("Enlace de verificación solicitado.");
  });
  $("trial-form").onsubmit = event => {
    event.preventDefault();
    run(async () => {
      await call("registerTrial", { name: $("store-name").value });
      await refreshUser(auth.currentUser);
      setStatus("Ya tienes activa la prueba de 30 días.");
    });
  };
  $("refresh").onclick = () => run(() => refreshUser(auth.currentUser, { reload: true, checkPayment: true }));
  $("store").onchange = () => run(loadStore);
  $("manage-billing").onclick = () => run(async () => {
    goToStripe((await call(`create${billingTag}BillingPortal`, { establishmentId: $("store").value })).url);
  });
  $("resume-checkout").onclick = () => run(() => checkout(billing.pendingPlan));
  $("cancel-checkout").onclick = () => run(async () => {
    const { state } = await call(`cancel${billingTag}Checkout`, { establishmentId: $("store").value });
    await loadStore();
    setStatus(state === "expired" ? "Intento cancelado." : state === "paid" ?
      `El ${payment} ya está confirmado.` : "Stripe aún está comprobando el intento. Actualiza el estado en unos minutos.");
  });
  $("logout").onclick = () => run(() => signOut(auth));
  $("request-deletion").onclick = () => run(async () => {
    await call("requestAccountDeletion");
    setStatus("Solicitud de eliminación registrada.");
  });

  if (mode.get("checkout") === "cancelled") setStatus("Puedes reanudar o cancelar el intento de contratación.");
  renderPlans();
  onAuthStateChanged(auth, user => refreshUser(user).catch(error => setStatus(message(error))));
}

start().catch(error => setStatus(message(error)));
