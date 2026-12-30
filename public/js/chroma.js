// Chroma key di GPU. Satu konteks WebGL dipakai bersama oleh semua sumber.
const VS = `attribute vec2 p;varying vec2 v;void main(){v=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}`;
const FS = `precision mediump float;varying vec2 v;uniform sampler2D t;uniform vec3 key;uniform float sim,smth,spill;
vec2 uvc(vec3 c){return vec2(dot(c,vec3(-.169,-.331,.5)),dot(c,vec3(.5,-.419,-.081)));}
void main(){vec3 c=texture2D(t,v).rgb;float d=distance(uvc(c),uvc(key));
float a=smoothstep(sim,sim+smth,d);float s=1.-smoothstep(sim,sim+smth+spill,d);
float g=dot(c,vec3(.299,.587,.114));c=mix(c,vec3(g),s);gl_FragColor=vec4(c*a,a);}`;
let gl, cv, loc;
function init() {
  cv = document.createElement('canvas');
  gl = cv.getContext('webgl', { premultipliedAlpha: true, preserveDrawingBuffer: false });
  if (!gl) return false;
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p); gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, x] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, x);
  loc = Object.fromEntries(['key', 'sim', 'smth', 'spill'].map(n => [n, gl.getUniformLocation(p, n)]));
  return true;
}
const rgb = c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255);
// Hasil disimpan per sumber, jadi cukup dihitung sekali per frame walau
// tampil di program, preview, dan ubin sekaligus.
export function keyed(src, img, w, h, fx, tick, maxW) {
  if (src.keyTick === tick && src.keyCv) return src.keyCv;
  const r = render(img, w, h, fx, maxW); if (r === img) return img;
  const k = src.keyCv ||= document.createElement('canvas');
  if (k.width !== r.width || k.height !== r.height) { k.width = r.width; k.height = r.height; }
  const c = src.keyCtx ||= k.getContext('2d'); c.globalCompositeOperation = 'copy'; c.drawImage(r, 0, 0);
  src.keyTick = tick; return k;
}
function render(img, w, h, fx, maxW) {
  if (cv === undefined && !init()) cv = null;
  if (!cv || !gl || gl.isContextLost()) return img;
  const s = Math.min(1, maxW / w); w = Math.round(w * s); h = Math.round(h * s);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  gl.viewport(0, 0, w, h);
  try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img); } catch { return img; }
  gl.uniform3fv(loc.key, rgb(fx.keyColor)); gl.uniform1f(loc.sim, fx.keySim); gl.uniform1f(loc.smth, Math.max(.001, fx.keySmooth)); gl.uniform1f(loc.spill, fx.keySpill);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  return cv;
}
