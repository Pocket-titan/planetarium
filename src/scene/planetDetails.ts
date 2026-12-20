import {
  AdditiveBlending,
  Color,
  type Camera,
  FrontSide,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  type Object3D,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  Vector3,
} from 'three';
import type { BodyId } from '../ephemeris/bodies';
import { IceGiant } from './iceGiantShader';

/**
 * Close-up details for a few bodies, all driven by one shared "lighting" state that BodyView
 * updates every frame (direction to the Sun, the body's centre and pole):
 * - Earth: city lights on the night side, a cloud layer, a blue atmosphere rim.
 * - Venus, Mars, Titan: atmosphere rims in their own colours (thick, thin, hazy orange).
 * - Saturn, Uranus, Neptune: the planet's shadow on its rings, and the rings' shadow on the planet.
 * - Uranus, Neptune: the whole disc is procedural (iceGiantShader.ts): bands, Uranus's polar cap,
 *   Neptune's dark spot, and bright clouds that drift with each latitude's wind.
 * The extra textures (Earth night and clouds, ~1 MB) load only once Earth is 24 px across.
 */

export interface Lighting {
  /** Unit vector from the body towards the Sun (world). */
  sunDir: Vector3;
  /** Body centre in scene space (camera-relative world). */
  center: Vector3;
  /** Body's north pole (world). */
  north: Vector3;
}

const ATMOSPHERES: Partial<Record<BodyId, { color: string; scale: number; strength: number; power: number }>> = {
  uranus: { color: '#9fe0ea', scale: 1.02, strength: 0.5, power: 3.0 },
  neptune: { color: '#6f9cf0', scale: 1.02, strength: 0.55, power: 3.0 },
  earth: { color: '#5d9bff', scale: 1.025, strength: 1.25, power: 2.6 },
  venus: { color: '#f2dcaa', scale: 1.03, strength: 0.9, power: 2.0 },
  mars: { color: '#e0a080', scale: 1.012, strength: 0.45, power: 3.5 },
  titan: { color: '#e8a040', scale: 1.12, strength: 1.0, power: 1.8 },
};

const _view = new Matrix4();

/** Per-frame view-space values for shader uniforms (computed in onBeforeRender, when the camera is final). */
function viewSpace(camera: Camera, light: Lighting, out: { center: Vector3; sun: Vector3; north: Vector3 }): void {
  _view.copy(camera.matrixWorldInverse);
  out.center.copy(light.center).applyMatrix4(_view);
  out.sun.copy(light.sunDir).transformDirection(_view);
  out.north.copy(light.north).transformDirection(_view);
}

export class PlanetDetails {
  private readonly view = { center: new Vector3(), sun: new Vector3(), north: new Vector3() };
  private loadExtras: (() => void) | null = null;
  private readonly giant: IceGiant | null = null;
  /** Called with Earth's cloud material once it exists (to add eclipse shadows to it). */
  onCloudMaterial: ((m: MeshStandardMaterial) => void) | null = null;

  constructor(
    readonly id: BodyId,
    private readonly radiusKm: number,
    private readonly surface: Mesh<SphereGeometry, MeshStandardMaterial>,
    private readonly oriented: Object3D,
    private readonly light: Lighting,
    base: string,
    rings: { mesh: Mesh; innerKm: number; outerKm: number } | null,
  ) {
    const atm = ATMOSPHERES[id];
    if (atm) this.addAtmosphere(atm);
    if (id === 'earth') this.loadExtras = () => this.addEarthExtras(base);
    if (id === 'uranus' || id === 'neptune') this.giant = new IceGiant(id, radiusKm, surface.material); // before the ring shadows, which wrap it
    if (rings) this.addRingShadows(rings);
    surface.material.customProgramCacheKey = () => `planet-${id}`; // each body's patched shader is its own program
  }

  /** Call every frame with the body's on-screen radius and days since J2000: loads Earth's extra textures when close. */
  update(pixelRadius: number, days: number): void {
    this.giant?.update(days);
    if (this.loadExtras && pixelRadius > 24) {
      const load = this.loadExtras;
      this.loadExtras = null;
      load();
    }
  }

  /** Keep the shared view-space lighting current for whichever of our meshes renders first. */
  private hook(mesh: Mesh, apply: () => void): void {
    mesh.onBeforeRender = (_r, _s, camera) => {
      viewSpace(camera, this.light, this.view);
      apply();
    };
  }

  private addAtmosphere(a: { color: string; scale: number; strength: number; power: number }): void {
    const c = new Color(a.color);
    const material = new ShaderMaterial({
      uniforms: {
        uColor: { value: new Vector3(c.r, c.g, c.b) },
        uSun: { value: this.view.sun },
        uStrength: { value: a.strength },
        uPower: { value: a.power },
      },
      vertexShader: /* glsl */ `
        #include <common>
        #include <logdepthbuf_pars_vertex>
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = mv.xyz;
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mv;
          #include <logdepthbuf_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <logdepthbuf_pars_fragment>
        uniform vec3 uColor;
        uniform vec3 uSun;
        uniform float uStrength;
        uniform float uPower;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          #include <logdepthbuf_fragment>
          vec3 n = normalize(vNormal);
          float rim = pow(1.0 - max(dot(n, normalize(-vViewPos)), 0.0), uPower);
          // Lit where the Sun shines, with a little scattering past the terminator.
          float day = smoothstep(-0.3, 0.4, dot(n, uSun));
          float a = rim * day * uStrength;
          gl_FragColor = vec4(uColor * a, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      side: FrontSide,
    });
    const mesh = new Mesh(new SphereGeometry(this.radiusKm * a.scale, 96, 48), material);
    mesh.renderOrder = 1;
    this.hook(mesh, () => {});
    this.oriented.add(mesh);
  }

  private addEarthExtras(base: string): void {
    const loader = new TextureLoader();
    const material = this.surface.material;
    const sun = { value: this.view.sun };
    // Night lights: the emissive map, faded in across the terminator.
    loader.load(`${base}textures/earth_night.jpg`, (tex) => {
      tex.colorSpace = SRGBColorSpace;
      material.emissiveMap = tex;
      material.emissive.set('#ffd9a0');
      material.emissiveIntensity = 3.2;
      const prev = material.onBeforeCompile;
      material.onBeforeCompile = (shader, renderer) => {
        prev.call(material, shader, renderer);
        shader.uniforms.uSunView = sun;
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uSunView;')
          .replace(
            '#include <emissivemap_fragment>',
            '#include <emissivemap_fragment>\n  totalEmissiveRadiance *= 1.0 - smoothstep(-0.15, 0.05, dot(normalize(normal), uSunView));',
          );
      };
      material.needsUpdate = true;
    });
    this.hook(this.surface, () => {});
    // Clouds: a slightly larger sphere, white with the cloud map as alpha, lit like the surface.
    loader.load(`${base}textures/earth_clouds.jpg`, (tex: Texture) => {
      const clouds = new Mesh(
        new SphereGeometry(this.radiusKm * 1.006, 96, 48),
        new MeshStandardMaterial({ color: new Color(0.7, 0.7, 0.7), alphaMap: tex, opacity: 0.8, transparent: true, depthWrite: false, roughness: 1, metalness: 0 }),
      );
      clouds.renderOrder = 1;
      this.onCloudMaterial?.(clouds.material);
      this.oriented.add(clouds);
    });
  }

  /**
   * Saturn's shadow on the rings: a ring point is dark if the ray from it towards the Sun passes
   * through the planet. The rings' shadow on Saturn: from each surface point, follow the ray to the
   * Sun to the ring plane and dim by the ring opacity there.
   */
  private addRingShadows(rings: { mesh: Mesh; innerKm: number; outerKm: number }): void {
    const v = this.view;
    const ringMat = rings.mesh.material as MeshStandardMaterial;
    const bands = ringMat.map;
    ringMat.onBeforeCompile = (shader) => {
      shader.uniforms.uCenterView = { value: v.center };
      shader.uniforms.uSunView = { value: v.sun };
      shader.uniforms.uPlanetR = { value: this.radiusKm };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uCenterView;\nuniform vec3 uSunView;\nuniform float uPlanetR;')
        .replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
  {
    vec3 oc = -vViewPosition - uCenterView;
    float b = dot(oc, uSunView);
    float perp = sqrt(max(dot(oc, oc) - b * b, 0.0));
    float shadow = b < 0.0 ? 1.0 - smoothstep(uPlanetR * 0.97, uPlanetR, perp) : 0.0;
    gl_FragColor.rgb *= 1.0 - 0.92 * shadow;
  }`,
        );
    };
    ringMat.needsUpdate = true;
    this.hook(rings.mesh, () => {});

    const planetMat = this.surface.material;
    const prev = planetMat.onBeforeCompile;
    planetMat.onBeforeCompile = (shader, renderer) => {
      prev.call(planetMat, shader, renderer);
      shader.uniforms.uCenterView = { value: v.center };
      shader.uniforms.uSunView = { value: v.sun };
      shader.uniforms.uNorthView = { value: v.north };
      shader.uniforms.uRingInner = { value: rings.innerKm };
      shader.uniforms.uRingOuter = { value: rings.outerKm };
      shader.uniforms.tRingBands = { value: bands };
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nuniform vec3 uCenterView;\nuniform vec3 uSunView;\nuniform vec3 uNorthView;\nuniform float uRingInner;\nuniform float uRingOuter;\nuniform sampler2D tRingBands;',
        )
        .replace(
          '#include <opaque_fragment>',
          `#include <opaque_fragment>
  {
    vec3 p = -vViewPosition;
    float denom = dot(uSunView, uNorthView);
    if (abs(denom) > 1e-4) {
      float t = dot(uCenterView - p, uNorthView) / denom;
      if (t > 0.0) {
        float r = length(p + uSunView * t - uCenterView);
        float f = (r - uRingInner) / (uRingOuter - uRingInner);
        if (f > 0.0 && f < 1.0) gl_FragColor.rgb *= 1.0 - 0.8 * texture2D(tRingBands, vec2(f, 0.5)).a;
      }
    }
  }`,
        );
    };
    planetMat.needsUpdate = true;
    this.hook(this.surface, () => {});
  }
}

/** Bodies that get a PlanetDetails. */
export function hasDetails(id: BodyId, rings: boolean): boolean {
  return rings || id in ATMOSPHERES;
}
