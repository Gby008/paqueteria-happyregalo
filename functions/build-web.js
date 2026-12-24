const path = require("node:path");
const { mkdir, copyFile } = require("node:fs/promises");
const { build } = require("esbuild");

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
  ]);
}

buildWeb().catch(error => { console.error(error); process.exitCode = 1; });
