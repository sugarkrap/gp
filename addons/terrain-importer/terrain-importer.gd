@tool
extends EditorPlugin


var _import_plugin: TerrainImportPlugin


func _enter_tree() -> void:
	_import_plugin = TerrainImportPlugin.new()
	add_import_plugin(_import_plugin)


func _exit_tree() -> void:
	remove_import_plugin(_import_plugin)
	_import_plugin = null
