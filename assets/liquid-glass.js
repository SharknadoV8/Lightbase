/*
 * Liquid Glass engine — 現像室 Pages版
 *
 * A faithful port of Liquid Glass UI (https://liquidglass.onemorethink.dev/docs),
 * whose source is distributed for copying (shadcn registry). Ported verbatim or
 * near-verbatim: the WebGL2 lens fragment shader (controls/glass/runtime.ts,
 * hero-slider constants: centre flatness 1.4, normal strength 42, edge
 * distortion 1.6, fresnel power 6, rim width 1.1), the spring integrator and
 * rest→pressed lens morph (controls/glass/physics.ts: PRESS omega 16 zeta 0.6,
 * HOVER_X 17/0.42, HOVER_Y 12/0.34, sliderOptics refraction 37 / rest 6,
 * bevel 62, dispersion 0.12, rim 0.55, caustic 0.08, shadow 0.12/34/22),
 * theme tokens, cursor-light aiming and pointer light (LIGHT: strength
 * 0.3/0.16, size 0.9 clamp 36–180, rise 0.24 bounce 0.2, fade 0.42), and the
 * RangeSlider geometry (TRACK 32, REST 132×68, LENS 245×120, PRESS_LEAD 22,
 * motion smoothing 30, velocity stretch). One shared WebGL2 context draws
 * every glass control; the render loop stops completely at rest.
 *
 * Adaptations for this static page (layout/markup/functionality untouched):
 *  - vanilla JS instead of React components (React only mounts the engine);
 *    native <input type=range> keeps behaviour/keyboard/ARIA, glass overlays it.
 *  - one shader addition (uCutout): outside the lens only its shadow remains,
 *    so control canvases can overlay the DOM. Inside the lens: untouched.
 *  - the backdrop layer is the page's ambient photo (what the glass panels
 *    actually sit on), so refraction bends the real photo and track/labels.
 *  - tabs use the segmented-control model: labels in both layers, foreground
 *    hidden inside the clear lens so the refracted, magnified label shows.
 * Without WebGL2 the CSS glass look remains; reduced motion stills springs.
 */
(function () {
  "use strict";

  /* ── physics.ts (verbatim) ── */
  function stepSpring(s, target, omega, zeta, dt) {
    var d = s.x - target;
    if (zeta > 0.9995) {
      var b = s.v + omega * d, e = Math.exp(-omega * dt);
      s.x = target + (d + b * dt) * e;
      s.v = (s.v - omega * b * dt) * e;
    } else {
      var wd = omega * Math.sqrt(1 - zeta * zeta);
      var b2 = (s.v + zeta * omega * d) / wd;
      var e2 = Math.exp(-zeta * omega * dt);
      var cos = Math.cos(wd * dt), sin = Math.sin(wd * dt);
      var x = (d * cos + b2 * sin) * e2;
      s.x = target + x;
      s.v = e2 * wd * (b2 * cos - d * sin) - zeta * omega * x;
    }
    var settled = Math.abs(s.x - target) < 5e-4 * Math.max(1, Math.abs(target)) && Math.abs(s.v) < 0.005;
    if (settled) { s.x = target; s.v = 0; }
    return !settled;
  }
  var PRESS = { omega: 16, zeta: 0.6 };
  var HOVER_X = { omega: 17, zeta: 0.42 };
  var HOVER_Y = { omega: 12, zeta: 0.34 };
  var LIGHT = { on: true, strength: 0.3, strengthDark: 0.16, press: 1, size: 0.9, sizeMin: 36, sizeMax: 180, rise: 0.24, riseBounce: 0.2, fade: 0.42 };
  function lerp(a, b, t) { return a + (b - a) * t; }
  function saturate(v) { return Math.max(0, Math.min(1, v)); }
  var sliderOptics = {
    refraction: 37, restRefraction: 6, bevelWidth: 62, cornerRadius: 126,
    magnification: 0, dispersion: 0.12, blurCenter: 0.35, blurEdge: 2.2,
    frostBlur: 4, rimIntensity: 0.55, topReflection: 0.3, innerShading: 0.1,
    causticStrength: 0.08, shadowOpacity: 0.12, shadowSoftness: 34, shadowOffset: 22
  };
  function scaleOptics(o, k) {
    var r = Object.assign({}, o);
    r.refraction *= k; r.restRefraction *= k; r.bevelWidth *= k;
    r.shadowSoftness *= k; r.shadowOffset *= k;
    return r;
  }
  function pressedLens(press, rest, lens, frostAtRest, o) {
    o = o || sliderOptics;
    var p = Math.max(-0.12, Math.min(1.15, press)), pc = saturate(press);
    var hx = lerp(rest.w / 2, lens.w / 2, p), hy = lerp(rest.h / 2, lens.h / 2, p);
    var frost = frostAtRest * (1 - pc), clear = 1 - frost;
    return {
      hx: hx, hy: hy,
      radius: Math.min(lerp(rest.h / 2, o.cornerRadius, pc), Math.min(hx, hy) - 1),
      bevel: Math.max(lerp(rest.h * 0.42, o.bevelWidth, pc), 2),
      refract: lerp(o.restRefraction, o.refraction, pc) * lerp(0.06, 1, clear),
      mag: o.magnification * pc, disp: o.dispersion * clear,
      blurCenter: lerp(o.blurCenter, o.frostBlur, frost),
      blurEdge: lerp(o.blurEdge, o.frostBlur, frost),
      frost: frost, rim: o.rimIntensity * lerp(0.04, 1, clear),
      caustic: o.causticStrength * clear, inner: o.innerShading * clear,
      topRefl: o.topReflection * clear,
      shadowOpacity: o.shadowOpacity * lerp(0.55, 1, pc) * clear,
      shadowSoftness: o.shadowSoftness * lerp(0.6, 1, pc),
      shadowOffset: o.shadowOffset * lerp(0.5, 1, pc)
    };
  }
  var glassTokens = {
    light: { surface: "#dedfe2", track: "#c6c5c9", accent: "#3291FF", frostCenter: "#f9fafc", frostEdge: "#e2e4e9", text: "#1d1d1f", textMuted: "#6e6e75" },
    dark: { surface: "#17181c", track: "#34353b", accent: "#3291FF", frostCenter: "#2a2c31", frostEdge: "#1c1d21", text: "#f5f5f7", textMuted: "#8d8d95" }
  };
  function hexToRgb(hex) {
    var h = hex.replace("#", "");
    var n = parseInt(h.length === 3 ? h.replace(/./g, "$&$&") : h.slice(0, 6), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  var darkMq = window.matchMedia("(prefers-color-scheme: dark)");
  var reducedMq = window.matchMedia("(prefers-reduced-motion: reduce)");
  function themeName() { return darkMq.matches ? "dark" : "light"; }
  function cssVar(name, fallback) {
    var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  /* ── ambient backdrop (the photo the glass sits on), pre-blurred ── */
  var ambient = { img: null, url: "", blurCanvas: null };
  function refreshAmbient() {
    var el = document.getElementById("ambient");
    if (!el) return;
    var bg = getComputedStyle(el).backgroundImage || "";
    var m = bg.match(/url\(["']?(.*?)["']?\)/);
    var url = m ? m[1] : "";
    if (!url || url === ambient.url) return;
    ambient.url = url;
    var img = new Image();
    img.onload = function () {
      ambient.img = img;
      var c = document.createElement("canvas");
      var s = Math.min(1, 720 / Math.max(img.naturalWidth, img.naturalHeight));
      c.width = Math.max(2, Math.round(img.naturalWidth * s));
      c.height = Math.max(2, Math.round(img.naturalHeight * s));
      var ctx = c.getContext("2d");
      try { ctx.filter = "blur(3px) saturate(1.9)"; } catch (e) {}
      ctx.drawImage(img, 0, 0, c.width, c.height);
      ambient.blurCanvas = c;
      views.forEach(function (v) { v.dirty = true; });
      wake();
    };
    img.src = url;
  }
  function paintBackdrop(ctx, rect, tokens) {
    var dark = themeName() === "dark";
    ctx.fillStyle = cssVar("--bg", dark ? "#0a1418" : "#dfe9ec");
    ctx.fillRect(0, 0, rect.width, rect.height);
    var img = ambient.blurCanvas;
    if (img) {
      var vw = window.innerWidth, vh = window.innerHeight;
      var scale = Math.max(vw / img.width, vh / img.height) * 1.25;
      var dw = img.width * scale, dh = img.height * scale;
      ctx.save();
      ctx.globalAlpha = 0.78;
      ctx.drawImage(img, (vw - dw) / 2 - rect.left, (vh - dh) / 2 - rect.top, dw, dh);
      ctx.restore();
    }
    ctx.save();
    ctx.globalAlpha = 0.14;
    ctx.fillStyle = cssVar("--bg", dark ? "#0a1418" : "#dfe9ec");
    ctx.fillRect(0, 0, rect.width, rect.height);
    ctx.restore();
    /* the translucent panel the control sits in (matches .glass tint) */
    ctx.fillStyle = dark ? "rgba(16,30,38,0.26)" : "rgba(255,255,255,0.20)";
    ctx.fillRect(0, 0, rect.width, rect.height);
  }

  /* ── runtime.ts port: one shared WebGL2 context, views, idle loop ── */
  var VERTEX = "#version 300 es\nin vec2 aPos;\nin vec2 aUv;\nout vec2 vUv;\nvoid main() {\n  vUv = aUv;\n  gl_Position = vec4(aPos, 0.0, 1.0);\n}\n";
  var FRAGMENT = "#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n\nlayout( std140 ) uniform Lens {\n  vec2 uSize;\n  float uUnit;\n  vec2 uCenter;\n  vec2 uStretch;\n  vec2 uHalf;\n  float uRadius;\n  float uBevel;\n  float uRefract;\n  vec2 uShift;\n  float uMag;\n  float uDisp;\n  float uBlurC;\n  float uBlurE;\n  float uBlurShift;\n  vec3 uSurface;\n  float uTopRefl;\n  vec3 uFrostCenter;\n  vec3 uFrostEdge;\n  float uFrost;\n  float uInner;\n  vec2 uLightDir;\n  float uLightMix;\n  float uDevicePx;\n  float uRim;\n  float uCaustic;\n  vec4 uLight;\n  float uLensOn;\n  float uFgHide;\n  float uShSoft;\n  float uShOff;\n  float uShOp;\n  float uCutout;\n};\nuniform sampler2D uBack;\nuniform sampler2D uFront;\n\nin vec2 vUv;\nout vec4 outColor;\n\nvec2 px;\nvec2 p;\nvec2 st;\nvec2 stBack;\nvec4 baseTexel;\nvec4 base;\nvec2 local;\nvec2 q;\nfloat dist;\nvec2 qH;\nfloat h;\nvec2 qHx;\nvec2 qHy;\nvec3 normal;\nfloat depth;\nfloat edge;\nvec2 qDx;\nvec2 qDy;\nvec2 sdfSlope;\nvec2 sdfDir;\nvec2 refr;\nvec2 origin;\nvec2 magnified;\nvec2 atG;\nvec2 uvG;\nfloat disp;\nvec2 atR;\nvec2 uvR;\nvec2 stR;\nfloat lod;\nvec4 texelR;\nvec2 uvGreen;\nvec2 stG;\nvec4 texelG;\nvec2 atB;\nvec2 uvB;\nvec2 stB;\nvec4 texelB;\nvec3 glass;\nfloat nx;\nfloat up;\nfloat left;\nfloat right;\nfloat down;\nfloat lightCos;\nfloat facing;\nvec3 rimCol;\nfloat away;\nfloat lean;\nfloat rimW;\nfloat aa;\nfloat mask;\nvec2 stFg;\nvec2 stFront;\nvec4 fgTexel;\nvec4 fg;\nvec2 qNear;\nvec2 qFar;\nfloat keep;\nvec4 col;\n\nvoid main() {\n  px = ( vec2( vUv.x, ( 1.0 - vUv.y ) ) * uSize );\n  p = ( px / vec2( uUnit ) );\n  st = vec2( vUv.x, vUv.y );\n  stBack = st;\n  baseTexel = texture( uBack, stBack );\n  base = baseTexel;\n\n  // The lens: this pixel from its centre, and how far outside its edge (negative inside)\n  local = ( ( p - uCenter ) / uStretch );\n  q = ( ( abs( local ) - uHalf ) + vec2( uRadius ) );\n  dist = ( ( length( max( q, 0.0 ) ) + min( max( q.x, q.y ), 0.0 ) ) - uRadius );\n\n  // Surface normal from the bevel height field (0 at the rim, 1 across the flat middle)\n  qH = ( ( abs( local ) - uHalf ) + vec2( uRadius ) );\n  h = sqrt( ( 1.0 - pow( ( 1.0 - pow( clamp( ( ( - ( ( length( max( qH, 0.0 ) ) + min( max( qH.x, qH.y ), 0.0 ) ) - uRadius ) ) / uBevel ), 0.0, 1.0 ), 0.7142857142857143 ) ), 2.0 ) ) );\n  qHx = ( ( abs( ( local + vec2( 1.25, 0.0 ) ) ) - uHalf ) + vec2( uRadius ) );\n  qHy = ( ( abs( ( local + vec2( 0.0, 1.25 ) ) ) - uHalf ) + vec2( uRadius ) );\n  normal = normalize( vec3( ( - ( ( vec2( ( sqrt( ( 1.0 - pow( ( 1.0 - pow( clamp( ( ( - ( ( length( max( qHx, 0.0 ) ) + min( max( qHx.x, qHx.y ), 0.0 ) ) - uRadius ) ) / uBevel ), 0.0, 1.0 ), 0.7142857142857143 ) ), 2.0 ) ) ) - h ), ( sqrt( ( 1.0 - pow( ( 1.0 - pow( clamp( ( ( - ( ( length( max( qHy, 0.0 ) ) + min( max( qHy.x, qHy.y ), 0.0 ) ) - uRadius ) ) / uBevel ), 0.0, 1.0 ), 0.7142857142857143 ) ), 2.0 ) ) ) - h ) ) / vec2( 1.25 ) ) * vec2( 42.0 ) ) ), 1.0 ) );\n  depth = clamp( ( 1.0 - h ), 0.0, 1.0 );\n  edge = smoothstep( ( uBevel * 0.35 ), 0.0, ( - dist ) );\n  qDx = ( ( abs( ( local + vec2( 1.25, 0.0 ) ) ) - uHalf ) + vec2( uRadius ) );\n  qDy = ( ( abs( ( local + vec2( 0.0, 1.25 ) ) ) - uHalf ) + vec2( uRadius ) );\n  // On the diagonal of a box's flat middle a step to either side leaves the distance as it was:\n  // the slope is ( 0, 0 ), and normalize() of that is not a number, which some GPUs draw as a\n  // stray pixel. There the glass is flat, so it faces nowhere. Every other pixel is as it was.\n  sdfSlope = vec2( ( ( ( length( max( qDx, 0.0 ) ) + min( max( qDx.x, qDx.y ), 0.0 ) ) - uRadius ) - dist ), ( ( ( length( max( qDy, 0.0 ) ) + min( max( qDy.x, qDy.y ), 0.0 ) ) - uRadius ) - dist ) );\n  sdfDir = ( dot( sdfSlope, sdfSlope ) > 0.0 ) ? normalize( sdfSlope ) : vec2( 0.0 );\n\n  // Refraction with chromatic dispersion; the layers are read where nothing was drawn as the\n  // surface the control sits on\n  refr = ( - ( ( sdfDir * vec2( uRefract ) ) * vec2( pow( edge, 1.6 ) ) ) );\n  origin = ( uCenter + uShift );\n  magnified = ( local * vec2( ( 1.0 / ( ( uMag * h ) + 1.0 ) ) ) );\n  atG = ( ( ( origin + magnified ) + refr ) * vec2( uUnit ) );\n  uvG = clamp( vec2( ( atG.x / uSize.x ), ( 1.0 - ( atG.y / uSize.y ) ) ), vec2( 0.0005, 0.0005 ), vec2( 0.9995, 0.9995 ) );\n  disp = ( uDisp * 0.35 );\n  atR = ( ( ( origin + magnified ) + ( refr * vec2( ( disp + 1.0 ) ) ) ) * vec2( uUnit ) );\n  uvR = clamp( vec2( ( atR.x / uSize.x ), ( 1.0 - ( atR.y / uSize.y ) ) ), vec2( 0.0005, 0.0005 ), vec2( 0.9995, 0.9995 ) );\n  stR = uvR;\n  lod = max( ( mix( uBlurC, uBlurE, pow( edge, 1.3 ) ) + uBlurShift ), 0.0 );\n  texelR = textureLod( uBack, stR, lod );\n  uvGreen = uvG;\n  stG = uvGreen;\n  texelG = textureLod( uBack, stG, lod );\n  atB = ( ( ( origin + magnified ) + ( refr * vec2( ( 1.0 - disp ) ) ) ) * vec2( uUnit ) );\n  uvB = clamp( vec2( ( atB.x / uSize.x ), ( 1.0 - ( atB.y / uSize.y ) ) ), vec2( 0.0005, 0.0005 ), vec2( 0.9995, 0.9995 ) );\n  stB = uvB;\n  texelB = textureLod( uBack, stB, lod );\n  glass = vec3( ( texelR.xyz + ( vec3( ( 1.0 - texelR.w ) ) * uSurface ) ).x, ( texelG.xyz + ( vec3( ( 1.0 - texelG.w ) ) * uSurface ) ).y, ( texelB.xyz + ( vec3( ( 1.0 - texelB.w ) ) * uSurface ) ).z );\n\n  // Top reflection\n  nx = ( local.x / uHalf.x );\n  glass = ( glass * pow( clamp( ( vec3( 1.0 ) - ( vec3( 1.0, 1.0, 0.72 ) * vec3( ( ( ( ( smoothstep( 0.75, -0.05, ( local.y / uHalf.y ) ) * ( ( nx * -0.12 ) + 1.0 ) ) * uTopRefl ) * 0.6 ) + 0.02 ) ) ) ), vec3( 0.0 ), vec3( 1.0 ) ), vec3( 0.45454545454545453 ) ) );\n\n  // Frosted resting state\n  glass = mix( glass, mix( uFrostCenter, uFrostEdge, pow( depth, 1.6 ) ), uFrost );\n\n  // Inner shading\n  up = clamp( ( - sdfDir.y ), 0.0, 1.0 );\n  left = clamp( ( - sdfDir.x ), 0.0, 1.0 );\n  right = clamp( sdfDir.x, 0.0, 1.0 );\n  down = clamp( sdfDir.y, 0.0, 1.0 );\n  glass = ( glass * vec3( pow( clamp( ( 1.0 - ( ( ( smoothstep( ( uBevel * -0.19 ), ( uBevel * -0.024 ), dist ) * ( ( ( up + ( left * 0.6 ) ) + ( right * 0.3 ) ) + ( down * 0.15 ) ) ) * uInner ) * 2.2 ) ), 0.0, 1.0 ), 0.45454545454545453 ) ) );\n  glass = ( glass * vec3( pow( clamp( ( 1.0 - ( ( ( smoothstep( ( uBevel * -0.73 ), ( uBevel * -0.13 ), dist ) * left ) * uInner ) * 2.0 ) ), 0.0, 1.0 ), 0.45454545454545453 ) ) );\n  glass = ( glass * vec3( pow( clamp( ( 1.0 - ( ( ( exp( ( - pow( abs( ( ( dist + ( uBevel * 0.45 ) ) / ( uBevel * 0.26 ) ) ), 2.0 ) ) ) * ( ( ( ( right * 0.9 ) + ( up * 0.5 ) ) + ( left * 0.4 ) ) + ( down * 0.3 ) ) ) * uInner ) * 1.5 ) ), 0.0, 1.0 ), 0.45454545454545453 ) ) );\n\n  // Rim light + fresnel. With a pointer on the page the rim faces the cursor instead: a bright\n  // lit side and a faint cool bounce on the far side, so the highlight drifts a little as the\n  // cursor moves. Only lean the fixed studio lighting toward the cursor (0.4): a full swing\n  // reads as fake.\n  lightCos = dot( sdfDir, uLightDir );\n  facing = clamp( lightCos, 0.0, 1.0 );\n  rimCol = mix( vec3( 1.0, 1.0, 1.0 ), mix( vec3( 0.82, 0.9, 1.08 ), vec3( 1.2, 0.95, 0.78 ), smoothstep( 0.1, -0.5, nx ) ), ( down * 0.6 ) );\n  away = clamp( ( - lightCos ), 0.0, 1.0 );\n  lean = ( uLightMix * 0.4 );\n  rimCol = mix( rimCol, vec3( 0.12, 0.6, 1.2 ), ( mix( left, away, lean ) * 0.85 ) );\n  rimW = max( ( uDevicePx * 1.1 ), 1.0 );\n  glass = ( glass + ( rimCol * vec3( ( ( ( smoothstep( ( rimW * 1.6 ), 0.0, abs( ( dist + ( rimW * 1.8 ) ) ) ) * mix( ( ( ( ( pow( right, 2.0 ) * exp( ( - pow( abs( ( local.y / 30.0 ) ), 2.0 ) ) ) ) * 0.9 ) + ( pow( down, 2.0 ) * 0.2 ) ) + ( pow( left, 2.0 ) * 0.55 ) ), ( ( pow( facing, 2.0 ) * 0.9 ) + ( pow( away, 2.0 ) * 0.55 ) ), lean ) ) * uRim ) + ( ( pow( clamp( ( 1.0 - normal.z ), 0.0, 1.0 ), 6.0 ) * mix( right, facing, lean ) ) * 0.02 ) ) ) ) );\n\n  // Caustic\n  glass = ( glass + ( vec3( 1.0, 0.92, 0.86 ) * vec3( ( ( smoothstep( 0.72, 0.98, depth ) * down ) * uCaustic ) ) ) );\n\n  // Pointer light (LIGHT in engine.ts): white laid over the glass, strongest under the\n  // pointer and falling off evenly to nothing at its radius.\n  glass = mix( glass, vec3( 1.0, 1.0, 1.0 ), ( uLight.w * max( ( 1.0 - ( length( ( ( p - uCenter ) - uLight.xy ) ) / max( uLight.z, 0.001 ) ) ), 0.0 ) ) );\n\n  // The edge of the lens, one pixel soft\n  aa = max( fwidth( dist ), 0.0001 );\n  mask = ( smoothstep( aa, ( - aa ), dist ) * uLensOn );\n\n  // Foreground layer on top (optionally hidden inside the clear lens)\n  stFg = vec2( vUv.x, vUv.y );\n  stFront = stFg;\n  fgTexel = texture( uFront, stFront );\n  fg = ( fgTexel * vec4( ( 1.0 - ( ( mask * ( 1.0 - uFrost ) ) * uFgHide ) ) ) );\n\n  // Glass drop shadow (tight + ambient), kept close to the glass and faded at the canvas border\n  qNear = ( ( abs( ( local - vec2( 0.0, uShOff ) ) ) - uHalf ) + vec2( uRadius ) );\n  qFar = ( ( abs( ( local - vec2( 0.0, ( uShOff * 1.6 ) ) ) ) - uHalf ) + vec2( uRadius ) );\n  keep = pow( clamp( ( 1.0 - ( ( clamp( ( ( ( ( ( 1.0 - smoothstep( -6.0, uShSoft, ( ( length( max( qNear, 0.0 ) ) + min( max( qNear.x, qNear.y ), 0.0 ) ) - uRadius ) ) ) * uShOp ) + ( ( 1.0 - smoothstep( -10.0, ( uShSoft * 1.5 ), ( ( length( max( qFar, 0.0 ) ) + min( max( qFar.x, qFar.y ), 0.0 ) ) - uRadius ) ) ) * uShOp ) ) * ( ( smoothstep( -0.1, 0.9, ( local.y / uHalf.y ) ) * 0.92 ) + 0.08 ) ) * smoothstep( -4.0, 14.0, dist ) ), 0.0, 0.85 ) * smoothstep( 0.0, 14.0, min( min( px.x, px.y ), min( ( uSize.x - px.x ), ( uSize.y - px.y ) ) ) ) ) * uLensOn ) ), 0.0, 1.0 ), 0.45454545454545453 );\n\n  // Outside the lens the backdrop under its shadow, inside it the glass, and the foreground over both\n  col = ( fg + ( mix( vec4( ( base.xyz * vec3( keep ) ), ( base.w + ( ( 1.0 - base.w ) * ( 1.0 - keep ) ) ) ), vec4( clamp( glass, vec3( 0.0 ), vec3( 1.0 ) ), 1.0 ), mask ) * vec4( ( 1.0 - fg.w ) ) ) );\n  // Cutout (adaptation for overlaying DOM): outside the lens only its shadow remains,\n  // premultiplied, so the page beneath shows through untouched.\n  float cutA = max( mix( ( 1.0 - keep ), 1.0, mask ) * uLensOn, fg.w );\n  col.w = mix( col.w, cutA, uCutout );\n  col.xyz = col.xyz * mix( 1.0, col.w, uCutout );\n  outColor = max( vec4( col.xyz, col.w ), 0.0 );\n}\n";
  var UNIFORMS = ["uSize","uUnit","uCenter","uStretch","uHalf","uRadius","uBevel","uRefract","uShift","uMag","uDisp","uBlurC","uBlurE","uBlurShift","uSurface","uTopRefl","uFrostCenter","uFrostEdge","uFrost","uInner","uLightDir","uLightMix","uDevicePx","uRim","uCaustic","uLight","uLensOn","uFgHide","uShSoft","uShOff","uShOp","uCutout"];
  var QUAD = new Float32Array([-1,1,0,1, -1,-1,0,0, 1,1,1,1, -1,-1,0,0, 1,-1,1,0, 1,1,1,1]);
  var SHADER_DPR_REF = 2.27;

  var glCanvas = document.createElement("canvas");
  var gl = glCanvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) return; // CSS glass fallback stays
  var glW = 0, glH = 0, at = {}, block = null, alive = false;

  function setUp() {
    function compile(type, src) { var sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); return sh; }
    var vs = compile(gl.VERTEX_SHADER, VERTEX), fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
    var program = gl.createProgram();
    gl.attachShader(program, vs); gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "aPos"); gl.bindAttribLocation(program, 1, "aUv");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (!gl.isContextLost()) console.warn("[liquid-glass] shader failed", gl.getShaderInfoLog(fs));
      return false;
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    var lens = gl.getUniformBlockIndex(program, "Lens");
    gl.uniformBlockBinding(program, lens, 0);
    var offsets = gl.getActiveUniforms(program, gl.getUniformIndices(program, UNIFORMS), gl.UNIFORM_OFFSET);
    UNIFORMS.forEach(function (name, i) { at[name] = offsets[i] / 4; });
    block = new Float32Array(gl.getActiveUniformBlockParameter(program, lens, gl.UNIFORM_BLOCK_DATA_SIZE) / 4);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, gl.createBuffer());
    gl.bufferData(gl.UNIFORM_BUFFER, block.byteLength, gl.DYNAMIC_DRAW);
    gl.uniform1i(gl.getUniformLocation(program, "uBack"), 0);
    gl.uniform1i(gl.getUniformLocation(program, "uFront"), 1);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    return true;
  }
  alive = setUp();
  if (!alive) return;

  var views = new Set();
  var raf = 0, last = 0;
  function wake() { if (!raf) raf = requestAnimationFrame(tick); }
  glCanvas.addEventListener("webglcontextlost", function (e) { e.preventDefault(); alive = false; });
  glCanvas.addEventListener("webglcontextrestored", function () {
    views.forEach(function (v) { v.bgTex = v.fgTex = null; v.dirty = true; });
    glW = glCanvas.width; glH = glCanvas.height; alive = setUp(); wake();
  });
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      views.forEach(function (v) {
        if (v.canvas === entry.target) { v.visible = entry.isIntersecting; if (v.visible) v.dirty = true; }
      });
    });
    wake();
  });
  darkMq.addEventListener && darkMq.addEventListener("change", function () {
    views.forEach(function (v) { v.dirty = true; }); wake();
  });

  var pointer = { x: 0, y: 0, active: false, moved: false, mix: 0 };
  window.addEventListener("pointermove", function (e) {
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.active = true; pointer.moved = true; wake();
  }, { passive: true });
  var scrollTimer = 0;
  window.addEventListener("scroll", function () {
    pointer.moved = true; wake();
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(function () { views.forEach(function (v) { v.dirty = true; }); wake(); }, 140);
  }, { passive: true, capture: true });
  document.documentElement.addEventListener("pointerleave", function () { pointer.active = false; pointer.moved = true; wake(); });
  ["pointerdown", "pointerup", "pointercancel", "pointerout"].forEach(function (type) {
    window.addEventListener(type, wake, { passive: true, capture: true });
  });

  /* pointer light (engine.ts LIGHT) */
  var beam = { x: 0, y: 0, over: null, id: -1 };
  window.addEventListener("pointermove", function (e) {
    if (!LIGHT.on || e.pointerId !== beam.id) return;
    beam.x = e.clientX; beam.y = e.clientY; beam.over = e.target;
  }, { passive: true, capture: true });
  window.addEventListener("pointerdown", function (e) {
    if (!LIGHT.on || e.button !== 0) return;
    beam.x = e.clientX; beam.y = e.clientY; beam.over = e.target; beam.id = e.pointerId;
  }, { passive: true, capture: true });
  function lift(e) {
    if (e.pointerId !== beam.id) return;
    beam.id = -1;
    views.forEach(function (v) { v.light.press = false; });
  }
  window.addEventListener("pointerup", lift, { passive: true, capture: true });
  window.addEventListener("pointercancel", lift, { passive: true, capture: true });

  function createUniforms() {
    return {
      size: [1, 1], unit: 1, devicePx: 1, blurShift: 0, center: [0, 0], half: [1, 1],
      radius: 1, bevel: 1, refract: 0, mag: 0, disp: 0, blurC: 0.35, blurE: 2.2,
      frost: 0, rim: 0.55, caustic: 0.08, inner: 0.1, topRefl: 0.3,
      shOp: 0.12, shSoft: 34, shOff: 22, stretch: [1, 1], shift: [0, 0],
      frostCenter: [0.98, 0.98, 0.99], frostEdge: [0.89, 0.89, 0.91],
      surface: [0.87, 0.87, 0.89], lensOn: 1, lightDir: [0, -1], lightMix: 0,
      light: [0, 0, 1, 0], fgHide: 0, cutout: 1
    };
  }
  function makeLayer() { var c = document.createElement("canvas"); c.width = 2; c.height = 2; return c; }
  function createView(canvas, spec) {
    var view = {
      canvas: canvas, ctx: canvas.getContext("2d"), spec: spec,
      bgCanvas: makeLayer(), fgCanvas: makeLayer(), bgTex: null, fgTex: null,
      u: createUniforms(), devW: 0, devH: 0, dpr: 0, dirty: true, visible: true,
      lensX: 0, lensY: 0, aim: 9999, lensHx: 0, lensHy: 0,
      light: { glow: { x: 0, v: 0 }, x: 0, y: 0, press: false, key: false }
    };
    views.add(view); io.observe(canvas); wake();
    return view;
  }
  function upload(tex, unit, layer, mipmapped) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    if (!tex) {
      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    } else gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, layer);
    if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
    return tex;
  }
  function resizeLayers(v, spec) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var devW = Math.max(2, Math.round(spec.width * dpr));
    var devH = Math.max(2, Math.round(spec.height * dpr));
    if (devW === v.devW && devH === v.devH && dpr === v.dpr) return;
    v.devW = devW; v.devH = devH; v.dpr = dpr;
    v.canvas.width = devW; v.canvas.height = devH;
    [v.bgCanvas, v.fgCanvas].forEach(function (c) { c.width = devW; c.height = devH; });
  }
  function aimLight(v, spec) {
    var rect = v.canvas.getBoundingClientRect();
    var dx = pointer.x - (rect.left + v.lensX * spec.unit);
    var dy = pointer.y - (rect.top + v.lensY * spec.unit);
    var d = Math.hypot(dx, dy);
    var aim = d > 0.5 ? Math.round(Math.atan2(dy, dx) * (360 / Math.PI)) : v.aim;
    var mix = spec.cursorLight ? pointer.mix : 0;
    var same = mix === v.u.lightMix && (mix === 0 || aim === v.aim);
    if (aim !== v.aim) {
      v.aim = aim;
      v.u.lightDir[0] = Math.cos((aim * Math.PI) / 360);
      v.u.lightDir[1] = Math.sin((aim * Math.PI) / 360);
    }
    v.u.lightMix = mix;
    return !same;
  }
  function pointerLight(v, spec, dt, still) {
    var l = v.light, u = v.u.light;
    if (!LIGHT.on && l.glow.x === 0 && u[3] === 0) return { changed: false, moving: false };
    if (LIGHT.on && v.lensHx > 0 && beam.id !== -1 && !l.press) {
      var rect = v.canvas.getBoundingClientRect();
      var cx = rect.left + v.lensX * spec.unit, cy = rect.top + v.lensY * spec.unit;
      var host = v.canvas.parentElement;
      var over = Math.abs(beam.x - cx) <= v.lensHx * spec.unit &&
        Math.abs(beam.y - cy) <= v.lensHy * spec.unit && !!host &&
        beam.over instanceof Node && host.contains(beam.over);
      if (over) { l.press = true; l.x = beam.x - cx; l.y = beam.y - cy; }
    }
    var held = l.press || l.key;
    var target = LIGHT.on && held ? LIGHT.press : 0;
    var moving = false;
    if (still) { l.glow.x = target; l.glow.v = 0; }
    else {
      var sp = held
        ? { omega: (2 * Math.PI) / Math.max(LIGHT.rise, 0.01), zeta: Math.min(1, Math.max(0.05, 1 - LIGHT.riseBounce)) }
        : { omega: (2 * Math.PI) / Math.max(LIGHT.fade, 0.01), zeta: 1 };
      moving = stepSpring(l.glow, target, sp.omega, sp.zeta, dt);
    }
    var shine = Math.min(1, Math.max(0, l.glow.x));
    var strength = themeName() === "dark" ? LIGHT.strengthDark : LIGHT.strength;
    var span = Math.min(Math.max(LIGHT.sizeMin, LIGHT.sizeMax),
      Math.max(LIGHT.sizeMin, LIGHT.size * 2 * Math.max(v.lensHx, v.lensHy) * spec.unit));
    var next = shine > 0 ? [l.x / spec.unit, l.y / spec.unit, span / spec.unit, shine * Math.min(1, Math.max(0, strength))] : [0, 0, 1, 0];
    var changed = next[0] !== u[0] || next[1] !== u[1] || next[2] !== u[2] || next[3] !== u[3];
    if (changed) for (var i = 0; i < 4; i++) u[i] = next[i];
    return { changed: changed, moving: moving };
  }
  function present(v) {
    if (!alive || !v.bgTex || !v.fgTex) return;
    if (glW < v.devW || glH < v.devH) {
      glW = glCanvas.width = Math.max(glW, v.devW);
      glH = glCanvas.height = Math.max(glH, v.devH);
    }
    gl.viewport(0, glH - v.devH, v.devW, v.devH);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, v.bgTex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, v.fgTex);
    var u = v.u;
    block.set(u.size, at.uSize); block[at.uUnit] = u.unit;
    block[at.uDevicePx] = u.devicePx; block[at.uBlurShift] = u.blurShift;
    block.set(u.center, at.uCenter); block.set(u.half, at.uHalf);
    block[at.uRadius] = u.radius; block[at.uBevel] = u.bevel;
    block[at.uRefract] = u.refract; block[at.uMag] = u.mag; block[at.uDisp] = u.disp;
    block[at.uBlurC] = u.blurC; block[at.uBlurE] = u.blurE; block[at.uFrost] = u.frost;
    block[at.uRim] = u.rim; block[at.uCaustic] = u.caustic; block[at.uInner] = u.inner;
    block[at.uTopRefl] = u.topRefl; block[at.uShOp] = u.shOp;
    block[at.uShSoft] = u.shSoft; block[at.uShOff] = u.shOff;
    block.set(u.stretch, at.uStretch); block.set(u.shift, at.uShift);
    block.set(u.frostCenter, at.uFrostCenter); block.set(u.frostEdge, at.uFrostEdge);
    block.set(u.surface, at.uSurface); block[at.uLensOn] = u.lensOn;
    block.set(u.lightDir, at.uLightDir); block[at.uLightMix] = u.lightMix;
    block.set(u.light, at.uLight); block[at.uFgHide] = u.fgHide; block[at.uCutout] = u.cutout;
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, block);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    v.ctx.clearRect(0, 0, v.devW, v.devH);
    v.ctx.drawImage(glCanvas, 0, 0, v.devW, v.devH, 0, 0, v.devW, v.devH);
  }
  function render(v) {
    var spec = v.spec();
    resizeLayers(v, spec);
    var tokens = glassTokens[themeName()];
    var bg = v.bgCanvas.getContext("2d"), fg = v.fgCanvas.getContext("2d");
    [bg, fg].forEach(function (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, v.devW, v.devH);
      ctx.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    });
    var lens = spec.draw(bg, fg, tokens);
    if (alive) {
      v.bgTex = upload(v.bgTex, 0, v.bgCanvas, true);
      v.fgTex = upload(v.fgTex, 1, v.fgCanvas, false);
    }
    var u = v.u;
    u.size[0] = v.devW; u.size[1] = v.devH;
    u.unit = spec.unit * v.dpr;
    u.devicePx = 1 / (spec.unit * v.dpr);
    u.blurShift = Math.log2(Math.max((spec.unit * v.dpr) / SHADER_DPR_REF, 1e-3));
    u.center[0] = lens.x; u.center[1] = lens.y;
    u.half[0] = Math.max(lens.hx, 0.5); u.half[1] = Math.max(lens.hy, 0.5);
    u.radius = Math.max(0, Math.min(lens.radius, Math.min(lens.hx, lens.hy) - 0.5));
    u.bevel = Math.max(lens.bevel, 1);
    u.refract = lens.refract; u.mag = lens.mag; u.disp = lens.disp;
    u.blurC = lens.blurCenter; u.blurE = lens.blurEdge; u.frost = lens.frost;
    u.rim = lens.rim; u.caustic = lens.caustic; u.inner = lens.inner;
    u.topRefl = lens.topRefl; u.shOp = lens.shadowOpacity;
    u.shSoft = lens.shadowSoftness; u.shOff = lens.shadowOffset;
    u.stretch[0] = lens.stretchX; u.stretch[1] = lens.stretchY;
    u.shift[0] = lens.shiftX; u.shift[1] = 0;
    u.frostCenter = hexToRgb(lens.frostCenter || tokens.frostCenter);
    u.frostEdge = hexToRgb(lens.frostEdge || tokens.frostEdge);
    u.surface = hexToRgb(tokens.surface);
    u.lensOn = lens.visible === false ? 0 : 1;
    u.fgHide = spec.fgUnderLens || 0;
    u.cutout = spec.cutout === false ? 0 : 1;
    v.lensX = lens.x; v.lensY = lens.y;
    v.lensHx = lens.visible === false ? 0 : lens.hx * lens.stretchX;
    v.lensHy = lens.visible === false ? 0 : lens.hy * lens.stretchY;
    aimLight(v, spec);
    present(v);
  }

  /* button swell springs (HOVER_X / HOVER_Y out of phase = liquid wobble) */
  var swellTargets = new Map();
  function swellStep(dt, reduced) {
    var moving = false;
    swellTargets.forEach(function (s, el) {
      if (!el.isConnected) { swellTargets.delete(el); return; }
      var tx = s.pressed ? 0.96 : s.hover ? 1.035 : 1;
      var ty = s.pressed ? 0.96 : s.hover ? 1.03 : 1;
      if (reduced) { s.x.x = tx; s.y.x = ty; s.x.v = s.y.v = 0; }
      else {
        if (stepSpring(s.x, tx, HOVER_X.omega, HOVER_X.zeta, dt)) moving = true;
        if (stepSpring(s.y, ty, HOVER_Y.omega, HOVER_Y.zeta, dt)) moving = true;
      }
      el.style.transform = "scale(" + s.x.x.toFixed(4) + "," + s.y.x.toFixed(4) + ")";
      if (!s.hover && !s.pressed && Math.abs(s.x.x - 1) < 0.001 && Math.abs(s.y.x - 1) < 0.001) {
        el.style.transform = ""; swellTargets.delete(el);
      }
    });
    return moving;
  }

  function tick(now) {
    raf = 0;
    var dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
    last = now;
    var reduced = reducedMq.matches;
    var mixTarget = pointer.active ? 1 : 0, mixBefore = pointer.mix;
    pointer.mix = reduced ? mixTarget : pointer.mix + (mixTarget - pointer.mix) * Math.min(1, dt * 6);
    if (Math.abs(pointer.mix - mixTarget) < 0.002) pointer.mix = mixTarget;
    var relight = pointer.moved || pointer.mix !== mixBefore;
    pointer.moved = false;
    var running = pointer.mix !== mixTarget;
    if (swellStep(dt, reduced)) running = true;
    views.forEach(function (v) {
      if (!v.canvas.isConnected) {
        io.unobserve(v.canvas);
        if (v.bgTex) gl.deleteTexture(v.bgTex);
        if (v.fgTex) gl.deleteTexture(v.fgTex);
        views.delete(v);
        return;
      }
      var spec = v.spec();
      var moving = spec.step ? spec.step(dt, reduced) : false;
      if (moving) running = true;
      if (!v.visible) return;
      var lit = pointerLight(v, spec, dt, reduced);
      if (lit.moving) running = true;
      if (moving || v.dirty) {
        v.dirty = false;
        render(v);
      } else if (relight && v.devW > 0) {
        if ((spec.cursorLight && aimLight(v, spec)) || lit.changed) present(v);
      } else if (lit.changed && v.devW > 0) present(v);
    });
    if (running) raf = requestAnimationFrame(tick);
    else last = 0;
  }

  /* ── RangeSlider port over native range inputs ── */
  var sliderRegistry = [];
  var TRACK = 32, LENS = { w: 245, h: 120 }, REST = { w: 132, h: 68 }, PRESS_LEAD = 22;
  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, Math.max(w, 0), Math.max(h, 0), r);
    else ctx.rect(x, y, w, h);
  }
  function attachSlider(input) {
    if (input._lgGlass) return;
    input._lgGlass = true;
    var isZoom = input.id === "zoom-range";
    var trackH = isZoom ? 9 : 12;
    var unit = trackH / TRACK;
    /* lensScale (docs v3.2.9): a smaller held lens for a dense sidebar */
    var lensScale = isZoom ? 0.65 : 0.78;
    var heldLens = { w: LENS.w * lensScale, h: LENS.h * lensScale };
    var optics = scaleOptics(Object.assign({}, sliderOptics, { magnification: 0.12 }), lensScale);
    var margin = isZoom ? { x: 24, top: 20, bottom: 26 } : { x: 34, top: 26, bottom: 34 };
    var wrap = document.createElement("span");
    wrap.className = "lg-slider-wrap";
    if (isZoom) { wrap.style.display = "inline-block"; wrap.style.verticalAlign = "middle"; }
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    var canvas = document.createElement("canvas");
    canvas.className = "lg-glass-canvas";
    canvas.setAttribute("aria-hidden", "true");
    wrap.appendChild(canvas);
    input.classList.add("lg-on");

    var sim = { value: { x: fraction(), v: 0 }, press: { x: 0, v: 0 }, stretch: 0, pressed: false };
    function fraction() {
      var min = parseFloat(input.min || 0), max = parseFloat(input.max || 100);
      return max > min ? saturate((parseFloat(input.value) - min) / (max - min)) : 0;
    }
    var geoCache = null;
    if (window.ResizeObserver) new ResizeObserver(function () { geoCache = null; wake(); }).observe(input);
    function geometry() {
      if (geoCache) return geoCache;
      var w = input.clientWidth || 200, h = input.clientHeight || 34;
      canvas.style.left = -margin.x + "px";
      canvas.style.top = -margin.top + "px";
      canvas.style.width = (w + margin.x * 2) + "px";
      canvas.style.height = (h + margin.top + margin.bottom) + "px";
      geoCache = { w: w, h: h };
      return geoCache;
    }
    input.addEventListener("pointerdown", function () { sim.pressed = true; wake(); });
    ["pointerup", "pointercancel"].forEach(function (t) {
      window.addEventListener(t, function () { if (sim.pressed) { sim.pressed = false; wake(); } }, { passive: true });
    });
    input.addEventListener("keydown", function (e) {
      if (e.key.indexOf("Arrow") === 0 || e.key === "Home" || e.key === "End") { sim.pressed = true; wake(); }
    });
    input.addEventListener("keyup", function () { sim.pressed = false; wake(); });
    input.addEventListener("input", wake);
    input.addEventListener("change", wake);
    input.addEventListener("lg-sync", wake);
    sliderRegistry.push({ input: input, sim: sim, fraction: fraction });

    createView(canvas, function () {
      var g = geometry();
      return {
        width: g.w + margin.x * 2, height: g.h + margin.top + margin.bottom,
        unit: unit, cursorLight: true, fgUnderLens: 1,
        step: function (dt, reduced) {
          var f = fraction();
          if (reduced) {
            sim.value = { x: f, v: 0 };
            sim.press = { x: sim.pressed ? 1 : 0, v: 0 };
            sim.stretch = 0;
            return false;
          }
          var moving = stepSpring(sim.value, f, 30, 1, dt);
          var lengthDu = Math.max(g.w / unit, 1);
          var speed = sim.value.v * lengthDu;
          var stretch = Math.max(-0.04, Math.min(0.04, speed * 3e-5 * 3));
          sim.stretch += (stretch - sim.stretch) * Math.min(1, dt * 18);
          var pressing = stepSpring(sim.press, sim.pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt);
          return moving || pressing || Math.abs(sim.stretch) > 1e-4;
        },
        draw: function (bg, fg, tokens) {
          var rect = canvas.getBoundingClientRect();
          paintBackdrop(bg, rect, tokens);
          var cy = margin.top + g.h / 2;
          /* native thumb travel: centre inset = half the CSS thumb width */
          var inset = isZoom ? 12 : 15;
          var thumbX = margin.x + inset + sim.value.x * Math.max(g.w - inset * 2, 1);
          /* drawTrack (draw.ts) on both layers: bg is what the lens bends,
             fg is the crisp track outside the lens (fgUnderLens hides it
             inside). Translucent inactive pill so the panel shows through. */
          [bg, fg].forEach(function (ctx) {
            roundRectPath(ctx, margin.x, cy - trackH / 2, g.w, trackH, trackH / 2);
            ctx.fillStyle = themeName() === "dark" ? "rgba(255,255,255,0.20)" : "rgba(105,130,145,0.38)";
            ctx.fill();
            ctx.save();
            ctx.beginPath();
            ctx.rect(margin.x, cy - trackH / 2, Math.max(thumbX - margin.x, 0), trackH);
            ctx.clip();
            roundRectPath(ctx, margin.x, cy - trackH / 2, g.w, trackH, trackH / 2);
            ctx.fillStyle = cssVar("--accent", tokens.accent);
            ctx.fill();
            ctx.restore();
            /* specular top edge of the glass track */
            roundRectPath(ctx, margin.x + 1, cy - trackH / 2 + 1, g.w - 2, trackH / 2 - 1, trackH / 4);
            ctx.fillStyle = "rgba(255,255,255,0.22)";
            ctx.fill();
          });
          /* restFrost 0.75: a translucent pill at rest, clear glass held */
          var lens = pressedLens(sim.press.x, REST, heldLens, 0.75, optics);
          var pc = saturate(sim.press.x);
          var cxPx = thumbX - PRESS_LEAD * unit * lensScale * pc;
          lens.x = cxPx / unit;
          lens.y = cy / unit;
          lens.stretchX = 1 + Math.abs(sim.stretch);
          lens.stretchY = 1 - Math.abs(sim.stretch) * 0.45;
          lens.shiftX = sim.stretch * -60;
          lens.frostCenter = "#ffffff";
          lens.frostEdge = "#e9ebef";
          return lens;
        }
      };
    });
  }

  /* ── segmented tabs: travelling clear lens, labels refracted beneath ── */
  function attachTabs(nav) {
    if (!nav || nav._lgGlass) return;
    nav._lgGlass = true;
    nav.classList.add("lg-tabs-on");
    var margin = 12, unit = 0.5;
    var canvas = document.createElement("canvas");
    canvas.className = "lg-glass-canvas lg-tabs-canvas";
    canvas.setAttribute("aria-hidden", "true");
    nav.appendChild(canvas);
    var sim = {
      cx: { x: 0, v: 0 }, cy: { x: 0, v: 0 }, hx: { x: 40, v: 0 }, hy: { x: 20, v: 0 },
      press: { x: 0, v: 0 }, pressed: false, init: false, activeEl: null
    };
    nav.addEventListener("pointerdown", function (e) {
      if (e.target.closest("button")) { sim.pressed = true; wake(); }
    });
    ["pointerup", "pointercancel"].forEach(function (t) {
      window.addEventListener(t, function () { if (sim.pressed) { sim.pressed = false; wake(); } }, { passive: true });
    });
    function target() {
      var btns = nav.querySelectorAll("button[data-tab-btn]");
      var active = null;
      btns.forEach(function (b) { if (b.getAttribute("data-active") === "true") active = b; });
      if (!active || nav.offsetParent === null && getComputedStyle(nav).display === "none") return null;
      var nr = nav.getBoundingClientRect(), br = active.getBoundingClientRect();
      if (!br.width) return null;
      return {
        el: active,
        cx: (br.left - nr.left + margin + br.width / 2) / unit,
        cy: (br.top - nr.top + margin + br.height / 2) / unit,
        hx: (br.width / 2 + 3) / unit,
        hy: (br.height / 2 + 2) / unit
      };
    }
    var view = createView(canvas, function () {
      var w = nav.clientWidth + margin * 2, h = nav.clientHeight + margin * 2;
      canvas.style.left = -margin + "px";
      canvas.style.top = -margin + "px";
      canvas.style.width = w + "px";
      canvas.style.height = h + "px";
      return {
        width: w, height: h, unit: unit, cursorLight: true, fgUnderLens: 1,
        step: function (dt, reduced) {
          var t = target();
          if (!t) return false;
          if (!sim.init || reduced) {
            sim.cx.x = t.cx; sim.cy.x = t.cy; sim.hx.x = t.hx; sim.hy.x = t.hy;
            sim.cx.v = sim.cy.v = sim.hx.v = sim.hy.v = 0;
            sim.press.x = sim.pressed ? 1 : 0; sim.press.v = 0;
            var wasInit = sim.init; sim.init = true;
            if (!wasInit) view.dirty = true;
            return false;
          }
          var moving = false;
          if (stepSpring(sim.cx, t.cx, 15, 0.72, dt)) moving = true;
          if (stepSpring(sim.cy, t.cy, 15, 0.72, dt)) moving = true;
          if (stepSpring(sim.hx, t.hx, HOVER_X.omega, 0.55, dt)) moving = true;
          if (stepSpring(sim.hy, t.hy, HOVER_Y.omega, 0.5, dt)) moving = true;
          if (stepSpring(sim.press, sim.pressed ? 1 : 0, PRESS.omega, PRESS.zeta, dt)) moving = true;
          if (sim.activeEl !== t.el) { sim.activeEl = t.el; view.dirty = true; }
          return moving;
        },
        draw: function (bg, fg, tokens) {
          var rect = canvas.getBoundingClientRect();
          paintBackdrop(bg, rect, tokens);
          var nr = nav.getBoundingClientRect();
          var font = getComputedStyle(document.body).fontFamily;
          nav.querySelectorAll("button").forEach(function (b) {
            var br = b.getBoundingClientRect();
            if (!br.width) return;
            var cs = getComputedStyle(b);
            var size = parseFloat(cs.fontSize) || 13;
            var active = b.getAttribute("data-active") === "true";
            var color = active
              ? (nav.id === "bottombar" ? cssVar("--accent", tokens.accent) : cssVar("--text", tokens.text))
              : cssVar("--dim", tokens.textMuted);
            [bg, fg].forEach(function (ctx) {
              ctx.font = (active ? "600 " : "500 ") + size + "px " + font;
              ctx.fillStyle = color;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(b.textContent.trim(),
                br.left - nr.left + margin + br.width / 2,
                br.top - nr.top + margin + br.height / 2 + size * 0.04);
            });
          });
          var pc = saturate(sim.press.x);
          var swell = 1 + 0.07 * pc;
          return {
            x: sim.cx.x, y: sim.cy.x,
            hx: sim.hx.x * swell, hy: sim.hy.x * swell,
            radius: sim.hy.x * swell, bevel: 46,
            refract: 34, mag: 0.14, disp: 0.12,
            blurCenter: 0.35, blurEdge: 2.2,
            frost: lerp(0.08, 0.01, pc), rim: 0.55, caustic: 0.08,
            inner: 0.1, topRefl: 0.3,
            shadowOpacity: 0.12, shadowSoftness: 34, shadowOffset: 22,
            stretchX: 1, stretchY: 1, shiftX: 0,
            frostCenter: tokens.frostCenter, frostEdge: tokens.frostEdge,
            visible: sim.init
          };
        }
      };
    });
    new MutationObserver(function () { view.dirty = true; wake(); })
      .observe(nav, { attributes: true, subtree: true, attributeFilter: ["data-active"] });
  }

  /* ── button swell (hover/press springs, no CSS transitions) ── */
  var SWELL_SEL = ".glass-chip, .glass-overlay, .tb-btn";
  document.addEventListener("pointerover", function (e) {
    var el = e.target.closest && e.target.closest(SWELL_SEL);
    if (!el || el.closest("#panel-tabs") || el.tagName === "SELECT") return;
    var s = swellTargets.get(el) || { x: { x: 1, v: 0 }, y: { x: 1, v: 0 }, hover: false, pressed: false };
    s.hover = true; swellTargets.set(el, s); wake();
  }, { passive: true });
  document.addEventListener("pointerout", function (e) {
    var el = e.target.closest && e.target.closest(SWELL_SEL);
    if (!el) return;
    var s = swellTargets.get(el);
    if (s && !el.contains(e.relatedTarget)) { s.hover = false; wake(); }
  }, { passive: true });
  document.addEventListener("pointerdown", function (e) {
    var el = e.target.closest && e.target.closest(SWELL_SEL);
    if (!el || el.closest("#panel-tabs") || el.tagName === "SELECT") return;
    var s = swellTargets.get(el) || { x: { x: 1, v: 0 }, y: { x: 1, v: 0 }, hover: true, pressed: false };
    s.pressed = true; swellTargets.set(el, s); wake();
  }, { passive: true });
  ["pointerup", "pointercancel"].forEach(function (t) {
    window.addEventListener(t, function () {
      swellTargets.forEach(function (s) { s.pressed = false; });
      wake();
    }, { passive: true });
  });

  /* ── attach / observe ── */
  function scan() {
    document.querySelectorAll("input.glass-range, #zoom-range").forEach(attachSlider);
    attachTabs(document.getElementById("panel-tabs"));
    attachTabs(document.getElementById("bottombar"));
    refreshAmbient();
  }
  function start() {
    document.body.classList.add("lg-engine-on");
    scan();
    var scanQueued = false;
    new MutationObserver(function () {
      if (scanQueued) return; scanQueued = true;
      requestAnimationFrame(function () { scanQueued = false; scan(); });
    })
      .observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", function () {
      views.forEach(function (v) { v.dirty = true; }); wake();
    }, { passive: true });
    setInterval(function () {
      refreshAmbient();
      for (var i = sliderRegistry.length - 1; i >= 0; i--) {
        var r = sliderRegistry[i];
        if (!r.input.isConnected) { sliderRegistry.splice(i, 1); continue; }
        if (Math.abs(r.fraction() - r.sim.value.x) > 1e-4) { wake(); break; }
      }
    }, 200);
    wake();
  }
  if (window.React && window.ReactDOM && window.ReactDOM.createRoot) {
    var host = document.createElement("div");
    host.style.display = "none";
    document.body.appendChild(host);
    var started = false;
    function Engine() {
      window.React.useEffect(function () { if (!started) { started = true; start(); } }, []);
      return null;
    }
    window.ReactDOM.createRoot(host).render(window.React.createElement(Engine));
  } else start();
})();
