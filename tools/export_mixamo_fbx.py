#!/usr/bin/env python3
"""
Load a character GLTF + a prop animation JSON and export a Mixamo-compatible FBX.

Usage (via Blender):
  blender --background --python export_mixamo_fbx.py -- \
    --model  path/to/model.gltf \
    --anim   path/to/animation.json \
    --map    path/to/bonemap.json \
    --out    path/to/output.fbx

bone-map JSON: { "OriginalBoneName": "mixamorig:MixamoName", ... }
animation JSON: PropAnimation shape (id, name, objectId, duration, tracks[]).
"""

import sys
import os
import json
import argparse
import bpy  # type: ignore

FPS = 30


def parse_args() -> argparse.Namespace:
    try:
        sep = sys.argv.index("--")
        raw = sys.argv[sep + 1:]
    except ValueError:
        raw = []
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--anim", required=True)
    p.add_argument("--map", required=True)
    p.add_argument("--out", required=True)
    return p.parse_args(raw)


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    # Also purge orphan data so the scene is truly clean.
    bpy.ops.outliner.orphans_purge(do_recursive=True)


def import_gltf(path: str) -> None:
    bpy.ops.import_scene.gltf(filepath=path)


def find_armature():
    for obj in bpy.data.objects:
        if obj.type == "ARMATURE":
            return obj
    return None


def rename_bones(armature, bone_map: dict) -> None:
    """Rename rig bones in OBJECT mode (no EDIT mode needed for data.bones)."""
    for bone in armature.data.bones:
        new_name = bone_map.get(bone.name)
        if new_name:
            bone.name = new_name


def build_action(armature, anim_data: dict, bone_map: dict, fps: int):
    """
    Create a Blender action from the prop-animation track data.

    Quaternion convention: Three.js / glTF stores [x, y, z, w]; Blender
    rotation_quaternion is (w, x, y, z).  Positions and scales are identical.
    """
    action = bpy.data.actions.new(name=anim_data.get("name", "PropAnim"))
    armature.animation_data_create()
    armature.animation_data.action = action

    for track in anim_data.get("tracks", []):
        original_bone: str = track["bone"]
        keyframes = track.get("keyframes", [])
        if not keyframes:
            continue

        # After rename, look up the new name (or keep original if not in map).
        bone_name = bone_map.get(original_bone, original_bone)
        pose_bone = armature.pose.bones.get(bone_name)
        if not pose_bone:
            print(
                f"[export_mixamo_fbx] Warning: bone '{bone_name}' not in armature, skipping.",
                file=sys.stderr,
            )
            continue

        pose_bone.rotation_mode = "QUATERNION"

        for kf in keyframes:
            frame = round(kf["time"] * fps)

            quat = kf.get("quaternion")
            if quat is not None:
                x, y, z, w = quat
                pose_bone.rotation_quaternion = (w, x, y, z)
                pose_bone.keyframe_insert(data_path="rotation_quaternion", frame=frame)

            pos = kf.get("position")
            if pos is not None:
                pose_bone.location = tuple(pos)
                pose_bone.keyframe_insert(data_path="location", frame=frame)

            scale = kf.get("scale")
            if scale is not None:
                pose_bone.scale = tuple(scale)
                pose_bone.keyframe_insert(data_path="scale", frame=frame)

    return action


def export_fbx(filepath: str, end_frame: int) -> None:
    out_dir = os.path.dirname(filepath)
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    bpy.ops.export_scene.fbx(
        filepath=filepath,
        check_existing=False,
        # Mixamo standard axes
        axis_forward="-Z",
        axis_up="Y",
        use_selection=False,
        use_visible=False,
        use_active_collection=False,
        global_scale=1.0,
        apply_unit_scale=True,
        apply_scale_options="FBX_SCALE_NONE",
        bake_space_transform=False,
        object_types={"ARMATURE", "MESH"},
        use_mesh_modifiers=True,
        mesh_smooth_type="OFF",
        use_subsurf=False,
        use_mesh_edges=False,
        use_tspace=False,
        use_triangles=False,
        use_custom_props=False,
        # Bone settings — Mixamo convention
        add_leaf_bones=False,
        primary_bone_axis="Y",
        secondary_bone_axis="X",
        use_armature_deform_only=False,
        armature_nodetype="NULL",
        # Bake the action into the export
        bake_anim=True,
        bake_anim_use_all_bones=True,
        bake_anim_use_nla_strips=False,
        bake_anim_use_all_actions=False,
        bake_anim_force_startend_keying=True,
        bake_anim_step=1.0,
        bake_anim_simplify_factor=0.0,
        path_mode="AUTO",
        batch_mode="OFF",
    )


if __name__ == "__main__":
    args = parse_args()

    with open(args.anim, "r", encoding="utf-8") as f:
        anim_data = json.load(f)

    with open(args.map, "r", encoding="utf-8") as f:
        bone_map = json.load(f)

    duration: float = anim_data.get("duration", 3.0)
    end_frame = max(1, round(duration * FPS))

    bpy.context.scene.render.fps = FPS
    bpy.context.scene.frame_start = 0
    bpy.context.scene.frame_end = end_frame

    try:
        clear_scene()
        import_gltf(os.path.abspath(args.model))

        armature = find_armature()
        if not armature:
            print("✗ No armature found in model.", file=sys.stderr)
            sys.exit(1)

        # Rename bones while in OBJECT mode — safe for data.bones.
        bpy.context.view_layer.objects.active = armature
        bpy.ops.object.mode_set(mode="OBJECT")
        rename_bones(armature, bone_map)

        # Insert keyframes in POSE mode.
        bpy.ops.object.mode_set(mode="POSE")
        build_action(armature, anim_data, bone_map, FPS)

        bpy.ops.object.mode_set(mode="OBJECT")
        export_fbx(os.path.abspath(args.out), end_frame)

        print(f"✓ FBX exported: {args.out}")
        sys.exit(0)

    except Exception as exc:
        print(f"✗ Export failed: {exc}", file=sys.stderr)
        sys.exit(1)
