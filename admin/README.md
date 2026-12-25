# PAKAY Comercial

La versión de desarrollo usa un identificador Android propio y el proyecto de demostración `demo-pakay`. La prueba dura 30 días y empieza tras verificar el correo y dar de alta el primer establecimiento. Las sedes adicionales se vinculan desde el panel y cada sede tiene su propio almacén, licencia y facturación. Varios dispositivos pueden trabajar sobre el mismo almacén.

## Pruebas locales

Instala Node 22 y Java 21. Desde la raíz del repositorio:

```sh
npm --prefix functions ci
npm --prefix functions test
npm --prefix functions run emulators
```

El [portal de clientes](http://127.0.0.1:5000/contratar.html) y el [panel](http://127.0.0.1:5000/) usan el [emulador de Firebase](http://127.0.0.1:4000/). Para administrar, crea una cuenta con correo verificado en Authentication y el documento `admins/{uid}` en Firestore. Los enlaces de correo de prueba se pueden consultar en la consola del emulador.

La suite verifica la licencia y el almacén en Firestore, la asignación de sedes y el ciclo de Stripe con respuestas simuladas. El recorrido del portal y el panel usa Chromium con Playwright. Para repetirlo, detén el emulador anterior y ejecuta estos comandos desde la raíz con Playwright y Chromium disponibles:

```sh
npm --prefix functions run build:web
functions/node_modules/.bin/firebase --project demo-pakay emulators:exec --only auth,firestore,functions,hosting "python3 functions/test/web_smoke.py"
```

## Android

Compila `app:assembleDebug` con Android SDK 35. El emulador Android accede a Firebase a través de `10.0.2.2`. Para probar en un teléfono conectado por USB, usa `-PpakayEmulatorHost=127.0.0.1` al compilar y habilita los tres puertos locales:

```sh
adb reverse tcp:9099 tcp:9099
adb reverse tcp:8080 tcp:8080
adb reverse tcp:5001 tcp:5001
```

El flujo de GitHub Actions instala el APK en un Android emulado y comprueba el inicio de sesión, el alta de prueba, la entrada por teclado y la ubicación del paquete.

La instalación de pruebas usa `com.happyregalo.paqueteria.comercial.debug`. Abre **PAKAY · Probar lector** para usar la cámara, el OCR y el lector externo con la etiqueta ficticia. Esta pantalla funciona sin iniciar sesión. Tras las comprobaciones, pulsa **Copiar resultados**. La prueba automática usa una cámara virtual y una entrada de teclado simulada. El plazo de licencia se valida en el servidor. Tras caducar se pueden consultar y entregar los paquetes existentes.

## Stripe en su entorno de prueba

En el sandbox de Stripe, configura Checkout y el portal de clientes. Para comprobar el IVA automático, configura allí el domicilio fiscal y el registro fiscal de prueba antes de abrir Checkout. Las claves de un sandbox temporal sin vincular pueden carecer de acceso a esa configuración. [Pruebas de Stripe Tax](https://docs.stripe.com/tax/testing) · [Sandboxes temporales](https://docs.stripe.com/cli/sandbox)

Guarda una clave secreta de prueba (`sk_test_`, `rk_test_` o `rkcs_test_`) como `STRIPE_TEST_SECRET_KEY` y la clave de firma del webhook como `STRIPE_TEST_WEBHOOK_SECRET` en la configuración privada del emulador. El webhook `stripeTestWebhook` usa el cuerpo original y procesa estos eventos:

- `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded` y `checkout.session.async_payment_failed`
- `invoice.paid` e `invoice.payment_failed`
- `customer.subscription.created`, `customer.subscription.updated` y `customer.subscription.deleted`

Checkout recoge el domicilio fiscal y el número de identificación fiscal cuando corresponde. El descuento de lanzamiento dura 12 meses y se aplica una vez por titular, hasta completar las 50 plazas. El portal permite consultar facturas, actualizar el método de pago y gestionar la cancelación según la configuración de Stripe. Revisa esos permisos en el portal de la cuenta de prueba. [Documentación de Stripe Tax](https://docs.stripe.com/tax/checkout) · [Documentación de webhooks](https://docs.stripe.com/webhooks)

Para un entorno alojado de pruebas, el ID de Firebase debe coincidir con `PAKAY_TEST_PROJECT_ID`, y el origen HTTPS del portal se indica en `BILLING_RETURN_ORIGIN`. Usa `firebase-config.example.js` como plantilla web y una configuración Android del mismo proyecto para el paquete comercial. La carpeta `admin/assets/` se genera con `npm --prefix functions run build:web`.
