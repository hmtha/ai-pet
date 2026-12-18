'use strict';

/**
 * PetRenderer —— 伪 Live2D 网格形变渲染器。
 * 将整张立绘绑定到一张细分网格上，用程序化形变模拟
 * 呼吸、身体摇摆、上下浮动等 Live2D 式动作；
 * 情绪切换采用同网格双纹理交叉淡入淡出，因此切换自由流畅。
 */
class PetRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      preserveDrawingBuffer: false
    });
    if (!this.gl) throw new Error('WebGL 不可用');

    const gl = this.gl;
    this.program = this._buildProgram(VERT_SRC, FRAG_SRC);
    gl.useProgram(this.program);

    this.aPos = gl.getAttribLocation(this.program, 'a_pos');
    this.aUv = gl.getAttribLocation(this.program, 'a_uv');
    this.uTex = gl.getUniformLocation(this.program, 'u_tex');
    this.uAlpha = gl.getUniformLocation(this.program, 'u_alpha');

    this._buildMesh(10, 16);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    this.textures = {};   // file -> WebGLTexture
    this.currentFile = null;
    this.nextFile = null;
    this.crossT = 1;      // 0 -> fully current, 1 -> fully next
    this.scale = 1.0;
    this.bounce = 0;      // 情绪切换弹跳脉冲
    this._bounceStart = -1e9;

    this.talking = false;
    this._raf = null;
    this._last = performance.now();
  }

  _buildProgram(vs, fs) {
    const gl = this.gl;
    const compile = (type, src) => {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error('shader: ' + gl.getShaderInfoLog(sh));
      }
      return sh;
    };
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('link: ' + gl.getProgramInfoLog(p));
    }
    return p;
  }

  _buildMesh(cols, rows) {
    const gl = this.gl;
    this.cols = cols;
    this.rows = rows;

    const pos = new Float32Array((cols + 1) * (rows + 1) * 2);
    const uv = new Float32Array((cols + 1) * (rows + 1) * 2);
    const idx = [];
    let p = 0;
    for (let y = 0; y <= rows; y++) {
      for (let x = 0; x <= cols; x++) {
        const nx = x / cols;
        const ny = y / rows;
        pos[p * 2] = nx;
        pos[p * 2 + 1] = ny;
        uv[p * 2] = nx;
        uv[p * 2 + 1] = ny;
        p++;
      }
    }
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const a = y * (cols + 1) + x;
        const b = a + 1;
        const c = a + (cols + 1);
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }

    this.vertexCount = p;

    this.posBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);

    this.uvBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.aUv);
    gl.vertexAttribPointer(this.aUv, 2, gl.FLOAT, false, 0, 0);

    this.indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);

    this.pos = new Float32Array(pos.length);
  }

  loadTexture(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const gl = this.gl;
          const tex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          resolve(tex);
        } catch (e) {
          reject(e);
        }
      };
      img.onerror = () => reject(new Error('图片加载失败: ' + url));
      img.src = url;
    });
  }

  async loadTextures(fileList) {
    // fileList: [{file, url}]
    const jobs = fileList.map(async (f) => {
      const tex = await this.loadTexture(f.url);
      this.textures[f.file] = tex;
      return f.file;
    });
    return Promise.all(jobs);
  }

  /** 设置当前显示的表情纹理（无过渡）。 */
  setEmotionImmediate(file) {
    if (this.textures[file]) {
      this.currentFile = file;
      this.nextFile = file;
      this.crossT = 1;
    }
  }

  /** 平滑切换到目标表情。 */
  setEmotion(file) {
    if (!file || !this.textures[file]) return;
    if (this.currentFile === file && this.crossT >= 1) return;
    // 从“当前显示”出发，交叉淡入到目标
    const from = this.crossT >= 1 ? this.currentFile : this.nextFile;
    this.currentFile = from || file;
    this.nextFile = file;
    this.crossT = 0;
    this._triggerBounce();
  }

  _triggerBounce() {
    this._bounceStart = performance.now();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  start() {
    const loop = (now) => {
      this.render(now);
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  stop() {
    if (this._raf) cancelAnimationFrame(this._raf);
    this._raf = null;
  }

  render(now) {
    const gl = this.gl;
    if (!this.currentFile || !this.textures[this.currentFile]) return;

    this.resize();
    gl.clear(gl.COLOR_BUFFER_BIT);

    const t = now / 1000;
    const breath = Math.sin(t * 2 * Math.PI * 0.22);
    const sway = Math.sin(t * 2 * Math.PI * 0.07 + 1.3);
    const bob = Math.sin(t * 2 * Math.PI * 0.6);

    // 弹跳脉冲（情绪切换）
    let bounce = 0;
    const dtBounce = now - this._bounceStart;
    if (dtBounce < 380) {
      const k = dtBounce / 380;
      bounce = Math.sin(k * Math.PI) * 0.045;
    }

    const scale = this.scale * (1 + bounce);

    // 呼吸 / 摇摆 / 浮动 / 头发微动
    const breatheX = 1 + breath * 0.016;
    const breatheY = 1 + breath * 0.022;
    const swayA = sway * 0.034;
    const cosS = Math.cos(swayA), sinS = Math.sin(swayA);
    const pivotBX = 0.5, pivotBY = 0.42;
    const pivotFX = 0.5, pivotFY = 0.97;

    const pos = this.pos;
    const cols = this.cols, rows = this.rows;
    let p = 0;
    for (let y = 0; y <= rows; y++) {
      for (let x = 0; x <= cols; x++) {
        let nx = x / cols;
        let ny = y / rows;

        // 呼吸（以胸口为锚点缩放）
        let px = pivotBX + (nx - pivotBX) * breatheX;
        let py = pivotBY + (ny - pivotBY) * breatheY;

        // 摇摆（以脚底附近为轴旋转）
        const rx = px - pivotFX;
        const ry = py - pivotFY;
        px = pivotFX + rx * cosS - ry * sinS;
        py = pivotFY + rx * sinS + ry * cosS;

        // 整体上下浮动
        py += bob * 0.010;

        // 头发 / 上半身次级微摆（越靠上越明显）
        const topWeight = Math.max(0, 1 - ny * 2.2); // 上半身权重
        px += Math.sin(t * 1.35 + ny * 6.5) * 0.006 * topWeight;

        // 缩放（以脚底为锚点）
        px = 0.5 + (px - 0.5) * scale;
        py = 1.0 + (py - 1.0) * scale;

        pos[p * 2] = px;
        pos[p * 2 + 1] = py;
        p++;
      }
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);

    // 交叉淡入淡出
    this.crossT = Math.min(1, this.crossT + 0.045); // ~22帧过渡
    const cur = this.textures[this.currentFile];
    const nxt = this.textures[this.nextFile || this.currentFile];

    if (cur === nxt || this.crossT >= 1) {
      this._draw(cur, 1);
    } else {
      this._draw(cur, 1 - this.crossT);
      this._draw(nxt, this.crossT);
    }
  }

  _draw(tex, alpha) {
    const gl = this.gl;
    if (!tex) return;
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.uTex, 0);
    gl.uniform1f(this.uAlpha, alpha);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuffer);
    gl.drawElements(gl.TRIANGLES, this.cols * this.rows * 6, gl.UNSIGNED_SHORT, 0);
  }
}

const VERT_SRC = `
attribute vec2 a_pos;
attribute vec2 a_uv;
varying vec2 v_uv;
void main() {
  v_uv = a_uv;
  vec2 clip = vec2(a_pos.x * 2.0 - 1.0, 1.0 - a_pos.y * 2.0);
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
void main() {
  vec4 c = texture2D(u_tex, v_uv);
  gl_FragColor = vec4(c.rgb * u_alpha, c.a * u_alpha);
}
`;
