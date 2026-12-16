precision highp float;

// suit.vert - nanotech particle vertex shader
// Per-particle size, color and alpha come from buffer attributes; the system
// runs in screen pixel space via an orthographic camera so landmarks and
// particles share one coordinate system.

attribute float aSize;
attribute vec3 aColor;
attribute float aAlpha;

uniform float uPixelRatio;

varying vec3 vColor;
varying float vAlpha;

void main() {
  vColor = aColor;
  vAlpha = aAlpha;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uPixelRatio;
  gl_Position = projectionMatrix * mvPosition;
}
