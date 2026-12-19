import { HalfFloatType, RGBFormat, UnsignedInt101111Type, type Camera, type Scene, ShaderMaterial, SRGBColorSpace, Vector2, WebGLRenderTarget, type WebGLRenderer } from 'three';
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
 * Falls back to rendering straight to the canvas if float colour buffers aren't supported.
 */
export class PostPipeline {
  readonly enabled: boolean;
  private readonly hdr: WebGLRenderTarget | null = null;
  private readonly output: FullScreenQuad | null = null;
  private readonly size = new Vector2();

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
    this.output = new FullScreenQuad(
      new ShaderMaterial({
        uniforms: { tScene: { value: this.hdr.texture }, uKnee: { value: 0.8 } },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D tScene;
          uniform float uKnee;
          varying vec2 vUv;
          void main() {
            vec3 c = max(texture2D(tScene, vUv).rgb, 0.0);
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

  setSize(): void {
    if (!this.hdr) return;
    this.renderer.getDrawingBufferSize(this.size);
    this.hdr.setSize(this.size.x, this.size.y);
  }

  render(scene: Scene, camera: Camera): void {
    if (!this.hdr || !this.output) {
      this.renderer.render(scene, camera);
      return;
    }
    this.renderer.setRenderTarget(this.hdr);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.output.render(this.renderer);
  }
}
