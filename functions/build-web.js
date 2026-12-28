const path = require("node:path");
const { mkdir, copyFile, readFile, writeFile } = require("node:fs/promises");
const { build } = require("esbuild");

function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

async function writePrivacyPage(root) {
  const override = process.env.PAKAY_PRIVACY_CONFIG;
  const configPath = override || path.join(root, ".pakay-privacidad.json");
  const [template, data] = await Promise.all([
    readFile(path.join(root, "admin/src/privacidad.html"), "utf8"),
    readFile(configPath, "utf8").catch(error => {
      if (!override && error.code === "ENOENT") return null;
      throw error;
    }),
  ]);
  let responsible = "<p>Vista de pruebas. Los datos del responsable se incorporan al preparar el portal comercial.</p>";
  if (data !== null) {
    const config = JSON.parse(data);
    const name = typeof config?.name === "string" ? config.name.trim() : "";
    const taxId = typeof config?.taxId === "string" ? config.taxId.trim() : "";
    const email = typeof config?.email === "string" ? config.email.trim() : "";
    if (!name || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
      throw Error("Indica un nombre fiscal y un correo válido en la configuración de privacidad.");
    }
    const fiscalId = taxId ? " · NIF " + escapeHtml(taxId) : "";
    responsible = `<p>${escapeHtml(name)}${fiscalId}</p><p><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></p>`;
  }
  await writeFile(path.join(root, "admin/privacidad.html"), template.replace("{{RESPONSABLE}}", () => responsible));
}

async function buildWeb() {
  const root = path.join(__dirname, "..");
  const output = path.join(root, "admin/assets");
  await mkdir(output, { recursive: true });
  await Promise.all([
    build({
      absWorkingDir: root,
      entryPoints: ["admin/src/admin.js", "admin/src/portal.js"],
      outdir: output, bundle: true, minify: true, format: "esm",
      nodePaths: [path.join(__dirname, "node_modules")],
      logLevel: "info",
    }),
    copyFile(path.join(root, "app/src/main/res/drawable/pakay_logo.png"), path.join(output, "pakay_logo.png")),
    writePrivacyPage(root),
  ]);
}

buildWeb().catch(error => { console.error(error); process.exitCode = 1; });
