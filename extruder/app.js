/**
 * Main Application Logic for Extruder 2D Polygon Canvas & Project Controller
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'extruder_recent_project_v1';
    const DEFAULT_PIXELS_PER_MM = 4.0; // Default zoom -> 10mm grid (40px per 10mm cell)
    const MIN_PIXELS_PER_MM = 0.8;
    const MAX_PIXELS_PER_MM = 85.0;

    // Application state
    const state = {
        projectName: 'Untitled Extrusion',
        points: [],             // Array of { x: number (mm), y: number (mm) }
        extrudeHeight: 20,      // Extrusion thickness in mm
        snapToGrid: true,       // Snap to active grid option
        activeTool: 'pen',      // 'pen' or 'pan'
        pixelsPerMm: DEFAULT_PIXELS_PER_MM,
        panX: 0,                // Screen pixel offset from canvas center
        panY: 0,
        shiftDown: false,
        spaceDown: false,
        hoverVertexIndex: -1,
        hoverSegment: null,     // { index, x, y } in mm
        cursorMm: { x: 0, y: 0 },
        cursorOnCanvas: false,
        draggingVertexIndex: -1,
        isPanning: false,
        panStartMouse: { x: 0, y: 0 },
        panStartOffset: { x: 0, y: 0 },
        history: [],
        historyIndex: -1
    };

    // DOM Elements
    let canvas2d, ctx2d;
    let preview3d;
    let gridBadgeEl, coordsBadgeEl, statsVerticesEl, statsAreaEl, statsVolumeEl, statusToastEl;
    let snapCheckboxEl, heightSliderEl, heightInputEl, projectNameInputEl;
    let exportStlBtnEl, undoBtnEl, redoBtnEl, penToolBtnEl, panToolBtnEl;

    /**
     * Determine active grid size in mm based on how zoomed in we are.
     * - Default zoom (4 px/mm) -> 10mm
     * - Medium zoom-in (7.5 to 22 px/mm) -> 5mm
     * - High zoom-in (>= 22 px/mm) -> 1mm
     */
    function getActiveGridStep() {
        if (state.pixelsPerMm >= 22.0) return 1;
        if (state.pixelsPerMm >= 7.5) return 5;
        return 10;
    }

    /**
     * Convert screen pixel coordinates (relative to canvas top-left) to world mm coordinates.
     * World origin (0, 0) is at canvas center + (panX, panY), with +X right and +Y up.
     */
    function screenToWorld(sx, sy) {
        const rect = canvas2d.getBoundingClientRect();
        const cx = rect.width * 0.5 + state.panX;
        const cy = rect.height * 0.5 + state.panY;
        return {
            x: (sx - cx) / state.pixelsPerMm,
            y: -(sy - cy) / state.pixelsPerMm
        };
    }

    /**
     * Convert world mm coordinates to screen pixel coordinates (CSS pixels).
     */
    function worldToScreen(wx, wy) {
        const rect = canvas2d.getBoundingClientRect();
        const cx = rect.width * 0.5 + state.panX;
        const cy = rect.height * 0.5 + state.panY;
        return {
            x: cx + wx * state.pixelsPerMm,
            y: cy - wy * state.pixelsPerMm
        };
    }

    /**
     * Snap world mm coordinates to the active grid step if snapToGrid is enabled.
     */
    function snapPoint(pt) {
        if (!state.snapToGrid) {
            return {
                x: Math.round(pt.x * 100) / 100,
                y: Math.round(pt.y * 100) / 100
            };
        }
        const step = getActiveGridStep();
        return {
            x: Math.round(pt.x / step) * step,
            y: Math.round(pt.y / step) * step
        };
    }

    /**
     * Save current state snapshot for Undo/Redo and persist to localStorage.
     */
    function pushHistory(saveToStorage = true) {
        const snapshot = JSON.stringify({
            points: state.points,
            extrudeHeight: state.extrudeHeight
        });

        if (state.historyIndex >= 0 && state.history[state.historyIndex] === snapshot) {
            if (saveToStorage) saveRecentProject();
            return;
        }

        state.history = state.history.slice(0, state.historyIndex + 1);
        state.history.push(snapshot);
        if (state.history.length > 60) {
            state.history.shift();
        }
        state.historyIndex = state.history.length - 1;

        updateUndoRedoButtons();
        if (saveToStorage) {
            saveRecentProject();
        }
    }

    function undo() {
        if (state.historyIndex > 0) {
            state.historyIndex--;
            const data = JSON.parse(state.history[state.historyIndex]);
            state.points = data.points;
            state.extrudeHeight = data.extrudeHeight;
            syncControlsFromState();
            onGeometryChanged(true);
            updateUndoRedoButtons();
        }
    }

    function redo() {
        if (state.historyIndex < state.history.length - 1) {
            state.historyIndex++;
            const data = JSON.parse(state.history[state.historyIndex]);
            state.points = data.points;
            state.extrudeHeight = data.extrudeHeight;
            syncControlsFromState();
            onGeometryChanged(true);
            updateUndoRedoButtons();
        }
    }

    function updateUndoRedoButtons() {
        if (undoBtnEl) undoBtnEl.disabled = state.historyIndex <= 0;
        if (redoBtnEl) redoBtnEl.disabled = state.historyIndex >= state.history.length - 1;
    }

    /**
     * Persist most recent project to localStorage.
     */
    function saveRecentProject() {
        try {
            const payload = {
                version: 1,
                updatedAt: Date.now(),
                projectName: state.projectName,
                points: state.points,
                extrudeHeight: state.extrudeHeight,
                snapToGrid: state.snapToGrid,
                pixelsPerMm: state.pixelsPerMm,
                panX: state.panX,
                panY: state.panY
            };
            localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
        } catch (err) {
            console.warn('Could not save project to localStorage:', err);
        }
    }

    /**
     * Load most recent project from localStorage if available.
     * Returns true if a previous project was loaded.
     */
    function loadRecentProject() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return false;
            const data = JSON.parse(raw);
            if (!data || !Array.isArray(data.points)) return false;

            state.projectName = typeof data.projectName === 'string' && data.projectName.trim()
                ? data.projectName
                : 'Untitled Extrusion';
            state.points = data.points.map(p => ({
                x: Number(p.x) || 0,
                y: Number(p.y) || 0
            }));
            state.extrudeHeight = Math.max(0.5, Number(data.extrudeHeight) || 20);
            state.snapToGrid = typeof data.snapToGrid === 'boolean' ? data.snapToGrid : true;
            if (typeof data.pixelsPerMm === 'number' && data.pixelsPerMm >= MIN_PIXELS_PER_MM && data.pixelsPerMm <= MAX_PIXELS_PER_MM) {
                state.pixelsPerMm = data.pixelsPerMm;
            }
            if (typeof data.panX === 'number') state.panX = data.panX;
            if (typeof data.panY === 'number') state.panY = data.panY;

            return true;
        } catch (err) {
            console.warn('Failed to load recent project:', err);
            return false;
        }
    }

    function showToast(msg) {
        if (!statusToastEl) return;
        statusToastEl.textContent = msg;
        statusToastEl.classList.add('visible');
        clearTimeout(showToast._timer);
        showToast._timer = setTimeout(() => {
            statusToastEl.classList.remove('visible');
        }, 2400);
    }

    /**
     * Hit-test existing polygon vertices within pixel radius.
     */
    function findHoveredVertex(sx, sy, hitRadiusPx = 10) {
        let bestIdx = -1;
        let bestDist = hitRadiusPx;
        for (let i = 0; i < state.points.length; i++) {
            const sp = worldToScreen(state.points[i].x, state.points[i].y);
            const d = Math.hypot(sx - sp.x, sy - sp.y);
            if (d <= bestDist) {
                bestDist = d;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    /**
     * Hit-test polygon line segments within pixel tolerance.
     * Note: When >= 3 points exist, all n closed polygon edges are tested.
     * When 2 points exist, the single segment between point 0 and point 1 is tested.
     */
    function findHoveredSegment(sx, sy, hitTolerancePx = 9) {
        const n = state.points.length;
        if (n < 2) return null;

        const edgeCount = n >= 3 ? n : 1;
        let best = null;
        let bestDistPx = hitTolerancePx;

        for (let i = 0; i < edgeCount; i++) {
            const a = state.points[i];
            const b = state.points[(i + 1) % n];
            const sa = worldToScreen(a.x, a.y);
            const sb = worldToScreen(b.x, b.y);

            const proj = window.ExtruderGeometry.closestPointOnSegment(
                { x: sx, y: sy },
                sa,
                sb
            );

            // Ignore hits too close to endpoints (vertices take priority)
            const distToA = Math.hypot(sx - sa.x, sy - sa.y);
            const distToB = Math.hypot(sx - sb.x, sy - sb.y);
            if (distToA < 10 || distToB < 10) continue;

            if (proj.distance <= bestDistPx) {
                bestDistPx = proj.distance;
                const worldPt = {
                    x: a.x + proj.t * (b.x - a.x),
                    y: a.y + proj.t * (b.y - a.y)
                };
                best = {
                    index: i,
                    x: Math.round(worldPt.x * 100) / 100,
                    y: Math.round(worldPt.y * 100) / 100
                };
            }
        }

        return best;
    }

    /**
     * Update 3D preview, sidebar metrics, and redraw 2D canvas.
     */
    function onGeometryChanged(saveStorage = true) {
        if (preview3d) {
            preview3d.updateMesh(state.points, state.extrudeHeight);
        }
        updateStatsUI();
        if (saveStorage) {
            saveRecentProject();
        }
        render2D();
    }

    function updateStatsUI() {
        const n = state.points.length;
        const area = n >= 3 ? Math.abs(window.ExtruderGeometry.signedArea(state.points)) : 0;
        const volume = area * state.extrudeHeight;

        if (statsVerticesEl) statsVerticesEl.textContent = String(n);
        if (statsAreaEl) statsAreaEl.textContent = `${area.toFixed(1)} mm²`;
        if (statsVolumeEl) statsVolumeEl.textContent = `${(volume / 1000).toFixed(2)} cm³`;
        if (exportStlBtnEl) {
            exportStlBtnEl.disabled = n < 3;
            exportStlBtnEl.title = n < 3
                ? 'Add at least 3 points to form a closed polygon before exporting STL'
                : 'Export extruded 3D shape as binary STL file';
        }
    }

    function updateGridBadge() {
        const step = getActiveGridStep();
        if (gridBadgeEl) {
            gridBadgeEl.textContent = `Grid: ${step} mm`;
            gridBadgeEl.dataset.step = String(step);
        }
        document.querySelectorAll('.zoom-preset-btn').forEach(btn => {
            const btnStep = Number(btn.dataset.gridStep);
            btn.classList.toggle('active', btnStep === step);
        });
    }

    function syncControlsFromState() {
        if (projectNameInputEl) projectNameInputEl.value = state.projectName;
        if (snapCheckboxEl) snapCheckboxEl.checked = state.snapToGrid;
        if (heightSliderEl) heightSliderEl.value = String(Math.min(200, state.extrudeHeight));
        if (heightInputEl) heightInputEl.value = String(state.extrudeHeight);
        if (penToolBtnEl) penToolBtnEl.classList.toggle('active', state.activeTool === 'pen');
        if (panToolBtnEl) panToolBtnEl.classList.toggle('active', state.activeTool === 'pan');
        updateGridBadge();
    }

    /**
     * Render the 2D drawing canvas:
     * - Dynamic 10mm / 5mm / 1mm grid + coordinate axes + origin rulers
     * - Closed polygon fill & stroke (when >= 3 points), or line/point (when 1-2 points)
     * - Interactive hover cues (new point preview, line subdivision indicator, shift-delete highlight)
     */
    function render2D() {
        if (!canvas2d || !ctx2d) return;
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas2d.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width * dpr));
        const h = Math.max(1, Math.round(rect.height * dpr));
        if (canvas2d.width !== w || canvas2d.height !== h) {
            canvas2d.width = w;
            canvas2d.height = h;
        }

        const ctx = ctx2d;
        ctx.save();
        ctx.scale(dpr, dpr);

        const cssW = rect.width;
        const cssH = rect.height;

        // 1. Canvas background
        ctx.fillStyle = '#14171f';
        ctx.fillRect(0, 0, cssW, cssH);

        // 2. Dynamic Millimeter Grid (10mm, 5mm, or 1mm)
        drawGrid(ctx, cssW, cssH);

        // 3. Draw Polygon / Path
        drawPolygon(ctx);

        // 4. Draw interactive tool hover preview
        drawHoverOverlay(ctx);

        // 5. Draw bottom-right scale bar
        drawScaleBar(ctx, cssW, cssH);

        ctx.restore();
    }

    function drawGrid(ctx, cssW, cssH) {
        const step = getActiveGridStep();
        const topLeft = screenToWorld(0, 0);
        const bottomRight = screenToWorld(cssW, cssH);

        const minX = Math.floor(topLeft.x / step) * step;
        const maxX = Math.ceil(bottomRight.x / step) * step;
        const minY = Math.floor(bottomRight.y / step) * step;
        const maxY = Math.ceil(topLeft.y / step) * step;

        const majorStep = step === 1 ? 10 : (step === 5 ? 25 : 50);
        const mediumStep = step === 1 ? 5 : (step === 5 ? 10 : 50);

        // Vertical grid lines
        for (let x = minX; x <= maxX; x += step) {
            const sx = Math.round(worldToScreen(x, 0).x) + 0.5;
            if (x === 0) continue; // Drawn separately as origin axis

            const isMajor = (x % majorStep === 0);
            const isMedium = (x % mediumStep === 0);

            ctx.beginPath();
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, cssH);
            ctx.strokeStyle = isMajor
                ? 'rgba(130, 155, 195, 0.26)'
                : (isMedium ? 'rgba(110, 135, 175, 0.16)' : 'rgba(95, 115, 150, 0.09)');
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        // Horizontal grid lines
        for (let y = minY; y <= maxY; y += step) {
            const sy = Math.round(worldToScreen(0, y).y) + 0.5;
            if (y === 0) continue;

            const isMajor = (y % majorStep === 0);
            const isMedium = (y % mediumStep === 0);

            ctx.beginPath();
            ctx.moveTo(0, sy);
            ctx.lineTo(cssW, sy);
            ctx.strokeStyle = isMajor
                ? 'rgba(130, 155, 195, 0.26)'
                : (isMedium ? 'rgba(110, 135, 175, 0.16)' : 'rgba(95, 115, 150, 0.09)');
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        // Origin Axes (X = 0, Y = 0)
        const origin = worldToScreen(0, 0);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(origin.y) + 0.5);
        ctx.lineTo(cssW, Math.round(origin.y) + 0.5);
        ctx.strokeStyle = 'rgba(235, 95, 110, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(Math.round(origin.x) + 0.5, 0);
        ctx.lineTo(Math.round(origin.x) + 0.5, cssH);
        ctx.strokeStyle = 'rgba(85, 205, 135, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // Coordinate tick labels along major grid intervals
        ctx.font = '10px "JetBrains Mono", "Fira Code", Consolas, monospace';
        ctx.fillStyle = 'rgba(160, 178, 205, 0.55)';
        const labelInterval = step === 1 ? 5 : (step === 5 ? 10 : 20);

        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const axisY = Math.max(6, Math.min(cssH - 20, origin.y + 4));
        for (let x = Math.floor(topLeft.x / labelInterval) * labelInterval; x <= maxX; x += labelInterval) {
            if (x === 0) continue;
            const sx = worldToScreen(x, 0).x;
            if (sx > 30 && sx < cssW - 30) {
                ctx.fillText(`${x}`, sx, axisY);
            }
        }

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const axisX = Math.max(6, Math.min(cssW - 40, origin.x + 6));
        for (let y = Math.floor(bottomRight.y / labelInterval) * labelInterval; y <= maxY; y += labelInterval) {
            if (y === 0) continue;
            const sy = worldToScreen(0, y).y;
            if (sy > 24 && sy < cssH - 24) {
                ctx.fillText(`${y}`, axisX, sy);
            }
        }
    }

    function drawPolygon(ctx) {
        const pts = state.points;
        const n = pts.length;
        if (n === 0) return;

        const screenPts = pts.map(p => worldToScreen(p.x, p.y));
        const selfIntersects = n >= 4 && window.ExtruderGeometry.hasSelfIntersection(pts);

        // Always close polygon as soon as there are 3 or more points
        if (n >= 2) {
            ctx.beginPath();
            ctx.moveTo(screenPts[0].x, screenPts[0].y);
            for (let i = 1; i < n; i++) {
                ctx.lineTo(screenPts[i].x, screenPts[i].y);
            }
            if (n >= 3) {
                ctx.closePath();
                ctx.fillStyle = selfIntersects
                    ? 'rgba(245, 158, 11, 0.18)'
                    : 'rgba(56, 189, 248, 0.18)';
                ctx.fill();
            }

            ctx.strokeStyle = selfIntersects ? '#f59e0b' : '#38bdf8';
            ctx.lineWidth = 2.4;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.stroke();
        }

        // Highlight hovered segment when about to subdivide a line
        if (state.activeTool === 'pen' && !state.shiftDown && state.hoverVertexIndex === -1 && state.hoverSegment) {
            const segIdx = state.hoverSegment.index;
            const a = screenPts[segIdx];
            const b = screenPts[(segIdx + 1) % n];
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = '#4ade80';
            ctx.lineWidth = 3.5;
            ctx.stroke();
        }

        // Edge length labels in mm for hovered or manageable polygon sizes
        if (n >= 2 && n <= 24) {
            const edgeCount = n >= 3 ? n : 1;
            ctx.font = '11px "Inter", system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';

            for (let i = 0; i < edgeCount; i++) {
                const pA = pts[i];
                const pB = pts[(i + 1) % n];
                const lenMm = Math.hypot(pB.x - pA.x, pB.y - pA.y);
                const sA = screenPts[i];
                const sB = screenPts[(i + 1) % n];
                const screenLen = Math.hypot(sB.x - sA.x, sB.y - sA.y);

                if (screenLen > 58) {
                    const mx = (sA.x + sB.x) * 0.5;
                    const my = (sA.y + sB.y) * 0.5;
                    const label = `${lenMm.toFixed(lenMm % 1 === 0 ? 0 : 1)}mm`;
                    const textW = ctx.measureText(label).width + 8;

                    ctx.fillStyle = 'rgba(15, 20, 30, 0.78)';
                    ctx.fillRect(mx - textW * 0.5, my - 9, textW, 18);
                    ctx.fillStyle = 'rgba(186, 230, 253, 0.85)';
                    ctx.fillText(label, mx, my);
                }
            }
        }

        // Draw vertices
        for (let i = 0; i < n; i++) {
            const sp = screenPts[i];
            const isHovered = (i === state.hoverVertexIndex);
            const isDragging = (i === state.draggingVertexIndex);
            const isDeleteTarget = isHovered && state.shiftDown;

            ctx.beginPath();
            ctx.arc(sp.x, sp.y, isHovered || isDragging ? 7 : 5, 0, Math.PI * 2);

            if (isDeleteTarget) {
                ctx.fillStyle = '#ef4444';
                ctx.strokeStyle = '#fecaca';
            } else if (isHovered || isDragging) {
                ctx.fillStyle = '#38bdf8';
                ctx.strokeStyle = '#ffffff';
            } else if (i === 0) {
                ctx.fillStyle = '#22d3ee';
                ctx.strokeStyle = '#0f172a';
            } else {
                ctx.fillStyle = '#f8fafc';
                ctx.strokeStyle = '#0284c7';
            }

            ctx.lineWidth = 2;
            ctx.fill();
            ctx.stroke();

            // If shift-hovering to delete, draw a crisp '×' badge above the vertex
            if (isDeleteTarget) {
                ctx.fillStyle = '#ef4444';
                ctx.font = 'bold 12px system-ui, sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText('Delete (Shift+Click)', sp.x, sp.y - 14);
            }
        }
    }

    function drawHoverOverlay(ctx) {
        if (!state.cursorOnCanvas || state.activeTool !== 'pen' || state.isPanning || state.draggingVertexIndex !== -1) {
            return;
        }

        // 1. Subdivide segment preview dot
        if (!state.shiftDown && state.hoverVertexIndex === -1 && state.hoverSegment) {
            const sp = worldToScreen(state.hoverSegment.x, state.hoverSegment.y);
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 6, 0, Math.PI * 2);
            ctx.fillStyle = '#4ade80';
            ctx.fill();
            ctx.lineWidth = 2;
            ctx.strokeStyle = '#052e16';
            ctx.stroke();

            ctx.font = '11px system-ui, sans-serif';
            ctx.fillStyle = '#86efac';
            ctx.textAlign = 'left';
            ctx.fillText('Subdivide line', sp.x + 10, sp.y - 8);
            return;
        }

        // 2. Empty canvas ghost vertex preview when adding a point
        if (!state.shiftDown && state.hoverVertexIndex === -1 && !state.hoverSegment) {
            const targetMm = snapPoint(state.cursorMm);
            const sp = worldToScreen(targetMm.x, targetMm.y);

            // Preview dashed rubber-band lines to connect new point into the polygon
            if (state.points.length >= 1) {
                const lastPt = worldToScreen(
                    state.points[state.points.length - 1].x,
                    state.points[state.points.length - 1].y
                );
                const firstPt = worldToScreen(state.points[0].x, state.points[0].y);

                ctx.save();
                ctx.setLineDash([5, 5]);
                ctx.beginPath();
                ctx.moveTo(lastPt.x, lastPt.y);
                ctx.lineTo(sp.x, sp.y);
                if (state.points.length >= 2) {
                    ctx.lineTo(firstPt.x, firstPt.y);
                }
                ctx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
                ctx.lineWidth = 1.5;
                ctx.stroke();
                ctx.restore();
            }

            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(56, 189, 248, 0.7)';
            ctx.fill();
            ctx.strokeStyle = '#e0f2fe';
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
    }

    function drawScaleBar(ctx, cssW, cssH) {
        const step = getActiveGridStep();
        const barPx = step * state.pixelsPerMm;
        const rightX = cssW - 24;
        const bottomY = cssH - 22;

        ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
        ctx.lineWidth = 1;
        const boxW = Math.max(90, barPx + 32);
        ctx.fillRect(rightX - boxW, bottomY - 26, boxW, 34);
        ctx.strokeRect(rightX - boxW, bottomY - 26, boxW, 34);

        const startX = rightX - boxW * 0.5 - barPx * 0.5;
        const endX = startX + barPx;

        ctx.beginPath();
        ctx.moveTo(startX, bottomY - 9);
        ctx.lineTo( startX, bottomY - 3);
        ctx.lineTo(endX, bottomY - 3);
        ctx.lineTo(endX, bottomY - 9);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'center';
        ctx.fillText(`${step} mm`, (startX + endX) * 0.5, bottomY - 14);
    }

    /**
     * Set zoom level (pixels per mm), optionally zooming around a focal screen point.
     */
    function setZoom(newPixelsPerMm, focalScreenX, focalScreenY) {
        const rect = canvas2d.getBoundingClientRect();
        const fx = typeof focalScreenX === 'number' ? focalScreenX : rect.width * 0.5;
        const fy = typeof focalScreenY === 'number' ? focalScreenY : rect.height * 0.5;

        const worldBefore = screenToWorld(fx, fy);
        state.pixelsPerMm = Math.max(MIN_PIXELS_PER_MM, Math.min(MAX_PIXELS_PER_MM, newPixelsPerMm));

        // Keep worldBefore under (fx, fy)
        const cx = rect.width * 0.5;
        const cy = rect.height * 0.5;
        state.panX = fx - cx - worldBefore.x * state.pixelsPerMm;
        state.panY = fy - cy + worldBefore.y * state.pixelsPerMm;

        updateGridBadge();
        saveRecentProject();
        render2D();
    }

    /**
     * Subdivide segment at `segInfo.index` by inserting a point between `segInfo.index` and `(segInfo.index + 1) % n`.
     */
    function subdivideSegment(segInfo) {
        const n = state.points.length;
        const i = segInfo.index;
        const a = state.points[i];
        const b = state.points[(i + 1) % n];

        let newPt = { x: segInfo.x, y: segInfo.y };
        if (state.snapToGrid) {
            const snapped = snapPoint(newPt);
            const coincidesWithA = Math.hypot(snapped.x - a.x, snapped.y - a.y) < 1e-4;
            const coincidesWithB = Math.hypot(snapped.x - b.x, snapped.y - b.y) < 1e-4;
            if (!coincidesWithA && !coincidesWithB) {
                newPt = snapped;
            }
        }

        const insertIdx = i + 1;
        state.points.splice(insertIdx, 0, newPt);
        return insertIdx;
    }

    /**
     * Download binary STL file for current polygon and extrusion height.
     */
    function exportSTL() {
        if (state.points.length < 3) {
            showToast('Add at least 3 points to export an STL.');
            return;
        }

        const stlBuffer = window.ExtruderGeometry.generateBinarySTL(state.points, state.extrudeHeight);
        const blob = new Blob([stlBuffer], { type: 'application/sla' });
        const url = URL.createObjectURL(blob);

        const safeName = (state.projectName || 'extruded_shape')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'extruded_shape';

        const a = document.createElement('a');
        a.href = url;
        a.download = `${safeName}.stl`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        showToast(`Exported ${safeName}.stl (${state.points.length} vertices, ${state.extrudeHeight}mm tall)`);
    }

    /**
     * Bind Canvas & UI events.
     */
    function bindEvents() {
        canvas2d.addEventListener('contextmenu', (e) => e.preventDefault());

        canvas2d.addEventListener('mousedown', (e) => {
            const rect = canvas2d.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;

            // Middle click, Right click, Space+drag, or Pan tool -> Pan canvas
            if (e.button === 1 || e.button === 2 || state.spaceDown || state.activeTool === 'pan') {
                state.isPanning = true;
                state.panStartMouse = { x: e.clientX, y: e.clientY };
                state.panStartOffset = { x: state.panX, y: state.panY };
                canvas2d.style.cursor = 'grabbing';
                return;
            }

            if (e.button !== 0) return;

            state.shiftDown = e.shiftKey;
            const hitVertex = findHoveredVertex(sx, sy);

            // 1. Shift + Click on an existing point -> Delete point
            if (e.shiftKey && hitVertex !== -1) {
                state.points.splice(hitVertex, 1);
                state.hoverVertexIndex = -1;
                pushHistory(true);
                onGeometryChanged(true);
                showToast('Point deleted');
                return;
            }

            // 2. Click on an existing point (without Shift) -> Start dragging to modify point position
            if (hitVertex !== -1) {
                state.draggingVertexIndex = hitVertex;
                return;
            }

            // 3. Click on a polygon line segment -> Subdivide the line at that point
            const hitSeg = findHoveredSegment(sx, sy);
            if (hitSeg) {
                const insertedIdx = subdivideSegment(hitSeg);
                state.draggingVertexIndex = insertedIdx;
                state.hoverSegment = null;
                state.hoverVertexIndex = insertedIdx;
                pushHistory(true);
                onGeometryChanged(true);
                showToast('Line subdivided');
                return;
            }

            // 4. Click on empty canvas -> Add a new point to the current polygon
            const rawWorld = screenToWorld(sx, sy);
            const newPt = snapPoint(rawWorld);
            state.points.push(newPt);
            state.draggingVertexIndex = state.points.length - 1;
            state.hoverVertexIndex = state.draggingVertexIndex;
            pushHistory(true);
            onGeometryChanged(true);
        });

        window.addEventListener('mousemove', (e) => {
            const rect = canvas2d.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            state.shiftDown = e.shiftKey;

            const inside = sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height;
            state.cursorOnCanvas = inside;
            state.cursorMm = screenToWorld(sx, sy);

            if (coordsBadgeEl) {
                const displayPt = state.snapToGrid ? snapPoint(state.cursorMm) : state.cursorMm;
                coordsBadgeEl.textContent = `X: ${displayPt.x.toFixed(1)} mm   Y: ${displayPt.y.toFixed(1)} mm`;
            }

            if (state.isPanning) {
                state.panX = state.panStartOffset.x + (e.clientX - state.panStartMouse.x);
                state.panY = state.panStartOffset.y + (e.clientY - state.panStartMouse.y);
                render2D();
                return;
            }

            if (state.draggingVertexIndex !== -1) {
                const pt = snapPoint(state.cursorMm);
                state.points[state.draggingVertexIndex] = pt;
                onGeometryChanged(false);
                return;
            }

            if (!inside) {
                state.hoverVertexIndex = -1;
                state.hoverSegment = null;
                render2D();
                return;
            }

            state.hoverVertexIndex = findHoveredVertex(sx, sy);
            state.hoverSegment = state.hoverVertexIndex === -1 ? findHoveredSegment(sx, sy) : null;

            // Update cursor appearance based on interaction mode
            if (state.activeTool === 'pan' || state.spaceDown) {
                canvas2d.style.cursor = 'grab';
            } else if (state.hoverVertexIndex !== -1) {
                canvas2d.style.cursor = state.shiftDown ? 'not-allowed' : 'move';
            } else if (state.hoverSegment) {
                canvas2d.style.cursor = 'copy';
            } else {
                canvas2d.style.cursor = 'crosshair';
            }

            render2D();
        });

        window.addEventListener('mouseup', () => {
            if (state.isPanning) {
                state.isPanning = false;
                canvas2d.style.cursor = (state.activeTool === 'pan' || state.spaceDown) ? 'grab' : 'crosshair';
                saveRecentProject();
            }
            if (state.draggingVertexIndex !== -1) {
                state.draggingVertexIndex = -1;
                pushHistory(true);
                onGeometryChanged(true);
            }
        });

        canvas2d.addEventListener('wheel', (e) => {
            e.preventDefault();
            const rect = canvas2d.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            const zoomFactor = e.deltaY < 0 ? 1.15 : (1 / 1.15);
            setZoom(state.pixelsPerMm * zoomFactor, sx, sy);
        }, { passive: false });

        window.addEventListener('keydown', (e) => {
            if (e.key === 'Shift') {
                state.shiftDown = true;
                render2D();
            }
            if (e.code === 'Space' && document.activeElement !== projectNameInputEl && document.activeElement !== heightInputEl) {
                state.spaceDown = true;
                canvas2d.style.cursor = 'grab';
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) {
                    redo();
                } else {
                    undo();
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redo();
            }
        });

        window.addEventListener('keyup', (e) => {
            if (e.key === 'Shift') {
                state.shiftDown = false;
                render2D();
            }
            if (e.code === 'Space') {
                state.spaceDown = false;
                if (!state.isPanning) {
                    canvas2d.style.cursor = state.activeTool === 'pan' ? 'grab' : 'crosshair';
                }
            }
        });

        window.addEventListener('resize', () => {
            render2D();
        });

        // Left Panel Controls
        if (penToolBtnEl) {
            penToolBtnEl.addEventListener('click', () => {
                state.activeTool = 'pen';
                syncControlsFromState();
                canvas2d.style.cursor = 'crosshair';
            });
        }

        if (panToolBtnEl) {
            panToolBtnEl.addEventListener('click', () => {
                state.activeTool = 'pan';
                syncControlsFromState();
                canvas2d.style.cursor = 'grab';
            });
        }

        if (snapCheckboxEl) {
            snapCheckboxEl.addEventListener('change', () => {
                state.snapToGrid = snapCheckboxEl.checked;
                saveRecentProject();
                render2D();
            });
        }

        if (heightSliderEl) {
            heightSliderEl.addEventListener('input', () => {
                state.extrudeHeight = Math.max(0.5, Number(heightSliderEl.value) || 20);
                if (heightInputEl) heightInputEl.value = String(state.extrudeHeight);
                onGeometryChanged(true);
            });
            heightSliderEl.addEventListener('change', () => {
                pushHistory(true);
            });
        }

        if (heightInputEl) {
            heightInputEl.addEventListener('input', () => {
                const val = Number(heightInputEl.value);
                if (!isNaN(val) && val >= 0.5 && val <= 1000) {
                    state.extrudeHeight = val;
                    if (heightSliderEl) heightSliderEl.value = String(Math.min(200, val));
                    onGeometryChanged(true);
                }
            });
            heightInputEl.addEventListener('change', () => {
                pushHistory(true);
            });
        }

        if (projectNameInputEl) {
            projectNameInputEl.addEventListener('input', () => {
                state.projectName = projectNameInputEl.value;
                saveRecentProject();
            });
        }

        if (undoBtnEl) undoBtnEl.addEventListener('click', undo);
        if (redoBtnEl) redoBtnEl.addEventListener('click', redo);

        const clearBtn = document.getElementById('clearCanvasBtn');
        if (clearBtn) {
            clearBtn.addEventListener('click', () => {
                state.points = [];
                state.panX = 0;
                state.panY = 0;
                state.pixelsPerMm = DEFAULT_PIXELS_PER_MM;
                syncControlsFromState();
                pushHistory(true);
                onGeometryChanged(true);
                showToast('Blank canvas ready');
            });
        }

        const centerViewBtn = document.getElementById('centerViewBtn');
        if (centerViewBtn) {
            centerViewBtn.addEventListener('click', () => {
                state.panX = 0;
                state.panY = 0;
                setZoom(DEFAULT_PIXELS_PER_MM);
            });
        }

        // Grid Zoom Preset Buttons (10mm, 5mm, 1mm)
        document.querySelectorAll('.zoom-preset-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const targetStep = Number(btn.dataset.gridStep);
                if (targetStep === 10) setZoom(DEFAULT_PIXELS_PER_MM);
                else if (targetStep === 5) setZoom(11.0);
                else if (targetStep === 1) setZoom(30.0);
            });
        });

        const zoomInBtn = document.getElementById('zoomInBtn');
        if (zoomInBtn) {
            zoomInBtn.addEventListener('click', () => setZoom(state.pixelsPerMm * 1.35));
        }

        const zoomOutBtn = document.getElementById('zoomOutBtn');
        if (zoomOutBtn) {
            zoomOutBtn.addEventListener('click', () => setZoom(state.pixelsPerMm / 1.35));
        }

        // 3D Preview Toolbar buttons
        const toggleAutoRotateBtn = document.getElementById('toggleAutoRotateBtn');
        if (toggleAutoRotateBtn) {
            toggleAutoRotateBtn.addEventListener('click', () => {
                if (!preview3d) return;
                preview3d.autoRotate = !preview3d.autoRotate;
                toggleAutoRotateBtn.classList.toggle('active', preview3d.autoRotate);
            });
        }

        const reset3dViewBtn = document.getElementById('reset3dViewBtn');
        if (reset3dViewBtn) {
            reset3dViewBtn.addEventListener('click', () => {
                if (!preview3d) return;
                preview3d.resetView();
            });
        }

        if (exportStlBtnEl) {
            exportStlBtnEl.addEventListener('click', exportSTL);
        }
    }

    function init() {
        canvas2d = document.getElementById('drawingCanvas');
        ctx2d = canvas2d.getContext('2d');

        gridBadgeEl = document.getElementById('gridBadge');
        coordsBadgeEl = document.getElementById('coordsBadge');
        statsVerticesEl = document.getElementById('statsVertices');
        statsAreaEl = document.getElementById('statsArea');
        statsVolumeEl = document.getElementById('statsVolume');
        statusToastEl = document.getElementById('statusToast');

        snapCheckboxEl = document.getElementById('snapToGridToggle');
        heightSliderEl = document.getElementById('extrudeHeightSlider');
        heightInputEl = document.getElementById('extrudeHeightInput');
        projectNameInputEl = document.getElementById('projectNameInput');

        exportStlBtnEl = document.getElementById('exportStlBtn');
        undoBtnEl = document.getElementById('undoBtn');
        redoBtnEl = document.getElementById('redoBtn');
        penToolBtnEl = document.getElementById('penToolBtn');
        panToolBtnEl = document.getElementById('panToolBtn');

        const previewCanvas = document.getElementById('preview3dCanvas');
        preview3d = new window.ExtruderRenderer3D.Preview3D(previewCanvas);

        const restored = loadRecentProject();
        syncControlsFromState();
        pushHistory(false);
        bindEvents();
        onGeometryChanged(false);

        if (restored && state.points.length > 0) {
            showToast(`Restored recent project "${state.projectName}"`);
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
