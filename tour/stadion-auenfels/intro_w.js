// ASHDOWN PARK, 8-dic-2026: hilo WebGL2. CALDERA (copia de este hilo) se congelaba: Alex, "se congela todo el rato...
// va lagueadisimo". El camino 2D (VideoFrame -> createImageBitmap -> drawImage) paraba la PAGINA entera al bajar rapido
// (medido en CALDERA: hasta 350 ms; con WebGL2, 38 ms). Ahora el fotograma va del decodificador a una textura, se reduce
// alli al tamaño del lienzo y pintar es un triangulo (hilo de ORVYN, raton_gaming v3, confirmado en el iPhone el 28-nov).
// Se conserva lo del 1-dic: PASO = 2 con fundido entre dos fotogramas (en GL, el de delante encima con alfa constante,
// igual que globalAlpha del 2D), V2 (AV1 > HEVC > H.264), NOHEVC y el primer trozo cancelable. ?peli=2d fuerza el 2D;
// si el lienzo cae al 2D, la ventana vuelve a la de antes (ventana2d): ahi los fotogramas se guardan a tamaño de video.
// ASHDOWN PARK, 24-nov. La entrada (película por scroll) entera en un hilo aparte: baja, decodifica (WebCodecs) y pinta
// en un OffscreenCanvas. Alex: "sigue super lagueado". Medido: con todo en el hilo principal, los primeros segundos daban
// fotogramas de 20-46 ms (bajar 83 MB, decodificar y convertir en el mismo hilo que el scroll), y al deslizar rápido la
// imagen se quedaba quieta y luego saltaba hasta 667 fotogramas (el cursor iba por delante de lo decodificado).
// Aquí: (1) nada de eso toca el hilo de la página; (2) la película NUNCA pasa de lo ya decodificado y contiguo: si el
// gesto va más rápido que el decodificador, la película corre deprisa pero pasa por cada fotograma, sin saltos.
// Mensajes: entra {t:"ini",P,V,noav1} · {t:"lienzo",canvas,w,h} · {t:"obj",v} · {t:"tam",w,h} · {t:"frena",si} · {t:"suelta"}
//           sale {t:"codec",v} · {t:"est",cur,pint,listos,cache} · {t:"bajada"} · {t:"fallo",por}
"use strict";
let C = null, g = null, N = 0, G = 24, ENC = null, listos = 0, dec = null, cfg = null, dPos = -1, conv = 0;
const pend = new Set(), cache = new Map();
let cur = 0, pint = -1, dir = 1, VENT = 40, sucio = true, tPrev = 0, frenado = null, suelta = null, roto = false;
let ultEst = "", NOAV1 = false, SEG = 9, V2D = 0, atasco = 0, X = null, MODO = "gl";
const wt = {n: 0, a: 0, b: 0, m: 0, cv: 0, cn: 0};
// Las subidas a la tarjeta se hacen DENTRO del tick, justo antes de pintar (fuera, Safari podia presentar el lienzo vacio).
const cola = [];
// 1-dic: PASO = 2 si la película es la de uno de cada dos fotogramas (v2*). La página habla siempre en fotogramas de la
// entrada entera (909): aquí se divide al entrar y se multiplica al salir. objR = lo que pide la página; tObj = cuándo.
let PASO = 1, V2 = null, NOHEVC = false, objR = 0, tObj = 0;
const raf = self.requestAnimationFrame ? f => self.requestAnimationFrame(f) : f => setTimeout(() => f(performance.now()), 16);

function fallo(por) { if (roto) return; roto = true; try { dec && dec.state !== "closed" && dec.close(); } catch (_) {}
  for (const b of cache.values()) b.close(); cache.clear(); postMessage({t: "fallo", por: String(por)}); }

onmessage = e => {
  const m = e.data;
  if (m.t === "ini") { VENT = m.ventana || VENT; V2D = m.ventana2d || 0; SEG = m.seguir || SEG; if (m.modo) MODO = m.modo; NOAV1 = !!m.noav1; NOHEVC = !!m.nohevc; V2 = m.V2 || null; bajar(m.P, m.V).catch(fallo); }
  else if (m.t === "lienzo") { C = m.canvas; C.width = m.w; C.height = m.h;
    if (MODO === "gl") X = iniGL(C);
    if (!X) { MODO = "2d"; VENT = Math.min(VENT, V2D || VENT); g = C.getContext("2d", {alpha: false}); g.imageSmoothingQuality = "high"; }
    postMessage({t: "modo", v: MODO}); sucio = true; tPrev = performance.now(); raf(tick); }
  else if (m.t === "obj") { objR = m.v; tObj = performance.now(); }
  else if (m.t === "tam") { if (C && (C.width !== m.w || C.height !== m.h)) { C.width = m.w; C.height = m.h; if (g) g.imageSmoothingQuality = "high";
    if (X) { X.pool.forEach(o => X.gl.deleteTexture(o.t)); X.pool.length = 0; } sucio = true; pint = -1; if (N) pintar(); } }
  else if (m.t === "frena") { if (m.si && !frenado) frenado = new Promise(r => suelta = r); else if (!m.si && frenado) { suelta(); frenado = null; } }
  else if (m.t === "suelta") { const c = Math.round(cur); for (const [k, b] of cache) if (k !== c) { b.close(); cache.delete(k); } }
};

// 24-nov tarde: la misma entrada en AV1 (vid1/, 46 MB contra 78 de la H.264, misma nitidez) si el aparato la decodifica
// por HARDWARE (por software, a 2560, no da 60 imágenes por segundo al deslizar). Si no, o si algo falla, la H.264 (vid/).
async function av1Hw(P) {return false;
  if (NOAV1) return false;
  const c = {codec: "av01.0.12M.08", codedWidth: P === "mov" ? 1080 : 2560, codedHeight: P === "mov" ? 1920 : 1440, hardwareAcceleration: "prefer-hardware"};
  const ok = await VideoDecoder.isConfigSupported(c).catch(() => null);
  return !!(ok && ok.supported);
}
async function indice(P, V, dir) {
  // 1-dic: el primer trozo se pide a la vez que el índice, pero se corta si ese códec no vale (eran 16 MB tirados)
  const ab = new AbortController(), p0 = fetch(`${P}/${dir}/intro_0.bin?v=${V}`, {priority: "high", signal: ab.signal});
  p0.catch(() => {});
  try { return await indice2(P, V, dir, p0); } catch (e) { ab.abort(); throw e; }
}
async function indice2(P, V, dir, p0) {
  const r = await fetch(`${P}/${dir}/intro.json?v=${V}`, {priority: "high"}); if (!r.ok) throw "indice " + dir;
  const ix = await r.json(); if (ix.ver !== V) throw "indice " + dir;
  const c = {codec: ix.codec, description: Uint8Array.from(atob(ix.desc), c => c.charCodeAt(0)), codedWidth: ix.w, codedHeight: ix.h, optimizeForLatency: true};
  let ok = await VideoDecoder.isConfigSupported({...c, hardwareAcceleration: "prefer-hardware"}).catch(() => null);
  if (ok && ok.supported) c.hardwareAcceleration = "prefer-hardware";
  else if (dir !== "vid" && dir !== "v2h") throw dir + " sin hardware";
  else { ok = await VideoDecoder.isConfigSupported(c).catch(() => null); if (!ok || !ok.supported) throw "codec"; }
  return {ix, c, p0};
}
async function bajar(P, V) {
  if (typeof VideoDecoder !== "function" || typeof OffscreenCanvas !== "function") throw "sin webcodecs";
  let I = null, dir = "vid";
  // 1-dic: primero la de uno de cada dos fotogramas: AV1 (si va por hardware) > HEVC (iPhone, Mac, casi todos) > H.264
  if (V2) {
    const l = []; if (V2.a && await av1Hw(P)) l.push("a"); if (V2.e && !NOHEVC) l.push("e"); if (V2.h) l.push("h");
    for (const k of l) { try { I = await indice(P, V2[k], "v2" + k); dir = "v2" + k; break; } catch (_) { I = null; } }
  }
  if (!I && await av1Hw(P)) { try { I = await indice(P, V, "vid1"); dir = "vid1"; } catch (_) { I = null; } }
  if (!I) I = await indice(P, V, "vid");
  PASO = I.ix.paso || 1;
  const {ix, p0} = I; cfg = I.c; self.__dir = dir; postMessage({t: "codec", v: dir + " " + ix.codec});
  N = ix.n; G = ix.gop; ENC = new Array(N).fill(null);
  dec = new VideoDecoder({output: salida, error: x => fallo("dec " + (x && x.message))});
  dec.configure(cfg);
  const total = ix.len.reduce((a, b) => a + b, 0), buf = new Uint8Array(total);
  let L = 0, off = 0, j = 0;
  for (let k = 0; k < ix.partes.length; k++) {
    const r = await (k ? fetch(`${P}/${dir}/intro_${k}.bin?v=${V}`, {priority: "high"}) : p0); if (!r.ok) throw "bin";
    const rd = r.body.getReader(), fin = L + ix.partes[k];
    for (;;) {
      if (frenado) await frenado;
      const x = await rd.read(); if (x.done) break; if (roto) { rd.cancel(); return; }
      if (L + x.value.length > fin) throw "tamaño";
      buf.set(x.value, L); L += x.value.length;
      while (j < N && L >= off + ix.len[j]) { ENC[j] = buf.subarray(off, off + ix.len[j]); off += ix.len[j]; j++; }
      listos = j;
    }
    if (L !== fin) throw "corto";
  }
  if (j < N) throw "corto";
  postMessage({t: "bajada"});
}

// ¿se queda este fotograma? Los de delante (hacia donde va) valen más que los de detrás
function peso(i) { const d = (i - cur) * dir; return d >= -0.5 ? d : -d * 4; }
function podar() {
  if (cache.size <= VENT) return;
  const c = Math.round(cur), l = [...cache.keys()].sort((a, b) => peso(b) - peso(a));
  for (const k of l) { if (cache.size <= VENT) break; if (Math.abs(k - c) <= 1) continue; cache.get(k).close(); cache.delete(k); }
}
function salida(fr) {
  const i = fr.timestamp; pend.delete(i);
  if (roto || cache.has(i) || peso(i) > VENT) { fr.close(); return; }
  if (X) {
    const meter = (src, cerrar) => { const t0 = performance.now(); let e = null;
      try { e = subir(src); } catch (x) { cerrar(); return x; }
      cerrar(); wt.cv += performance.now() - t0; wt.cn++;
      if (!e) { fallo("gl perdido"); return null; }
      if (cache.has(i) || roto) { e.close(); return null; }
      cache.set(i, e); podar(); sucio = sucio || Math.abs(i - cur) < 1.01; return null; };
    // si este navegador no acepta el VideoFrame como textura, pasa por un ImageBitmap (sigue en la tarjeta, una copia mas)
    if (!X.bm) { conv++; cola.push(() => { conv--; const x = meter(fr, () => fr.close()); if (!x) return; X.bm = true; postMessage({t: "modo", v: "gl-bm " + (x && x.message)}); }); return; }
    conv++; createImageBitmap(fr).then(b => { fr.close(); cola.push(() => { conv--; const x = meter(b, () => b.close()); if (x) fallo("gl " + (x && x.message)); }); },
      () => { fr.close(); conv--; });
    return; }
  conv++;
  createImageBitmap(fr).then(b => { fr.close(); conv--;
    if (cache.has(i) || roto) { b.close(); return; } cache.set(i, b); podar(); sucio = sucio || Math.abs(i - cur) < 1.01; },
    () => { fr.close(); conv--; });
}
function reposicionar(k) {           // el decodificador vuelve al fotograma clave de k
  try { dec.reset(); dec.configure(cfg); } catch (_) { fallo("reset"); return false; }
  pend.clear(); dPos = k - k % G - 1; return true;
}
function decodificarHasta(h) {
  while (dPos < h && dec.decodeQueueSize < 8 && pend.size < 14 && conv < 8) {
    const k = dPos + 1; if (!ENC[k]) break;
    try { dec.decode(new EncodedVideoChunk({type: k % G === 0 ? "key" : "delta", timestamp: k, data: ENC[k]})); } catch (_) { fallo("decode"); return; }
    pend.add(k); dPos = k;
  }
}
function pedir() {
  if (!dec || dec.state !== "configured" || roto) return;
  const c = Math.round(cur), A = Math.max(2, VENT - 6);
  if (dir > 0) {
    let q = c; while (q < N && (cache.has(q) || pend.has(q))) q++;
    if (q >= N || q > c + A || !ENC[q]) return;
    if (!(dPos >= q - q % G - 1 && dPos < q)) { if (pend.size) return; if (!reposicionar(q)) return; }
    decodificarHasta(Math.min(N - 1, c + A));
  } else {
    // hacia atrás: el primer hueco por detrás, decodificando su GOP desde el clave (y el anterior, si queda poco)
    let q = c; while (q >= 0 && (cache.has(q) || pend.has(q))) q--;
    if (q < 0 || q < c - A || !ENC[q]) return;
    if (!(dPos >= q - q % G - 1 && dPos < q)) { if (pend.size) return; if (!reposicionar(q)) return; }
    decodificarHasta(q);
  }
}
function frontera() {                // hasta dónde puede ir la película: lo decodificado y contiguo desde donde está
  let k = Math.round(cur); if (!cache.has(k)) return cur;
  while (cache.has(k + dir)) k += dir; return k;
}
function dib(im, al) {
  const W = C.width, H = C.height, s = Math.max(W / im.width, H / im.height);
  g.globalAlpha = al; g.drawImage(im, (W - im.width * s) / 2, (H - im.height * s) / 2, im.width * s, im.height * s); g.globalAlpha = 1;
}
function pintar() {
  // 1-dic: con uno de cada dos fotogramas, entre dos se funden (el de delante encima, en la proporción exacta): al
  // deslizar se ve el mismo movimiento continuo que con los 909. Quieto, la película se asienta en uno entero (tick).
  if (PASO > 1) {
    const a = Math.floor(cur + 1e-4), f = cur - a;
    if (cache.has(a)) {
      const fu = f > 0.02 && cache.has(a + 1), clave = fu ? a + Math.round(f * 48) / 48 : a;
      if (clave === pint && !sucio) return;
      if (X) { dibujar(cache.get(a), 1); if (fu) dibujar(cache.get(a + 1), clave - a); }
      else { dib(cache.get(a), 1); if (fu) dib(cache.get(a + 1), clave - a); }
      pint = clave; sucio = false; return;
    }
  }
  const c = Math.round(cur); let k = cache.has(c) ? c : -1;
  for (let d = 1; d < 4 && k < 0; d++) if (cache.has(c - d * dir)) k = c - d * dir;
  if (k < 0 || (k === pint && !sucio)) return;
  if (X) dibujar(cache.get(k), 1); else dib(cache.get(k), 1);
  pint = k; sucio = false;
}
function tick(t) {
  const d0 = t - tPrev; if (d0 > 0 && d0 < 1000) { wt.n++; if (d0 > 25) wt.a++; if (d0 > 50) wt.b++; if (d0 > wt.m) wt.m = Math.round(d0); }
  const dt = Math.min(0.05, Math.max(0, (t - tPrev) / 1000)); tPrev = t;
  if (!roto && N) {
    const tope = listos < N ? Math.max(0, listos - 2) : N - 1;
    let meta = Math.min(objR / PASO, tope);
    if (PASO > 1 && performance.now() - tObj > 140) meta = Math.round(meta);     // quieto: un fotograma entero, sin fundido
    const d = meta - cur;
    if (Math.abs(d) > 0.005) {
      dir = d > 0 ? 1 : -1;
      let nuevo = cur + (Math.abs(d) < 0.02 ? d : d * (1 - Math.exp(-dt * SEG)));
      const lim = frontera();
      if (dir > 0 ? nuevo > lim : nuevo < lim) { nuevo = lim; if (Math.abs(meta - lim) > 1) atasco += dt * 1000; }   // ms esperando al decodificador
      cur = nuevo;
    }
    pedir();
    if (cola.length) { const l = cola.splice(0); for (const f of l) f(); }
    if (C) pintar();
    const est = `${cur.toFixed(2)}|${pint}|${listos}`;
    if (est !== ultEst) { ultEst = est; postMessage({t: "est", cur: cur * PASO, pint: pint * PASO, listos: Math.min((N - 1) * PASO + 1, listos * PASO), cache: cache.size,
      at: Math.round(atasco), modo: MODO, wt: {n: wt.n, a: wt.a, b: wt.b, m: wt.m, cv: wt.cn ? +(wt.cv / wt.cn).toFixed(2) : 0}}); }
  }
  raf(tick);
}

// ---------------------------------------------------------------- WebGL2
const VS = `#version 300 es
in vec2 p; uniform vec2 sc, of; uniform float fl; out vec2 uv;
void main() { vec2 q = p * 0.5 + 0.5; uv = of + vec2(q.x, mix(q.y, 1.0 - q.y, fl)) * sc; gl_Position = vec4(p, 0.0, 1.0); }`;
// d = 0: una muestra; si se reduce, 4 muestras bilineales repartidas por la huella del pixel (a mitad de tamaño, una caja de 2x2)
const FS = `#version 300 es
precision highp float; uniform sampler2D t; uniform vec2 d; in vec2 uv; out vec4 o;
void main() { if (d.x == 0.0) { o = vec4(texture(t, uv).rgb, 1.0); return; }
  vec3 c = texture(t, uv + d).rgb + texture(t, uv - d).rgb + texture(t, uv + vec2(d.x, -d.y)).rgb + texture(t, uv + vec2(-d.x, d.y)).rgb;
  o = vec4(c * 0.25, 1.0); }`;
function iniGL(cv) {
  let gl = null;
  try { gl = cv.getContext("webgl2", {alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false,
    preserveDrawingBuffer: true, powerPreference: "high-performance"}); } catch (_) { gl = null; }
  if (!gl) return null;
  const sh = (ty, src) => { const o = gl.createShader(ty); gl.shaderSource(o, src); gl.compileShader(o); return o; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(pr, 0, "p"); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
  gl.useProgram(pr);
  const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = n => gl.getUniformLocation(pr, n);
  const stg = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(u("t"), 0);
  gl.bindTexture(gl.TEXTURE_2D, stg); par(gl);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.DITHER);
  if (cv.addEventListener) cv.addEventListener("webglcontextlost", e => { e.preventDefault(); fallo("gl perdido"); });
  return {gl, stg, fb: gl.createFramebuffer(), pool: [], sc: u("sc"), of: u("of"), fl: u("fl"), d: u("d"), mip: false};
}
function par(gl) { gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); }
// pinta la textura t (w x h) a "cubrir" en un destino de W x H; fl = 1 si el destino es la pantalla (la y va hacia arriba)
function pasada(t, w, h, W, H, fl) {
  const gl = X.gl, s = Math.max(W / w, H / h), sx = W / (w * s), sy = H / (h * s);
  gl.bindTexture(gl.TEXTURE_2D, t); gl.viewport(0, 0, W, H);
  gl.uniform2f(X.sc, sx, sy); gl.uniform2f(X.of, (1 - sx) / 2, (1 - sy) / 2); gl.uniform1f(X.fl, fl);
  // s = 0,5: caja de 2x2 exacta; s cerca de 1: casi una muestra (no ablanda)
  const k = s < 0.985 ? 0.5 * (1 / s - 1) : 0; gl.uniform2f(X.d, k / w, k / h);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}
// el fotograma decodificado -> textura (en la tarjeta) -> reducido al tamaño del lienzo en una textura de la reserva
function subir(fr) {
  const gl = X.gl; if (gl.isContextLost()) return null;
  const w = fr.displayWidth || fr.width, h = fr.displayHeight || fr.height, W = C.width, H = C.height, s = Math.max(W / w, H / h);
  const cw = s < 1 ? W : Math.round(W / s), ch = s < 1 ? H : Math.round(H / s);   // nunca mas grande que el video
  gl.bindTexture(gl.TEXTURE_2D, X.stg); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fr);
  const mip = s < 0.5; if (mip) gl.generateMipmap(gl.TEXTURE_2D);
  if (mip !== X.mip) { X.mip = mip; gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR); }
  let o = X.pool.pop();
  while (o && (o.w !== cw || o.h !== ch)) { gl.deleteTexture(o.t); o = X.pool.pop(); }
  if (!o) { o = {t: gl.createTexture(), w: cw, h: ch}; gl.bindTexture(gl.TEXTURE_2D, o.t); par(gl); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, cw, ch); }
  gl.bindFramebuffer(gl.FRAMEBUFFER, X.fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, o.t, 0);
  pasada(X.stg, w, h, cw, ch, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  let cerrado = false;
  return {w: cw, h: ch, t: o.t, close() { if (cerrado || !X) return; cerrado = true; if (X.pool.length < VENT + 2) X.pool.push(o); else X.gl.deleteTexture(o.t); }};
}
// al = 1: tapa; al < 1: el fotograma de delante encima con alfa constante (como globalAlpha del 2D: mezcla en sRGB)
function dibujar(e, al) {
  const gl = X.gl;
  if (al < 1) { gl.enable(gl.BLEND); gl.blendColor(0, 0, 0, al); gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA); }
  pasada(e.t, e.w, e.h, C.width, C.height, 1);
  if (al < 1) gl.disable(gl.BLEND);
}
