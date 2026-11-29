/**
 * Geometry, Polygon Triangulation (Ear Clipping), Extrusion Mesh Builder, and STL Exporter
 */
window.ExtruderGeometry = (function () {
    'use strict';

    const EPSILON = 1e-7;

    /**
     * Signed area of a 2D polygon.
     * Positive = Counter-Clockwise (CCW) in standard math coordinates (X right, Y up).
     */
    function signedArea(points) {
        if (!points || points.length < 3) return 0;
        let area = 0;
        for (let i = 0, n = points.length; i < n; i++) {
            const p1 = points[i];
            const p2 = points[(i + 1) % n];
            area += (p1.x * p2.y - p2.x * p1.y);
        }
        return area * 0.5;
    }

    /**
     * Perimeter length of the polygon (closed if >= 3 points, segment if 2 points).
     */
    function perimeter(points) {
        if (!points || points.length < 2) return 0;
        let len = 0;
        const n = points.length;
        const limit = n >= 3 ? n : n - 1;
        for (let i = 0; i < limit; i++) {
            const a = points[i];
            const b = points[(i + 1) % n];
            len += Math.hypot(b.x - a.x, b.y - a.y);
        }
        return len;
    }

    /**
     * Closest point on segment AB to point P.
     * Returns { x, y, t, distance }
     */
    function closestPointOnSegment(p, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const lenSq = dx * dx + dy * dy;
        let t = 0;
        if (lenSq > EPSILON) {
            t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
            t = Math.max(0, Math.min(1, t));
        }
        const projX = a.x + t * dx;
        const projY = a.y + t * dy;
        return {
            x: projX,
            y: projY,
            t: t,
            distance: Math.hypot(p.x - projX, p.y - projY)
        };
    }

    /**
     * Check if two line segments (p1-p2) and (p3-p4) properly intersect (excluding shared endpoints).
     */
    function segmentsIntersect(p1, p2, p3, p4) {
        function ccw(A, B, C) {
            return (C.y - A.y) * (B.x - A.x) - (B.y - A.y) * (C.x - A.x);
        }
        const d1 = ccw(p3, p4, p1);
        const d2 = ccw(p3, p4, p2);
        const d3 = ccw(p1, p2, p3);
        const d4 = ccw(p1, p2, p4);

        if (((d1 > EPSILON && d2 < -EPSILON) || (d1 < -EPSILON && d2 > EPSILON)) &&
            ((d3 > EPSILON && d4 < -EPSILON) || (d3 < -EPSILON && d4 > EPSILON))) {
            return true;
        }
        return false;
    }

    /**
     * Checks if a closed polygon has any self-intersecting edges.
     */
    function hasSelfIntersection(points) {
        if (!points || points.length < 4) return false;
        const n = points.length;
        for (let i = 0; i < n; i++) {
            const a1 = points[i];
            const a2 = points[(i + 1) % n];
            for (let j = i + 2; j < n; j++) {
                // Skip adjacent edges sharing a vertex
                if (i === 0 && j === n - 1) continue;
                const b1 = points[j];
                const b2 = points[(j + 1) % n];
                if (segmentsIntersect(a1, a2, b1, b2)) {
                    return true;
                }
            }
        }
        return false;
    }

    function cross2D(a, b, c) {
        return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    }

    function pointInTriangle(p, a, b, c) {
        const c1 = cross2D(a, b, p);
        const c2 = cross2D(b, c, p);
        const c3 = cross2D(c, a, p);
        return (c1 >= -EPSILON && c2 >= -EPSILON && c3 >= -EPSILON);
    }

    /**
     * Triangulate a simple 2D polygon using Ear Clipping.
     * Input: array of {x, y} points.
     * Returns: {
     *   vertices: [{x, y}, ...] in CCW order,
     *   triangles: [[i0, i1, i2], ...] with CCW winding
     * }
     */
    function triangulatePolygon(points) {
        if (!points || points.length < 3) {
            return { vertices: [], triangles: [] };
        }

        // Remove consecutive duplicate points
        const cleaned = [];
        for (let i = 0; i < points.length; i++) {
            const prev = cleaned.length > 0 ? cleaned[cleaned.length - 1] : points[points.length - 1];
            const curr = points[i];
            if (Math.hypot(curr.x - prev.x, curr.y - prev.y) > 1e-5) {
                cleaned.push({ x: curr.x, y: curr.y });
            }
        }

        if (cleaned.length < 3) {
            return { vertices: [], triangles: [] };
        }

        // Ensure Counter-Clockwise (CCW) orientation
        const area = signedArea(cleaned);
        const verts = area >= 0 ? cleaned.slice() : cleaned.slice().reverse();

        const n = verts.length;
        const indices = [];
        for (let i = 0; i < n; i++) indices.push(i);

        const triangles = [];
        let guard = n * n * 2 + 100;

        while (indices.length > 3 && guard-- > 0) {
            let earFound = false;
            const len = indices.length;

            for (let i = 0; i < len; i++) {
                const iPrev = indices[(i - 1 + len) % len];
                const iCurr = indices[i];
                const iNext = indices[(i + 1) % len];

                const a = verts[iPrev];
                const b = verts[iCurr];
                const c = verts[iNext];

                // Must be convex vertex in CCW polygon
                if (cross2D(a, b, c) <= EPSILON) {
                    continue;
                }

                // Check no other remaining vertex lies inside triangle (a, b, c)
                let containsOther = false;
                for (let j = 0; j < len; j++) {
                    const idx = indices[j];
                    if (idx === iPrev || idx === iCurr || idx === iNext) continue;
                    const p = verts[idx];
                    if (pointInTriangle(p, a, b, c)) {
                        containsOther = true;
                        break;
                    }
                }

                if (!containsOther) {
                    triangles.push([iPrev, iCurr, iNext]);
                    indices.splice(i, 1);
                    earFound = true;
                    break;
                }
            }

            if (!earFound) {
                // Fallback for degenerate or self-intersecting polygons:
                // Clip the least-bad local triangle so rendering/export still completes cleanly
                const iPrev = indices[0];
                const iCurr = indices[1];
                const iNext = indices[2];
                triangles.push([iPrev, iCurr, iNext]);
                indices.splice(1, 1);
            }
        }

        if (indices.length === 3) {
            triangles.push([indices[0], indices[1], indices[2]]);
        }

        return {
            vertices: verts,
            triangles: triangles
        };
    }

    /**
     * Build a 3D extruded triangle mesh from 2D polygon points and extrusion height (in mm).
     * Coordinate convention for 3D mesh & STL:
     *   X, Y: 2D polygon coordinates in mm
     *   Z: 0 (bottom cap) to +height (top cap)
     *
     * Returns {
     *   positions: Float32Array (x, y, z per vertex, unindexed triangles),
     *   normals: Float32Array (nx, ny, nz per vertex),
     *   triangleCount: number,
     *   bounds: { minX, maxX, minY, maxY, minZ, maxZ, centerX, centerY, centerZ, radius }
     * }
     */
    function buildExtrudedMesh(points, height) {
        const h = Math.max(0.1, Number(height) || 10);
        const { vertices, triangles } = triangulatePolygon(points);

        if (vertices.length < 3 || triangles.length === 0) {
            return {
                positions: new Float32Array(0),
                normals: new Float32Array(0),
                edgePositions: new Float32Array(0),
                triangleCount: 0,
                bounds: { minX: -10, maxX: 10, minY: -10, maxY: 10, minZ: 0, maxZ: h, centerX: 0, centerY: 0, centerZ: h / 2, radius: 20 }
            };
        }

        const n = vertices.length;
        // Total triangles: top cap (triangles.length) + bottom cap (triangles.length) + sides (2 * n)
        const totalTris = triangles.length * 2 + n * 2;
        const positions = new Float32Array(totalTris * 9);
        const normals = new Float32Array(totalTris * 9);

        let ptr = 0;

        function pushTriangle(ax, ay, az, bx, by, bz, cx, cy, cz, nx, ny, nz) {
            positions[ptr] = ax; positions[ptr + 1] = ay; positions[ptr + 2] = az;
            normals[ptr] = nx; normals[ptr + 1] = ny; normals[ptr + 2] = nz;
            ptr += 3;

            positions[ptr] = bx; positions[ptr + 1] = by; positions[ptr + 2] = bz;
            normals[ptr] = nx; normals[ptr + 1] = ny; normals[ptr + 2] = nz;
            ptr += 3;

            positions[ptr] = cx; positions[ptr + 1] = cy; positions[ptr + 2] = cz;
            normals[ptr] = nx; normals[ptr + 1] = ny; normals[ptr + 2] = nz;
            ptr += 3;
        }

        // 1. Top Cap (Z = h, normal = (0, 0, +1), CCW winding)
        for (let i = 0; i < triangles.length; i++) {
            const [i0, i1, i2] = triangles[i];
            const v0 = vertices[i0];
            const v1 = vertices[i1];
            const v2 = vertices[i2];
            pushTriangle(
                v0.x, v0.y, h,
                v1.x, v1.y, h,
                v2.x, v2.y, h,
                0, 0, 1
            );
        }

        // 2. Bottom Cap (Z = 0, normal = (0, 0, -1), CW winding when viewed from +Z)
        for (let i = 0; i < triangles.length; i++) {
            const [i0, i1, i2] = triangles[i];
            const v0 = vertices[i0];
            const v1 = vertices[i1];
            const v2 = vertices[i2];
            pushTriangle(
                v0.x, v0.y, 0,
                v2.x, v2.y, 0,
                v1.x, v1.y, 0,
                0, 0, -1
            );
        }

        // 3. Side Walls (CCW perimeter -> outward normal is (dy, -dx) normalized)
        // Edge lines for wireframe accent in 3D preview: top loop, bottom loop, vertical ribs
        const edgeLines = [];

        for (let i = 0; i < n; i++) {
            const v0 = vertices[i];
            const v1 = vertices[(i + 1) % n];
            const dx = v1.x - v0.x;
            const dy = v1.y - v0.y;
            const len = Math.hypot(dx, dy) || 1;
            const nx = dy / len;
            const ny = -dx / len;

            // Quad (v0@0, v1@0, v1@h, v0@h) split into 2 CCW triangles
            pushTriangle(
                v0.x, v0.y, 0,
                v1.x, v1.y, 0,
                v1.x, v1.y, h,
                nx, ny, 0
            );
            pushTriangle(
                v0.x, v0.y, 0,
                v1.x, v1.y, h,
                v0.x, v0.y, h,
                nx, ny, 0
            );

            // Bottom edge
            edgeLines.push(v0.x, v0.y, 0, v1.x, v1.y, 0);
            // Top edge
            edgeLines.push(v0.x, v0.y, h, v1.x, v1.y, h);
            // Vertical edge
            edgeLines.push(v0.x, v0.y, 0, v0.x, v0.y, h);
        }

        // Compute bounding box
        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < n; i++) {
            const v = vertices[i];
            if (v.x < minX) minX = v.x;
            if (v.x > maxX) maxX = v.x;
            if (v.y < minY) minY = v.y;
            if (v.y > maxY) maxY = v.y;
        }
        const centerX = (minX + maxX) * 0.5;
        const centerY = (minY + maxY) * 0.5;
        const centerZ = h * 0.5;
        const spanX = maxX - minX;
        const spanY = maxY - minY;
        const radius = Math.max(10, Math.hypot(spanX, spanY, h) * 0.55);

        return {
            positions: positions,
            normals: normals,
            edgePositions: new Float32Array(edgeLines),
            triangleCount: totalTris,
            bounds: {
                minX, maxX,
                minY, maxY,
                minZ: 0, maxZ: h,
                centerX, centerY, centerZ,
                radius
            }
        };
    }

    /**
     * Generate a Binary STL ArrayBuffer from an extruded mesh.
     */
    function generateBinarySTL(points, height) {
        const mesh = buildExtrudedMesh(points, height);
        const triCount = mesh.triangleCount;
        const bufferSize = 84 + triCount * 50;
        const buffer = new ArrayBuffer(bufferSize);
        const view = new DataView(buffer);

        // 80-byte header
        const headerText = 'Binary STL generated by Extruder App (units: mm)';
        for (let i = 0; i < 80; i++) {
            view.setUint8(i, i < headerText.length ? headerText.charCodeAt(i) : 0);
        }

        // 4-byte uint32 triangle count (little-endian)
        view.setUint32(80, triCount, true);

        const pos = mesh.positions;
        const norm = mesh.normals;
        let offset = 84;

        for (let t = 0; t < triCount; t++) {
            const base = t * 9;
            // Face normal
            view.setFloat32(offset, norm[base], true);
            view.setFloat32(offset + 4, norm[base + 1], true);
            view.setFloat32(offset + 8, norm[base + 2], true);

            // Vertex 1
            view.setFloat32(offset + 12, pos[base], true);
            view.setFloat32(offset + 16, pos[base + 1], true);
            view.setFloat32(offset + 20, pos[base + 2], true);

            // Vertex 2
            view.setFloat32(offset + 24, pos[base + 3], true);
            view.setFloat32(offset + 28, pos[base + 4], true);
            view.setFloat32(offset + 32, pos[base + 5], true);

            // Vertex 3
            view.setFloat32(offset + 36, pos[base + 6], true);
            view.setFloat32(offset + 40, pos[base + 7], true);
            view.setFloat32(offset + 44, pos[base + 8], true);

            // Attribute byte count (0)
            view.setUint16(offset + 48, 0, true);
            offset += 50;
        }

        return buffer;
    }

    return {
        signedArea,
        perimeter,
        closestPointOnSegment,
        hasSelfIntersection,
        triangulatePolygon,
        buildExtrudedMesh,
        generateBinarySTL
    };
})();
