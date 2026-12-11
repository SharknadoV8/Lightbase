/*
 * Liquid Glass engine (React + WebGL2) — 現像室 Pages版
 *
 * Following the Liquid Glass UI reference (https://liquidglass.onemorethink.dev/docs):
 * translucent glass surfaces with real refraction of the backdrop photo,
 * bright specular rims, chromatic fringing, spring-driven swell on buttons,
 * a moving lens on the selected tab, and — the centerpiece — slider thumbs
 * that open into a wide clear lens while held, magnifying and bending the
 * track beneath, stretching with speed and springing back on release.
 * Layout/markup/functionality of the app are untouched; this file only
 * adds the glass material on top. Render loop stops completely at rest.
 * Without WebGL2/React, the CSS glass look remains as fallback.
 */
(function () {
  "use strict";

  /* ── slider fill (--fill %) so the translucent track can show progress ── */
  function syncFill(input) {
    var min = parseFloat(input.min || 0), max = parseFloat(input.max || 100);
    var v = parseFloat(input.value);
    if (!isFinite(v) || max <= min) return;
    input.style.setProperty("--fill", ((v - min) / (max - min) * 100).toFixed(2) + "%");
  }
  function enhanceSliders(root) {
    var list = (root || document).querySelectorAll("input.glass-range, #zoom-range");
    list.forEach(function (input) {
      if (!input._lgFill) {
        input._lgFill = true;
        input.addEventListener("input", function () { syncFill(input); });
        input.addEventListener("change", function () { syncFill(input); });
      }
      syncFill(input);
    });
  }
  enhanceSliders(document);
  new MutationObserver(function () { enhanceSliders(document); })
    .observe(document.body, { childList: true, subtree: true });
  // values also change programmatically (preset apply / reset / sync)
  setInterval(function () { enhanceSliders(document); }, 600);

  if (!window.React || !window.ReactDOM) return;
  var React = window.React;
  var useEffect = React.useEffect;
  var useRef = React.useRef;

  var SURFACE_SELECTOR =
    ".glass, .glass-bar, .glass-chip, .glass-card, .glass-overlay, .glass-input, .tb-btn.primary, .dialog";
  var MAX_SURFACES = 80;

  var VERT = [
    "#version 300 es",
    "layout(location=0) in vec2 aPos;",
    "void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }"
  ].join("\n");

  // kind: 0 = glass surface, 1 = slider lens, 2 = selected-tab lens
  var FRAG = [
    "#version 300 es",
    "precision highp float;",
    "uniform vec2 uRes;",
    "uniform vec2 uPointer;",
    "uniform sampler2D uBackdrop;",
    "uniform float uHasBackdrop;",
    "uniform float uDark;",
    "uniform int uCount;",
    "uniform vec4 uRects[" + MAX_SURFACES + "];",   // x, y, w, h (device px, y down)
    "uniform vec4 uParams[" + MAX_SURFACES + "];",  // radius, swell, press, strength
    "uniform float uKinds[" + MAX_SURFACES + "];",
    "out vec4 fragColor;",
    "float sdRoundRect(vec2 p, vec2 halfSize, float r){",
    "  vec2 q = abs(p) - halfSize + r;",
    "  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;",
    "}",
    "void main(){",
    "  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);",
    "  vec3 col = vec3(0.0);",
    "  float alpha = 0.0;",
    "  for (int i = 0; i < " + MAX_SURFACES + "; i++) {",
    "    if (i >= uCount) break;",
    "    vec4 rect = uRects[i];",
    "    vec4 par = uParams[i];",
    "    float kind = uKinds[i];",
    "    float swell = par.y;",
    "    vec2 center = rect.xy + rect.zw * 0.5;",
    "    vec2 halfSize = rect.zw * 0.5 * (1.0 + swell * 0.05);",
    "    float radius = min(par.x * (1.0 + swell * 0.3), min(halfSize.x, halfSize.y));",
    "    vec2 p = px - center;",
    "    if (abs(p.x) > halfSize.x + 30.0 || abs(p.y) > halfSize.y + 30.0) continue;",
    "    float d = sdRoundRect(p, halfSize, radius);",
    "    float inside = smoothstep(1.4, -1.4, d);",
    "    if (inside <= 0.001 && d > 20.0) continue;",
    "    float e = 1.5;",
    "    vec2 grad = vec2(",
    "      sdRoundRect(p + vec2(e,0.0), halfSize, radius) - sdRoundRect(p - vec2(e,0.0), halfSize, radius),",
    "      sdRoundRect(p + vec2(0.0,e), halfSize, radius) - sdRoundRect(p - vec2(0.0,e), halfSize, radius));",
    "    vec2 nrm = normalize(grad + 1e-5);",
    // rim profile: glass is thick at the edge, clear in the middle
    "    float rimBand = kind > 0.5 ? 0.55 : 0.34;",
    "    float rim = smoothstep(-min(halfSize.y, 46.0) * rimBand * 2.2, 0.0, d) * inside;",
    "    float lens = pow(rim, 1.35);",
    "    float edgeLine = smoothstep(2.6, 0.4, abs(d + 0.8)) * inside;",
    // refraction + magnification (lens kinds zoom into the backdrop)
    "    vec2 uv = px / uRes;",
    "    float bendAmt = (16.0 + swell * 30.0 + par.z * 18.0) * (kind > 0.5 ? 1.9 : 1.0);",
    "    vec2 bend = nrm * lens * bendAmt / uRes;",
    "    if (kind > 0.5) {",
    "      float zoom = kind > 1.5 ? 0.10 : 0.30;",
    "      vec2 cuv = center / uRes;",
    "      uv = cuv + (uv - cuv) * (1.0 - zoom * inside * (1.0 - lens * 0.6));",
    "    }",
    "    vec3 refr = vec3(0.0);",
    "    if (uHasBackdrop > 0.5) {",
    "      refr.r = texture(uBackdrop, uv - bend * 1.10).r;",
    "      refr.g = texture(uBackdrop, uv - bend).g;",
    "      refr.b = texture(uBackdrop, uv - bend * 0.90).b;",
    "    }",
    // fixed key light (top-left) — the rim light, not a mouse follower
    "    vec2 lightDir = normalize(vec2(-0.42, -0.91));",
    "    float key = pow(max(dot(nrm, lightDir), 0.0), 2.2) * rim;",
    "    float fill = pow(max(dot(nrm, normalize(vec2(0.55, 0.84))), 0.0), 3.0) * rim * 0.35;",
    "    vec2 toPointer = uPointer - px;",
    "    float pDist = length(toPointer);",
    "    float pGlow = exp(-pDist * pDist / (2.0 * 130.0 * 130.0));",
    "    float spec = pow(max(dot(nrm, normalize(toPointer + 1e-4)), 0.0), 6.0) * rim * pGlow * 0.35;",
    "    float topSheen = smoothstep(0.35, 1.0, -p.y / max(halfSize.y, 1.0)) * 0.16 * inside;",
    "    float bottomGlow = smoothstep(0.45, 1.0, p.y / max(halfSize.y, 1.0)) * 0.07 * inside;",
    "    float strength = par.w;",
    "    vec3 tint = mix(vec3(0.92, 0.97, 1.0), vec3(0.55, 0.68, 0.78), uDark);",
    "    vec3 glassCol = refr * (0.72 + 0.5 * lens) + tint * (0.10 + topSheen);",
    "    glassCol += (key * 0.85 + fill + spec * (0.5 + swell * 0.6)) * vec3(1.0);",
    "    glassCol += edgeLine * (0.55 + key * 0.8) * vec3(1.0);",
    "    glassCol += bottomGlow * vec3(0.85, 0.95, 1.0);",
    "    float a = inside * strength * (0.13 + lens * 0.5 + key * 0.4 + edgeLine * 0.55 + spec * 0.3 + swell * 0.12);",
    "    if (kind > 0.5) a = inside * strength * (0.34 + lens * 0.5 + edgeLine * 0.6 + key * 0.4);",
    "    float shadow = smoothstep(18.0, 0.0, d) * (1.0 - inside) * (kind > 0.5 ? 0.22 : 0.12) * strength;",
    "    col = mix(col, glassCol, clamp(a, 0.0, 1.0));",
    "    alpha = max(alpha, clamp(a, 0.0, 1.0));",
    "    col = mix(col, vec3(0.02, 0.05, 0.07), shadow);",
    "    alpha = max(alpha, shadow);",
    "  }",
    "  fragColor = vec4(col, alpha);",
    "}"
  ].join("\n");

  function compile(gl, type, src) {
    var sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn("[liquid-glass] shader:", gl.getShaderInfoLog(sh));
      return null;
    }
    return sh;
  }

  function LiquidGlassEngine() {
    var canvasRef = useRef(null);

    useEffect(function () {
      var canvas = canvasRef.current;
      var gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, antialias: false });
      if (!gl) return;

      var vs = compile(gl, gl.VERTEX_SHADER, VERT);
      var fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
      if (!vs || !fs) return;
      var prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
      gl.useProgram(prog);

      var buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      var U = {};
      ["uRes", "uPointer", "uBackdrop", "uHasBackdrop", "uDark", "uCount"].forEach(function (n) {
        U[n] = gl.getUniformLocation(prog, n);
      });
      U.uRects = gl.getUniformLocation(prog, "uRects[0]");
      U.uParams = gl.getUniformLocation(prog, "uParams[0]");
      U.uKinds = gl.getUniformLocation(prog, "uKinds[0]");

      var tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
        new Uint8Array([180, 205, 215, 255]));
      var hasBackdrop = 0;
      var backdropUrl = "";
      function refreshBackdrop() {
        var amb = document.getElementById("ambient");
        var bg = amb ? amb.style.backgroundImage : "";
        var m = /url\(["']?([^"')]+)["']?\)/.exec(bg || "");
        var url = m ? m[1] : "";
        if (!url || url === backdropUrl) return;
        backdropUrl = url;
        var img = new Image();
        img.onload = function () {
          try {
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
            hasBackdrop = 1;
            wake();
          } catch (err) { hasBackdrop = 0; }
        };
        img.onerror = function () { hasBackdrop = 0; };
        img.src = url;
      }

      var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      var pointer = { x: -9999, y: -9999 };
      var pressedEl = null;
      var springs = new WeakMap();
      var raf = null;
      var lastT = 0;

      /* slider lens state */
      var lens = { input: null, open: 0, openVel: 0, cx: 0, cy: 0, vx: 0, stretch: 0, stretchVel: 0, lastCx: 0 };
      /* selected-tab lens: springs from previous tab rect to the new one */
      var tabLens = { x: null, y: 0, w: 0, h: 0, vx: 0, vy: 0, vw: 0, vh: 0, el: null };

      function springFor(el) {
        var s = springs.get(el);
        if (!s) { s = { swell: 0, vel: 0, press: 0, pressVel: 0 }; springs.set(el, s); }
        return s;
      }
      function stepSpring(s, target, dt, stiff, damp) {
        var f = (target - s.x) * stiff - s.v * damp;
        s.v += f * dt;
        s.x += s.v * dt;
        return Math.abs(target - s.x) > 0.001 || Math.abs(s.v) > 0.001;
      }
      function thumbCenter(input) {
        var r = input.getBoundingClientRect();
        var min = parseFloat(input.min || 0), max = parseFloat(input.max || 100);
        var v = parseFloat(input.value);
        var t = max > min ? (v - min) / (max - min) : 0;
        var thumbW = 30;
        return {
          x: r.left + thumbW / 2 + t * (r.width - thumbW),
          y: r.top + r.height / 2,
          track: r
        };
      }

      function collect() {
        var els = document.querySelectorAll(SURFACE_SELECTOR);
        var out = [];
        var vh = window.innerHeight, vw = window.innerWidth;
        for (var i = 0; i < els.length && out.length < MAX_SURFACES - 2; i++) {
          var el = els[i];
          if (el.hidden || (el.offsetParent === null && getComputedStyle(el).position !== "fixed")) continue;
          var r = el.getBoundingClientRect();
          if (r.width < 8 || r.height < 8) continue;
          if (r.bottom < -30 || r.top > vh + 30 || r.right < -30 || r.left > vw + 30) continue;
          out.push({ el: el, r: r });
        }
        return out;
      }

      function frame(t) {
        raf = null;
        var dt = Math.min(0.05, lastT ? (t - lastT) / 1000 : 0.016);
        lastT = t;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var w = Math.round(window.innerWidth * dpr);
        var h = Math.round(window.innerHeight * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        var surfaces = collect();
        var rects = new Float32Array(MAX_SURFACES * 4);
        var params = new Float32Array(MAX_SURFACES * 4);
        var kinds = new Float32Array(MAX_SURFACES);
        var moving = false;
        var idx = 0;

        surfaces.forEach(function (s) {
          var r = s.r;
          var sp = springFor(s.el);
          var interactive = /BUTTON|SELECT|INPUT|A/.test(s.el.tagName) ||
            s.el.classList.contains("glass-chip") || s.el.classList.contains("glass-overlay");
          var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          var dist = Math.hypot(pointer.x - cx, pointer.y - cy);
          var near = interactive && pointer.x > r.left - 26 && pointer.x < r.right + 26 &&
            pointer.y > r.top - 26 && pointer.y < r.bottom + 26;
          var swellTarget = reduced ? 0 : (near ? Math.max(0.4, 1 - dist / 320) : 0);
          var pressTarget = pressedEl === s.el && !reduced ? 1 : 0;
          var a = { x: sp.swell, v: sp.vel };
          var b = { x: sp.press, v: sp.pressVel };
          if (stepSpring(a, swellTarget, dt, 170, 15)) moving = true;
          if (stepSpring(b, pressTarget, dt, 280, 17)) moving = true;
          sp.swell = a.x; sp.vel = a.v; sp.press = b.x; sp.pressVel = b.v;

          var radius = parseFloat(getComputedStyle(s.el).borderTopLeftRadius) || 16;
          var strength = s.el.id === "stage" || s.el.id === "panel" ? 0.6 : 1.0;
          rects.set([r.left * dpr, r.top * dpr, r.width * dpr, r.height * dpr], idx * 4);
          params.set([radius * dpr, sp.swell, sp.press, strength], idx * 4);
          kinds[idx] = 0;
          idx++;
        });

        /* ── selected tab lens (panel tabs + bottom bar) ── */
        var activeTab = document.querySelector(
          '#panel-tabs button[data-active="true"], #bottombar button[data-active="true"]');
        if (activeTab && activeTab.offsetParent !== null) {
          var tr = activeTab.getBoundingClientRect();
          if (tabLens.x === null || tabLens.el === null) {
            tabLens.x = tr.left; tabLens.y = tr.top; tabLens.w = tr.width; tabLens.h = tr.height;
          }
          tabLens.el = activeTab;
          var axes = [["x", tr.left], ["y", tr.top], ["w", tr.width], ["h", tr.height]];
          axes.forEach(function (pair) {
            var s = { x: tabLens[pair[0]], v: tabLens["v" + pair[0]] };
            if (stepSpring(s, pair[1], dt, reduced ? 10000 : 210, reduced ? 200 : 24)) moving = true;
            tabLens[pair[0]] = s.x; tabLens["v" + pair[0]] = s.v;
          });
          if (idx < MAX_SURFACES) {
            rects.set([tabLens.x * dpr, tabLens.y * dpr, tabLens.w * dpr, tabLens.h * dpr], idx * 4);
            params.set([Math.min(tabLens.h / 2, 999) * dpr, 0.55, 0, 1.0], idx * 4);
            kinds[idx] = 2;
            idx++;
          }
        }

        /* ── slider lens ── */
        var openTarget = lens.input && !reduced ? 1 : 0;
        var os = { x: lens.open, v: lens.openVel };
        if (stepSpring(os, openTarget, dt, 240, 19)) moving = true; // pressSpeed/pressBounce spirit
        lens.open = os.x; lens.openVel = os.v;
        if (lens.input) {
          var c = thumbCenter(lens.input);
          lens.vx = dt > 0 ? (c.x - lens.lastCx) / dt : 0;
          lens.lastCx = c.x;
          lens.cx = c.x; lens.cy = c.y;
          moving = true; // follow the drag every frame
        }
        var stretchTarget = lens.input ? Math.min(0.55, Math.abs(lens.vx) / 1400) : 0;
        var ss = { x: lens.stretch, v: lens.stretchVel };
        if (stepSpring(ss, stretchTarget, dt, 190, 20)) moving = true;
        lens.stretch = ss.x; lens.stretchVel = ss.v;
        if (lens.open > 0.02 && idx < MAX_SURFACES) {
          var lw = (34 + lens.open * 66) * (1 + lens.stretch);
          var lh = 26 + lens.open * 24;
          rects.set([(lens.cx - lw / 2) * dpr, (lens.cy - lh / 2) * dpr, lw * dpr, lh * dpr], idx * 4);
          params.set([(lh / 2) * dpr, lens.open, lens.open, 1.0], idx * 4);
          kinds[idx] = 1;
          idx++;
        }

        gl.uniform2f(U.uRes, w, h);
        gl.uniform2f(U.uPointer, pointer.x * dpr, pointer.y * dpr);
        gl.uniform1i(U.uBackdrop, 0);
        gl.uniform1f(U.uHasBackdrop, hasBackdrop);
        gl.uniform1f(U.uDark, window.matchMedia("(prefers-color-scheme: dark)").matches ? 1 : 0);
        gl.uniform1i(U.uCount, idx);
        gl.uniform4fv(U.uRects, rects);
        gl.uniform4fv(U.uParams, params);
        gl.uniform1fv(U.uKinds, kinds);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        if (moving) wake();
      }
      function wake() {
        if (raf === null) raf = requestAnimationFrame(frame);
      }

      function onPointerMove(e) { pointer.x = e.clientX; pointer.y = e.clientY; wake(); }
      function onPointerDown(e) {
        pressedEl = e.target.closest ? e.target.closest(SURFACE_SELECTOR) : null;
        var range = e.target.closest ? e.target.closest("input.glass-range, #zoom-range") : null;
        if (range) {
          lens.input = range;
          var c = thumbCenter(range);
          lens.cx = c.x; lens.cy = c.y; lens.lastCx = c.x; lens.vx = 0;
          range.classList.add("lg-held");
        }
        wake();
      }
      function onPointerUp() {
        pressedEl = null;
        if (lens.input) lens.input.classList.remove("lg-held");
        lens.input = null;
        wake();
      }
      function onPointerLeave() { pointer.x = -9999; pointer.y = -9999; wake(); }
      function onInput(e) {
        if (e.target.matches && e.target.matches("input.glass-range, #zoom-range")) wake();
      }

      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerdown", onPointerDown, { passive: true });
      window.addEventListener("pointerup", onPointerUp, { passive: true });
      window.addEventListener("pointercancel", onPointerUp, { passive: true });
      window.addEventListener("input", onInput, { passive: true, capture: true });
      document.documentElement.addEventListener("pointerleave", onPointerLeave);
      window.addEventListener("scroll", wake, { passive: true, capture: true });
      window.addEventListener("resize", wake);
      var mo = new MutationObserver(function () { refreshBackdrop(); wake(); });
      mo.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ["style", "hidden", "class", "data-active"] });
      refreshBackdrop();
      wake();

      return function () {
        if (raf !== null) cancelAnimationFrame(raf);
        mo.disconnect();
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerdown", onPointerDown);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
        window.removeEventListener("input", onInput, { capture: true });
        window.removeEventListener("scroll", wake, { capture: true });
        window.removeEventListener("resize", wake);
      };
    }, []);

    return React.createElement("canvas", {
      ref: canvasRef,
      id: "liquid-glass-canvas",
      "aria-hidden": "true",
      style: {
        position: "fixed", inset: 0, width: "100%", height: "100%",
        pointerEvents: "none", zIndex: 55
      }
    });
  }

  var mount = document.getElementById("liquid-glass-root");
  if (mount) {
    ReactDOM.createRoot(mount).render(React.createElement(LiquidGlassEngine));
  }
})();
