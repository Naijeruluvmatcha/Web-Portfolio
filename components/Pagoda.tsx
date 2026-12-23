import fs from "node:fs";

import { PAGODA_MARKUP } from "./pagoda-markup";

// This runs once, when the site is built. The finished HTML already holds the start page
// (name, intro, photo, clouds), so visitors see it before any 3D has been downloaded.
// The two script files start downloading straight away (preload) and run right after the first paint.
type Files = { engine: string; app: string; boot: string };
type Content = { steps?: { title?: string; body?: string }[] };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function startPage() {
  const files: Files = JSON.parse(fs.readFileSync("public/pagoda/dist/files.json", "utf8"));
  const content: Content = fs.existsSync("content/content.json") ? JSON.parse(fs.readFileSync("content/content.json", "utf8")) : {};
  const hero = content.steps?.[0];
  const words = (hero?.title || "Nigel Kok Jia Wei").split(" ");
  const name = `${esc(words.slice(0, 2).join(" "))}<span>${esc(words.slice(2).join(" "))}</span>`;
  const veil =
    '<div id="veil" aria-hidden="true"><canvas></canvas><canvas class="r"></canvas><img src="/pagoda/img/cutf.webp" alt="" fetchpriority="high"></div>';

  const early = `<link rel="preload" as="script" href="${files.engine}"><link rel="preload" as="script" href="${files.app}">`;

  return early.concat(PAGODA_MARKUP).replace('<div id="veil" aria-hidden="true"></div>', veil)
    .replace('id="heron"></div>', `id="heron">${name}</div>`)
    .replace('id="herob"></p>', `id="herob">${esc(hero?.body || "")}</p>`)
    .concat(`<script>window.NKFILES=${JSON.stringify([files.engine, files.app])};${files.boot}</script>`);
}

export default function Pagoda() {
  return <div id="nk-app" suppressHydrationWarning dangerouslySetInnerHTML={{ __html: startPage() }} />;
}
