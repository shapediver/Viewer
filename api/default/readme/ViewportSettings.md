## Viewport Settings

### enableAR

> Option to enable / disable the AR (Augmented Reality) functionality for this viewport. (default: true)
>
> This setting is used purely for UI purposes, it does not have any influence on the viewport itself.

### arScale

> The scaling factor that is used when exporting the scene for AR (Augmented Reality).
>
> The unit system used by AR is meter, therefore this scaling factor needs to be chosen
> such that scene coordinates are transformed to meters.

### arTranslation

> The translation factor that is used when exporting the scene for AR (Augmented Reality). The unit system used by AR is meter.

### arRotation

> The rotation factor that is used when exporting the scene for AR (Augmented Reality). The unit system used by AR is meter.

### ambientOcclusion

> Option to enable / disable the ambient occlusion post-processing. (default: false)

### ambientOcclusionIntensity

> The ambient occlusion intensity.

### ambientOcclusionWhileMoving

> Whether ambient occlusion is drawn while the camera moves. (default: true)
>
> With false, frames drawn while the camera moves leave the ambient occlusion out. It returns at full strength on the first frame of the beauty rendering after the camera stopped ({@link beautyRenderDelay} after the stop).

### renderScaleWhileMoving

> The fraction of the drawing buffer's width and height that frames are rendered at while the camera moves, 0.25 to 1. (default: 1)
>
> It is the scale of the first frames of each camera move and the top of the adaptive range of {@link renderScaleWhileMovingMin}. With 1 and a lower {@link renderScaleWhileMovingMin}, each move starts at full size and the scale drops only while frames are slow. Applying settings sets 1.
>
> When the scale can drop below 1 (this setting or {@link renderScaleWhileMovingMin} below 1; not with the default 1 / 1), frames drawn while the camera moves at a scale below 1 use fewer pixels and are enlarged in the last pass of the post-processing, see {@link renderScaleFilter}. The drawing buffer, the canvas and screenshots stay at full size. After the camera stops, the frames return to full size right away, but keep the moving settings (for example {@link ambientOcclusionWhileMoving}) until the beauty rendering starts ({@link beautyRenderDelay} later). When the viewer fades from a copy of the last moving frame (HDR accumulation without temporal anti-aliasing, see below), they stay small until the beauty rendering starts. An autorotating camera counts as moving: it uses the smaller size and adapts the scale like a drag. With the post-processing option `temporalAntiAliasing` (`temporalAntiAliasingMobile` on mobile) on, its anti-aliased image is kept when the size switches. With `accumulationMode = "hdr"` and more than 1 accumulation frame, the beauty rendering fades in from the last moving frame over its first 7 frames (fewer with fewer accumulation frames). Otherwise the still image replaces the last moving frame at once. With `accumulationMode = "hdr"` and more than 1 accumulation frame but without temporal anti-aliasing (off, or with `"ssaa"` and no screen-space reflection or background-masked bloom), the viewer keeps a copy of the last moving frame and fades from it in the same way, at the cost of two more render targets of the drawing-buffer size and one copy per moving frame. A canvas resize, also one done by a screenshot, drops the kept image or copy. The screen-space reflection history still starts over. Points keep their size on screen while the scale is below 1. It has no effect without post-processing or with manual post-processing.

### renderScaleWhileMovingMin

> The lowest render scale while the camera moves, 0.25 to 1. (default: 1)
>
> When it is below {@link renderScaleWhileMoving} (also when that is 1), the scale adapts to the frame time: each camera move starts at {@link renderScaleWhileMoving} (a drag that starts while the camera still glides, or right after it stops, continues that move), the scale drops while the median of 8 moving frames is slower than about 22 ms (if the first check of a move finds slow frames, the scale jumps straight to the value expected to reach about 16 ms per frame, at least one 0.1 step; after that it moves in 0.1 steps), and rises again while it is faster than 14 ms, up to {@link renderScaleWhileMoving}. Autorotation counts as one long move: it adapts too, and starts again at {@link renderScaleWhileMoving} on any redraw request, for example a scene, settings or canvas size change, or a hover highlight. 0.5 is recommended for jewelry. Applying settings sets 1. With 1, or any value from {@link renderScaleWhileMoving} up, the scale stays at {@link renderScaleWhileMoving}.

### settleReflectionsOverFrames

> Whether the first frame of an accumulated still image settles its screen-space reflections over the next frames. (default: false)
>
> With false, that frame is drawn six times within one frame. With true, it is drawn twice and then once more on each of the next 4 frames, each reflecting the one before: no long frame at the camera stop, the same still image, 4 frames later.

### smoothLines

> Whether lines are drawn as smooth screen-space lines. (default: true)
>
> With true, lines are 1 CSS pixel wide at every device pixel ratio and smooth their own edges, so they crawl much less while the camera moves. In a screenshot with an explicit resolution, the line width scales with the image: the width in image pixels is 1 CSS pixel times image height over viewport height. A line in front of glass or of a later-drawn object stays in front of it, unless the line is transparent and does not write depth (blend alpha mode). With false, lines are drawn as before: one pixel of the drawing buffer wide, smoothed only by the canvas anti-aliasing, which post-processing effects turn off. Some lines are always drawn as before, for example highlighted lines (hover, selection), the node being dragged, dashed lines, transparent lines that write depth, lines that cast shadows and very large line objects. The viewport settings don't store it yet: applying settings sets true.

### renderScaleFilter

> How the smaller frames of {@link renderScaleWhileMoving} are enlarged. (default: "bilinear")
>
> "bicubic" is sharper and adds one pass at the end of the post-processing.
>
> "sharp" is "bicubic" plus a sharpening in the same pass (fixed strength 0.5; the sharpening never pushes a pixel past its brightest or darkest neighbour), applied to the smaller frames while the camera moves. Moving frames at full size are neither enlarged nor sharpened. With `accumulationMode = "hdr"` and more than 1 accumulation frame it fades out over the frames after the stop when the last moving frame was smaller than full size; otherwise it ends at the stop. Screenshots are not sharpened. "sharp" is recommended for jewelry. Applying settings sets "bilinear".

### automaticResizing

> Option to enable / disable the automatic resizing of the viewport to changes of the {@link canvas}. (default: true)

### beautyRenderBlendingDuration

> The duration used by the beauty rendering to blend in (milliseconds).

### beautyRenderDelay

> The delay after which the beauty rendering starts (milliseconds).

### busyModeDisplay

> The mode used to indicate that the viewport is busy. (default: BUSY_MODE_DISPLAY.SPINNER)
>
> Whenever the busy mode gets toggled, the events {@link EVENTTYPE_VIEWPORT.BUSY_MODE_ON} and {@link EVENTTYPE_VIEWPORT.BUSY_MODE_OFF} will be emitted.

### clearAlpha

> The clear alpha value of the viewport.
>
> Use this to influence the background appearance of the viewport.

### clearColor

> The clear color value of the viewport. (default: "#e2e2e2ff")
>
> Use this to influence the background appearance of the viewport.

### environmentMap

> The environment map used by the viewport.
>
> You can either use the HDR maps at {@link ENVIRONMENT_MAP} or the LDR legacy maps at {@link ENVIRONMENT_MAP_CUBE}.
>
> Additionally, you can specify your own maps. For HDR maps, provide a link to a .hdr file, for LDR provide the folder where the six cube map images are located.

### environmentMapAsBackground

> Option to set the environment map as the background of the viewport. (default: false)

### environmentMapResolution

> The environment map resolution that is used for preset cube maps.

### gridColor

> The color of the grid.

### gridVisibility

> Option to enable / disable the grid. (default: false)

### groundPlaneColor

> The color of the ground plane. (default: "#636363ff")

### groundPlaneVisibility

> Option to enable / disable the ground plane. (default: false)

### groundPlaneShadowColor

> The color of the ground plane shadow.

### groundPlaneShadowVisibility

> Option to enable / disable the ground plane shadow. (default: false)

### outputEncoding

> The encoding that is used for the output texture. (default: TEXTURE_ENCODING.SRGB)
>
> This is the texture that is rendered to the screen.

### physicallyCorrectLights

> Option to enable / disable the physically correct lights. (default: true)

### pointSize

> The point size that is used for rendering point data.

### sessionSettingsId

> Optional identifier of the session to be used for loading / persisting settings of the viewport.
>
> This is ignored in case {@link sessionSettingsMode} is not {@link SESSION_SETTINGS_MODE.MANUAL}.

### sessionSettingsMode

> Allows to control which session to use for loading / persisting settings of the viewport (default: {@link SESSION_SETTINGS_MODE.FIRST}).
>
> With {@link SESSION_SETTINGS_MODE.NONE} the viewport never gets settings of a session. It starts with the default settings of new models instead.

### shadows

> Option to enable / disable rendering of shadows. (default: true)

### shadowFilter

> How the shadow of a light is filtered. (default: "smooth")
>
> "smooth" smooths the shadow edge (16 shadow-map reads per pixel). "hard" reads the shadow map once per pixel: the edge is aliased, `softShadows` has no effect, and the shader programs are smaller and faster to compile.

### show

> Option to show / hide the viewport.
>
> This will disable rendering, and hide the canvas behind the logo.
> Using this setting especially makes sense with {@link VISIBILITY_MODE.MANUAL} where you can decide at what point you first want to show the scene.

### showStatistics

> Option to show / hide rendering statistics overlayed to the viewport. (default: false)

### softShadowsWhileMoving

> Whether soft shadows are drawn while the camera moves. (default: true)
>
> With false, frames drawn while the camera moves show hard shadows. After the camera stopped, the soft shadows fade in as before.

### textureEncoding

> The encoding that is used for textures. (default: TEXTURE_ENCODING.SRGB)

### toneMapping

> The tone mapping that is used. (default: TONE_MAPPING.ACES_FILMIC)

### toneMappingExposure

> The intensity of the tone mapping.

### type

> The type of rendering of this viewport.

### visualizeAttributes

> A possibility to visualize the attributes of the scene in any way you want.
>
> Please have a look at the {@link https://help.shapediver.com/doc/Attribute-Visualization.1856733198.html|help desk} documentation for more information.
>
> Provide a callback that transforms a {@link ISDTFItemData} to a {@link ISDTFAttributeVisualizationData}.
>
> The {@link ISDTFOverview} provides general information like min and max values for numbers or the available options for strings.
