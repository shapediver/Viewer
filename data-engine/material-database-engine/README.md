# `@shapediver/viewer.data-engine.material-database-engine`

This package is part of the [`@shapediver/viewer`](https://www.npmjs.com/package/@shapediver/viewer), you can find all information [here](https://viewer.shapediver.com/v3/latest/api/index.html).

## The `materialDatabase` output

A model can define the materials of its geometry, including gems, with a data output named `materialDatabase`. The name is matched without case, on the output's name or display name. This is the way to get gem materials from a model: material content (the material output of the Grasshopper plugin) only supports standard materials, and the viewer logs a warning for any other `materialType` there.

### Format

The output's data is one object. Each key is a material name, each value is a material definition object:

```json
{
	"Gold": {
		"type": "standard",
		"color": "#fec07a",
		"metalness": 1,
		"roughness": 0,
		"side": "double"
	},
	"Diamond": {
		"type": "gem",
		"color": "#ffffff",
		"refractionIndex": 2.42,
		"dispersion": 0.044,
		"tracingDepth": 5,
		"tracingOpacity": 1
	}
}
```

- `type` is one of `standard` (default), `gem`, `specular_glossiness`, `unlit`, `lambert` and `phong`.
- The fields are the properties of the material data classes (`MaterialStandardData`, `MaterialGemData`, ...) with the same names and meanings. Gems accept every `MaterialGemData` property, for example `refractionIndex`, `dispersion`, `colorTransferBegin`, `colorTransferEnd`, `attenuationColor`, `attenuationDistance`, `tracingDepth`, `tracingOpacity`, `brightness`, `contrast`, `gamma`, `envMap`, `impurityMap`, `impurityScale` and `normalMapResolution`.
- Colors are hex strings (`"#rrggbb"`). `side` is `"front"`, `"back"` or `"double"`.
- Maps (`map`, `normalMap`, `impurityMap`, ...) are an image URL or a map definition object.
- Each value has to be an object. A value that is not an object (for example JSON text) gives a default standard material, and a `type` that is not in the list above gives a standard material made from the entry's standard properties; in both cases the viewer logs a warning. Empty values are skipped.
- How a gem looks also depends on viewport settings that apply to all gems, for example `physicalGemDispersion` (which changes the meaning of `dispersion`), `gemEnvironmentMapIntensity`, `gemEnvironmentMap` (an environment map for all gems; a gem material's own `envMap` takes precedence) and `gemTracing`. For jewelry, see the recommended gem options in the 3.24.0 release notes.

### Which geometry gets a material

- After every output is loaded, each geometry whose material name equals a key gets the material of that key. The geometry first needs a material with that name, for example from the glTF output.
- App Builder instances: for the geometry of an instance, a key `<instance name>_<material name>` (for example `left_Gold`) is used when there is no key `<material name>`. This lets each instance of the same model get its own material. The instance name is the `name` of the instance in the App output, or `instances[<index>]` without one. Outside App Builder instances, only the material name is used.
- The definitions are kept for the whole page and replace earlier definitions with the same key. When the `materialDatabase` output itself changes, all geometry in the scene is assigned again.
