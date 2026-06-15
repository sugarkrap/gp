import * as THREE from "three";
import type { PropWaterZone, WaterZoneShape } from "../../../../common/models/water-zone.model";

interface ZoneEntry {
  /** Parent group — position, rotationY, and XZ scale applied here. */
  group: THREE.Group;
  /** Transparent fill plane. */
  plane: THREE.Mesh;
  /** Outline edge lines. */
  border: THREE.LineSegments;
  /** Small centre sphere used for raycasting. */
  marker: THREE.Mesh;
  /** Currently rendered shape — used to detect changes needing a geometry swap. */
  shape: WaterZoneShape;
}

/**
 * Pickable water-zone plane overlays for the prop-water-zones tool.
 *
 * Each zone is rendered as a semi-transparent horizontal surface with an
 * outline and a centre marker sphere. The group is added to propModelRef so
 * all positions are model-local.
 */
export class WaterZoneOverlay {
  readonly group = new THREE.Group();

  private readonly entries = new Map<string, ZoneEntry>();
  private hoveredId: string | null = null;
  private selectedId: string | null = null;

  private static readonly COLOR_BASE     = 0x3399ff;
  private static readonly COLOR_HOVER    = 0x66bbff;
  private static readonly COLOR_SELECTED = 0xff7700;

  // ── Shared static geometries ─────────────────────────────────────────────

  /** Unit rectangle in XZ (PlaneGeometry 1×1, rotated flat). */
  private static readonly RECT_GEO = (() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    return g;
  })();
  private static readonly RECT_BORDER_GEO = new THREE.EdgesGeometry(
    WaterZoneOverlay.RECT_GEO,
  );

  /** Unit circle in XZ (radius 0.5, 48 segments, rotated flat). */
  private static readonly CIRCLE_GEO = (() => {
    const g = new THREE.CircleGeometry(0.5, 48);
    g.rotateX(-Math.PI / 2);
    return g;
  })();
  private static readonly CIRCLE_BORDER_GEO = new THREE.EdgesGeometry(
    WaterZoneOverlay.CIRCLE_GEO,
  );

  private static readonly MARKER_GEO = new THREE.SphereGeometry(0.07, 8, 5);

  constructor() {
    this.group.renderOrder = 997;
  }

  setMarkers(zones: ReadonlyArray<PropWaterZone>): void {
    const seen = new Set<string>();
    for (const zone of zones) {
      seen.add(zone.id);
      const shape: WaterZoneShape = zone.shape ?? 'rectangle';
      let entry = this.entries.get(zone.id);

      if (!entry) {
        entry = this._createEntry(zone.id, shape);
        this.entries.set(zone.id, entry);
        this.group.add(entry.group);
      } else if (entry.shape !== shape) {
        // Shape changed — swap plane + border geometry.
        this._swapShape(entry, shape);
      }

      entry.group.position.set(zone.position[0], zone.position[1], zone.position[2]);
      entry.group.rotation.set(0, zone.rotation, 0);
      entry.group.scale.set(zone.size[0], 1, zone.size[1]);

      const planeMat = entry.plane.material as THREE.MeshBasicMaterial;
      planeMat.opacity = zone.enabled ? 0.2 : 0.06;
      this.recolor(entry, zone.id);
    }

    for (const [id, entry] of [...this.entries]) {
      if (seen.has(id)) continue;
      this.group.remove(entry.group);
      this._disposeEntry(entry);
      this.entries.delete(id);
    }
  }

  pick(raycaster: THREE.Raycaster): string | null {
    const markers = [...this.entries.values()].map((e) => e.marker);
    const hit = raycaster.intersectObjects(markers, false)[0];
    return hit ? ((hit.object.userData["zoneId"] as string) ?? null) : null;
  }

  setHover(id: string | null): void {
    if (id === this.hoveredId) return;
    const prev = this.hoveredId;
    this.hoveredId = id;
    if (prev) this.recolorById(prev);
    if (id) this.recolorById(id);
  }

  setSelected(id: string | null): void {
    if (id === this.selectedId) return;
    const prev = this.selectedId;
    this.selectedId = id;
    if (prev) this.recolorById(prev);
    if (id) this.recolorById(id);
  }

  setVisible(id: string, visible: boolean): void {
    const entry = this.entries.get(id);
    if (entry) entry.group.visible = visible;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const entry of this.entries.values()) this._disposeEntry(entry);
    this.entries.clear();
  }

  // ── Private helpers ───────────────────────────────────────────────────────

  private _geoForShape(shape: WaterZoneShape): THREE.BufferGeometry {
    return shape === 'circle'
      ? WaterZoneOverlay.CIRCLE_GEO
      : WaterZoneOverlay.RECT_GEO;
  }

  private _borderGeoForShape(shape: WaterZoneShape): THREE.BufferGeometry {
    return shape === 'circle'
      ? WaterZoneOverlay.CIRCLE_BORDER_GEO
      : WaterZoneOverlay.RECT_BORDER_GEO;
  }

  private _createEntry(id: string, shape: WaterZoneShape): ZoneEntry {
    const planeMat = new THREE.MeshBasicMaterial({
      color: WaterZoneOverlay.COLOR_BASE,
      transparent: true,
      opacity: 0.2,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    const plane = new THREE.Mesh(this._geoForShape(shape), planeMat);
    plane.renderOrder = 998;

    const borderMat = new THREE.LineBasicMaterial({
      color: WaterZoneOverlay.COLOR_BASE,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const border = new THREE.LineSegments(this._borderGeoForShape(shape), borderMat);
    border.renderOrder = 999;

    const markerMat = new THREE.MeshBasicMaterial({
      color: WaterZoneOverlay.COLOR_BASE,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const marker = new THREE.Mesh(WaterZoneOverlay.MARKER_GEO, markerMat);
    marker.renderOrder = 1000;
    marker.userData["zoneId"] = id;

    const group = new THREE.Group();
    group.add(plane, border, marker);

    return { group, plane, border, marker, shape };
  }

  private _swapShape(entry: ZoneEntry, shape: WaterZoneShape): void {
    // Remove old plane + border, replace with new geometry (same materials).
    entry.group.remove(entry.plane, entry.border);
    const planeMat = entry.plane.material as THREE.Material;
    const borderMat = entry.border.material as THREE.Material;

    const plane = new THREE.Mesh(this._geoForShape(shape), planeMat);
    plane.renderOrder = 998;
    const border = new THREE.LineSegments(this._borderGeoForShape(shape), borderMat);
    border.renderOrder = 999;

    entry.group.add(plane, border);
    entry.plane = plane;
    entry.border = border;
    entry.shape = shape;
  }

  private _disposeEntry(entry: ZoneEntry): void {
    (entry.plane.material as THREE.Material).dispose();
    (entry.border.material as THREE.Material).dispose();
    (entry.marker.material as THREE.Material).dispose();
  }

  private recolorById(id: string): void {
    const entry = this.entries.get(id);
    if (entry) this.recolor(entry, id);
  }

  private recolor(entry: ZoneEntry, id: string): void {
    const color =
      id === this.selectedId
        ? WaterZoneOverlay.COLOR_SELECTED
        : id === this.hoveredId
          ? WaterZoneOverlay.COLOR_HOVER
          : WaterZoneOverlay.COLOR_BASE;
    (entry.plane.material as THREE.MeshBasicMaterial).color.setHex(color);
    (entry.border.material as THREE.LineBasicMaterial).color.setHex(color);
    (entry.marker.material as THREE.MeshBasicMaterial).color.setHex(color);
  }
}
