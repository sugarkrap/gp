#!/usr/bin/env python3
"""
Blender batch script to render a 3D model preview as a PNG.
Run from command line:
  blender --background model.blend --python render_preview.py -- output.png

The script sets up a basic camera and lighting, then renders a 512x512 preview.
"""

import sys
import os
import bpy
from mathutils import Vector

def setup_preview_render(output_png: str, resolution: int = 512) -> bool:
    """
    Set up lighting, camera, and render the scene to a PNG.
    
    Args:
        output_png: Path to output PNG file
        resolution: Resolution (square) for preview
    
    Returns:
        True if successful, False otherwise
    """
    try:
        # Ensure output directory exists
        os_dir = os.path.dirname(output_png)
        if os_dir and not os.path.exists(os_dir):
            os.makedirs(os_dir)
        
        scene = bpy.context.scene
        
        # Set render settings
        scene.render.engine = 'CYCLES'  # Use Cycles for better quality
        scene.render.resolution_x = resolution
        scene.render.resolution_y = resolution
        scene.render.resolution_percentage = 100
        scene.render.image_settings.file_format = 'PNG'
        scene.render.image_settings.color_depth = '8'
        scene.render.image_settings.compression = 15  # PNG compression
        
        # Use a reasonable sample count for faster preview
        if scene.cycles:
            scene.cycles.samples = 64
            scene.cycles.use_denoising = True
        
        # Get all mesh objects to compute bounds
        mesh_objects = [obj for obj in scene.objects if obj.type == 'MESH']
        if not mesh_objects:
            print("✗ No mesh objects found in scene")
            return False
        
        # Compute bounding box of all meshes
        all_coords = []
        for obj in mesh_objects:
            if obj.data.vertices:
                for vert in obj.data.vertices:
                    world_coord = obj.matrix_world @ vert.co
                    all_coords.append(world_coord)
        
        if not all_coords:
            print("✗ No vertices found in meshes")
            return False
        
        # Bounding box
        xs = [c.x for c in all_coords]
        ys = [c.y for c in all_coords]
        zs = [c.z for c in all_coords]
        
        center = Vector((
            (max(xs) + min(xs)) / 2,
            (max(ys) + min(ys)) / 2,
            (max(zs) + min(zs)) / 2,
        ))
        
        size = max(max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs))
        distance = size * 1.5
        
        # Remove existing camera
        for obj in scene.objects:
            if obj.type == 'CAMERA':
                bpy.data.objects.remove(obj, do_unlink=True)
        
        # Create new camera
        cam_data = bpy.data.cameras.new("PreviewCamera")
        cam_obj = bpy.data.objects.new("PreviewCamera", cam_data)
        scene.collection.objects.link(cam_obj)
        scene.camera = cam_obj
        
        # Position camera (isometric-ish angle)
        cam_obj.location = center + Vector((distance * 0.6, distance * 0.4, distance * 0.8))
        cam_obj.rotation_euler = (1.1, 0, 0.785)  # ~45° angles
        
        # Remove existing lights
        for obj in scene.objects:
            if obj.type == 'LIGHT':
                bpy.data.objects.remove(obj, do_unlink=True)
        
        # Add key light
        key_light_data = bpy.data.lights.new("KeyLight", 'SUN')
        key_light_data.energy = 1.5
        key_light = bpy.data.objects.new("KeyLight", key_light_data)
        scene.collection.objects.link(key_light)
        key_light.location = center + Vector((distance * 0.5, distance * 0.7, distance))
        
        # Add fill light
        fill_light_data = bpy.data.lights.new("FillLight", 'SUN')
        fill_light_data.energy = 0.6
        fill_light_data.color = (0.9, 0.95, 1.0)  # Slightly blue
        fill_light = bpy.data.objects.new("FillLight", fill_light_data)
        scene.collection.objects.link(fill_light)
        fill_light.location = center + Vector((-distance * 0.3, distance * 0.2, distance * 0.5))
        
        # Render
        scene.render.filepath = output_png
        bpy.ops.render.render(write_still=True)
        
        print(f"✓ Preview rendered: {output_png}")
        return True
    except Exception as e:
        print(f"✗ Preview render failed: {e}", file=sys.stderr)
        return False

if __name__ == "__main__":
    try:
        # Parse command-line args: blender --background file.blend --python script.py -- output.png
        separator_idx = sys.argv.index('--')
        if separator_idx + 1 >= len(sys.argv):
            print("Usage: blender --background file.blend --python script.py -- output.png")
            sys.exit(1)
        
        output_path = sys.argv[separator_idx + 1]
        success = setup_preview_render(output_path)
        sys.exit(0 if success else 1)
    except ValueError:
        print("Usage: blender --background file.blend --python script.py -- output.png")
        sys.exit(1)
