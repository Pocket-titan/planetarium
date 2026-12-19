/**
 * GPU two-body propagation for ~1.6M asteroids. Each vertex carries classical elements; the
 * vertex shader solves Kepler's equation and outputs a camera-relative position.
 *
 * Precision: the heliocentric position is float32 (~1e-7 relative → tens of km at 3 AU); the
 * floating origin is passed as a hi/lo float pair so subtracting it doesn't lose more.
 * Keep the math in sync with keplerState() in src/math/kepler.ts.
 */

const common = /* glsl */ `
  #include <common>
  #include <logdepthbuf_pars_vertex>

  // Quantised elements (format SSB2, see tools/build_asteroids.py and decodeElements()).
  attribute float aSemi;    // a (AU)
  attribute vec4 aQuant;    // e, i, node, peri as normalized u16 (q / 65535)
  attribute float aMean;    // mean anomaly at epoch, normalized u16
  attribute vec2 aMeta;     // H code (u8), class index | composition << 4

  uniform float uDt;            // days since the catalog epoch (TDB)
  uniform vec3 uOriginHi;       // floating origin (AU), split into float32 hi + lo
  uniform vec3 uOriginLo;
  uniform float uKmPerAu;
  uniform vec4 uClassColor[16]; // rgb + visibility (a = 0 hides the class)
  uniform float uMaxH;
  uniform float uPointScale;
  uniform float uLimitMag;      // display limiting magnitude (see below)
  uniform float uViewScaleKm;   // camera distance to the focused target
  uniform float uColorMode;     // 0 = orbit class, 1 = composition
  uniform vec3 uCompColor[7];   // by composition code (0 unused)
  uniform vec3 uOuterColor;

  // Composition colour: measured complex if known, else the belt's gradient for this orbit
  // (S inner → C outer → D/P at the Hildas/Trojans; red-grey beyond Neptune), drawn a little
  // greyer to mark it as inferred.
  vec3 compositionColor(float comp, float a) {
    if (comp > 0.5) return uCompColor[int(comp + 0.5)];
    vec3 c = mix(uCompColor[2], uCompColor[1], smoothstep(2.45, 3.05, a));
    c = mix(c, uCompColor[5], smoothstep(3.3, 3.9, a));
    c = mix(c, uOuterColor, smoothstep(5.5, 10.0, a));
    float l = dot(c, vec3(0.299, 0.587, 0.114));
    return mix(c, vec3(l), 0.3);
  }

  const float GAUSS_K = 0.01720209895;

  float hMag() { return aMeta.x > 254.5 ? 99.0 : aMeta.x / 7.0 - 2.0; }

  // Returns false if this object is filtered out.
  bool propagate(out vec3 relKm, out vec4 color, out float H, out float rAu, out vec3 helio) {
    H = hMag();
    float cls = mod(aMeta.y + 0.5, 16.0) - 0.5;
    color = uClassColor[int(cls + 0.5)];
    if (color.a < 0.5 || H > uMaxH) return false;
    if (uColorMode > 0.5) color.rgb = compositionColor(floor((aMeta.y + 0.5) / 16.0), aSemi);

    // Angles are stored as q / 65536 · 2π; normalized attributes give q / 65535.
    const float ANGLE = PI2 * 65535.0 / 65536.0;
    float a = aSemi, e = aQuant.x, inc = aQuant.y * PI;
    float node = aQuant.z * ANGLE, peri = aQuant.w * ANGLE;
    float n = GAUSS_K / (a * sqrt(a));
    float M = mod(aMean * ANGLE + n * uDt + PI, PI2) - PI;
    float E = e < 0.8 ? M : sign(M) * PI;
    for (int k = 0; k < 12; k++) {
      float d = (E - e * sin(E) - M) / (1.0 - e * cos(E));
      E -= d;
      if (abs(d) < 1e-6) break;
    }
    float x = a * (cos(E) - e);
    float y = a * sqrt(1.0 - e * e) * sin(E);
    float cO = cos(node), sO = sin(node), cw = cos(peri), sw = sin(peri), ci = cos(inc), si = sin(inc);
    vec3 P = vec3(cO * cw - sO * sw * ci, sO * cw + cO * sw * ci, sw * si);
    vec3 Q = vec3(-cO * sw - sO * cw * ci, -sO * sw + cO * cw * ci, cw * si);
    helio = P * x + Q * y;
    rAu = length(helio);
    relKm = ((helio - uOriginHi) - uOriginLo) * uKmPerAu;
    return true;
  }

  // Brightness from an apparent magnitude m = H + 5·log10(Δ) + 2.5·log10(r).
  // The 5·log10(Δ) term is the real inverse-square law in camera distance: when zooming out,
  // points crowd into fewer pixels as Δ², and dimming each by Δ⁻² keeps the surface brightness
  // constant instead of piling up into a glowing sheet. The Sun-distance term is softened
  // (the real one is 5·log10(r) plus a phase term) so distant TNOs stay visible.
  // Phase: the IAU H–G magnitude system (Bowell et al. 1989) with the standard slope G = 0.15.
  // An asteroid seen with the Sun behind the viewer (phase angle α ≈ 0) shows its full lit face
  // and the opposition surge; seen towards the Sun it shows a thin crescent and fades by several
  // magnitudes. Returns the magnitude to add, −2.5·log10((1 − G)·Φ1 + G·Φ2), softened like the
  // Sun-distance term: at full strength (≈ 3 mag at α = 90°) most of the belt would vanish from
  // any viewpoint outside it, so it is halved and normalised to zero at α ≈ 30° (typical from Earth).
  float phaseMag(vec3 helio, vec3 relKm) {
    // Camera at the scene origin: Sun→asteroid is helio, camera→asteroid is relKm.
    float cosA = clamp(dot(normalize(helio), normalize(relKm)), -0.996, 1.0);
    float t = sqrt((1.0 - cosA) / (1.0 + cosA)); // tan(α/2)
    float phi1 = exp(-3.33 * pow(t, 0.63));
    float phi2 = exp(-1.87 * pow(t, 1.22));
    return -0.75257 * log2(max(0.85 * phi1 + 0.15 * phi2, 1e-6));
  }

  // Returns false if too faint to draw.
  bool display(out vec4 mvPos, out vec4 color, out float alpha, out float size) {
    vec3 relKm; float H; float rAu; vec3 helio;
    if (!propagate(relKm, color, H, rAu, helio)) return false;
    mvPos = modelViewMatrix * vec4(relKm, 1.0);
    float deltaAu = max(length(mvPos.xyz) / uKmPerAu, 1e-7);
    // 2.5·log10(x) = 0.75257·log2(x)
    float m = H + 0.75257 * (2.0 * log2(deltaAu) + log2(max(rAu, 1e-6))) + 0.5 * phaseMag(helio, relKm) - 0.65;
    alpha = clamp((uLimitMag - m) / 6.0, 0.0, 1.0);
    alpha *= alpha;
    // "Depth of field": when looking at something small (e.g. Earth orbit), objects far beyond
    // that scale are background and get dimmed, so the main belt doesn't fill the sky with static.
    // 0.30103·log2 = log10.
    float scaleRatio = 30.0 * uViewScaleKm / max(deltaAu * uKmPerAu, 1.0);
    alpha *= clamp(1.0 + 0.35 * 0.30103 * log2(scaleRatio), 0.0, 1.0);
    if (alpha < 0.004) return false;
    size = mix(3.2, 1.1, smoothstep(uLimitMag - 13.0, uLimitMag - 3.0, m)) * uPointScale;
    return true;
  }
`;

export const asteroidVertex = /* glsl */ `
  ${common}
  varying vec4 vColor;

  void main() {
    vec4 mvPos; vec4 color; float alpha; float size;
    if (!display(mvPos, color, alpha, size)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // outside the clip volume
      gl_PointSize = 0.0;
      return;
    }
    gl_Position = projectionMatrix * mvPos;
    gl_PointSize = size;
    vColor = vec4(color.rgb, alpha);
    #include <logdepthbuf_vertex>
  }
`;

export const asteroidFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  varying vec4 vColor;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = dot(c, c);
    if (d > 0.25) discard;
    float alpha = vColor.a * (1.0 - smoothstep(0.05, 0.25, d));
    gl_FragColor = vec4(vColor.rgb * alpha, alpha);
    #include <logdepthbuf_fragment>
  }
`;

/** Picking pass: writes (global index + 1) into RGB. */
export const asteroidPickVertex = /* glsl */ `
  ${common}
  uniform float uChunkStart;
  flat varying vec3 vId;

  void main() {
    vec4 mvPos; vec4 color; float alpha; float size;
    // Only objects that are visibly drawn can be picked.
    if (!display(mvPos, color, alpha, size) || alpha < 0.06) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 0.0;
      return;
    }
    gl_Position = projectionMatrix * mvPos;
    gl_PointSize = 7.0 * uPointScale;
    int id = int(uChunkStart + 0.5) + gl_VertexID + 1;
    vId = vec3(float(id & 255), float((id >> 8) & 255), float((id >> 16) & 255)) / 255.0;
    #include <logdepthbuf_vertex>
  }
`;

export const asteroidPickFragment = /* glsl */ `
  #include <logdepthbuf_pars_fragment>
  flat varying vec3 vId;
  void main() {
    gl_FragColor = vec4(vId, 1.0);
    #include <logdepthbuf_fragment>
  }
`;
