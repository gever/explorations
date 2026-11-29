/**
 * 3D Extruded Polygon Renderer with Lighting Effects
 * Supports WebGL per-pixel Blinn-Phong shading + ground reference grid,
 * with automatic 2D Canvas software-shaded 3D fallback if WebGL is unavailable.
 */
window.ExtruderRenderer3D = (function () {
    'use strict';

    // Basic 4x4 matrix helpers (column-major for WebGL)
    function mat4Identity() {
        return new Float32Array([
            1, 0, 0, 0,
            0, 1, 0, 0,
            0, 0, 1, 0,
            0, 0, 0, 1
        ]);
    }

    function mat4Perspective(fovRad, aspect, near, far) {
        const f = 1.0 / Math.tan(fovRad / 2);
        const nf = 1 / (near - far);
        return new Float32Array([
            f / aspect, 0, 0, 0,
            0, f, 0, 0,
            0, 0, (far + near) * nf, -1,
            0, 0, (2 * far * near) * nf, 0
        ]);
    }

    function mat4LookAt(eye, center, up) {
        let zx = eye[0] - center[0], zy = eye[1] - center[1], zz = eye[2] - center[2];
        let len = Math.hypot(zx, zy, zz) || 1;
        zx /= len; zy /= len; zz /= len;

        let xx = up[1] * zz - up[2] * zy;
        let xy = up[2] * zx - up[0] * zz;
        let xz = up[0] * zy - up[1] * zx;
        len = Math.hypot(xx, xy, xz) || 1;
        xx /= len; xy /= len; xz /= len;

        const yx = zy * xz - zz * xy;
        const yy = zz * xx - zx * xz;
        const yz = zx * xy - zy * xx;

        return new Float32Array([
            xx, yx, zx, 0,
            xy, yy, zy, 0,
            xz, yz, zz, 0,
            -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
            -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
            -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
            1
        ]);
    }

    function mat4Multiply(a, b) {
        const out = new Float32Array(16);
        for (let col = 0; col < 4; col++) {
            for (let row = 0; row < 4; row++) {
                out[col * 4 + row] =
                    a[0 * 4 + row] * b[col * 4 + 0] +
                    a[1 * 4 + row] * b[col * 4 + 1] +
                    a[2 * 4 + row] * b[col * 4 + 2] +
                    a[3 * 4 + row] * b[col * 4 + 3];
            }
        }
        return out;
    }

    class Preview3D {
        constructor(canvas) {
            this.canvas = canvas;
            this.yaw = -0.65;      // Horizontal orbit angle (radians)
            this.pitch = 0.58;     // Vertical elevation angle (radians)
            this.zoomFactor = 1.0; // User zoom multiplier
            this.autoRotate = true;
            this.showWireframe = true;

            this.mesh = null;
            this.isDragging = false;
            this.lastMouse = { x: 0, y: 0 };

            this.gl = null;
            this.ctx2d = null;
            this._initContext();
            this._bindInteraction();
            this._startLoop();
        }

        _initContext() {
            const gl = this.canvas.getContext('webgl', { antialias: true, alpha: false }) ||
                       this.canvas.getContext('experimental-webgl', { antialias: true, alpha: false });
            if (gl) {
                this.gl = gl;
                this._initWebGL(gl);
            } else {
                this.ctx2d = this.canvas.getContext('2d');
            }
        }

        _compileShader(gl, type, source) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                console.warn('WebGL shader error:', gl.getShaderInfoLog(shader));
                gl.deleteShader(shader);
                return null;
            }
            return shader;
        }

        _createProgram(gl, vsSource, fsSource) {
            const vs = this._compileShader(gl, gl.VERTEX_SHADER, vsSource);
            const fs = this._compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
            if (!vs || !fs) return null;
            const prog = gl.createProgram();
            gl.attachShader(prog, vs);
            gl.attachShader(prog, fs);
            gl.linkProgram(prog);
            if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
                console.warn('WebGL link error:', gl.getProgramInfoLog(prog));
                return null;
            }
            return prog;
        }

        _initWebGL(gl) {
            // Phong/Blinn-Phong lit mesh shader
            const meshVS = `
                attribute vec3 aPosition;
                attribute vec3 aNormal;
                uniform mat4 uViewProj;
                uniform vec3 uCenterOffset;
                varying vec3 vWorldPos;
                varying vec3 vNormal;
                void main() {
                    vec3 pos = aPosition - uCenterOffset;
                    vWorldPos = pos;
                    vNormal = aNormal;
                    gl_Position = uViewProj * vec4(pos, 1.0);
                }
            `;

            const meshFS = `
                precision mediump float;
                varying vec3 vWorldPos;
                varying vec3 vNormal;
                uniform vec3 uEyePos;
                uniform vec3 uBaseColor;
                uniform float uHalfHeight;

                void main() {
                    vec3 N = normalize(vNormal);
                    vec3 V = normalize(uEyePos - vWorldPos);

                    // Key light (warm top-front-right)
                    vec3 L1 = normalize(vec3(0.55, -0.65, 0.85));
                    vec3 H1 = normalize(L1 + V);
                    float diff1 = max(dot(N, L1), 0.0);
                    float spec1 = pow(max(dot(N, H1), 0.0), 42.0);

                    // Cool fill light (left-back)
                    vec3 L2 = normalize(vec3(-0.7, 0.5, 0.35));
                    float diff2 = max(dot(N, L2), 0.0);

                    // Rim / bottom bounce light
                    vec3 L3 = normalize(vec3(0.1, 0.8, -0.5));
                    float diff3 = max(dot(N, L3), 0.0);

                    // Subtle vertical gradient for depth cueing
                    float heightFactor = clamp((vWorldPos.z + uHalfHeight) / max(uHalfHeight * 2.0, 1.0), 0.0, 1.0);
                    vec3 albedo = mix(uBaseColor * 0.82, uBaseColor * 1.08, heightFactor);

                    // Fresnel rim effect
                    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.22;

                    vec3 ambient = vec3(0.16, 0.19, 0.25);
                    vec3 keyColor = vec3(1.0, 0.97, 0.92) * diff1 * 0.78;
                    vec3 fillColor = vec3(0.45, 0.65, 0.95) * diff2 * 0.34;
                    vec3 bounceColor = vec3(0.25, 0.35, 0.45) * diff3 * 0.18;
                    vec3 specular = vec3(0.95, 0.98, 1.0) * spec1 * 0.42 + vec3(0.4, 0.7, 1.0) * fresnel;

                    vec3 color = albedo * (ambient + keyColor + fillColor + bounceColor) + specular;
                    gl_FragColor = vec4(color, 1.0);
                }
            `;

            // Simple line shader for reference floor grid & mesh edges
            const lineVS = `
                attribute vec3 aPosition;
                uniform mat4 uViewProj;
                uniform vec3 uCenterOffset;
                void main() {
                    vec3 pos = aPosition - uCenterOffset;
                    gl_Position = uViewProj * vec4(pos, 1.0);
                }
            `;

            const lineFS = `
                precision mediump float;
                uniform vec4 uColor;
                void main() {
                    gl_FragColor = uColor;
                }
            `;

            this.meshProg = this._createProgram(gl, meshVS, meshFS);
            this.lineProg = this._createProgram(gl, lineVS, lineFS);

            this.posBuffer = gl.createBuffer();
            this.normBuffer = gl.createBuffer();
            this.edgeBuffer = gl.createBuffer();
            this.gridBuffer = gl.createBuffer();

            this.meshVertexCount = 0;
            this.edgeVertexCount = 0;
        }

        _bindInteraction() {
            this.canvas.addEventListener('mousedown', (e) => {
                this.isDragging = true;
                this.autoRotate = false;
                this.lastMouse.x = e.clientX;
                this.lastMouse.y = e.clientY;
                const toggleBtn = document.getElementById('toggleAutoRotateBtn');
                if (toggleBtn) toggleBtn.classList.remove('active');
            });

            window.addEventListener('mousemove', (e) => {
                if (!this.isDragging) return;
                const dx = e.clientX - this.lastMouse.x;
                const dy = e.clientY - this.lastMouse.y;
                this.lastMouse.x = e.clientX;
                this.lastMouse.y = e.clientY;

                this.yaw += dx * 0.012;
                this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy * 0.012));
            });

            window.addEventListener('mouseup', () => {
                this.isDragging = false;
            });

            this.canvas.addEventListener('wheel', (e) => {
                e.preventDefault();
                const factor = e.deltaY > 0 ? 1.1 : 0.91;
                this.zoomFactor = Math.max(0.35, Math.min(3.5, this.zoomFactor * factor));
            }, { passive: false });
        }

        resetView() {
            this.yaw = -0.65;
            this.pitch = 0.58;
            this.zoomFactor = 1.0;
        }

        updateMesh(points, height) {
            this.mesh = window.ExtruderGeometry.buildExtrudedMesh(points, height);
            const gl = this.gl;
            if (!gl || !this.mesh) return;

            gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, this.mesh.positions, gl.DYNAMIC_DRAW);

            gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, this.mesh.normals, gl.DYNAMIC_DRAW);

            gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, this.mesh.edgePositions, gl.DYNAMIC_DRAW);

            this.meshVertexCount = this.mesh.triangleCount * 3;
            this.edgeVertexCount = this.mesh.edgePositions.length / 3;
        }

        _buildFloorGrid(radius, zFloor) {
            const step = 10;
            const extent = Math.ceil(Math.max(40, radius * 1.4) / step) * step;
            const lines = [];
            for (let v = -extent; v <= extent; v += step) {
                lines.push(-extent, v, zFloor, extent, v, zFloor);
                lines.push(v, -extent, zFloor, v, extent, zFloor);
            }
            return new Float32Array(lines);
        }

        _resizeIfNeeded() {
            const dpr = window.devicePixelRatio || 1;
            const rect = this.canvas.getBoundingClientRect();
            const w = Math.max(1, Math.round(rect.width * dpr));
            const h = Math.max(1, Math.round(rect.height * dpr));
            if (this.canvas.width !== w || this.canvas.height !== h) {
                this.canvas.width = w;
                this.canvas.height = h;
            }
        }

        _startLoop() {
            let lastTime = performance.now();
            const tick = (now) => {
                const dt = (now - lastTime) * 0.001;
                lastTime = now;
                if (this.autoRotate && !this.isDragging) {
                    this.yaw += dt * 0.45;
                }
                this.render();
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        }

        render() {
            this._resizeIfNeeded();
            if (this.gl && this.meshProg) {
                this._renderWebGL();
            } else if (this.ctx2d) {
                this._renderCanvas2D();
            }
        }

        _renderWebGL() {
            const gl = this.gl;
            const w = this.canvas.width;
            const h = this.canvas.height;
            gl.viewport(0, 0, w, h);
            gl.clearColor(0.08, 0.095, 0.125, 1.0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            gl.enable(gl.DEPTH_TEST);

            const bounds = this.mesh ? this.mesh.bounds : {
                centerX: 0, centerY: 0, centerZ: 5, radius: 25
            };

            const dist = Math.max(18, bounds.radius * 2.55 * this.zoomFactor);
            const cosP = Math.cos(this.pitch);
            const sinP = Math.sin(this.pitch);
            const cosY = Math.cos(this.yaw);
            const sinY = Math.sin(this.yaw);

            // Note: In our 2D canvas, Y points down on screen or we store mm with +Y up.
            // Here Z is extrusion height (up axis in 3D view).
            const eye = [
                dist * cosP * sinY,
                -dist * cosP * cosY,
                dist * sinP
            ];
            const center = [0, 0, 0];
            const up = [0, 0, 1];

            const proj = mat4Perspective(38 * Math.PI / 180, w / Math.max(1, h), Math.max(0.5, dist * 0.05), dist * 6.0);
            const view = mat4LookAt(eye, center, up);
            const viewProj = mat4Multiply(proj, view);

            // 1. Draw subtle reference floor grid at Z = -centerZ
            const gridVerts = this._buildFloorGrid(bounds.radius, -bounds.centerZ);
            gl.useProgram(this.lineProg);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.gridBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, gridVerts, gl.DYNAMIC_DRAW);

            const linePosLoc = gl.getAttribLocation(this.lineProg, 'aPosition');
            gl.enableVertexAttribArray(linePosLoc);
            gl.vertexAttribPointer(linePosLoc, 3, gl.FLOAT, false, 0, 0);
            gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uViewProj'), false, viewProj);
            gl.uniform3f(gl.getUniformLocation(this.lineProg, 'uCenterOffset'), 0, 0, 0);
            gl.uniform4f(gl.getUniformLocation(this.lineProg, 'uColor'), 0.22, 0.26, 0.34, 1.0);
            gl.drawArrays(gl.LINES, 0, gridVerts.length / 3);

            if (!this.mesh || this.meshVertexCount === 0) {
                return;
            }

            // 2. Draw lit extruded solid
            gl.useProgram(this.meshProg);
            gl.enable(gl.POLYGON_OFFSET_FILL);
            gl.polygonOffset(1.0, 1.0);

            const posLoc = gl.getAttribLocation(this.meshProg, 'aPosition');
            const normLoc = gl.getAttribLocation(this.meshProg, 'aNormal');

            gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuffer);
            gl.enableVertexAttribArray(posLoc);
            gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);

            gl.bindBuffer(gl.ARRAY_BUFFER, this.normBuffer);
            gl.enableVertexAttribArray(normLoc);
            gl.vertexAttribPointer(normLoc, 3, gl.FLOAT, false, 0, 0);

            gl.uniformMatrix4fv(gl.getUniformLocation(this.meshProg, 'uViewProj'), false, viewProj);
            gl.uniform3f(
                gl.getUniformLocation(this.meshProg, 'uCenterOffset'),
                bounds.centerX,
                bounds.centerY,
                bounds.centerZ
            );
            gl.uniform3f(gl.getUniformLocation(this.meshProg, 'uEyePos'), eye[0], eye[1], eye[2]);
            gl.uniform3f(gl.getUniformLocation(this.meshProg, 'uBaseColor'), 0.24, 0.62, 0.96);
            gl.uniform1f(gl.getUniformLocation(this.meshProg, 'uHalfHeight'), Math.max(0.5, bounds.centerZ));

            gl.drawArrays(gl.TRIANGLES, 0, this.meshVertexCount);
            gl.disable(gl.POLYGON_OFFSET_FILL);

            // 3. Draw crisp edge contour highlight
            if (this.showWireframe && this.edgeVertexCount > 0) {
                gl.useProgram(this.lineProg);
                gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuffer);
                gl.enableVertexAttribArray(linePosLoc);
                gl.vertexAttribPointer(linePosLoc, 3, gl.FLOAT, false, 0, 0);
                gl.uniformMatrix4fv(gl.getUniformLocation(this.lineProg, 'uViewProj'), false, viewProj);
                gl.uniform3f(
                    gl.getUniformLocation(this.lineProg, 'uCenterOffset'),
                    bounds.centerX,
                    bounds.centerY,
                    bounds.centerZ
                );
                gl.uniform4f(gl.getUniformLocation(this.lineProg, 'uColor'), 0.68, 0.88, 1.0, 1.0);
                gl.drawArrays(gl.LINES, 0, this.edgeVertexCount);
            }
        }

        /**
         * Software 3D fallback using 2D Canvas with Painter's Algorithm and directional + specular lighting.
         */
        _renderCanvas2D() {
            const ctx = this.ctx2d;
            const w = this.canvas.width;
            const h = this.canvas.height;

            // Background gradient
            const grad = ctx.createLinearGradient(0, 0, 0, h);
            grad.addColorStop(0, '#131720');
            grad.addColorStop(1, '#1a202c');
            ctx.fillStyle = grad;
            ctx.fillRect(0, 0, w, h);

            if (!this.mesh || this.mesh.triangleCount === 0) return;

            const bounds = this.mesh.bounds;
            const dist = Math.max(18, bounds.radius * 2.55 * this.zoomFactor);
            const cosP = Math.cos(this.pitch), sinP = Math.sin(this.pitch);
            const cosY = Math.cos(this.yaw), sinY = Math.sin(this.yaw);

            const eye = [
                dist * cosP * sinY,
                -dist * cosP * cosY,
                dist * sinP
            ];
            const view = mat4LookAt(eye, [0, 0, 0], [0, 0, 1]);
            const fovScale = (Math.min(w, h) * 0.5) / Math.tan(19 * Math.PI / 180);

            function projectPoint(x, y, z) {
                const px = x - bounds.centerX;
                const py = y - bounds.centerY;
                const pz = z - bounds.centerZ;
                const vx = view[0] * px + view[4] * py + view[8] * pz + view[12];
                const vy = view[1] * px + view[5] * py + view[9] * pz + view[13];
                const vz = view[2] * px + view[6] * py + view[10] * pz + view[14];
                const depth = Math.max(1, -vz);
                return {
                    sx: w * 0.5 + (vx / depth) * fovScale,
                    sy: h * 0.5 - (vy / depth) * fovScale,
                    vz: vz
                };
            }

            const pos = this.mesh.positions;
            const norm = this.mesh.normals;
            const tris = [];

            // Key & fill lights
            const L1 = [0.43, -0.51, 0.74];
            const L2 = [-0.62, 0.44, 0.31];

            for (let t = 0; t < this.mesh.triangleCount; t++) {
                const b = t * 9;
                const p0 = projectPoint(pos[b], pos[b + 1], pos[b + 2]);
                const p1 = projectPoint(pos[b + 3], pos[b + 4], pos[b + 5]);
                const p2 = projectPoint(pos[b + 6], pos[b + 7], pos[b + 8]);

                const nx = norm[b], ny = norm[b + 1], nz = norm[b + 2];
                const diff1 = Math.max(0, nx * L1[0] + ny * L1[1] + nz * L1[2]);
                const diff2 = Math.max(0, nx * L2[0] + ny * L2[1] + nz * L2[2]);
                const spec = Math.pow(diff1, 16) * 0.35;

                const r = Math.min(255, Math.round(61 * (0.25 + diff1 * 0.85 + diff2 * 0.25) + 255 * spec));
                const g = Math.min(255, Math.round(158 * (0.25 + diff1 * 0.85 + diff2 * 0.30) + 255 * spec));
                const bl = Math.min(255, Math.round(245 * (0.25 + diff1 * 0.85 + diff2 * 0.35) + 255 * spec));

                tris.push({
                    p0, p1, p2,
                    z: (p0.vz + p1.vz + p2.vz) / 3,
                    color: `rgb(${r},${g},${bl})`
                });
            }

            tris.sort((a, b) => a.z - b.z);

            for (let i = 0; i < tris.length; i++) {
                const tr = tris[i];
                ctx.beginPath();
                ctx.moveTo(tr.p0.sx, tr.p0.sy);
                ctx.lineTo(tr.p1.sx, tr.p1.sy);
                ctx.lineTo(tr.p2.sx, tr.p2.sy);
                ctx.closePath();
                ctx.fillStyle = tr.color;
                ctx.fill();
                ctx.strokeStyle = tr.color;
                ctx.lineWidth = 0.6;
                ctx.stroke();
            }
        }
    }

    return {
        Preview3D
    };
})();
