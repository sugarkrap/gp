@tool
## EditorImportPlugin — registers .zip files as importable Terrain Maps.
## Produces a PackedScene (.scn) with:
##   TerrainMap (Node3D + terrain_lod_controller.gd)
##     Tile_<col>_<row> (Node3D)
##       LOD_<segments> (MeshInstance3D)   ← one per LOD level
class_name TerrainImportPlugin
extends EditorImportPlugin


func _get_importer_name() -> String:
	return "portail.terrain_map"


func _get_visible_name() -> String:
	return "Terrain Map"


func _get_recognized_extensions() -> PackedStringArray:
	return ["zip"]


func _get_save_extension() -> String:
	return "scn"


func _get_resource_type() -> String:
	return "PackedScene"


func _get_priority() -> float:
	# Lower than the default ZIP handler so the user can still choose.
	return 0.5


func _get_import_order() -> int:
	return 0


func _get_preset_count() -> int:
	return 1


func _get_preset_name(_preset_index: int) -> String:
	return "Default"


func _get_import_options(_path: String, _preset_index: int) -> Array[Dictionary]:
	return []


func _get_option_visibility(_path: String, _option_name: StringName, _options: Dictionary) -> bool:
	return true


func _import(
	source_file: String,
	save_path: String,
	_options: Dictionary,
	_platform_variants: Array[String],
	_gen_files: Array[String]
) -> Error:
	# ── Open ZIP ────────────────────────────────────────────────────────────
	var zip := ZIPReader.new()
	var err := zip.open(source_file)
	if err != OK:
		push_error("TerrainImporter: Cannot open ZIP '%s': %s" % [source_file, err])
		return err

	if not zip.file_exists("map.json"):
		# Not a terrain map ZIP — let Godot's default handler deal with it.
		zip.close()
		return ERR_INVALID_DATA

	# ── Parse map.json ───────────────────────────────────────────────────────
	var map_str := zip.read_file("map.json").get_string_from_utf8()
	var map_data = JSON.parse_string(map_str)
	if map_data == null:
		push_error("TerrainImporter: Failed to parse map.json in '%s'" % source_file)
		zip.close()
		return ERR_PARSE_ERROR

	var tile_size: float = float(map_data.get("tileSize", 100))
	var src_seg:   int   = int(map_data.get("sourceSegments", 32))

	# ── Build scene tree ─────────────────────────────────────────────────────
	var root := Node3D.new()
	root.name = "TerrainMap"

	for tile_meta in map_data.get("tiles", []):
		var col:     int   = int(tile_meta["col"])
		var row:     int   = int(tile_meta["row"])
		var world_x: float = float(tile_meta.get("worldX", col * tile_size))
		var world_z: float = float(tile_meta.get("worldZ", row * tile_size))
		var lods:    Dictionary = tile_meta.get("lods", {})

		var tile_node := Node3D.new()
		tile_node.name = "Tile_%d_%d" % [col, row]
		tile_node.position = Vector3(world_x, 0.0, world_z)
		root.add_child(tile_node)
		tile_node.owner = root

		for seg_key in lods:
			var seg: int = int(str(seg_key))
			var filename: String = str(lods[seg_key])

			if not zip.file_exists(filename):
				push_warning("TerrainImporter: Tile file missing: %s" % filename)
				continue

			var tile_str := zip.read_file(filename).get_string_from_utf8()
			var tile_data = JSON.parse_string(tile_str)
			if tile_data == null:
				push_warning("TerrainImporter: Failed to parse tile file: %s" % filename)
				continue

			var seg_size: float = float(tile_data.get("size", tile_size))
			var heights := TerrainMeshBuilder.decode_float32(str(tile_data.get("heights", "")))
			var colors  := TerrainMeshBuilder.decode_float32(str(tile_data.get("colors", "")))

			var mesh := TerrainMeshBuilder.build(seg, seg_size, heights, colors)

			var mi := MeshInstance3D.new()
			mi.name = "LOD_%d" % seg
			# Show only the highest-detail LOD initially; controller takes over at runtime.
			mi.visible = (seg == src_seg)
			mi.mesh = mesh
			tile_node.add_child(mi)
			mi.owner = root

	zip.close()

	# ── Attach LOD controller ────────────────────────────────────────────────
	var ctrl_script := load("res://addons/terrain-importer/terrain_lod_controller.gd")
	root.set_script(ctrl_script)

	# ── Pack and save ────────────────────────────────────────────────────────
	var scene := PackedScene.new()
	scene.pack(root)
	var out_path := save_path + "." + _get_save_extension()
	return ResourceSaver.save(scene, out_path)
