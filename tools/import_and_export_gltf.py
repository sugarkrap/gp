#!/usr/bin/env python3
"""
Import a foreign format (.obj, .fbx, etc.) into Blender and export as glTF.
Run from command line:
  blender --background --python import_and_export_gltf.py -- input.obj output.gltf
"""

import sys
import os
import bpy


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete()


def import_file(path: str):
    ext = os.path.splitext(path)[1].lower()
    if ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    else:
        print(f"✗ Unsupported import format: {ext}", file=sys.stderr)
        return False
    return True


def export_gltf(output_path: str):
    os_dir = os.path.dirname(output_path)
    if os_dir and not os.path.exists(os_dir):
        os.makedirs(os_dir)

    bpy.ops.export_scene.gltf(
        filepath=output_path,
        check_existing=False,
        export_format="GLTF_SEPARATE",
        export_copyright="",
        export_image_format="AUTO",
        export_texture_dir="",
        export_keep_originals=False,
        export_texcoords=True,
        export_normals=True,
        export_draco_mesh_compression_level=7,
        export_image_quality=100,
        use_mesh_edges=False,
        use_mesh_vertices=False,
        export_materials="EXPORT",
        export_original_specular=False,
        will_save_settings=False,
        export_vertex_color="MATERIAL",
        use_active_collection=False,
        use_active_scene=True,
        use_visible=False,
        use_renderable=False,
        use_active_collection_with_nested=False,
        export_extras=False,
        export_yup=True,
    )
    print(f"✓ Exported to: {output_path}")


if __name__ == "__main__":
    try:
        separator_idx = sys.argv.index("--")
        args = sys.argv[separator_idx + 1:]
        if len(args) < 2:
            print("Usage: blender --background --python import_and_export_gltf.py -- input.obj output.gltf")
            sys.exit(1)
    except ValueError:
        print("Usage: blender --background --python import_and_export_gltf.py -- input.obj output.gltf")
        sys.exit(1)

    input_path, output_path = args[0], args[1]

    try:
        clear_scene()
        if not import_file(input_path):
            sys.exit(1)
        export_gltf(output_path)
        sys.exit(0)
    except Exception as e:
        print(f"✗ Export failed: {e}", file=sys.stderr)
        sys.exit(1)
