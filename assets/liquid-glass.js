/*
 * Liquid Glass engine (React + WebGL2) — 現像室 Pages版
 *
 * One WebGL2 context draws every glass surface on the page, following the
 * Liquid Glass UI design (https://liquidglass.onemorethink.dev/docs):
 * real refraction of the backdrop photo, dynamic specular rim highlights,
 * chromatic edge fringing, and spring-driven swell under the pointer.
 * The glass is a canvas layered over the existing DOM, so the current
 * layout, markup and styling keep working unchanged. The render loop
 * runs only while a spring moves and stops completely at rest.
 * Without WebGL2 (or React), every surface keeps its plain CSS look.
 */
(function () {
  "use strict";
  if (!window.React || !window.ReactDOM) return;
  var React = window.React;
  var useEffect = React.useEffect;
  var useRef = React.useRef;

  var SURFACE_SELECTOR =
    ".glass, .glass-bar, .glass-chip, .glass-card, .glass-overlay, .glass-input, .tb-btn.primary, .dialog";
  var MAX_SURFACES = 72;

  var VERT = [
    "#version 300 es",
    "layout(location=0) in vec2 aPos;",
    "void main(){ gl_Position = vec4(aPos, 0.0, 1.0); }"
  ].join("\n");

  // Signed-distance rounded-rect glass: refraction bends the backdrop
  // texture near the rim, a specular band tracks the pointer, and the
  // edge splits into a faint chromatic fringe — the Liquid Glass look.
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
    "    float swell = par.y;",
    "    vec2 center = rect.xy + rect.zw * 0.5;",
    "    vec2 halfSize = rect.zw * 0.5 * (1.0 + swell * 0.045);",
    "    float radius = min(par.x * (1.0 + swell * 0.3), min(halfSize.x, halfSize.y));",
    "    vec2 p = px - center;",
    "    if (abs(p.x) > halfSize.x + 26.0 || abs(p.y) > halfSize.y + 26.0) continue;",
    "    float d = sdRoundRect(p, halfSize, radius);",
    "    float inside = smoothstep(1.2, -1.2, d);",
    "    if (inside <= 0.001 && d > 18.0) continue;",
    "    // surface normal from the SDF gradient (lens profile)",
    "    float e = 1.5;",
    "    vec2 grad = vec2(",
    "      sdRoundRect(p + vec2(e,0.0), halfSize, radius) - sdRoundRect(p - vec2(e,0.0), halfSize, radius),",
    "      sdRoundRect(p + vec2(0.0,e), halfSize, radius) - sdRoundRect(p - vec2(0.0,e), halfSize, radius));",
    "    vec2 nrm = normalize(grad + 1e-5);",
    "    float rim = smoothstep(-16.0, 0.0, d) * inside;",           // 0 centre -> 1 edge
    "    float lens = pow(rim, 1.6);",
    "    // refraction: bend the backdrop sample along the normal",
    "    vec2 uv = px / uRes;",
    "    vec2 bend = nrm * lens * (10.0 + swell * 26.0 + par.z * 14.0) / uRes;",
    "    vec3 refr = vec3(0.0);",
    "    if (uHasBackdrop > 0.5) {",
    "      refr.r = texture(uBackdrop, uv - bend * 1.06).r;",
    "      refr.g = texture(uBackdrop, uv - bend).g;",
    "      refr.b = texture(uBackdrop, uv - bend * 0.94).b;",
    "    }",
    "    // specular: fixed key light + pointer-tracking highlight",
    "    vec2 lightDir = normalize(vec2(-0.45, -0.89));",
    "    float key = pow(max(dot(nrm, lightDir), 0.0), 3.0) * rim;",
    "    vec2 toPointer = uPointer - px;",
    "    float pDist = length(toPointer);",
    "    float pGlow = exp(-pDist * pDist / (2.0 * 150.0 * 150.0));",
    "    float spec = pow(max(dot(nrm, normalize(toPointer + 1e-4)), 0.0), 5.0) * rim * pGlow;",
    "    float topSheen = smoothstep(0.55, 1.0, -p.y / max(halfSize.y, 1.0)) * 0.10 * inside;",
    "    float strength = par.w;",
    "    vec3 glassCol = refr * (0.55 + 0.45 * lens);",
    "    glassCol += (key * 0.55 + spec * (0.7 + swell * 0.8)) * vec3(1.0);",
    "    glassCol += topSheen * vec3(1.0);",
    "    glassCol += lens * mix(vec3(0.10,0.16,0.20), vec3(0.35,0.45,0.52), uDark) * 0.35;",
    "    float a = inside * strength * (0.10 + lens * 0.42 + key * 0.35 + spec * 0.5 + swell * 0.10);",
    "    // soft contact shadow just outside the rim",
    "    float shadow = smoothstep(16.0, 0.0, d) * (1.0 - inside) * 0.10 * strength;",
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
      if (!gl) return; // CSS glass remains as the fallback look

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

      // Backdrop texture: the current photo (same source as #ambient),
      // so the glass genuinely refracts the picture behind it.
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
      var springs = new WeakMap(); // el -> {swell, vel, press, pressVel}
      var raf = null;
      var lastT = 0;

      function springFor(el) {
        var s = springs.get(el);
        if (!s) { s = { swell: 0, vel: 0, press: 0, pressVel: 0 }; springs.set(el, s); }
        return s;
      }
      // Spring constants in the spirit of the reference library:
      // stiff enough to feel liquid, damped enough to settle cleanly.
      function stepSpring(s, target, dt, stiff, damp) {
        var f = (target - s.x) * stiff - s.v * damp;
        s.v += f * dt;
        s.x += s.v * dt;
        return Math.abs(target - s.x) > 0.001 || Math.abs(s.v) > 0.001;
      }

      function collect() {
        var els = document.querySelectorAll(SURFACE_SELECTOR);
        var out = [];
        var vh = window.innerHeight, vw = window.innerWidth;
        for (var i = 0; i < els.length && out.length < MAX_SURFACES; i++) {
          var el = els[i];
          if (el.hidden || el.offsetParent === null && getComputedStyle(el).position !== "fixed") continue;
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
        var moving = false;

        surfaces.forEach(function (s, i) {
          var r = s.r;
          var sp = springFor(s.el);
          var interactive = /BUTTON|SELECT|INPUT|A/.test(s.el.tagName) ||
            s.el.classList.contains("glass-chip") || s.el.classList.contains("glass-overlay");
          var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          var dist = Math.hypot(pointer.x - cx, pointer.y - cy);
          var near = interactive && pointer.x > r.left - 26 && pointer.x < r.right + 26 &&
            pointer.y > r.top - 26 && pointer.y < r.bottom + 26;
          var swellTarget = reduced ? 0 : (near ? Math.max(0.35, 1 - dist / 320) : 0);
          var pressTarget = pressedEl === s.el && !reduced ? 1 : 0;
          var a = { x: sp.swell, v: sp.vel };
          var b = { x: sp.press, v: sp.pressVel };
          if (stepSpring(a, swellTarget, dt, 170, 17)) moving = true;
          if (stepSpring(b, pressTarget, dt, 260, 20)) moving = true;
          sp.swell = a.x; sp.vel = a.v; sp.press = b.x; sp.pressVel = b.v;

          var radius = parseFloat(getComputedStyle(s.el).borderTopLeftRadius) || 16;
          var strength = s.el.id === "stage" || s.el.id === "panel" ? 0.55 : 1.0;
          rects.set([r.left * dpr, r.top * dpr, r.width * dpr, r.height * dpr], i * 4);
          params.set([radius * dpr, sp.swell, sp.press, strength], i * 4);
        });

        gl.uniform2f(U.uRes, w, h);
        gl.uniform2f(U.uPointer, pointer.x * dpr, pointer.y * dpr);
        gl.uniform1i(U.uBackdrop, 0);
        gl.uniform1f(U.uHasBackdrop, hasBackdrop);
        gl.uniform1f(U.uDark, window.matchMedia("(prefers-color-scheme: dark)").matches ? 1 : 0);
        gl.uniform1i(U.uCount, surfaces.length);
        gl.uniform4fv(U.uRects, rects);
        gl.uniform4fv(U.uParams, params);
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
        wake();
      }
      function onPointerUp() { pressedEl = null; wake(); }
      function onPointerLeave() { pointer.x = -9999; pointer.y = -9999; wake(); }

      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerdown", onPointerDown, { passive: true });
      window.addEventListener("pointerup", onPointerUp, { passive: true });
      window.addEventListener("pointercancel", onPointerUp, { passive: true });
      document.documentElement.addEventListener("pointerleave", onPointerLeave);
      window.addEventListener("scroll", wake, { passive: true, capture: true });
      window.addEventListener("resize", wake);
      var mo = new MutationObserver(function () { refreshBackdrop(); wake(); });
      mo.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ["style", "hidden", "class"] });
      refreshBackdrop();
      wake();

      return function () {
        if (raf !== null) cancelAnimationFrame(raf);
        mo.disconnect();
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerdown", onPointerDown);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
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
