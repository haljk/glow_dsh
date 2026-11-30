package dev.haljk.glow.ui

/**
 * The single rectangle both 滑动 comparison layers are drawn into.
 *
 * Two independently fitted images end up at different scales as soon as their aspect
 * ratios differ, and the same face then sits at two different heights either side of the
 * divider — which makes the comparison worthless exactly when the shapes differ, which is
 * when you most want to look. The rectangle is therefore sized by the **result**: the
 * result is always shown whole, and a differently shaped original is cropped instead of
 * being shifted somewhere else. This is the rule the plugin version documents; both
 * halves have to agree on what "对比" shows.
 */
internal data class PhotoRect(val width: Float, val height: Float)

/**
 * Fit an [imageWidth]×[imageHeight] picture into the box, keeping its aspect ratio.
 *
 * An unknown image size falls back to the whole box: a rectangle that matches the box is
 * still one rectangle, so the two layers stay aligned even before a bitmap has decoded.
 */
internal fun photoRect(
    boxWidth: Float,
    boxHeight: Float,
    imageWidth: Int,
    imageHeight: Int,
): PhotoRect {
    if (boxWidth <= 0f || boxHeight <= 0f) return PhotoRect(0f, 0f)
    if (imageWidth <= 0 || imageHeight <= 0) return PhotoRect(boxWidth, boxHeight)
    val imageAspect = imageWidth.toFloat() / imageHeight.toFloat()
    val boxAspect = boxWidth / boxHeight
    return if (imageAspect > boxAspect) {
        PhotoRect(boxWidth, boxWidth / imageAspect)
    } else {
        PhotoRect(boxHeight * imageAspect, boxHeight)
    }
}
