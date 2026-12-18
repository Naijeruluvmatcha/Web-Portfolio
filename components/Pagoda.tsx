"use client";

import { useEffect } from "react";

import { PAGODA_MARKUP } from "./pagoda-markup";

// Loaded one after another, in this order. pagoda.js needs the other three first.
// The two outside libraries carry a fingerprint (integrity): if jsDelivr ever served a changed file,
// the browser refuses to run it.
const SCRIPTS: { src: string; integrity?: string }[] = [
  {
    src: "https://cdn.jsdelivr.net/npm/babylonjs@7.54.3/babylon.js",
    integrity: "sha384-yjct4TV18XTRofbdPj5DdXcLAxYIKrHlbpuVLtyk9tkIdmAIoCzAPJQ8GkAnG0d7",
  },
  {
    src: "https://cdn.jsdelivr.net/npm/animejs@4.0.2/lib/anime.umd.min.js",
    integrity: "sha384-UWVZz/cb/AFYOBgPI/ZQT0/UptEMus9oo/nfqWqOfGTpnP/P9N/KrN/5l77vw/BS",
  },
  { src: "/pagoda/content.js" },
  { src: "/pagoda/pagoda.js" },
];

function loadScript({ src, integrity }: { src: string; integrity?: string }) {
  return new Promise<void>((resolve) => {
    const el = document.createElement("script");
    el.src = src;
    if (integrity) {
      el.integrity = integrity;
      el.crossOrigin = "anonymous";
    }
    el.async = false;
    el.onload = () => resolve();
    // A failed load is not fatal: without the 3D library the page
    // falls back to its plain readable version.
    el.onerror = () => resolve();
    document.body.appendChild(el);
  });
}

export default function Pagoda() {
  useEffect(() => {
    const w = window as Window & { __nkBoot?: boolean };
    if (w.__nkBoot) return; // React runs effects twice in dev mode
    w.__nkBoot = true;
    (async () => {
      for (const s of SCRIPTS) await loadScript(s);
    })();
  }, []);

  return <div id="nk-app" dangerouslySetInnerHTML={{ __html: PAGODA_MARKUP }} />;
}
