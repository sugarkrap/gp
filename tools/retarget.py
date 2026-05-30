#!/usr/bin/env python3
"""
retarget.py — Blender retargeting engine for the animation pipeline.

Bakes the *motion* of a source animation FBX onto the canonical Mixamo skeleton
(tools/rigs/canonical-rig.gltf) and exports an animation-only glTF whose bones
are named `mixamorig:*`, so it binds by name to any character at runtime.

The hard part this solves: source and target rigs have *different rest poses*
(UE mannequin is A-pose, Mixamo is T-pose) and *different bone axes*. Naively
copying local rotations — or even copying each bone's rotation delta from its own
rest — is wrong: when rests differ, the delta is applied on top of an already
different pose and the limbs double up.

Correct approach — absolute pose matching with a per-bone offset captured at a
shared reference pose:

  1. Pose the SOURCE into a pose that visually matches the TARGET's rest (the
     T-pose). UAL ships an `A_TPose` clip for exactly this (`reference_clip` in
     bone-maps.json). At that pose, capture each source bone's world rotation
     `Wref[s]` and define the constant offset:

         O[bone] = Wref[s]⁻¹ @ Arest[t]        (Arest[t] = target rest world rot)

     so that when the source is at the reference pose the target sits at rest.

  2. Per frame, the target bone's desired *world* rotation is the source bone's
     current world rotation carried through that offset:

         Wdes[t] = Wsrc[s](frame) @ O[bone]

  3. Convert each desired world rotation into a local `rotation_quaternion`
     against the target hierarchy (processed root→leaf, tracking armature-space
     rotations ourselves so no per-bone scene update is needed). Unmapped target
     bones (HeadTop_End, toe/finger leaves) stay at rest relative to their parent.

Run via:
  blender --background --python tools/retarget.py -- \
      --source <anim.fbx> --out <out.gltf> --bone-maps <bone-maps.json> \
      --canonical <canonical-rig.gltf> [--rig auto|mixamo|ue-mannequin|...]
"""

import bpy
import sys
import json
import os
from mathutils import Matrix


def argv_after_ddash():
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def parse_args():
    a = argv_after_ddash()
    out = {"rig": "auto"}
    i = 0
    while i < len(a):
        out[a[i].lstrip("-")] = a[i + 1]
        i += 2
    return out


def clean_clip_name(name):
    """`Armature|Armature|Idle_Loop` -> `Idle_Loop`."""
    return name.split("|")[-1].strip() or name


def rot3(m):
    """Pure-rotation 3x3 from a 4x4/3x3 (drops scale/shear)."""
    return m.to_3x3().to_quaternion().to_matrix()


def find_armature(objs):
    arms = [o for o in objs if o.type == "ARMATURE"]
    return max(arms, key=lambda o: len(o.data.bones)) if arms else None


def detect_rig(bone_names, rigs):
    names = set(bone_names)
    for rig_id, spec in rigs.items():
        det = spec.get("detect") or []
        if det and all(any(d == n or d in n for n in names) for d in det):
            return rig_id
    return None


def ordered_bones(arm):
    """Target bones, parents always before children."""
    out, seen = [], set()

    def visit(b):
        if b.name in seen:
            return
        if b.parent:
            visit(b.parent)
        seen.add(b.name)
        out.append(b)

    for b in arm.data.bones:
        visit(b)
    return out


def export(out_path):
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        check_existing=False,
        export_format="GLTF_SEPARATE",
        export_yup=True,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_optimize_animation_size=True,
    )
    prune_to_rotation_only(out_path)
    print("exported:", out_path)


def prune_to_rotation_only(gltf_path, hip="mixamorig:Hips"):
    """Strip every animation channel except bone *rotation* (plus the hip's
    *translation* for grounding / root motion).

    Blender's glTF exporter always samples translation+scale onto every animated
    bone, baked in the reference character's bone lengths. Those tracks would
    warp any other character's proportions, so we remove them here, leaving
    portable rotation-only clips. Orphaned samplers are dropped; orphaned
    accessors/bufferViews are left in place (harmless, and pruning them would
    mean renumbering every index in the file).
    """
    with open(gltf_path) as f:
        doc = json.load(f)
    names = [n.get("name", "") for n in doc.get("nodes", [])]
    for anim in doc.get("animations", []):
        kept_channels, kept_samplers, remap = [], [], {}
        for ch in anim["channels"]:
            path = ch["target"]["path"]
            node = names[ch["target"]["node"]]
            keep = path == "rotation" or (path == "translation" and node == hip)
            if not keep:
                continue
            old = ch["sampler"]
            if old not in remap:
                remap[old] = len(kept_samplers)
                kept_samplers.append(anim["samplers"][old])
            ch["sampler"] = remap[old]
            kept_channels.append(ch)
        anim["channels"] = kept_channels
        anim["samplers"] = kept_samplers
    with open(gltf_path, "w") as f:
        json.dump(doc, f, indent=2)


def main():
    args = parse_args()
    out_path = args["out"]
    os.makedirs(os.path.dirname(out_path), exist_ok=True)

    with open(args["bone-maps"]) as f:
        rigs = json.load(f)["rigs"]

    # Fresh scene.
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()
    for act in list(bpy.data.actions):
        bpy.data.actions.remove(act)

    # --- Import source animation ---
    before = set(bpy.data.objects)
    bpy.ops.import_scene.fbx(filepath=args["source"])
    src_objs = [o for o in bpy.data.objects if o not in before]
    src_arm = find_armature(src_objs)
    if not src_arm:
        print("ERROR: no armature in source FBX"); sys.exit(2)
    if src_arm.animation_data is None:
        src_arm.animation_data_create()

    src_bone_names = [b.name for b in src_arm.data.bones]
    rig_id = args.get("rig", "auto")
    if rig_id == "auto":
        rig_id = detect_rig(src_bone_names, rigs) or "mixamo"
    spec = rigs.get(rig_id, {})
    identity = spec.get("identity", False) or rig_id == "mixamo"
    print(f"rig: {rig_id} | identity: {identity} | source bones: {len(src_bone_names)}")

    src_actions = list(bpy.data.actions)
    if not src_actions and src_arm.animation_data.action:
        src_actions = [src_arm.animation_data.action]
    if not src_actions:
        print("ERROR: source has no actions"); sys.exit(3)

    # ---------------------------------------------------------------
    # IDENTITY PATH — source already on the Mixamo rig.
    # ---------------------------------------------------------------
    if identity:
        for o in list(bpy.data.objects):
            if o.type == "MESH":
                bpy.data.objects.remove(o, do_unlink=True)
        for act in src_actions:
            act.name = clean_clip_name(act.name)
            act.use_fake_user = True
        src_arm.animation_data.action = src_actions[0]
        export(out_path)
        clips = [a.name for a in src_actions]
        print("RESULT:" + json.dumps({"rig": rig_id, "identity": True, "clips": clips}))
        return

    # ---------------------------------------------------------------
    # RETARGET PATH
    # ---------------------------------------------------------------
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=args["canonical"])
    tgt_arm = find_armature([o for o in bpy.data.objects if o not in before])
    if not tgt_arm:
        print("ERROR: no armature in canonical rig"); sys.exit(4)
    if tgt_arm.animation_data is None:
        tgt_arm.animation_data_create()

    bone_map = spec.get("map", {})
    tgt_bone_names = {b.name for b in tgt_arm.data.bones}
    # target bone -> source bone, only for pairs present on both rigs
    tgt2src = {
        t: s for s, t in bone_map.items()
        if s in src_arm.pose.bones and t in tgt_bone_names
    }
    if not tgt2src:
        print(f"ERROR: bone map for '{rig_id}' produced no usable pairs"); sys.exit(5)

    order = ordered_bones(tgt_arm)
    tgt_world_inv = rot3(tgt_arm.matrix_world).inverted()

    # Per-target-bone rest data (armature space, pure rotation).
    Brest = {}        # rotation of bone rest relative to its parent
    Arest_world = {}  # bone rest rotation in world space
    for b in tgt_arm.data.bones:
        bl = rot3(b.matrix_local)
        Arest_world[b.name] = rot3(tgt_arm.matrix_world) @ bl
        Brest[b.name] = (rot3(b.parent.matrix_local).inverted() @ bl) if b.parent else bl

    # --- Capture reference pose offsets O[bone] = Wref[s]⁻¹ @ Arest_world[t] ---
    ref_clip = spec.get("reference_clip")
    ref_act = next((a for a in src_actions if clean_clip_name(a.name) == ref_clip), None)
    if ref_act:
        src_arm.animation_data.action = ref_act
        bpy.context.scene.frame_set(int(round(ref_act.frame_range[0])))
    else:
        src_arm.animation_data.action = None
        bpy.context.scene.frame_set(0)
        print(f"WARNING: reference clip '{ref_clip}' not found; using source rest pose")

    O = {}
    for t, s in tgt2src.items():
        Wref = rot3(src_arm.matrix_world @ src_arm.pose.bones[s].matrix)
        O[t] = Wref.inverted() @ Arest_world[t]

    # Hip translation reference (best-effort, height-scaled).
    HIP = "mixamorig:Hips"
    hip_src = tgt2src.get(HIP)
    hip_ref_pos = hip_scale = None
    if hip_src:
        hip_ref_pos = (src_arm.matrix_world @ src_arm.pose.bones[hip_src].matrix).to_translation()
        tgt_hip_world = (tgt_arm.matrix_world @ tgt_arm.data.bones[HIP].matrix_local).to_translation()
        hip_scale = tgt_hip_world.z / hip_ref_pos.z if abs(hip_ref_pos.z) > 1e-5 else 1.0

    for tb in tgt_arm.pose.bones:
        tb.rotation_mode = "QUATERNION"

    # --- Bake each clip ---
    clips = []
    for src_act in src_actions:
        name = clean_clip_name(src_act.name)
        src_arm.animation_data.action = src_act
        f0, f1 = (int(round(x)) for x in src_act.frame_range)

        tgt_act = bpy.data.actions.new(name)
        tgt_act.use_fake_user = True
        tgt_arm.animation_data.action = tgt_act

        for frame in range(f0, f1 + 1):
            bpy.context.scene.frame_set(frame)
            Rarm = {}  # target bone name -> desired armature-space rotation
            for b in order:
                Rp = Rarm[b.parent.name] if b.parent else Matrix.Identity(3)
                if b.name in tgt2src:
                    Wsrc = rot3(src_arm.matrix_world @ src_arm.pose.bones[tgt2src[b.name]].matrix)
                    Rarm_des = tgt_world_inv @ (Wsrc @ O[b.name])
                else:
                    Rarm_des = Rp @ Brest[b.name]  # stay at rest relative to parent
                Rarm[b.name] = Rarm_des
                basis = Brest[b.name].inverted() @ Rp.inverted() @ Rarm_des
                pb = tgt_arm.pose.bones[b.name]
                pb.rotation_quaternion = basis.to_quaternion()
                pb.keyframe_insert("rotation_quaternion", frame=frame)
            if hip_src:
                cur = (src_arm.matrix_world @ src_arm.pose.bones[hip_src].matrix).to_translation()
                delta = (cur - hip_ref_pos) * hip_scale
                pb = tgt_arm.pose.bones[HIP]
                pb.location = rot3(tgt_arm.data.bones[HIP].matrix_local).inverted() @ delta
                pb.keyframe_insert("location", frame=frame)

        clips.append(name)

    # Keep only the canonical rig and the baked clips, then export.
    for o in list(src_objs):
        try:
            bpy.data.objects.remove(o, do_unlink=True)
        except Exception:
            pass
    for act in list(bpy.data.actions):
        if act.name not in clips:
            bpy.data.actions.remove(act)
    tgt_arm.animation_data.action = bpy.data.actions.get(clips[0])

    export(out_path)
    print("RESULT:" + json.dumps({"rig": rig_id, "identity": False, "clips": clips}))


if __name__ == "__main__":
    main()
