// Ambient declarations so the TS language server doesn't complain about
// three/webgpu and three/tsl which ship as plain JS in three@0.184.

declare module "three/webgpu" {
  // Re-export everything from three so existing THREE.* types still resolve
  export * from "three";

  export class WebGPURenderer {
    constructor(parameters?: {
      canvas?: HTMLCanvasElement;
      antialias?: boolean;
      [key: string]: unknown;
    });
    init(): Promise<void>;
    setSize(width: number, height: number): void;
    setPixelRatio(value: number): void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    render(scene: any, camera: any): void;
    shadowMap: { enabled: boolean };
    getPixelRatio(): number;
    getMaxAnisotropy(): number;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    getSize(target: any): any;
    dispose(): void;
  }

  // Node-based materials for WebGPU (TSL)
  export class MeshBasicNodeMaterial {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
    constructor(params?: Record<string, unknown>);
  }

  export class MeshStandardNodeMaterial {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any;
    constructor(params?: Record<string, unknown>);
    roughness: number;
    metalness: number;
    wireframe: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    colorNode: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    normalNode: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    roughnessNode: any;
    dispose(): void;
  }

  /** WebGPU-native post-processing pipeline (renamed from PostProcessing in r183). */
  export class RenderPipeline {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    outputNode: any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    constructor(renderer: any, outputNode?: any);
    render(): void;
    dispose(): void;
  }
}

declare module "three/tsl" {
  // TSL node constructors and built-ins
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function vec2(...args: any[]): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function vec3(...args: any[]): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function vec4(...args: any[]): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function float(v: number): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function max(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function min(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function mix(a: any, b: any, t: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function normalize(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function dot(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function floor(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function fract(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function sin(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function cos(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function clamp(v: any, min: any, max: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function pow(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function exp(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function add(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function sub(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function mul(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function length(v: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function uniform(value: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function Fn(fn: (...args: any[]) => any): (...args: any[]) => any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function Loop(count: any, fn: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function If(condition: any, thenFn: any, elseFn?: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function texture(tex: any, uv?: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function uv(index?: number): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const positionLocal: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const positionWorld: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const normalWorld: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const cameraPosition: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export const time: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function fog(color: any, factor: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function distance(a: any, b: any): any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  export function smoothstep(edge0: any, edge1: any, x: any): any;
}
