const { FieldValue } = require("firebase-admin/firestore");
const { HttpsError } = require("firebase-functions/v2/https");
const { establishment, licenseIsActive, signedIn } = require("./access");

const DEFAULT_SLOTS = [
  { prefix: "A", count: 30 }, { prefix: "B", count: 20 },
  { prefix: "C", count: 12 }, { prefix: "D", count: 6 },
];

function invalid(message) { throw new HttpsError("invalid-argument", message); }
function blocked(message) { throw new HttpsError("failed-precondition", message); }

function slotConfig(value) {
  if (!Array.isArray(value) || value.length !== 4 || value.some(slot =>
    !slot || typeof slot.prefix !== "string" || !/^[A-Z]{1,3}$/.test(slot.prefix) ||
    !Number.isInteger(slot.count) || slot.count < 1 || slot.count > 300) ||
    new Set(value.map(slot => slot.prefix)).size !== 4 ||
    value.reduce((total, slot) => total + slot.count, 0) > 300) {
    invalid("Usa cuatro prefijos distintos de 1 a 3 letras y un máximo de 300 huecos en total.");
  }
  return value.map(({ prefix, count }) => ({ prefix, count }));
}

function locations(slots, size) {
  if (!Number.isInteger(size) || size < 1 || size > 4) invalid("Tamaño inválido.");
  const { prefix, count } = slots[size - 1];
  return Array.from({ length: count }, (_, n) => prefix + String(n + 1).padStart(2, "0"));
}

function packageCode(value) {
  const code = typeof value === "string" ? value.trim().replaceAll(" ", "").toUpperCase() : "";
  if (!code || code.length > 256 || /[\u0000-\u001f\u007f]/u.test(code) || /^__.*__$/.test(code)) {
    invalid("Código de paquete inválido.");
  }
  return code;
}

function shortCode(code) {
  const clean = code.replace(/[\p{White_Space}\p{Cc}]/gu, "");
  if (/^[0-9]{28}$/.test(clean) && clean.endsWith("024146760")) return clean.slice(-18, -12);
  if (/^[A-Z0-9]{12,}$/.test(clean) && clean.endsWith("001")) return clean.slice(-9, -3);
  return clean.slice(-6);
}

function assertLocations(slots, packages) {
  const assigned = new Set();
  for (const { size, location } of packages.values()) {
    if (!locations(slots, size).includes(location) || assigned.has(location)) {
      blocked("Hay paquetes en ubicaciones que desaparecerían o están repetidas.");
    }
    assigned.add(location);
  }
}

function warehouseHandler({ db, now = Date.now, mode = "test" }) {
  return request => {
    const identity = signedIn(request);
    const { establishmentId, action, code: rawCode, size, recipient, location, config, items } = request.data ?? {};
    if (!["enter", "move", "deliver", "remove", "configure", "import"].includes(action)) {
      invalid("Operación de almacén inválida.");
    }
    return db.runTransaction(async tx => {
      const store = await establishment(db, identity, establishmentId, tx);
      const time = now();
      if (action !== "deliver" && !licenseIsActive(store.data, time, mode)) {
        blocked("La licencia ha caducado. Puedes localizar y entregar los paquetes existentes.");
      }
      if (action === "import" && (store.data.license !== "pilot" || store.data.ownerUid !== identity.uid)) {
        throw new HttpsError("permission-denied", "La importación requiere un piloto y su titular.");
      }
      const ref = store.ref.collection("config").doc("pilotInventory");
      const current = (await tx.get(ref)).data();
      const packages = new Map(Object.entries(current?.packages ?? {}));
      let slots = current?.slots ?? DEFAULT_SLOTS;
      let result;

      if (action === "enter") {
        const code = packageCode(rawCode);
        const choices = locations(slots, size);
        if (packages.has(code)) return { result: "DUPLICADO:" + packages.get(code).location };
        const occupied = new Set([...packages.values()].map(item => item.location));
        const first = choices.find(value => !occupied.has(value));
        if (!first) blocked("SIN HUECO");
        packages.set(code, {
          shipmentId: code, size, location: first, shortCode: shortCode(code),
          recipient: typeof recipient === "string" ? recipient.trim().slice(0, 120) : "",
          enteredAt: time,
        });
        result = first;
      } else if (action === "configure") {
        slots = slotConfig(config);
        assertLocations(slots, packages);
        result = "Configuración guardada";
      } else if (action === "import") {
        if (!Array.isArray(items) || items.length > 300) invalid("Importación inválida.");
        if (!current?.slots && !packages.size && config) slots = slotConfig(config);
        let added = 0;
        for (const item of items) {
          const code = packageCode(item?.shipmentId);
          if (!Number.isSafeInteger(item.enteredAt) || item.enteredAt < 0) invalid("Fecha de entrada inválida.");
          const existing = packages.get(code);
          if (existing) {
            if (existing.location !== item.location || existing.size !== item.size) blocked("Conflicto de código: " + code);
          } else {
            packages.set(code, {
              shipmentId: code, location: item.location, size: item.size,
              shortCode: shortCode(code), recipient: "", enteredAt: item.enteredAt,
            });
            added++;
          }
        }
        assertLocations(slots, packages);
        result = added + " paquetes importados";
      } else {
        const code = packageCode(rawCode);
        const item = packages.get(code);
        if (!item) blocked("Paquete no encontrado.");
        result = item.location;
        if (action === "move") {
          if (!locations(slots, item.size).includes(location)) invalid("Ubicación incompatible con el tamaño.");
          if ([...packages.values()].some(other => other !== item && other.location === location)) blocked("UBICACIÓN OCUPADA");
          packages.set(code, { ...item, location });
          result = location;
        } else {
          if (action === "deliver") {
            const { shipmentId, size, location, shortCode, enteredAt } = item;
            tx.create(ref.collection("deliveries").doc(), {
              shipmentId, size, location, shortCode, enteredAt, deliveredAt: FieldValue.serverTimestamp(),
            });
          }
          packages.delete(code);
        }
      }
      tx.set(ref, { packages: Object.fromEntries(packages), slots, updatedAt: FieldValue.serverTimestamp() });
      return { result };
    });
  };
}

module.exports = { warehouseHandler };
