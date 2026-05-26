@tool
## Terrain LOD controller — attached to the root node of an imported terrain scene.
##
## Exposes a single `lod_level` property (0 = highest detail).
## Switching it shows the matching LOD_<segments> MeshInstance3D on every tile
## and hides the rest.  Works both in-editor (@tool) and at runtime.
##
## Tree layout expected:
##   TerrainMap  (this node)
##     Tile_<col>_<row>  (Node3D)
##       LOD_<segments>  (MeshInstance3D)  ← one per LOD level
extends Node3D


## Emitted whenever lod_level changes.
signal lod_changed(level: int)


## 0 = highest detail, increases toward lowest detail.
@export var lod_level: int = 0:
	set(value):
		lod_level = clampi(value, 0, max(0, _lod_segments.size() - 1))
		_apply_lod()
		lod_changed.emit(lod_level)


## Segment counts sorted highest→lowest (populated in _ready).
var _lod_segments: Array[int] = []


func _ready() -> void:
	_gather_lod_levels()
	_apply_lod()


# ── Public helpers ────────────────────────────────────────────────────────────

## Total number of available LOD levels.
func get_lod_count() -> int:
	return _lod_segments.size()


## Returns the segment count for a given level index (0 = highest detail).
func get_lod_segments(level: int) -> int:
	if _lod_segments.is_empty():
		return -1
	return _lod_segments[clampi(level, 0, _lod_segments.size() - 1)]


# ── Internals ─────────────────────────────────────────────────────────────────

func _gather_lod_levels() -> void:
	_lod_segments.clear()
	for tile in get_children():
		for child in tile.get_children():
			if child is MeshInstance3D:
				var sname := str(child.name)
				if sname.begins_with("LOD_"):
					var seg := int(sname.substr(4))
					if seg not in _lod_segments:
						_lod_segments.append(seg)

	# Sort highest → lowest so level 0 is always the most detailed.
	_lod_segments.sort()
	_lod_segments.reverse()


func _apply_lod() -> void:
	if _lod_segments.is_empty():
		return
	var target_seg := _lod_segments[clampi(lod_level, 0, _lod_segments.size() - 1)]
	var target_name := "LOD_%d" % target_seg

	for tile in get_children():
		for child in tile.get_children():
			if child is MeshInstance3D:
				child.visible = (str(child.name) == target_name)
