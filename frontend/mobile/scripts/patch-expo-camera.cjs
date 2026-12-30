#!/usr/bin/env node
/**
 * Idempotent postinstall patch for expo-camera on Android:
 * Adds `selectedLens`, `getAvailableLenses()`, `onAvailableLensesChanged`,
 * and true <1.0x (0.5x/0.6x) Ultra-Wide + smooth 1x-8x zoom support via CameraX.
 */
const fs = require('node:fs');
const path = require('node:path');

const cameraDir = path.join(
  __dirname,
  '..',
  'node_modules',
  'expo-camera',
  'android',
  'src',
  'main',
  'java',
  'expo',
  'modules',
  'camera'
);

const viewPath = path.join(cameraDir, 'ExpoCameraView.kt');
const modulePath = path.join(cameraDir, 'CameraViewModule.kt');

if (!fs.existsSync(viewPath) || !fs.existsSync(modulePath)) {
  console.log('[patch-expo-camera] expo-camera Android source not found; skipping.');
  process.exit(0);
}

let viewSrc = fs.readFileSync(viewPath, 'utf8');
if (!viewSrc.includes('var selectedLens: String? = null')) {
  viewSrc = viewSrc.replace(
    `  @SuppressLint("UnsafeOptInUsageError")
  suspend fun createCamera() {`,
    `  @SuppressLint("UnsafeOptInUsageError")
  @OptIn(ExperimentalCamera2Interop::class)
  suspend fun createCamera() {`
  );
  viewSrc = viewSrc.replace(
    `  var zoom: Float = 0f
    set(value) {
      field = value
      setCameraZoom(value)
    }`,
    `  var zoom: Float = 0f
    set(value) {
      field = value
      setCameraZoom(value)
    }

  var selectedLens: String? = null
    set(value) {
      field = value
      val minZ = camera?.cameraInfo?.zoomState?.value?.minZoomRatio ?: 1f
      if (camera != null && minZ < 0.95f) {
        setCameraZoom(zoom)
      } else if (camera != null) {
        shouldCreateCamera = true
      }
    }`
  );

  viewSrc = viewSrc.replace(
    '  private val onCameraReady by EventDispatcher<Unit>()',
    `  private val onCameraReady by EventDispatcher<Unit>()
  private val onAvailableLensesChanged by EventDispatcher<Map<String, Any>>()`
  );

  viewSrc = viewSrc.replace(
    `    val cameraSelector = CameraSelector.Builder()
      .requireLensFacing(lensFacing.mapToCharacteristic())
      .build()`,
    `    val desiredLens = selectedLens
    val targetFacing = lensFacing.mapToCharacteristic()
    val cameraSelector = CameraSelector.Builder()
      .requireLensFacing(targetFacing)
      .apply {
        if (!desiredLens.isNullOrEmpty()) {
          addCameraFilter(
            androidx.camera.core.CameraFilter { infos ->
              val entries = infos.mapNotNull { info ->
                val focals = try {
                  Camera2CameraInfo.from(info)
                    .getCameraCharacteristic(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)
                } catch (_: Throwable) {
                  null
                }
                val focal = focals?.minOrNull()
                if (focal != null) Pair(info, focal) else null
              }
              if (entries.size <= 1) {
                infos
              } else {
                val sorted = entries.sortedBy { it.second }
                val chosen = when (desiredLens) {
                  "builtInUltraWideCamera" -> sorted.first().first
                  "builtInTelephotoCamera" -> sorted.last().first
                  else -> if (sorted.size >= 2) sorted[1].first else sorted.first().first
                }
                listOf(chosen)
              }
            }
          )
        }
      }
      .build()`
  );

  viewSrc = viewSrc.replace(
    `  private fun setCameraZoom(value: Float) {
    val maxZoomRatio = camera?.cameraInfo?.zoomState?.value?.maxZoomRatio ?: 1f
    val targetZoomRatio = max(1f, min(maxZoomRatio, value.coerceIn(0f, 1f) * maxZoomRatio))
    camera?.cameraControl?.setZoomRatio(targetZoomRatio)
  }`,
    `  private fun setCameraZoom(value: Float) {
    val zoomState = camera?.cameraInfo?.zoomState?.value
    val minZoomRatio = zoomState?.minZoomRatio ?: 1f
    val maxZoomRatio = min(zoomState?.maxZoomRatio ?: 1f, 8f)
    val baseZoom = if (selectedLens == "builtInUltraWideCamera" && minZoomRatio < 0.95f) {
      minZoomRatio
    } else {
      max(minZoomRatio, 1f)
    }
    val clamped = value.coerceIn(0f, 1f)
    val targetZoomRatio = max(
      minZoomRatio,
      min(maxZoomRatio, baseZoom + (maxZoomRatio - baseZoom) * clamped)
    )
    camera?.cameraControl?.setZoomRatio(targetZoomRatio)
  }

  @OptIn(ExperimentalCamera2Interop::class)
  fun getAvailableLenses(): List<String> {
    val lenses = mutableListOf<String>()
    val zoomState = camera?.cameraInfo?.zoomState?.value
    val minZoomRatio = zoomState?.minZoomRatio ?: 1f
    val maxZoomRatio = zoomState?.maxZoomRatio ?: 1f

    val targetFacing = lensFacing.mapToCharacteristic()
    val matchingFocals = cameraProvider?.availableCameraInfos
      ?.filter { info ->
        try {
          Camera2CameraInfo.from(info)
            .getCameraCharacteristic(CameraCharacteristics.LENS_FACING) == targetFacing
        } catch (_: Throwable) {
          false
        }
      }
      ?.mapNotNull { info ->
        try {
          Camera2CameraInfo.from(info)
            .getCameraCharacteristic(CameraCharacteristics.LENS_INFO_AVAILABLE_FOCAL_LENGTHS)
            ?.minOrNull()
        } catch (_: Throwable) {
          null
        }
      }
      ?.distinct()
      ?.sorted()
      ?: emptyList()

    if (minZoomRatio < 0.95f || matchingFocals.size >= 2) {
      lenses.add("builtInUltraWideCamera")
    }
    lenses.add("builtInWideAngleCamera")
    if (maxZoomRatio >= 2f || matchingFocals.size >= 3) {
      lenses.add("builtInTelephotoCamera")
    }
    return lenses
  }`
  );

  viewSrc = viewSrc.replace(
    `        CameraState.Type.OPEN -> {
          onCameraReady(Unit)
          setTorchEnabled(enableTorch)
        }`,
    `        CameraState.Type.OPEN -> {
          onCameraReady(Unit)
          setTorchEnabled(enableTorch)
          setCameraZoom(zoom)
          onAvailableLensesChanged(mapOf("lenses" to getAvailableLenses()))
        }`
  );

  fs.writeFileSync(viewPath, viewSrc, 'utf8');
  console.log('[patch-expo-camera] Patched ExpoCameraView.kt successfully.');
}

let modSrc = fs.readFileSync(modulePath, 'utf8');
if (!modSrc.includes('Prop("selectedLens")')) {
  modSrc = modSrc.replace(
    `      Prop("zoom") { view, zoom: Float? ->
        zoom?.let {
          if (view.zoom != it) {
            view.zoom = it
          }
        } ?: run {
          if (view.zoom != 0f) {
            view.zoom = 0f
          }
        }
      }`,
    `      Prop("zoom") { view, zoom: Float? ->
        zoom?.let {
          if (view.zoom != it) {
            view.zoom = it
          }
        } ?: run {
          if (view.zoom != 0f) {
            view.zoom = 0f
          }
        }
      }

      Prop("selectedLens") { view, lens: String? ->
        if (view.selectedLens != lens) {
          view.selectedLens = lens
        }
      }`
  );

  modSrc = modSrc.replace(
    `      AsyncFunction("getAvailablePictureSizes") { view: ExpoCameraView ->
        return@AsyncFunction view.getAvailablePictureSizes()
      }`,
    `      AsyncFunction("getAvailablePictureSizes") { view: ExpoCameraView ->
        return@AsyncFunction view.getAvailablePictureSizes()
      }

      AsyncFunction("getAvailableLenses") { view: ExpoCameraView ->
        return@AsyncFunction view.getAvailableLenses()
      }`
  );

  fs.writeFileSync(modulePath, modSrc, 'utf8');
  console.log('[patch-expo-camera] Patched CameraViewModule.kt successfully.');
}
