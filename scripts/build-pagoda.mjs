// Packs the site's own scripts into small files with a fingerprint in the name, so
// browsers can keep them for a year and still get a new version straight away:
//   engine-xxxx.js  only the parts of Babylon.js the pagoda uses
//   app-xxxx.js     content.js + gfx.js + pagoda.js, minified
//   boot            put inside the HTML itself (see app/page.tsx)
// Runs by itself before "npm run dev" and "npm run build". While "npm run dev" is
// running it watches nothing: after editing pagoda.js or gfx.js, start dev again.
import { build, transform } from "esbuild";
import { createHash } from "node:crypto";
import fs from "node:fs";

const OUT = "public/pagoda/dist";
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

function save(name, code) {
  const file = `${name}-${createHash("sha256").update(code).digest("hex").slice(0, 10)}.js`;
  fs.writeFileSync(`${OUT}/${file}`, code);
  return `/pagoda/dist/${file}`;
}

const engine = await build({
  entryPoints: ["engine/babylon-lite.js"],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  write: false,
  legalComments: "none",
  banner: { js: "/* Babylon.js 7.54.3, Apache-2.0, https://www.babylonjs.com */" },
  plugins: [
    {
      // shaders for WebGPU: this site draws with WebGL
      name: "no-webgpu-shaders",
      setup(b) {
        b.onLoad({ filter: /ShadersWGSL/ }, () => ({ contents: "export {}", loader: "js" }));
      },
    },
  ],
});

const read = (f) => fs.readFileSync(f, "utf8");
const app = await transform(["content", "gfx", "pagoda"].map((f) => read(`public/pagoda/${f}.js`)).join("\n;\n"), { minify: true, target: "es2020" });
const boot = await transform(read("engine/boot.js"), { minify: true, target: "es2020" });

const files = { engine: save("engine", engine.outputFiles[0].text), app: save("app", app.code), boot: boot.code.trim() };
fs.writeFileSync(`${OUT}/files.json`, JSON.stringify(files));
console.log(`pagoda: engine ${Math.round(engine.outputFiles[0].text.length / 1024)} KB, app ${Math.round(app.code.length / 1024)} KB, boot ${Math.round(boot.code.length / 1024)} KB`);
