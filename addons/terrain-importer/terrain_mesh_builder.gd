@tool
## Builds an ArrayMesh for one terrain tile LOD from height + color data.
## Heights are a flat Float32Array of (segments+1)² values in row-major order
## matching Three.js PlaneGeometry layout (iy * (segments+1) + ix).
## Colors, when present, are RGB Float32 triples in the same vertex order.
class_name TerrainMeshBuilder
extends RefCounted


static func build(
	segments: int,
	size: float,
	heights: PackedFloat32Array,
	colors: PackedFloat32Array
) -> ArrayMesh:
	var n := segments + 1          # vertices per side
	var vert_count := n * n
	var seg_size := size / float(segments)
	var has_colors := colors.size() >= vert_count * 3

	var positions := PackedVector3Array()
	var normals   := PackedVector3Array()
	var uvs       := PackedVector2Array()
	var vcols     := PackedColorArray()
	var indices   := PackedInt32Array()

	positions.resize(vert_count)
	normals.resize(vert_count)
	uvs.resize(vert_count)
	vcols.resize(vert_count)

	# ── Vertices ────────────────────────────────────────────────────────────
	for iy in range(n):
		for ix in range(n):
			var vi := iy * n + ix
			var x  := ix * seg_size - size * 0.5
			var z  := iy * seg_size - size * 0.5
			var y  := heights[vi] if vi < heights.size() else 0.0

			positions[vi] = Vector3(x, y, z)
			uvs[vi] = Vector2(float(ix) / float(segments), float(iy) / float(segments))

			if has_colors:
				vcols[vi] = Color(
					colors[vi * 3],
					colors[vi * 3 + 1],
					colors[vi * 3 + 2],
					1.0
				)
			else:
				vcols[vi] = Color.WHITE

	# ── Indices (two CCW triangles per quad) ────────────────────────────────
	indices.resize(segments * segments * 6)
	var idx := 0
	for iy in range(segments):
		for ix in range(segments):
			var tl := iy * n + ix
			var tr := tl + 1
			var bl := tl + n
			var br := bl + 1
			# tri 1 — CCW from above in Godot (tl → tr → bl)
			indices[idx]     = tl
			indices[idx + 1] = tr
			indices[idx + 2] = bl
			# tri 2 — CCW from above in Godot (tr → br → bl)
			indices[idx + 3] = tr
			indices[idx + 4] = br
			indices[idx + 5] = bl
			idx += 6

	# ── Smooth normals (accumulate face normals, then normalise) ────────────
	var acc := PackedVector3Array()
	acc.resize(vert_count)

	for i in range(0, indices.size(), 3):
		var a := positions[indices[i]]
		var b := positions[indices[i + 1]]
		var c := positions[indices[i + 2]]
		var fn := (b - a).cross(c - a)
		acc[indices[i]]     += fn
		acc[indices[i + 1]] += fn
		acc[indices[i + 2]] += fn

	for i in range(vert_count):
		normals[i] = acc[i].normalized()

	# ── Assemble ArrayMesh ──────────────────────────────────────────────────
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = positions
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_COLOR]  = vcols
	arrays[Mesh.ARRAY_INDEX]  = indices

	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)

	# ── Material ────────────────────────────────────────────────────────────
	var mat := StandardMaterial3D.new()
	mat.vertex_color_use_as_albedo = true
	mat.shading_mode = BaseMaterial3D.SHADING_MODE_PER_VERTEX
	mesh.surface_set_material(0, mat)

	return mesh


## Decode a base-64 encoded Float32 blob (same format as the web editor).
static func decode_float32(b64: String) -> PackedFloat32Array:
	if b64.is_empty():
		return PackedFloat32Array()
	var bytes := Marshalls.base64_to_raw(b64)
	var count := bytes.size() / 4
	var result := PackedFloat32Array()
	result.resize(count)
	for i in range(count):
		result[i] = bytes.decode_float(i * 4)
	return result
