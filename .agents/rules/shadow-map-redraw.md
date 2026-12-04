# Shadow map redraw

`renderer.shadowMap.autoUpdate` is off. `RenderingManager.checkShadowMapRevisions` requests a redraw, once per tick and before a screenshot, when a scene-state channel marked in `SHADOW_MAP_CHANNELS` (`sceneTree/sceneState.ts`) has a newer revision than the last request. The request stays until a frame is painted.

- `viewport.render()`, a camera move without turntable or object controls and the beauty fade draw no shadow map. A test that counts what goes into the map must request the redraw itself (`renderer.shadowMap.needsUpdate = true`, or a change that records a channel).
- A new channel in `SCENE_CHANGE_CHANNELS` must be classified in `SHADOW_MAP_CHANNELS` (the type requires it).
- A material swap records only `material`, which draws nothing. Code that swaps the material of a shadow-casting object calls `renderingManager.noteMaterialSwap(castShadow, before, after)`; it redraws when `shadowShapeKey` (`materials/shadowShape.ts`) differs.
- Animations and `continuousShadowMapUpdate` (`evaluateRenderingState`) and turntable or object controls (the scene-rotation matrix in `paintFrame`) redraw on every painted frame. `shadowMapVersion` rises on every redraw.
- Any `renderer.render` of the scene before the main pass of a frame (contact shadow, override passes) turns `shadowMap.enabled` off around it, or it draws a pending map with its own materials.
