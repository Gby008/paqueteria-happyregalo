const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { readFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { parseEnv } = require("node:util");
const { accessHandlers } = require("./access");
const { billingFunctionNames, deploymentMode } = require("./deployment");

const root = path.join(__dirname, "..");

function commonEnvironment() {
  try { return parseEnv(readFileSync(path.join(__dirname, ".env"), "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return {};
  }
}

async function main() {
  const [project, option, ...extra] = process.argv.slice(2);
  if (!project || !/^[a-z][a-z0-9-]{4,29}$/.test(project) || (option && option !== "--check") || extra.length) {
    throw Error("Indica el ID del proyecto comercial y opcionalmente --check.");
  }
  if (deploymentMode(project, { PAKAY_BILLING_MODE: "live", PAKAY_COMMERCIAL_PROJECT_ID: project }) !== "live") {
    throw Error("Este proyecto no puede utilizarse como destino comercial de PAKAY.");
  }
  const projectEnv = parseEnv(readFileSync(path.join(__dirname, `.env.${project}`), "utf8"));
  const settings = { ...commonEnvironment(), ...projectEnv };
  if (deploymentMode(project, settings) !== "live") {
    throw Error("El destino debe coincidir con un proyecto comercial independiente configurado en modo real.");
  }
  const origin = URL.canParse(settings.BILLING_RETURN_ORIGIN) ? new URL(settings.BILLING_RETURN_ORIGIN) : null;
  if (!origin || origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash) {
    throw Error("Indica el origen HTTPS del portal comercial en BILLING_RETURN_ORIGIN.");
  }
  const web = await import(pathToFileURL(path.join(root, "admin/firebase-config.js")));
  if (web.billingMode !== "live" || web.expectedCommercialProjectId !== project || web.firebaseConfig?.projectId !== project) {
    throw Error("La configuración del portal debe coincidir con el proyecto comercial.");
  }
  const privacy = path.resolve(process.env.PAKAY_PRIVACY_CONFIG || path.join(root, ".pakay-privacidad.json"));
  execFileSync(process.execPath, [path.join(__dirname, "build-web.js")], {
    cwd: root, env: { ...process.env, PAKAY_PRIVACY_CONFIG: privacy }, stdio: "inherit",
  });

  const endpoints = ["getPricing", "changeInventory", ...Object.keys(accessHandlers({})), ...Object.values(billingFunctionNames("live"))];
  if (option === "--check") {
    console.log("Proyecto comercial verificado: " + project);
    console.log("Funciones a desplegar: " + endpoints.join(", "));
    return;
  }

  const only = ["firestore", "hosting", ...endpoints.map(endpoint => "functions:" + endpoint)].join(",");
  execFileSync(process.execPath, [require.resolve("firebase-tools/lib/bin/firebase.js"), "deploy", "--project", project,
    "--non-interactive", "--only", only], { cwd: root, stdio: "inherit" });
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
