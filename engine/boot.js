/* The start page, drawn at once: this small script sits inside the HTML itself, so the clouds,
   the photo and the name are on screen before the 3D engine has been downloaded.
   pagoda.js later paints exactly the same clouds in 3D and takes over without a jump. */
(function () {
'use strict';
function rng(seed){ var s = seed; return function () { s = (s * 16807) % 2147483647; return s / 2147483647; }; }
function cloudPaint(c, W, H, side, seed){
  /* flat aqua sky; line-drawn clouds: a beige back layer, an ivory front layer, thin ink outlines, inward curls, long wisps */
  var R2 = rng(seed), SKY = '#9EDAD3', INK = '#3F4C4F', IV = '#F6F2EA', BG2 = '#E9E1D4', k = H / 1024, LW = 1.25 * k;
  var seamX = side < 0 ? W * 0.8 : W * 0.2;
  function inSide(x){ return side < 0 ? x < seamX + 80 * k : x > seamX - 80 * k; }
  c.clearRect(0, 0, W, H); c.fillStyle = SKY;
  if (side < 0) c.fillRect(0, 0, seamX, H); else c.fillRect(seamX, 0, W - seamX, H);
  for (var y = -20; y < H + 60; y += 64 * k) { var r = (46 + R2() * 46) * k; c.beginPath(); c.arc(seamX - side * 0.2 * r, y, r, 0, 7); c.fill(); }
  c.lineJoin = 'round'; c.lineCap = 'round';
  function curl(cx, cy, r, dir){ /* a stroke that sweeps along the puff and spirals inward */
    c.lineWidth = LW; c.strokeStyle = INK; c.beginPath();
    for (var t = 0; t <= 1.0001; t += 0.02) {
      var a = Math.PI * (dir > 0 ? 0.95 : 0.05) + dir * t * Math.PI * 2.35, rr = r * (1 - 0.82 * Math.pow(t, 0.8));
      var px = cx + Math.cos(a) * rr * (dir > 0 ? 1 : 1), py = cy + Math.sin(a) * rr * 0.92;
      if (t === 0) c.moveTo(px, py); else c.lineTo(px, py);
    }
    c.stroke();
  }
  function layer(x, y, w, h, fill, details){
    var n = Math.max(4, Math.round(w / (h * 0.3))), B = [];
    for (var b = 0; b < n; b++) { var f = (b + 0.5) / n; B.push([x + f * w + (R2() - 0.5) * h * 0.1, y - h * 0.42 * Math.pow(Math.sin(Math.PI * f), 0.8) - R2() * h * 0.08, h * (0.17 + R2() * 0.12)]); }
    for (var u = 0; u < Math.round(n / 2.5); u++) { var f2 = 0.2 + R2() * 0.6; B.push([x + w * f2, y - h * (0.52 + R2() * 0.2) * Math.sin(Math.PI * f2), h * (0.16 + R2() * 0.12)]); }
    for (var q = 0; q < n - 1; q++) B.push([x + (q + 0.8) / n * w, y + h * 0.04, h * (0.12 + R2() * 0.06)]);
    c.strokeStyle = INK; c.lineWidth = LW * 2.2;
    B.forEach(function (p) { c.beginPath(); c.arc(p[0], p[1], p[2], 0, 7); c.stroke(); });
    c.beginPath(); c.ellipse(x + w / 2, y - h * 0.12, w / 2 - h * 0.05, h * 0.26, 0, 0, 7); c.stroke();
    c.fillStyle = fill; c.beginPath(); c.ellipse(x + w / 2, y - h * 0.12, w / 2 - h * 0.05, h * 0.26, 0, 0, 7); c.fill();
    B.forEach(function (p) { c.beginPath(); c.arc(p[0], p[1], p[2], 0, 7); c.fill(); });
    if (!details) return;
    B.forEach(function (p, m) {
      if (m % 2 === 0) { c.lineWidth = LW; c.strokeStyle = INK; c.beginPath(); c.arc(p[0] + p[2] * 0.2, p[1] + p[2] * 0.25, p[2] * 0.85, Math.PI * 1.0, Math.PI * 1.6); c.stroke(); } /* sub-puff contour */
      if (p[2] > h * 0.2 && R2() < 0.6) curl(p[0] + (R2() - 0.5) * p[2] * 0.4, p[1] + p[2] * 0.15, p[2] * 0.62, R2() < 0.5 ? 1 : -1);
    });
  }
  function cloud(x, y, w, h){
    layer(x + w * 0.12, y - h * 0.28, w * 0.75, h * 0.9, BG2, true); /* back layer, a little higher */
    layer(x, y, w, h, IV, true);                                     /* front layer */
  }
  function wisp(x, y, len, th, dir){
    var N = 48, top = [], bot = [], A = th * (0.8 + R2() * 1.2), ph = R2() * 6, fr = 1.2 + R2() * 1.6;
    for (var i = 0; i <= N; i++) { var t = i / N, px = x + t * len, py = y + Math.sin(t * Math.PI * fr + ph) * A, wdt = th * Math.pow(Math.sin(Math.PI * Math.min(1, t * 1.08)), 0.6); top.push([px, py - wdt * 0.5]); bot.push([px, py + wdt * 0.5]); }
    c.beginPath(); top.forEach(function (p, i) { if (i) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]); }); for (var b = bot.length - 1; b >= 0; b--) c.lineTo(bot[b][0], bot[b][1]); c.closePath();
    c.fillStyle = IV; c.fill(); c.lineWidth = LW; c.strokeStyle = INK; c.stroke();
    var ex = dir > 0 ? top[0] : top[N]; curl(ex[0] + dir * th * 0.2, ex[1] + th * 0.25, th * 0.9, -dir);
  }
  for (var wy = 20 * k; wy < H; wy += (46 + R2() * 46) * k) { var wx = (R2() * 0.9 - 0.15) * W, ln = (220 + R2() * 380) * k; if (inSide(wx + ln / 2)) wisp(wx, wy, ln, (7 + R2() * 9) * k, R2() < 0.5 ? 1 : -1); }
  [0.2, 0.47, 0.74, 0.98].forEach(function (ry, ri) {
    var xx = -160 * k + (ri % 2) * 170 * k + R2() * 80 * k;
    while (xx < W + 60 * k) {
      var big = R2() < 0.5, w = (big ? 320 + R2() * 220 : 150 + R2() * 110) * k, h = (big ? 170 + R2() * 70 : 90 + R2() * 40) * k;
      if (inSide(xx + w / 2)) { cloud(xx, ry * H + (R2() - 0.5) * 50 * k, w, h); if (R2() < 0.6) wisp(xx + w * 0.55, ry * H + h * 0.12, (160 + R2() * 220) * k, (8 + R2() * 6) * k, 1); }
      xx += w + (70 + R2() * 180) * k;
    }
  });
  for (var sy = 40 * k; sy < H; sy += 180 * k) cloud(seamX - 140 * k + (R2() - 0.5) * 50 * k, sy + 70 * k + R2() * 30 * k, 280 * k, 130 * k); /* seam clouds hide the join */
}

var veil = document.getElementById('veil'), label = document.querySelector('.ul-label'), text = label ? label.textContent : '';
var B = window.NKBOOT = { paint:cloudPaint, c:[], asp:0, want:null,
  /* someone opened the doors before the 3D was ready: remember it and say so */
  wait:function (step) { B.want = step || 0; if (label) label.textContent = 'Opening...'; document.documentElement.classList.add('nk-wait'); },
  done:function () { if (label) label.textContent = text; document.documentElement.classList.remove('nk-wait'); } };
function draw(){
  var asp = innerWidth / Math.max(1, innerHeight), H = 1024, W = Math.min(2048, Math.round(H * 0.7 * asp)); B.asp = asp;
  [-1, 1].forEach(function (side, i) { var c = veil.querySelectorAll('canvas')[i]; c.width = W; c.height = H; cloudPaint(c.getContext('2d'), W, H, side, 11 + i * 7); B.c[i] = c; });
}
document.documentElement.classList.toggle('nk-tall', innerWidth / Math.max(1, innerHeight) < 0.9);
try { if (localStorage.getItem('nk-night') === '1') document.documentElement.style.setProperty('--ngt', '1'); } catch { /* storage is blocked: start with sunset */ }
draw(); document.documentElement.setAttribute('data-ready', '1');
/* until pagoda.js is running it cannot hear the slider, so listen for it here */
function early(e){ if (window.__nk) return; if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return; var b = e.target.closest && e.target.closest('#ulk,#ult,.hero [data-step]'); if (b) { if (b.hasAttribute('data-step')) B.btn = b; B.wait(0); } }
/* first let the browser show the page, then run the 3D (it is already downloading, see the preload links) */
var ran = false; function run(){ if (ran) return; ran = true; (window.NKFILES || []).forEach(function (src) { var s = document.createElement('script'); s.src = src; s.async = false; document.body.appendChild(s); }); }
function soon(){ requestAnimationFrame(function () { requestAnimationFrame(function () { setTimeout(run, 60); }); }); }
var photo = veil.querySelector('img'); if (!photo || photo.complete) soon(); else photo.onload = photo.onerror = soon;
setTimeout(run, 700);
document.addEventListener('pointerdown', early); document.addEventListener('keydown', early);
})();
