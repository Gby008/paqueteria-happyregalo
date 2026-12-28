import argparse
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ADB = Path(os.environ["ANDROID_HOME"]) / "platform-tools/adb"
SERIAL = os.environ.get("ANDROID_SERIAL", "emulator-5554")
if not SERIAL.startswith("emulator-"):
    raise RuntimeError("The Android smoke test requires an isolated emulator.")
PACKAGE = "com.happyregalo.paqueteria.comercial.debug"


def adb(*args, timeout=30):
    return subprocess.check_output([str(ADB), "-s", SERIAL, *args], text=True, timeout=timeout)


def wait_ready():
    end = time.monotonic() + 300
    while time.monotonic() < end:
        try:
            if adb("shell", "getprop", "sys.boot_completed", timeout=4).strip() == "1":
                return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        time.sleep(3)
    raise RuntimeError("The Android software emulator did not boot.")


def tree():
    adb("shell", "uiautomator", "dump", "/sdcard/pakay-ui.xml", timeout=20)
    return ET.fromstring(adb("exec-out", "cat", "/sdcard/pakay-ui.xml"))


def wait_node(predicate, description):
    end = time.monotonic() + 45
    last = []
    while time.monotonic() < end:
        try:
            last = list(tree().iter("node"))
            matches = [node for node in last if predicate(node)]
            if matches:
                return matches[0]
            if any(node.get("text") in {"Quickstep isn't responding", "System UI isn't responding"} for node in last):
                wait = next((node for node in last if node.get("text") == "Wait"), None)
                if wait is not None:
                    center(wait)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ET.ParseError):
            pass
        time.sleep(1)
    raise RuntimeError(description + ": " + str([n.get("text") for n in last if n.get("text")]))


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.get("bounds"))))


def center(node):
    x, y, x2, y2 = bounds(node)
    adb("shell", "input", "tap", str((x + x2) // 2), str((y + y2) // 2))


def label(value):
    return wait_node(lambda n: n.get("text") == value, value)


def tap(value):
    center(label(value))


def input_field(number, value):
    def edit(box):
        return box.get("class") == "android.widget.EditText"
    wait_node(edit, "text field")
    inputs = [node for node in tree().iter("node") if edit(node)]
    center(inputs[number])
    adb("shell", "input", "text", value)


def hide_keyboard():
    status = adb("shell", "dumpsys", "input_method")
    if re.search(r"m(?:InputShown|IsInputViewShown|ShowRequested)=true", status):
        adb("shell", "input", "keyevent", "4")


def scroll_to(text):
    for _ in range(15):
        nodes = list(tree().iter("node"))
        target = next((node for node in nodes if node.get("text") == text), None)
        if target is not None:
            return target
        scroll = next(node for node in nodes if node.get("scrollable") == "true")
        x1, y1, x2, y2 = bounds(scroll)
        x = str((x1 + x2) // 2)
        inset = (y2 - y1) // 10
        adb("shell", "input", "swipe", x, str(y2 - inset), x, str(y1 + inset), "300")
    raise RuntimeError("Not found after scrolling: " + text)


def check_delivery_history():
    tap("HISTORIAL DE ENTREGAS")
    label("Todavía no hay entregas registradas.")
    tap("VOLVER")
    label("ALMACÉN")
    tap("VOLVER")

    subprocess.run(["node", str(Path(__file__).with_name("seed_android.js")), "--expired-site"], check=True, timeout=45)
    tap("ESTABLECIMIENTOS")
    tap("ACTUALIZAR ESTABLECIMIENTOS")
    tap("Sede QA caducada")
    expired = "LICENCIA NO VIGENTE · Puedes localizar y entregar paquetes."
    label(expired)
    tap("📦 ENTRADA")
    label(expired)

    tap("🔎 LOCALIZAR")
    input_field(0, "ANDROID-TEST-100")
    hide_keyboard()
    tap("BUSCAR")
    label("B01")
    tap("ENTREGADO")
    tap("CONFIRMAR")
    label("HUECO B01 LIBERADO")
    tap("📍 ALMACÉN")
    label("0 paquetes")
    tap("HISTORIAL DE ENTREGAS")
    label("ANDROID-TEST-100")
    label("Ubicación B01")
    center(scroll_to("CARGAR MÁS"))
    scroll_to("HISTORY-EARLIER-00")
    tap("VOLVER")
    label("ALMACÉN")
    tap("VOLVER")

    tap("ESTABLECIMIENTOS")
    tap("Android QA")
    tap("📍 ALMACÉN")
    label("A01")
    tap("HISTORIAL DE ENTREGAS")
    label("Todavía no hay entregas registradas.")


def main():
    parser = argparse.ArgumentParser(description="Exercise the PAKAY debug APK in a local Android emulator.")
    parser.add_argument("apk")
    args = parser.parse_args()
    wait_ready()
    adb("install", "-g", str(Path(args.apk).resolve()), timeout=180)
    adb("shell", "wm", "dismiss-keyguard")
    adb("shell", "am", "start", "-n", PACKAGE + "/com.happyregalo.paqueteria.MainActivity")
    input_field(0, "android.qa@example.test")
    input_field(1, "ExamplePassword2500")
    hide_keyboard()
    tap("INICIAR SESIÓN")
    label("Nombre del establecimiento")
    input_field(0, "Android%sQA")
    hide_keyboard()
    tap("ACTIVAR PRUEBA")
    label("Android QA")
    tap("📦 ENTRADA")
    time.sleep(3)
    adb("shell", "input", "keyevent", "4")
    label("Código completo")
    input_field(0, "ANDROID-TEST-100")
    adb("shell", "input", "keyevent", "66")
    label("DESTINATARIO")
    tap("OMITIR")
    tap("1 - Muy pequeño / sobre")
    tap("ACEPTAR")
    label("UBICACIÓN CONFIRMADA")
    label("A01")
    tap("ACEPTAR")
    tap("📍 ALMACÉN")
    label("A01")
    check_delivery_history()
    tap("VOLVER")
    tap("VOLVER")
    tap("ESTABLECIMIENTOS")
    center(scroll_to("ELIMINAR CUENTA"))
    tap("SOLICITAR ELIMINACIÓN")
    scroll_to("Solicitud de eliminación registrada.")
    print("Android: alta, entrada, entrega, historial y solicitud de eliminación verificados.")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        try:
            print(adb("logcat", "-d", "-s", "PakayComercial:W", "FirebaseFunctions:W", "AndroidRuntime:E"), file=sys.stderr)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            pass
        raise
