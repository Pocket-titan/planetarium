import type { WebGLRenderer } from 'three';

/**
 * Frame-time benchmark, enabled with `?bench` (optionally `?bench=<delay s>`, default 20, so all
 * asteroid chunks have loaded). Measures GPU time per frame with EXT_disjoint_timer_query_webgl2
 * when the browser offers it, else CPU time to gl.finish(). After 300 frames it logs the mean,
 * median and 90th percentile and stores them in `window.__bench`.
 */
export class FrameBench {
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly startAt: number;
  private readonly pending: WebGLQuery[] = [];
  private readonly samples: number[] = [];
  private query: WebGLQuery | null = null;
  private t0 = 0;
  private done = false;

  constructor(renderer: WebGLRenderer, delayS: number) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.startAt = performance.now() + delayS * 1000;
  }

  private get active(): boolean {
    return !this.done && performance.now() > this.startAt;
  }

  begin(): void {
    if (!this.active) return;
    if (this.ext) {
      this.query = this.gl.createQuery()!;
      this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, this.query);
    } else {
      this.gl.finish();
      this.t0 = performance.now();
    }
  }

  end(): void {
    if (!this.active) return;
    const gl = this.gl;
    if (this.ext && this.query) {
      gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      this.pending.push(this.query);
      this.query = null;
      while (this.pending.length && gl.getQueryParameter(this.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = this.pending.shift()!;
        if (!gl.getParameter(this.ext.GPU_DISJOINT_EXT)) this.samples.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
    } else {
      gl.finish();
      this.samples.push(performance.now() - this.t0);
    }
    if (this.samples.length >= 300) {
      this.done = true;
      const s = [...this.samples].sort((a, b) => a - b);
      const mean = s.reduce((a, b) => a + b, 0) / s.length;
      const result = { method: this.ext ? 'gpu-timer' : 'finish', mean, median: s[s.length >> 1], p90: s[Math.floor(s.length * 0.9)] };
      (window as unknown as { __bench: unknown }).__bench = result;
      console.log('[bench]', JSON.stringify(result));
    }
  }
}
