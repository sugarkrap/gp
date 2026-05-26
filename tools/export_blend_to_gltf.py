#!/usr/bin/env python3
"""
Blender batch script to convert .blend files to .gltf format.
Run from command line:
  blender --background input.blend --python export_blend_to_gltf.py -- output.gltf
"""

import sys
import os
import bpy

def export_blend_to_gltf(input_blend: str, output_gltf: str) -> bool:
    """
    Export a .blend file to .gltf format with optimizations.
    
    Args:
        input_blend: Path to input .blend file (already loaded by Blender)
        output_gltf: Path to output .gltf file
    
    Returns:
        True if successful, False otherwise
    """
    try:
        # Ensure output directory exists
        os_dir = os.path.dirname(output_gltf)
        if os_dir and not os.path.exists(os_dir):
            os.makedirs(os_dir)
        
        # Export settings for glTF 2.0
        export_settings = {
            'filepath': output_gltf,
            'check_existing': False,
            'export_format': 'GLTF_SEPARATE',  # Creates .gltf + .bin + textures
            'ui_tabs': 'GENERAL',
            'export_copyright': '',
            'export_image_format': 'AUTO',
            'export_texture_dir': '',
            'export_keep_originals': False,
            'export_texcoords': True,
            'export_normals': True,
            'export_draco_mesh_compression_level': 7,  # Will be ignored if draco not available
            'export_image_quality': 100,
            'export_uastc': False,
            'export_image_quality_webp': 75,
            'use_mesh_edges': False,
            'use_mesh_vertices': False,
            'export_materials': 'EXPORT',
            'export_original_specular': False,
            'will_save_settings': False,
            'export_colors': True,
            'use_active_collection': False,
            'use_active_scene': True,
            'use_visible': False,
            'use_renderable': False,
            'use_active_collection_with_nested': False,
            'use_collection_objects': False,
            'export_extras': False,
            'export_yup': True,
        }
        
        bpy.ops.export_scene.gltf(**export_settings)
        print(f"✓ Exported to: {output_gltf}")
        return True
    except Exception as e:
        print(f"✗ Export failed: {e}", file=sys.stderr)
        return False

if __name__ == "__main__":
    # Parse command-line args: blender --background file.blend --python script.py -- output.gltf
    try:
        # sys.argv contains: [..., '--', 'output_path']
        separator_idx = sys.argv.index('--')
        if separator_idx + 1 >= len(sys.argv):
            print("Usage: blender --background file.blend --python script.py -- output.gltf")
            sys.exit(1)
        
        output_path = sys.argv[separator_idx + 1]
        
        # Export current scene (already loaded by Blender)
        success = export_blend_to_gltf("", output_path)
        sys.exit(0 if success else 1)
    except ValueError:
        print("Usage: blender --background file.blend --python script.py -- output.gltf")
        sys.exit(1)
