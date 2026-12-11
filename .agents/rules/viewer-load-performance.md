# Viewer load: visibility, bounds, lines

## When the viewport is actually visible

- Default viewport `visibility` is `SESSION`. The branding logo stays up, and the canvas is `display: none`, until session settings apply, a non-empty bounding box exists, **and** the first WebGL frame has run.
- In every visibility mode a hidden viewport also stays hidden while an environment map is still loading (`EnvironmentMapLoader.loading`: the viewport's map and per-material `envMap`s), and while the scene's programs compile. A frame drawn before that would show the previous map. A visible viewport is never hidden again for a map change.
- Every wait for `COMPLETION_STATUS_KHR` (KHR_parallel_shader_compile) goes through `ParallelCompileWait` / `canWaitForParallelCompile` in `managers/ParallelCompileStatus.ts`. Some drivers never report a finished program (SS-10786); a wait that bypasses them keeps the logo up forever. A new renderer calls `startParallelCompileProbe`, or its waits end only by the 5 s limit.
- The post-processing chain is compiled in the animation loop before the frame (`RenderingManager.compilePostProcessing`). While the viewport is hidden, the loop also sizes it there and, when the size changed, requests the compile; a resize of a shown viewport sizes it inside the frame and requests none (it would come too late). `changeEffectPass` requests the compile itself. A pass option that builds a new program (a define, a generated shader source) must request it too, through `AOEffect.onProgramChange` or `RenderingManager.requestPostProcessingCompile()`, or the next frame links the program. Don't build passes inside the frame: that releases the compiled programs. Outside the frame, `renderingEngine.camera` is a placeholder until `cameraManager.resolveCamera()` has run.
- `createSession()` resolving is not "the model is on screen." Measure `EVENTTYPE.VIEWPORT.VIEWPORT_VISIBLE` (logo off), not session wall clock alone.
- Do not time `createSession` on an already-created viewport and treat that as cold-load UX. A ticket URL on `localhost:8080` also pays bundle parse plus the first GPU upload of every object.

## Scene bounding boxes and lines

- `GeometryData.boundingBox` is already the local AABB. World box: `geometry.boundingBox.clone().applyMatrix(node.worldMatrix)`.
- Point and line objects get `geometry.boundingBox` and `boundingSphere` from `GeometryData.boundingBox` in `GeometryLoader.createMesh` (not for morph targets), so three.js never walks their vertices at the first culling. A new path that creates points or lines must store them too.
- Do **not** `clone()` every object and `Box3.setFromObject(clone, true)` per node; that vertex-walked ~6k lines in ~8 s.
- Static line objects that share a `LineBasicMaterial` (aside from color) and a primitive mode are one `BatchedLines` per chunk (SS-10561), as triangle meshes are. With smooth lines on (default, SS-10875) a single line object that does not cast shadows is a `BatchedLines` of its own; otherwise it stays its own `THREE.Line`. Points are not batched. Do not merge line primitives ad hoc with clones.
