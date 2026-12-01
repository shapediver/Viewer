# Soft-shadow blend

- `shaders/PCSS.ts` `getShadow` returns the 9-tap result when `blending == 0.0` and does not call `getPCSSShadow`. Apply `shadowIntensity` on that path. The final `mix(1.0, shadow, shadowIntensity)` is only reached when the blend is above zero.
- `blending` is 0 when `softShadows` is off, and on the first beauty frame while the fade duration is still 0. Any weight above 0 still runs the PCSS kernel.
- `deactivateBeautyRenderShaders` sets the blend to 0.1, not 0. An orbit therefore still samples PCSS. Do not treat 0.1 as hard shadows, and do not change that weight from a shader-only task.
- The fade is drawn in 16 steps (`BEAUTY_FADE_STEPS`). `animate()` adds `deltaTime` to `_softShadowRenderingDurationActive` on every fade tick, drawn or not, and skips the draw while the step is unchanged; `paintFrame()` no longer keeps the time. Step k shows the look of time k × duration / 16, so the last step is exactly the settled look and a duration of 0 is step 16. Step 0 is not drawn (the frame on screen stands). Camera, size, shadow map and pixel ratio changes still draw, and the last step and its accumulation frames are never skipped.
