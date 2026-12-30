// Mengubah kanvas ke NV12 di GPU, lalu membacanya tanpa menahan render.
const VS = `#version 300 es
in vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;
const FS = `#version 300 es
precision highp float;uniform sampler2D t;uniform vec2 s;out vec4 o;
float Y(vec3 c){return dot(c,vec3(.1826,.6142,.0620))+.0627;}
vec2 UV(vec3 c){return vec2(dot(c,vec3(-.1006,-.3386,.4392)),dot(c,vec3(.4392,-.3989,-.0403)))+.502;}
vec3 at(float x,float y){return texture(t,vec2(x,y)/s).rgb;}
void main(){float c=floor(gl_FragCoord.x)*4.,r=floor(gl_FragCoord.y);
if(r<s.y){r+=.5;o=vec4(Y(at(c+.5,r)),Y(at(c+1.5,r)),Y(at(c+2.5,r)),Y(at(c+3.5,r)));}
else{r=(r-s.y)*2.+1.;o=vec4(UV(at(c+1.,r)),UV(at(c+3.,r)));}}`;
export class Nv12Reader {
  constructor(w, h) {
    this.w = w; this.h = h; this.size = w * h * 3 / 2;
    const cv = new OffscreenCanvas(w / 4, h * 1.5), gl = this.gl = cv.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false });
    if (!gl) throw new Error('GPU tidak mendukung kamera virtual');
    const sh = (t, s) => { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); return x; }, p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'Shader gagal');
    gl.useProgram(p); gl.uniform2f(gl.getUniformLocation(p, 's'), w, h);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.viewport(0, 0, w / 4, h * 1.5);
    this.free = [0, 1, 2].map(() => { const b = gl.createBuffer(); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, this.size, gl.STREAM_READ); return b; }); this.wait = [];
  }
  // Memasukkan satu frame dan mengembalikan frame sebelumnya yang sudah siap.
  frame(cv) {
    const gl = this.gl; if (gl.isContextLost()) return null; let out = null;
    while (this.wait.length) {
      const j = this.wait[0], st = gl.clientWaitSync(j.f, gl.SYNC_FLUSH_COMMANDS_BIT, 0); if (st === gl.TIMEOUT_EXPIRED) break;
      gl.deleteSync(j.f); this.wait.shift(); this.free.push(j.b);
      if (st !== gl.WAIT_FAILED) { out ||= new Uint8Array(this.size); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, j.b); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out); }
    }
    const b = this.free.shift();
    if (b) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.readPixels(0, 0, this.w / 4, this.h * 1.5, gl.RGBA, gl.UNSIGNED_BYTE, 0); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.wait.push({ b, f: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) }); gl.flush();
    }
    return out;
  }
  close() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
