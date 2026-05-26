import * as THREE from "three";
import { RenderPipeline } from "three/webgpu";
import { Fn, uniform, floor, vec4 } from "three/tsl";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — PixelationPassNode ships as plain JS; no bundled .d.ts yet
import { pixelationPass } from "three/examples/jsm/tsl/display/PixelationPassNode.js";
import { StyleShaderService } from "./style-shader.service";

/**
 * WebGPU-native stylized post-processing pipeline (TSL / RenderPipeline).
 *
 * Replaces the old EffectComposer + ShaderPass stack that used ShaderMaterial /
 * RawShaderMaterial, both incompatible with WebGPURenderer.
 *
 * Effects:
 *   • Pixelation  — PixelationPassNode renders scene at 1/pixelSize resolution
 *                   with NearestFilter, giving chunky PSX-style pixels.
 *   • Ink edges   — depth + normal discontinuities darkened (no ShaderMaterial).
 *   • Posterize   — RGB quantised to `colorLevels` bands via a TSL Fn node.
 */
export class StylePipeline {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private pipeline!: RenderPipeline;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private pixelPass!: any;

  // Updatable uniform nodes
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private uNormalEdge!: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private uDepthEdge!: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private uColorLevels!: any;

  /** Last known renderer size — required when pixelSize changes mid-session. */
  private lastW = 0;
  private lastH = 0;
  private lastPixelSize = 0;

  constructor(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private readonly renderer: THREE.WebGLRenderer | any,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.PerspectiveCamera,
    private readonly style: StyleShaderService,
  ) {
    this.build();
  }

  private build(): void {
    const strength = this.style.outlineStrength();
    // Map the 0-100 outlineStrength signal to the 0-1 scale PixelationPassNode expects.
    this.uNormalEdge = uniform(strength * 0.012);
    this.uDepthEdge = uniform(strength * 0.016);
    this.uColorLevels = uniform(this.style.colorLevels());
    this.lastPixelSize = this.style.pixelSize();

    // PixelationPassNode renders the scene at 1/pixelSize resolution (NearestFilter)
    // and detects edges using depth + view-space normals — pure TSL, no ShaderMaterial.
    this.pixelPass = pixelationPass(
      this.scene,
      this.camera,
      this.lastPixelSize, // number: drives the render-target resolution in setSize()
      this.uNormalEdge, // uniform node: normal discontinuity edge strength
      this.uDepthEdge, // uniform node: depth discontinuity edge strength
    );

    // Posterization layer: quantise each colour channel to N discrete bands.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const posterize = Fn(([texel, bands]: [any, any]) =>
      vec4(floor(texel.rgb.mul(bands)).div(bands), texel.a),
    );

    this.pipeline = new RenderPipeline(this.renderer);
    this.pipeline.outputNode = posterize(this.pixelPass, this.uColorLevels);
  }

  /** Push the latest service values into shader uniforms — call every frame. */
  syncUniforms(): void {
    const strength = this.style.outlineStrength();
    this.uNormalEdge.value = strength * 0.012;
    this.uDepthEdge.value = strength * 0.016;
    this.uColorLevels.value = this.style.colorLevels();

    // pixelSize changes require re-computing the internal render-target resolution.
    const ps = this.style.pixelSize();
    if (ps !== this.lastPixelSize && this.lastW > 0) {
      this.lastPixelSize = ps;
      this.pixelPass.pixelSize = ps;
      this.pixelPass.setSize(this.lastW, this.lastH);
    }
  }

  setSize(w: number, h: number): void {
    const W = Math.max(1, Math.floor(w));
    const H = Math.max(1, Math.floor(h));
    this.lastW = W;
    this.lastH = H;
    this.pixelPass.setSize(W, H);
  }

  render(): void {
    this.syncUniforms();
    this.pipeline.render();
  }

  dispose(): void {
    this.pipeline.dispose();
  }
}
