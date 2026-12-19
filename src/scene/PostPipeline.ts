import { HalfFloatType, LinearFilter, type Object3D, RGBFormat, UnsignedInt101111Type, type Camera, type Scene, ShaderMaterial, SRGBColorSpace, Vector2, WebGLRenderTarget, type WebGLRenderer } from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

/**
 * HDR render path: the scene is drawn into a half-float, multisampled target, so additive light
 * (1.6M asteroid points, comet tails, the Sun's glow) can sum past 1.0 instead of clipping; one
 * full-screen pass then compresses only the highlights (soft knee) and writes to the canvas.
 *
 * Colour space: the target is tagged sRGB, so three's built-in materials encode to sRGB as they
 * would for the canvas, and the custom point shaders (authored in display space) keep their look;
 * the target stores those display values unclamped. Content below the knee passes unchanged.
 *
 * Glow (optional): one object (the asteroid layer) is drawn a second time into a small target
 * (half the CSS resolution, no depth), blurred, and added before the highlight compression. From
 * far away the belt and the Trojan clouds read as faint luminous bands, as in long-exposure sky
 * images, while the points stay crisp; the caller fades it out when zoomed in.
 *
 * Falls back to rendering straight to the canvas if float colour buffers aren't supported.
 */
export class PostPipeline {
  readonly enabled: boolean;
  private readonly hdr: WebGLRenderTarget | null = null;
  private readonly output: FullScreenQuad | null = null;
  private readonly size = new Vector2();
  private readonly glowA: WebGLRenderTarget | null = null;
  private readonly glowB: WebGLRenderTarget | null = null;
  private readonly blur: FullScreenQuad | null = null;
  /** Object drawn into the glow layer, and the glow's strength (0 = off, skips the passes). */
  glowSource: Object3D | null = null;
  glowStrength = 0;
  /** Redraw the glow every n-th frame: it changes slowly, and drawing it costs a second pass over every asteroid. */
  glowEvery = 2;
  /** Layer holding depth-only copies of the bodies (see BodyView), drawn before the glow source. */
  occluderLayer = 1;
  private glowFrame = 0;
  private glowValid = false;

  /** Whether this browser can render to half-float colour buffers (checked on a scratch context). */
  static supported(): boolean {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ok = !!gl && !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return ok;
  }

  constructor(private readonly renderer: WebGLRenderer, disabled = false) {
    const ext = renderer.extensions;
    const fullFloat = ext.has('EXT_color_buffer_float');
    this.enabled = !disabled && (fullFloat || ext.has('EXT_color_buffer_half_float'));
    if (!this.enabled) return;
    renderer.getDrawingBufferSize(this.size);
    // High-density screens need less anti-aliasing; 4× MSAA on a 5-megapixel half-float target is
    // the single most expensive part of this pass.
    const samples = renderer.getPixelRatio() >= 2 ? 2 : 4;
    // R11F_G11F_B10F (4 bytes/pixel, no alpha) halves the blending bandwidth of RGBA16F, which
    // matters with 1.6M additive points; it needs EXT_color_buffer_float to be renderable.
    this.hdr = fullFloat
      ? new WebGLRenderTarget(this.size.x, this.size.y, { type: UnsignedInt101111Type, format: RGBFormat, samples, depthBuffer: true })
      : new WebGLRenderTarget(this.size.x, this.size.y, { type: HalfFloatType, samples, depthBuffer: true });
    this.hdr.texture.colorSpace = SRGBColorSpace;
    // three.js renders built-in materials into off-screen targets in *linear* space and only
    // honours the target's colour space for XR targets (WebGLPrograms: outputColorSpace). Without
    // this flag, every lit, textured body came out darker and harsher than on the canvas. The flag
    // otherwise only affects tone mapping (off here) and sRGB *byte* formats (not used).
    // Re-check on three.js upgrades (r187: three.module.js, getProgram parameters).
    (this.hdr as WebGLRenderTarget & { isXRRenderTarget: boolean }).isXRRenderTarget = true;

    const [gw, gh] = this.glowSize();
    const glowOpts = { type: fullFloat ? UnsignedInt101111Type : HalfFloatType, format: fullFloat ? RGBFormat : undefined, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter };
    // glowA also gets a depth buffer: the planets and moons are drawn into it first (depth only),
    // so asteroids behind them don't glow through.
    this.glowA = new WebGLRenderTarget(gw, gh, { ...glowOpts, depthBuffer: true });
    this.glowB = new WebGLRenderTarget(gw, gh, glowOpts);
    this.glowA.texture.colorSpace = this.glowB.texture.colorSpace = SRGBColorSpace;
    this.blur = new FullScreenQuad(
      new ShaderMaterial({
        uniforms: { tSrc: { value: null }, uDir: { value: new Vector2() } },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
        `,
        // 9-tap Gaussian (σ ≈ 2.5 texels) using linear filtering: 5 fetches.
        fragmentShader: /* glsl */ `
          uniform sampler2D tSrc;
          uniform vec2 uDir; // texel step along the blur axis
          varying vec2 vUv;
          void main() {
            vec3 c = texture2D(tSrc, vUv).rgb * 0.2270270;
            c += texture2D(tSrc, vUv + uDir * 1.3846154).rgb * 0.3162162;
            c += texture2D(tSrc, vUv - uDir * 1.3846154).rgb * 0.3162162;
            c += texture2D(tSrc, vUv + uDir * 3.2307692).rgb * 0.0702703;
            c += texture2D(tSrc, vUv - uDir * 3.2307692).rgb * 0.0702703;
            gl_FragColor = vec4(c, 1.0);
          }
        `,
        depthTest: false,
        depthWrite: false,
      }),
    );

    this.output = new FullScreenQuad(
      new ShaderMaterial({
        uniforms: { tScene: { value: this.hdr.texture }, tGlow: { value: this.glowA.texture }, uGlow: { value: 0 }, uKnee: { value: 0.8 } },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D tScene;
          uniform sampler2D tGlow;
          uniform float uGlow;
          uniform float uKnee;
          varying vec2 vUv;
          void main() {
            vec3 c = max(texture2D(tScene, vUv).rgb, 0.0);
            if (uGlow > 0.0) c += texture2D(tGlow, vUv).rgb * uGlow;
            // Soft knee on the brightest channel (keeps hue): linear up to the knee, then an
            // exponential approach to 1.0, so dense clouds of points shade off instead of clipping.
            float m = max(c.r, max(c.g, c.b));
            if (m > uKnee) {
              float w = 1.0 - uKnee;
              float mm = uKnee + w * (1.0 - exp(-(m - uKnee) / w));
              c *= mm / m;
            }
            gl_FragColor = vec4(c, 1.0);
          }
        `,
        depthTest: false,
        depthWrite: false,
      }),
    );
  }

  /** Glow buffer size: half the CSS resolution, whatever the device pixel ratio. */
  private glowSize(): [number, number] {
    const el = this.renderer.domElement;
    return [Math.max(1, Math.round(el.clientWidth / 2) || 1), Math.max(1, Math.round(el.clientHeight / 2) || 1)];
  }

  setSize(): void {
    if (!this.hdr) return;
    this.renderer.getDrawingBufferSize(this.size);
    this.hdr.setSize(this.size.x, this.size.y);
    const [gw, gh] = this.glowSize();
    this.glowA?.setSize(gw, gh);
    this.glowB?.setSize(gw, gh);
  }

  /** Draw the occluders' depth and the glow source into glowA, then blur A→B→A (horizontal, vertical) twice. */
  private renderGlow(scene: Scene, camera: Camera): void {
    const { renderer, glowA, glowB, blur, glowSource } = this;
    if (!glowA || !glowB || !blur || !glowSource) return;
    renderer.setRenderTarget(glowA);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    const mask = camera.layers.mask;
    camera.layers.set(this.occluderLayer);
    renderer.render(scene, camera);
    camera.layers.mask = mask;
    renderer.render(glowSource, camera);
    renderer.autoClear = autoClear;
    const mat = blur.material as ShaderMaterial;
    for (let pass = 0; pass < 2; pass++) {
      for (const [src, dst, dx, dy] of [[glowA, glowB, 1, 0], [glowB, glowA, 0, 1]] as const) {
        mat.uniforms.tSrc.value = src.texture;
        mat.uniforms.uDir.value.set(dx / src.width, dy / src.height);
        renderer.setRenderTarget(dst);
        blur.render(renderer);
      }
    }
  }

  render(scene: Scene, camera: Camera): void {
    if (!this.hdr || !this.output) {
      this.renderer.render(scene, camera);
      return;
    }
    const glow = this.glowSource?.visible ? this.glowStrength : 0;
    if (glow > 0.001) {
      if (!this.glowValid || ++this.glowFrame >= this.glowEvery) {
        this.renderGlow(scene, camera);
        this.glowFrame = 0;
        this.glowValid = true;
      }
    } else this.glowValid = false;
    (this.output.material as ShaderMaterial).uniforms.uGlow.value = glow > 0.001 ? glow : 0;
    this.renderer.setRenderTarget(this.hdr);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.output.render(this.renderer);
  }
}
