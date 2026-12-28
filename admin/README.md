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

Compila `app:assembleDebug` con Android SDK 36, Java 17 y Gradle 8.11.1. El emulador Android accede a Firebase a través de `10.0.2.2`. Para probar en un teléfono conectado por USB, usa `-PpakayEmulatorHost=127.0.0.1` al compilar y habilita los tres puertos locales:

```sh
adb reverse tcp:9099 tcp:9099
adb reverse tcp:8080 tcp:8080
adb reverse tcp:5001 tcp:5001
```

El flujo de GitHub Actions instala el APK en un Android emulado y comprueba el alta de prueba, la entrada por teclado, la entrega con licencia caducada y el historial de cada sede.

En **Almacén**, abre **Historial de entregas** para consultar los códigos, las ubicaciones y las fechas de los paquetes entregados en la sede seleccionada. Usa **Cargar más** para ver registros anteriores.

La instalación de pruebas usa `com.happyregalo.paqueteria.comercial.debug`. Abre **PAKAY · Probar lector** para usar la cámara, el OCR y el lector externo con la etiqueta ficticia. Esta pantalla funciona sin iniciar sesión. Tras las comprobaciones, pulsa **Copiar resultados**. La prueba automática usa una cámara virtual y una entrada de teclado simulada. El plazo de licencia se valida en el servidor. Tras caducar se pueden consultar y entregar los paquetes existentes.

### Paquete comercial para Google Play

Registra el paquete `com.happyregalo.paqueteria.comercial` en el proyecto independiente de Firebase. Guarda su `google-services.json` en `app/` e indica el mismo ID con `-PpakayCommercialProjectId` para la versión comercial o con `-PpakayTestProjectId` para un piloto alojado. Configura de forma privada `PAKAY_COMERCIAL_KEYSTORE_PATH`, `PAKAY_COMERCIAL_STORE_PASSWORD`, `PAKAY_COMERCIAL_KEY_ALIAS` y `PAKAY_COMERCIAL_KEY_PASSWORD` con la clave de subida de PAKAY Comercial.

Ejecuta `gradle :app:bundleRelease -PpakayCommercialProjectId=ID_DEL_PROYECTO` para generar `app/build/outputs/bundle/release/app-release.aab`. GitHub Actions comprueba la compilación y la firma con una clave temporal. La versión distribuible requiere la configuración y la clave de subida del proyecto comercial.

### Solicitudes de eliminación de cuenta

La app muestra **Eliminar cuenta** en la pantalla de cuenta y el portal ofrece la misma solicitud en `/contratar.html?cuenta=eliminar`. La cuenta puede iniciar sesión para solicitar la eliminación aunque todavía tenga pendiente verificar el correo.

Las solicitudes pendientes aparecen en el panel de administración. La persona responsable debe tratar la facturación y los datos asociados, resolver las titularidades de sedes y eliminar el acceso y la cuenta de Authentication. El panel verifica la eliminación de la cuenta y sus vínculos antes de cerrar la solicitud.

La app y el portal enlazan a `/privacidad.html`. Para generar la política con el responsable fiscal, guarda `.pakay-privacidad.json` en la raíz con los campos `name`, `email` y `taxId` (opcional), o indica la ruta de ese JSON en `PAKAY_PRIVACY_CONFIG`. `npm --prefix functions run build:web` genera la página que se sube a Hosting. Revisa la versión generada y los criterios de conservación antes de publicar.

## Stripe en su entorno de prueba

### Vincular el sandbox

1. En el panel de Stripe, selecciona un sandbox de PAKAY o crea uno vacío. En ese mismo sandbox, configura el domicilio fiscal y un registro fiscal de prueba para el IVA. Activa la configuración predeterminada del portal de clientes y el historial de facturas. [Sandboxes de Stripe](https://docs.stripe.com/sandboxes) · [Pruebas de Stripe Tax](https://docs.stripe.com/tax/testing) · [Portal de clientes](https://docs.stripe.com/customer-management)
2. Desde la copia local de la rama `pakay-comercial-dev`, instala las dependencias con `npm --prefix functions ci` e instala Stripe CLI. Crea `functions/.secret.local` a partir de `functions/.secret.local.example` si el archivo todavía no existe. Guarda ahí la clave secreta del sandbox en `STRIPE_TEST_SECRET_KEY`. Para una clave restringida, comprueba los permisos de la integración. [Instalación de Stripe CLI](https://docs.stripe.com/cli/install) · [Claves de Stripe](https://docs.stripe.com/keys)
3. En una terminal local, ejecuta `npm --prefix functions run stripe:listen`. Usa la clave del archivo local para reenviar los eventos del sandbox al emulador de PAKAY. Guarda la clave de firma `whsec_` que muestre Stripe CLI en `STRIPE_TEST_WEBHOOK_SECRET` del mismo archivo y deja abierto el proceso. [Webhook local de Stripe](https://docs.stripe.com/webhooks#test-webhook)
4. En otra terminal, ejecuta `npm --prefix functions run stripe:check`. Comprueba por lectura el estado de Stripe Tax, que haya un registro activo, el historial de facturas del portal predeterminado y el formato de la clave de firma. Mantén las claves en el archivo local privado del emulador. [Secretos locales de Firebase](https://firebase.google.com/docs/emulator-suite/connect_functions)

### Comprobar un pago y el IVA

Ejecuta `npm --prefix functions run emulators`, abre el [portal de pruebas](http://127.0.0.1:5000/contratar.html) y registra un establecimiento con un correo ficticio. Verifica ese correo con el enlace que muestra el emulador de Authentication. Abre el plan mensual y completa Checkout con una tarjeta de prueba y un domicilio del escenario fiscal configurado. [Tarjetas de prueba de Stripe](https://docs.stripe.com/testing)

Comprueba el desglose de impuestos en Checkout y en la factura. Stripe CLI debe mostrar `invoice.paid` con respuesta HTTP 200. Al volver de Checkout, PAKAY verifica el pago pendiente con Stripe y muestra el periodo pagado de la licencia. Si la confirmación tarda, pulsa **Actualizar** en el portal. Abre **Facturas y suscripción** para consultar la factura.

Checkout recoge el domicilio fiscal y el número de identificación fiscal cuando corresponde. El descuento de lanzamiento dura 12 meses y se aplica una vez por titular, hasta completar las 50 plazas. El portal permite consultar facturas, actualizar el método de pago y gestionar la cancelación según la configuración de Stripe. Revisa esos permisos en el portal de la cuenta de prueba. [Documentación de Stripe Tax](https://docs.stripe.com/tax/checkout) · [Documentación de webhooks](https://docs.stripe.com/webhooks)

Para un entorno alojado de pruebas, el ID de Firebase debe coincidir con `PAKAY_TEST_PROJECT_ID`, y el origen HTTPS del portal se indica en `BILLING_RETURN_ORIGIN`. Usa `firebase-config.example.js` como plantilla web y una configuración Android del mismo proyecto para el paquete comercial. La carpeta `admin/assets/` se genera con `npm --prefix functions run build:web`.

En un proyecto alojado de pruebas, selecciona las funciones comunes y las funciones de facturación con nombre `Test` al desplegar. La suite local carga ambos grupos de funciones y solo admite operaciones del entorno de prueba.

## Configuración del entorno comercial

Usa un proyecto Firebase independiente de la aplicación de Happy Regalo y del entorno de pruebas. Habilita Authentication con correo y contraseña, Firestore, Hosting y la facturación de Cloud Functions según la autorización del titular. Registra el paquete Android comercial y la aplicación web en ese proyecto.

Guarda estos valores en `functions/.env.ID_DEL_PROYECTO` con el ID y el dominio del proyecto comercial:

```dotenv
PAKAY_BILLING_MODE=live
PAKAY_COMMERCIAL_PROJECT_ID=ID_DEL_PROYECTO
BILLING_RETURN_ORIGIN=https://ID_DEL_PROYECTO.web.app
```

Completa `admin/firebase-config.js` a partir de la plantilla con `billingMode` igual a `live`, `expectedCommercialProjectId` y la configuración web del mismo proyecto. Configura Stripe Tax y el portal de facturación en modo real. Guarda la clave de Stripe y la firma del webhook en Secret Manager como `STRIPE_LIVE_SECRET_KEY` y `STRIPE_LIVE_WEBHOOK_SECRET`.

El endpoint comercial se llama `stripeLiveWebhook`. Usa la URL HTTPS del endpoint comercial como destino de los eventos `invoice.paid`, `invoice.payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `checkout.session.completed` y `checkout.session.expired`. Los eventos y las licencias de cobros reales usan los registros del proyecto comercial.

Comprueba los archivos de configuración con `npm --prefix functions run deploy:commercial -- ID_DEL_PROYECTO --check`. Este comando prepara el portal local y muestra las funciones previstas. Cuando el proyecto y los secretos estén listos, ejecuta el mismo comando sin `--check` para desplegar Firestore, Hosting y las funciones comunes y comerciales del proyecto indicado.

Antes de abrir la contratación, verifica en el proyecto comercial la activación de la licencia de la sede, el desglose de la factura, el portal de suscripción y el acceso desde una instalación firmada en un móvil. En desarrollo, las pruebas del modo real usan respuestas simuladas de Stripe.
