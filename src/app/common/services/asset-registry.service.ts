import { Injectable, signal } from "@angular/core";
import { GameTexture } from "../models/texture.model";
import { GameObject } from "../models/game-object.model";
import { GENERATED_MODEL_OBJECTS } from "../models/generated-model-objects";

@Injectable({ providedIn: "root" })
export class AssetRegistryService {
  readonly textures = signal<GameTexture[]>([
    {
      id: "tex-ground034",
      name: "Ground 034",
      color: "#8a7355",
      url: "/textures/Ground034_1K-JPG/Ground034_1K-JPG_Color.jpg",
      normalUrl: "/textures/Ground034_1K-JPG/Ground034_1K-JPG_NormalGL.jpg",
      roughnessUrl: "/textures/Ground034_1K-JPG/Ground034_1K-JPG_Roughness.jpg",
    },
    { id: "tex-grass", name: "Grass", color: "#4caf50" },
    { id: "tex-dirt", name: "Dirt", color: "#795548", editorGenerated: true },
    { id: "tex-stone", name: "Stone", color: "#9e9e9e", editorGenerated: true },
  ]);

  readonly objects = signal<GameObject[]>([
    // Static / Dummy
    {
      id: "obj-cube",
      name: "Cube",
      type: "cube",
      kind: "mesh",
      category: "static",
      subcategory: "dummy",
      defaultColor: "#ff6600",
    },
    {
      id: "obj-sphere",
      name: "Sphere",
      type: "sphere",
      kind: "mesh",
      category: "static",
      subcategory: "dummy",
      defaultColor: "#6688ff",
    },

    // Particles
    {
      id: "obj-particle-basic",
      name: "Basic Particles",
      type: "particle-basic",
      kind: "particle",
      category: "particle",
      subcategory: "sparks",
      defaultColor: "#ffd166",
    },

    // Lights
    {
      id: "obj-light-point",
      name: "Point Light",
      type: "light-point",
      kind: "light",
      category: "light",
      subcategory: "omni",
      defaultColor: "#ffffff",
    },
    {
      id: "obj-light-directional",
      name: "Directional Light",
      type: "light-directional",
      kind: "light",
      category: "light",
      subcategory: "directional",
      defaultColor: "#fff4d6",
    },
    ...GENERATED_MODEL_OBJECTS,
  ]);

  addTexture(texture: GameTexture): void {
    this.textures.update((list) => [...list, texture]);
  }

  removeTexture(id: string): void {
    this.textures.update((list) => list.filter((t) => t.id !== id));
  }

  addObject(obj: GameObject): void {
    this.objects.update((list) => [...list, obj]);
  }

  removeObject(id: string): void {
    this.objects.update((list) => list.filter((o) => o.id !== id));
  }
}
