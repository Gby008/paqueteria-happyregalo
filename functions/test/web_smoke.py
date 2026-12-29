"""Portal and admin checks against the local demo-pakay Firebase emulators."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import subprocess
from urllib.request import Request, urlopen

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]
HOST = "http://127.0.0.1:5000"
AUTH = "http://127.0.0.1:9099"
TEST_PROJECT = "demo-pakay"
OWNER = "nueva-cuenta@example.test"
ADMIN = "administracion@example.test"
PASSWORD = "Example-test-only-2500"


def seed_admin():
    env = {
        **os.environ,
        "FIRESTORE_EMULATOR_HOST": "127.0.0.1:8080",
        "FIREBASE_AUTH_EMULATOR_HOST": "127.0.0.1:9099",
        "GCLOUD_PROJECT": TEST_PROJECT,
    }
    script = """
        const { initializeApp } = require("firebase-admin/app");
        const { getAuth } = require("firebase-admin/auth");
        const { getFirestore } = require("firebase-admin/firestore");
        initializeApp({ projectId: "demo-pakay" });
        (async () => {
          const [email, password] = process.argv.slice(1);
          const auth = getAuth();
          let user;
          try { user = await auth.createUser({ email, password, emailVerified: true }); }
          catch (error) {
            if (error.code !== "auth/email-already-exists") throw error;
            user = await auth.getUserByEmail(email);
          }
          const db = getFirestore();
          await db.doc("admins/" + user.uid).set({});
          await db.terminate();
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """
    subprocess.run(["node", "-e", script, ADMIN, PASSWORD], cwd=ROOT / "functions", env=env, check=True)


def post(url, payload):
    req = Request(url, data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})
    with urlopen(req, timeout=15) as result:
        return json.load(result)


def verify_email(email):
    with urlopen(f"{AUTH}/emulator/v1/projects/{TEST_PROJECT}/oobCodes", timeout=15) as result:
        codes = json.load(result)["oobCodes"]
    code = next(item["oobCode"] for item in reversed(codes) if item["email"] == email)
    post(f"{AUTH}/identitytoolkit.googleapis.com/v1/accounts:update?key=fake-api-key", {"oobCode": code})


def check_checkout_return(page, store_id):
    paid_until = int(datetime(2034, 1, 15, 12, tzinfo=timezone.utc).timestamp() * 1000)
    checks = []

    def billing_response(route):
        headers = {
            "Access-Control-Allow-Origin": HOST,
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "authorization, content-type",
        }
        if route.request.method == "OPTIONS":
            route.fulfill(status=204, headers=headers)
            return

        selection = route.request.post_data_json["data"]
        assert selection == {"establishmentId": store_id}, selection
        if route.request.url.endswith("/reconcileTestCheckout"):
            checks.append(selection)
            result = {"state": "paid" if len(checks) == 2 else "processing", "test": True}
        else:
            paid = len(checks) == 2
            result = {
                "pendingPlan": None if paid else "monthly",
                "subscriptionStatus": "active" if paid else None,
                "paidUntil": paid_until if paid else None,
                "portalAvailable": paid,
                "test": True,
            }
        route.fulfill(json={"result": result}, headers=headers)

    page.route("**/getTestBilling", billing_response)
    page.route("**/reconcileTestCheckout", billing_response)
    page.evaluate("storeId => sessionStorage.setItem('pakayStore', storeId)", store_id)
    page.goto(HOST + "/contratar.html?checkout=success")
    expect(page.get_by_text("El pago sigue pendiente. Pulsa Actualizar para volver a comprobarlo.")).to_be_visible(timeout=20_000)
    expect(page.get_by_label("Establecimiento", exact=True)).to_have_value(store_id)
    expect(page.get_by_role("button", name="Facturas y suscripción")).to_be_hidden()

    page.get_by_role("button", name="Actualizar").click()
    expect(page.get_by_text("Pago de prueba confirmado.", exact=True)).to_be_visible(timeout=20_000)
    expect(page.locator("#license")).to_contain_text("2034")
    expect(page.get_by_role("button", name="Facturas y suscripción")).to_be_visible()
    assert len(checks) == 2


def test_portal_and_admin():
    seed_admin()
    with sync_playwright() as playwright:
        executable = os.environ.get("CHROMIUM_PATH")
        browser = playwright.chromium.launch(executable_path=executable, args=["--no-sandbox", "--no-proxy-server"])
        errors = []
        context = browser.new_context(viewport={"width": 390, "height": 844}, locale="es-ES")
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(HOST + "/contratar.html")
        page.get_by_role("link", name="Política de privacidad").click()
        expect(page.get_by_role("heading", name="Política de privacidad de PAKAY Comercial")).to_be_visible(timeout=20_000)
        expect(page.locator('a[href="/contratar.html"]')).to_have_count(0)
        expect(page.get_by_role("link", name="Solicitar eliminación de cuenta")).to_have_attribute("href", "/contratar.html?cuenta=eliminar")
        page.go_back()
        expect(page.get_by_text("14,90 €", exact=True)).to_be_visible(timeout=20_000)
        expect(page.get_by_text("149,00 €", exact=True)).to_be_visible()
        expect(page.get_by_text("9,90 €", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.get_by_role("button", name="Crear cuenta", exact=True).click()
        page.get_by_label("Correo electrónico").fill(OWNER)
        page.get_by_label("Contraseña").fill(PASSWORD)
        page.get_by_role("button", name="Crear cuenta", exact=True).click()
        expect(page.get_by_text("Enlace de verificación solicitado.")).to_be_visible(timeout=20_000)
        verify_email(OWNER)
        page.get_by_role("button", name="Ya he verificado mi correo").click()
        expect(page.get_by_role("heading", name="Activa tu prueba de 30 días")).to_be_visible(timeout=20_000)
        page.get_by_label("Nombre del establecimiento").fill("Tienda Tavernes")
        page.get_by_role("button", name="Empezar la prueba").click()
        expect(page.get_by_text("Ya tienes activa la prueba de 30 días.")).to_be_visible(timeout=20_000)
        expect(page.locator("#license")).to_contain_text("Licencia vigente")
        expect(page.get_by_role("button", name="Contratar", exact=True)).to_have_count(3)
        trial_store_id = page.locator("#store").input_value()

        admin_context = browser.new_context(viewport={"width": 1280, "height": 900}, locale="es-ES")
        admin = admin_context.new_page()
        admin.on("pageerror", lambda error: errors.append(str(error)))
        admin.goto(HOST + "/")
        admin.get_by_label("Correo electrónico").fill(ADMIN)
        admin.get_by_label("Contraseña").fill(PASSWORD)
        admin.get_by_role("button", name="Entrar").click()
        expect(admin.get_by_role("cell", name="Tienda Tavernes", exact=True)).to_be_visible(timeout=20_000)
        admin.get_by_label("Identificador").fill("segundo-local")
        admin.get_by_label("Nombre", exact=True).fill("Tienda Gandía")
        admin.get_by_label("Licencia", exact=True).select_option("pilot")
        admin.get_by_label("Inicio").fill("2026-01-01")
        admin.get_by_label("Último día de vigencia").fill("2035-01-01")
        admin.get_by_role("button", name="Guardar establecimiento").click()
        expect(admin.get_by_role("cell", name="Tienda Gandía", exact=True)).to_be_visible(timeout=20_000)
        admin.get_by_label("Correo del cliente").fill(OWNER)
        admin.get_by_label("Establecimiento", exact=True).select_option("segundo-local")
        admin.get_by_label("Operación").select_option("add")
        admin.get_by_role("button", name="Guardar acceso").click()
        expect(admin.get_by_text("Acceso a la sede guardado.")).to_be_visible(timeout=20_000)
        admin.get_by_role("button", name="Guardar tarifas").click()
        expect(admin.get_by_text("Tarifas guardadas.")).to_be_visible(timeout=20_000)

        page.get_by_role("button", name="Actualizar").click()
        expect(page.locator("#store option")).to_have_count(2)
        page.get_by_label("Establecimiento", exact=True).select_option("segundo-local")
        expect(page.locator("#license")).to_contain_text("Licencia vigente")
        expect(page.get_by_role("button", name="Contratar", exact=True)).to_have_count(3)

        # A customer's ordinary login cannot open the administration panel.
        denied = context.new_page()
        denied.goto(HOST + "/")
        denied.get_by_label("Correo electrónico").fill(OWNER)
        denied.get_by_label("Contraseña").fill(PASSWORD)
        denied.get_by_role("button", name="Entrar").click()
        expect(denied.get_by_text("Esta cuenta no tiene acceso de administración.")).to_be_visible(timeout=20_000)
        expect(denied.locator("#panel")).to_be_hidden()

        check_checkout_return(page, trial_store_id)
        page.get_by_role("link", name="Eliminar cuenta").click()
        expect(page.get_by_role("heading", name="Eliminar tu cuenta de PAKAY")).to_be_visible(timeout=20_000)
        expect(page.get_by_role("heading", name="Tarifas por establecimiento")).to_be_hidden()
        expect(page.locator("#deletion-link")).to_be_hidden()
        page.get_by_role("button", name="Solicitar eliminación de cuenta").click()
        expect(page.get_by_text("Solicitud de eliminación registrada.")).to_be_visible(timeout=20_000)
        admin.get_by_role("button", name="Actualizar solicitudes").click()
        expect(admin.get_by_role("cell", name=OWNER, exact=True)).to_be_visible(timeout=20_000)
        admin.once("dialog", lambda dialog: dialog.accept())
        admin.get_by_role("button", name="Cerrar solicitud").click()
        expect(admin.get_by_text("La cuenta todavía existe en Authentication.")).to_be_visible(timeout=20_000)
        assert not errors, errors
        print("Portal móvil y panel: alta, dos sedes, regreso de Stripe, privacidad y solicitud de eliminación verificados.")
        browser.close()


if __name__ == "__main__":
    test_portal_and_admin()
