const canvas = new fabric.Canvas('c', {
    width: 1000,
    height: 700,
    backgroundColor: '#ffffff',
    preserveObjectStacking: true,
    enablePointerEvents: true
});

const CUSTOM_PROPS = [
    'id', 'customName', 'locked', '_clipMaskId', '_isMaskFor',
    'filterState', 'globalCompositeOperation', 'shadow'
];

let currentTool = 'select';
let shapeStart = null;
let currentShape = null;
let zoomLevel = 1;
let idCounter = 1;
let textCounter = 0;

let historyStack = [];
let historyIndex = -1;
let suspendHistory = false;

let selectionTargetId = null;
let selectionMask = null;
let selectionOverlay = null;

let penPoints = [];
let penMarkers = [];
let penGuide = null;

let cropRect = null;
let cropTargetId = null;

let perspPoints = [];
let perspLines = null;
let perspTargetId = null;

let bgRemovalModulePromise = null;

let retouchTargetId = null;
let retouchWorkCanvas = null;
let retouchCtx = null;
let isRetouchPainting = false;
let retouchLastImgPt = null;
let retouchLastTime = 0;
let retouchSpeedFactor = 1;
let sourceMarker = null;

let stampSource = null;
let stampOffset = null;
let healSource = null;
let healOffset = null;
let eraserRefColor = null;

let brushTextureCache = {};
let realBrushTintedTexture = null;

function toast(message, type = '') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast' + (type ? ' ' + type : '');
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3000);
}

function nextId() {
    return 'obj_' + (idCounter++);
}

function ensureId(obj) {
    if (obj && !obj.id) obj.set('id', nextId());
    return obj;
}

function findById(id) {
    if (!id) return null;
    return canvas.getObjects().find(o => o.id === id) || null;
}

function isTextObject(obj) {
    return obj && (obj.type === 'i-text' || obj.type === 'text' || obj.type === 'textbox');
}

function isImageObject(obj) {
    return obj && obj.type === 'image';
}

function defaultFilterState() {
    return { brightness: 0, contrast: 0, saturation: 0, hue: 0, blur: 0, sepia: false, grayscale: false, invert: false, sharpen: false };
}

const SHAPE_TOOLS = ['rect', 'circle', 'triangle', 'line'];

const SELECTION_TOOLS = ['wand', 'colorrange', 'pen'];
const RETOUCH_TOOLS = ['stamp', 'heal', 'smarteraser', 'realbrush'];
const IMAGE_REQUIRED_TOOLS = ['wand', 'colorrange', 'pen', 'crop', 'perspective', ...RETOUCH_TOOLS];

function setTool(mode) {
    const preselected = canvas.getActiveObject();

    if (IMAGE_REQUIRED_TOOLS.includes(mode) && !isImageObject(preselected)) {
        toast('Sélectionnez d\'abord une image à détourer / modifier', 'error');
        return;
    }

    if (currentTool === 'crop' && mode !== 'crop') cancelCrop(true);
    if (currentTool === 'perspective' && mode !== 'perspective') cancelPerspective(true);
    if (currentTool === 'pen' && mode !== 'pen') clearPenState();
    if (RETOUCH_TOOLS.includes(currentTool) && !RETOUCH_TOOLS.includes(mode)) endRetouch();
    if (SELECTION_TOOLS.includes(currentTool) && !SELECTION_TOOLS.includes(mode) && currentTool !== 'pen') {
        restoreSelectionTargetSelectable();
    }

    currentTool = mode;
    canvas.isDrawingMode = (mode === 'draw');
    canvas.selection = (mode === 'select');

    if (SELECTION_TOOLS.includes(mode)) {
        ensureId(preselected);
        selectionTargetId = preselected.id;
        preselected.set({ selectable: false });
        canvas.discardActiveObject();
        if (mode === 'pen') clearPenState();
    } else {
        canvas.discardActiveObject();
    }

    document.querySelectorAll('.ps-tool').forEach(el => el.classList.remove('active'));
    const btn = document.getElementById('btn-' + mode);
    if (btn) btn.classList.add('active');

    if (mode === 'draw') updateBrush();
    if (mode === 'crop') startCrop(preselected);
    if (mode === 'perspective') startPerspective(preselected);
    if (RETOUCH_TOOLS.includes(mode)) startRetouch(preselected);
    updateRetouchUI();

    canvas.renderAll();
    updateLayerUI();
}

function activateSelectToolKeepSelection() {
    currentTool = 'select';
    canvas.isDrawingMode = false;
    canvas.selection = true;
    document.querySelectorAll('.ps-tool').forEach(el => el.classList.remove('active'));
    const btn = document.getElementById('btn-select');
    if (btn) btn.classList.add('active');
}

function updateBrush() {
    if (canvas.isDrawingMode) {
        canvas.freeDrawingBrush.color = document.getElementById('mainColor').value;
        canvas.freeDrawingBrush.width = parseInt(document.getElementById('brushSize').value, 10) || 8;
    }
}

document.getElementById('mainColor').oninput = () => {
    const activeObject = canvas.getActiveObject();
    if (activeObject) {
        if (activeObject.type === 'line') {
            activeObject.set('stroke', document.getElementById('mainColor').value);
        } else {
            activeObject.set('fill', document.getElementById('mainColor').value);
        }
        canvas.renderAll();
    }
    updateBrush();
};
document.getElementById('mainColor').onchange = () => save();

document.getElementById('strokeColor').oninput = () => {
    const activeObject = canvas.getActiveObject();
    if (activeObject && 'stroke' in activeObject) {
        activeObject.set('stroke', document.getElementById('strokeColor').value);
        canvas.renderAll();
    }
};
document.getElementById('strokeColor').onchange = () => save();

document.getElementById('strokeWidth').oninput = function () {
    const activeObject = canvas.getActiveObject();
    if (activeObject && 'strokeWidth' in activeObject) {
        activeObject.set('strokeWidth', parseInt(this.value, 10));
        canvas.renderAll();
    }
};
document.getElementById('strokeWidth').onchange = () => save();

document.getElementById('brushSize').oninput = updateBrush;

function addText() {
    textCounter++;
    const offset = (textCounter % 6) * 18;
    const t = new fabric.IText('Votre Texte', {
        left: 100 + offset, top: 100 + offset,
        fill: document.getElementById('mainColor').value,
        fontFamily: document.getElementById('fontFamily').value,
        fontSize: parseInt(document.getElementById('fontSize').value, 10) || 50
    });
    ensureId(t);
    canvas.add(t).setActiveObject(t);
    setTool('select');
    save();
}

document.getElementById('fontFamily').onchange = function () {
    const obj = canvas.getActiveObject();
    if (isTextObject(obj)) { obj.set('fontFamily', this.value); canvas.renderAll(); save(); }
};
document.getElementById('fontSize').oninput = function () {
    document.getElementById('fontSize-val').innerText = this.value;
    const obj = canvas.getActiveObject();
    if (isTextObject(obj)) { obj.set('fontSize', parseInt(this.value, 10)); canvas.renderAll(); }
};
document.getElementById('fontSize').onchange = () => save();

function toggleBold() {
    const obj = canvas.getActiveObject();
    if (!isTextObject(obj)) return;
    const bold = obj.fontWeight === 'bold';
    obj.set('fontWeight', bold ? 'normal' : 'bold');
    document.getElementById('btn-bold').classList.toggle('active', !bold);
    canvas.renderAll(); save();
}
function toggleItalic() {
    const obj = canvas.getActiveObject();
    if (!isTextObject(obj)) return;
    const italic = obj.fontStyle === 'italic';
    obj.set('fontStyle', italic ? 'normal' : 'italic');
    document.getElementById('btn-italic').classList.toggle('active', !italic);
    canvas.renderAll(); save();
}
function toggleUnderline() {
    const obj = canvas.getActiveObject();
    if (!isTextObject(obj)) return;
    obj.set('underline', !obj.underline);
    document.getElementById('btn-underline').classList.toggle('active', !!obj.underline);
    canvas.renderAll(); save();
}
function setAlign(align) {
    const obj = canvas.getActiveObject();
    if (!isTextObject(obj)) return;
    obj.set('textAlign', align);
    ['left', 'center', 'right'].forEach(a => document.getElementById('btn-align-' + a).classList.toggle('active', a === align));
    canvas.renderAll(); save();
}

function syncTextUI(obj) {
    const panel = document.getElementById('text-panel');
    if (!isTextObject(obj)) { panel.classList.add('disabled'); return; }
    panel.classList.remove('disabled');
    document.getElementById('fontFamily').value = obj.fontFamily || 'Segoe UI';
    document.getElementById('fontSize').value = obj.fontSize || 50;
    document.getElementById('fontSize-val').innerText = obj.fontSize || 50;
    document.getElementById('btn-bold').classList.toggle('active', obj.fontWeight === 'bold');
    document.getElementById('btn-italic').classList.toggle('active', obj.fontStyle === 'italic');
    document.getElementById('btn-underline').classList.toggle('active', !!obj.underline);
    ['left', 'center', 'right'].forEach(a => document.getElementById('btn-align-' + a).classList.toggle('active', (obj.textAlign || 'left') === a));
}

function loadImageFile(file) {
    if (!file || !file.type.startsWith('image/')) { toast('Fichier image invalide', 'error'); return; }
    const reader = new FileReader();
    reader.onload = (f) => {
        fabric.Image.fromURL(f.target.result, (img) => {
            img.scaleToWidth(Math.min(600, canvas.getWidth() * 0.8));
            img.filterState = defaultFilterState();
            ensureId(img);
            canvas.add(img).centerObject(img).setActiveObject(img);
            setTool('select');
            save();
            toast('Image ajoutée');
        });
    };
    reader.readAsDataURL(file);
}

document.getElementById('fileIn').onchange = (e) => loadImageFile(e.target.files[0]);

const workspace = document.getElementById('workspace');
['dragenter', 'dragover'].forEach(evt => workspace.addEventListener(evt, (e) => {
    e.preventDefault(); e.stopPropagation();
    workspace.classList.add('drop-active');
}));
['dragleave', 'drop'].forEach(evt => workspace.addEventListener(evt, (e) => {
    e.preventDefault(); e.stopPropagation();
    workspace.classList.remove('drop-active');
}));
workspace.addEventListener('drop', (e) => {
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadImageFile(file);
});

function rebuildFilters(obj) {
    if (!isImageObject(obj)) return;
    const fs = obj.filterState || defaultFilterState();
    const filters = [];
    if (fs.sepia) filters.push(new fabric.Image.filters.Sepia());
    if (fs.grayscale) filters.push(new fabric.Image.filters.Grayscale());
    if (fs.invert) filters.push(new fabric.Image.filters.Invert());
    if (fs.sharpen) filters.push(new fabric.Image.filters.Convolute({ matrix: [0, -1, 0, -1, 5, -1, 0, -1, 0] }));
    if (fs.blur > 0) filters.push(new fabric.Image.filters.Blur({ blur: fs.blur / 100 }));
    if (fs.brightness !== 0) filters.push(new fabric.Image.filters.Brightness({ brightness: fs.brightness / 100 }));
    if (fs.contrast !== 0) filters.push(new fabric.Image.filters.Contrast({ contrast: fs.contrast / 100 }));
    if (fs.saturation !== 0) filters.push(new fabric.Image.filters.Saturation({ saturation: fs.saturation / 100 }));
    if (fs.hue !== 0) filters.push(new fabric.Image.filters.HueRotation({ rotation: fs.hue * Math.PI / 180 }));
    obj.filters = filters;
    obj.applyFilters();
    canvas.renderAll();
}

function syncAdjustUI(obj) {
    const panel = document.getElementById('adjust-panel');
    if (!isImageObject(obj)) { panel.classList.add('disabled'); return; }
    panel.classList.remove('disabled');
    const fs = obj.filterState || defaultFilterState();
    ['brightness', 'contrast', 'saturation', 'hue', 'blur'].forEach(key => {
        document.getElementById(key).value = fs[key];
        document.getElementById(key + '-val').innerText = fs[key] + (key === 'hue' ? '°' : '');
    });
    ['sepia', 'grayscale', 'invert', 'sharpen'].forEach(key => {
        document.getElementById('qf-' + key).classList.toggle('active', !!fs[key]);
    });
}

['brightness', 'contrast', 'saturation', 'hue', 'blur'].forEach(key => {
    document.getElementById(key).oninput = function () {
        const obj = canvas.getActiveObject();
        if (!isImageObject(obj)) return;
        document.getElementById(key + '-val').innerText = this.value + (key === 'hue' ? '°' : '');
        obj.filterState = obj.filterState || defaultFilterState();
        obj.filterState[key] = parseFloat(this.value);
        rebuildFilters(obj);
    };
    document.getElementById(key).onchange = () => save();
});

function toggleQuickFilter(type) {
    const obj = canvas.getActiveObject();
    if (!isImageObject(obj)) { toast('Sélectionnez une image', 'error'); return; }
    obj.filterState = obj.filterState || defaultFilterState();
    obj.filterState[type] = !obj.filterState[type];
    document.getElementById('qf-' + type).classList.toggle('active', obj.filterState[type]);
    rebuildFilters(obj);
    save();
}

function resetAdjustments() {
    const obj = canvas.getActiveObject();
    if (!isImageObject(obj)) { toast('Sélectionnez une image', 'error'); return; }
    obj.filterState = defaultFilterState();
    rebuildFilters(obj);
    syncAdjustUI(obj);
    save();
    toast('Réglages réinitialisés');
}

document.getElementById('blendMode').onchange = function () {
    const obj = canvas.getActiveObject();
    if (!obj) return;
    obj.set('globalCompositeOperation', this.value === 'source-over' ? null : this.value);
    canvas.renderAll();
    save();
};

function updateShadow() {
    const obj = canvas.getActiveObject();
    if (!obj) return;
    document.getElementById('shadowBlur-val').innerText = document.getElementById('shadowBlur').value;
    if (!document.getElementById('shadowToggle').checked) {
        obj.set('shadow', null);
        canvas.renderAll();
        return;
    }
    obj.set('shadow', new fabric.Shadow({
        color: document.getElementById('shadowColor').value,
        blur: parseInt(document.getElementById('shadowBlur').value, 10),
        offsetX: parseInt(document.getElementById('shadowX').value, 10),
        offsetY: parseInt(document.getElementById('shadowY').value, 10)
    }));
    canvas.renderAll();
}
document.getElementById('shadowBlur').onchange = () => save();
document.getElementById('shadowX').onchange = () => save();
document.getElementById('shadowY').onchange = () => save();

function syncShadowUI(obj) {
    const has = obj && obj.shadow;
    document.getElementById('shadowToggle').checked = !!has;
    if (has) {
        document.getElementById('shadowBlur').value = obj.shadow.blur;
        document.getElementById('shadowBlur-val').innerText = obj.shadow.blur;
        document.getElementById('shadowX').value = obj.shadow.offsetX;
        document.getElementById('shadowY').value = obj.shadow.offsetY;
        document.getElementById('shadowColor').value = toHexColor(obj.shadow.color) || '#000000';
    }
}

function toHexColor(c) {
    if (!c) return null;
    if (c[0] === '#') return c.length === 7 ? c : null;
    const m = c.match(/\d+/g);
    if (!m) return null;
    return '#' + m.slice(0, 3).map(n => parseInt(n, 10).toString(16).padStart(2, '0')).join('');
}

function createClipMask() {
    const active = canvas.getActiveObject();
    if (!active || active.type !== 'activeSelection' || active._objects.length !== 2) {
        toast('Sélectionnez une forme et le calque à masquer (Maj + clic)', 'error');
        return;
    }
    const [a, b] = active._objects;
    const ia = canvas.getObjects().indexOf(a);
    const ib = canvas.getObjects().indexOf(b);
    const maskShape = ia > ib ? a : b;
    const content = ia > ib ? b : a;

    ensureId(maskShape);
    ensureId(content);

    canvas.discardActiveObject();

    maskShape.clone((cloned) => {
        cloned.set({ absolutePositioned: true });
        content.set({ clipPath: cloned, _clipMaskId: maskShape.id });
        maskShape.set({ visible: false, selectable: false, evented: false, _isMaskFor: content.id });
        canvas.setActiveObject(content);
        canvas.renderAll();
        save();
        toast('Masque d\'écrêtage créé');
    }, CUSTOM_PROPS);
}

function removeClipMask() {
    const obj = canvas.getActiveObject();
    if (!obj || !obj._clipMaskId) { toast('Ce calque n\'a pas de masque', 'error'); return; }
    const maskShape = findById(obj._clipMaskId);
    obj.set({ clipPath: null, _clipMaskId: null });
    if (maskShape) {
        maskShape.set({ visible: true, selectable: true, evented: true, _isMaskFor: null });
    }
    canvas.renderAll();
    save();
    toast('Masque retiré');
}

function groupSelection() {
    const active = canvas.getActiveObject();
    if (!active || active.type !== 'activeSelection') { toast('Sélectionnez plusieurs calques (Maj + clic)', 'error'); return; }
    const group = active.toGroup();
    ensureId(group);
    canvas.requestRenderAll();
    save();
    toast('Calques groupés');
}

function ungroupSelection() {
    const active = canvas.getActiveObject();
    if (!active || active.type !== 'group') { toast('Sélectionnez un groupe', 'error'); return; }
    active.toActiveSelection();
    canvas.requestRenderAll();
    save();
    toast('Groupe dissocié');
}

function restoreSelectionTargetSelectable() {
    if (!selectionTargetId) return;
    const o = findById(selectionTargetId);
    if (o) o.set({ selectable: true });
}

function pointerToImagePixel(obj, pointer) {
    const invMatrix = fabric.util.invertTransform(obj.calcTransformMatrix());
    const local = fabric.util.transformPoint(pointer, invMatrix);
    return {
        x: Math.round(local.x + obj.width / 2),
        y: Math.round(local.y + obj.height / 2)
    };
}

function getImagePixelCanvas(obj) {
    const w = Math.max(1, Math.round(obj.width));
    const h = Math.max(1, Math.round(obj.height));
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d');
    ctx.drawImage(obj._element, 0, 0, w, h);
    return { canvas: off, ctx, w, h };
}

function colorDistance(d, i, r, g, b) {
    const dr = d[i] - r, dg = d[i + 1] - g, db = d[i + 2] - b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
}

function magicWandSelect(obj, x, y, tolerance) {
    const { ctx, w, h } = getImagePixelCanvas(obj);
    const d = ctx.getImageData(0, 0, w, h).data;
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const startIdx = (y * w + x) * 4;
    const r0 = d[startIdx], g0 = d[startIdx + 1], b0 = d[startIdx + 2];
    const thresh = tolerance * 2.55;
    const mask = new Uint8ClampedArray(w * h);
    const visited = new Uint8Array(w * h);
    const stack = [x, y];
    while (stack.length) {
        const cy = stack.pop(), cx = stack.pop();
        const pidx = cy * w + cx;
        if (visited[pidx]) continue;
        visited[pidx] = 1;
        const di = pidx * 4;
        if (colorDistance(d, di, r0, g0, b0) <= thresh) {
            mask[pidx] = 255;
            if (cx > 0) stack.push(cx - 1, cy);
            if (cx < w - 1) stack.push(cx + 1, cy);
            if (cy > 0) stack.push(cx, cy - 1);
            if (cy < h - 1) stack.push(cx, cy + 1);
        }
    }
    return { w, h, data: mask };
}

function colorRangeSelect(obj, x, y, tolerance) {
    const { ctx, w, h } = getImagePixelCanvas(obj);
    const d = ctx.getImageData(0, 0, w, h).data;
    if (x < 0 || y < 0 || x >= w || y >= h) return null;
    const idx0 = (y * w + x) * 4;
    const r0 = d[idx0], g0 = d[idx0 + 1], b0 = d[idx0 + 2];
    const thresh = tolerance * 2.55;
    const mask = new Uint8ClampedArray(w * h);
    for (let p = 0, di = 0; p < w * h; p++, di += 4) {
        if (colorDistance(d, di, r0, g0, b0) <= thresh) mask[p] = 255;
    }
    return { w, h, data: mask };
}

function polygonToMask(obj, points) {
    const w = Math.max(1, Math.round(obj.width));
    const h = Math.max(1, Math.round(obj.height));
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    points.forEach((p, i) => {
        const ip = pointerToImagePixel(obj, p);
        if (i === 0) ctx.moveTo(ip.x, ip.y); else ctx.lineTo(ip.x, ip.y);
    });
    ctx.closePath();
    ctx.fill();
    const data = ctx.getImageData(0, 0, w, h).data;
    const mask = new Uint8ClampedArray(w * h);
    for (let p = 0, di = 3; p < w * h; p++, di += 4) mask[p] = data[di];
    return { w, h, data: mask };
}

function buildOverlayDataURL(mask) {
    const off = document.createElement('canvas');
    off.width = mask.w; off.height = mask.h;
    const ctx = off.getContext('2d');
    const imgData = ctx.createImageData(mask.w, mask.h);
    for (let p = 0, di = 0; p < mask.w * mask.h; p++, di += 4) {
        if (mask.data[p] > 10) {
            imgData.data[di] = 0; imgData.data[di + 1] = 210; imgData.data[di + 2] = 255; imgData.data[di + 3] = 115;
        }
    }
    ctx.putImageData(imgData, 0, 0);
    return off.toDataURL();
}

function clearSelectionOverlay() {
    if (selectionOverlay) { canvas.remove(selectionOverlay); selectionOverlay = null; canvas.renderAll(); }
}

function showSelectionOverlay(obj, mask) {
    clearSelectionOverlay();
    const dataUrl = buildOverlayDataURL(mask);
    fabric.Image.fromURL(dataUrl, (img) => {
        img.set({
            left: obj.left, top: obj.top,
            originX: obj.originX, originY: obj.originY,
            scaleX: obj.scaleX, scaleY: obj.scaleY,
            angle: obj.angle, flipX: obj.flipX, flipY: obj.flipY,
            selectable: false, evented: false, excludeFromExport: true
        });
        selectionOverlay = img;
        canvas.add(img);
        canvas.bringToFront(img);
        canvas.renderAll();
    });
}

function updateSelectionInfo() {
    const infoEl = document.getElementById('selection-info');
    if (!infoEl || !selectionMask) return;
    let count = 0;
    for (let i = 0; i < selectionMask.data.length; i++) if (selectionMask.data[i] > 10) count++;
    const pct = Math.round((count / selectionMask.data.length) * 100);
    infoEl.textContent = `Sélection pixel : ${pct}% de l'image`;
}

function getMaskTargetObject() {
    if (!selectionMask) return null;
    return findById(selectionMask.targetId);
}

function clearSelectionUI() {
    selectionMask = null;
    clearSelectionOverlay();
    const infoEl = document.getElementById('selection-info');
    if (infoEl) infoEl.textContent = '';
}

function applyMaskEdit(obj, mask, keepSelected) {
    const { ctx, w, h } = getImagePixelCanvas(obj);
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let p = 0, di = 3; p < w * h; p++, di += 4) {
        const selected = mask.data[p] > 10;
        if (keepSelected ? !selected : selected) d[di] = 0;
    }
    ctx.putImageData(imgData, 0, 0);
    const url = ctx.canvas.toDataURL('image/png');
    obj.setSrc(url, () => {
        obj.filterState = obj.filterState || defaultFilterState();
        rebuildFilters(obj);
        canvas.renderAll();
        save();
    }, { crossOrigin: 'anonymous' });
}

function deleteSelectionArea() {
    const obj = getMaskTargetObject();
    if (!obj || !selectionMask) { toast('Aucune sélection active', 'error'); return; }
    applyMaskEdit(obj, selectionMask, false);
    toast('Zone sélectionnée supprimée');
    clearSelectionUI();
}

function keepOnlySelectionArea() {
    const obj = getMaskTargetObject();
    if (!obj || !selectionMask) { toast('Aucune sélection active', 'error'); return; }
    applyMaskEdit(obj, selectionMask, true);
    toast('Seule la zone sélectionnée est conservée');
    clearSelectionUI();
}

function extractSelectionToLayer() {
    const obj = getMaskTargetObject();
    if (!obj || !selectionMask) { toast('Aucune sélection active', 'error'); return; }
    const { ctx, w, h } = getImagePixelCanvas(obj);
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    for (let p = 0, di = 3; p < w * h; p++, di += 4) {
        if (!(selectionMask.data[p] > 10)) d[di] = 0;
    }
    ctx.putImageData(imgData, 0, 0);
    const newUrl = ctx.canvas.toDataURL('image/png');
    fabric.Image.fromURL(newUrl, (newImg) => {
        newImg.set({
            left: obj.left, top: obj.top, originX: obj.originX, originY: obj.originY,
            scaleX: obj.scaleX, scaleY: obj.scaleY, angle: obj.angle, flipX: obj.flipX, flipY: obj.flipY
        });
        ensureId(newImg);
        newImg.filterState = defaultFilterState();
        canvas.add(newImg);
        canvas.bringToFront(newImg);
        const maskForErase = selectionMask;
        applyMaskEdit(obj, maskForErase, false);
        canvas.setActiveObject(newImg);
        clearSelectionUI();
        toast('Sélection isolée sur un nouveau calque');
    }, { crossOrigin: 'anonymous' });
}

function invertSelectionMask() {
    if (!selectionMask) { toast('Aucune sélection active', 'error'); return; }
    for (let i = 0; i < selectionMask.data.length; i++) selectionMask.data[i] = selectionMask.data[i] > 10 ? 0 : 255;
    const obj = getMaskTargetObject();
    if (obj) showSelectionOverlay(obj, selectionMask);
    updateSelectionInfo();
}

function handleSelectionClick(fabricEvt, mode) {
    const obj = findById(selectionTargetId);
    if (!obj) { toast('Image introuvable', 'error'); return; }
    const pointer = canvas.getPointer(fabricEvt.e);
    const px = pointerToImagePixel(obj, pointer);
    if (px.x < 0 || px.y < 0 || px.x >= obj.width || px.y >= obj.height) { toast('Cliquez sur l\'image', 'error'); return; }
    const tolerance = mode === 'wand'
        ? parseInt(document.getElementById('wandTolerance').value, 10)
        : parseInt(document.getElementById('colorTolerance').value, 10);
    const mask = mode === 'wand'
        ? magicWandSelect(obj, px.x, px.y, tolerance)
        : colorRangeSelect(obj, px.x, px.y, tolerance);
    if (!mask) return;
    selectionMask = { targetId: obj.id, w: mask.w, h: mask.h, data: mask.data };
    showSelectionOverlay(obj, selectionMask);
    updateSelectionInfo();
    toast(mode === 'wand' ? 'Sélection baguette magique créée' : 'Sélection par couleur créée');
}

function clearPenState() {
    penMarkers.forEach(m => canvas.remove(m));
    if (penGuide) canvas.remove(penGuide);
    penPoints = []; penMarkers = []; penGuide = null;
    canvas.renderAll();
    const el = document.getElementById('pen-count');
    if (el) el.textContent = '0';
}

function updatePenGuide() {
    if (penGuide) canvas.remove(penGuide);
    if (penPoints.length < 2) { penGuide = null; return; }
    penGuide = new fabric.Polyline(penPoints, {
        fill: 'rgba(0,210,255,0.12)', stroke: '#00d2ff', strokeWidth: 1.5, strokeDashArray: [5, 4],
        selectable: false, evented: false, excludeFromExport: true
    });
    canvas.add(penGuide);
    canvas.bringToFront(penGuide);
    penMarkers.forEach(m => canvas.bringToFront(m));
}

function handlePenClick(fabricEvt) {
    const pointer = canvas.getPointer(fabricEvt.e);
    penPoints.push(pointer);
    const dot = new fabric.Circle({
        left: pointer.x - 3, top: pointer.y - 3, radius: 3, fill: '#00d2ff',
        selectable: false, evented: false, excludeFromExport: true
    });
    penMarkers.push(dot);
    canvas.add(dot);
    updatePenGuide();
    canvas.renderAll();
    const el = document.getElementById('pen-count');
    if (el) el.textContent = String(penPoints.length);
}

function finishPenSelection() {
    const obj = findById(selectionTargetId);
    if (!obj || penPoints.length < 3) { toast('Ajoutez au moins 3 points avant de terminer le tracé', 'error'); return; }
    const mask = polygonToMask(obj, penPoints);
    selectionMask = { targetId: obj.id, w: mask.w, h: mask.h, data: mask.data };
    clearPenState();
    showSelectionOverlay(obj, selectionMask);
    updateSelectionInfo();
    restoreSelectionTargetSelectable();
    activateSelectToolKeepSelection();
    canvas.renderAll();
    toast('Sélection au tracé créée');
}

function cancelPenSelection() {
    clearPenState();
    toast('Tracé annulé');
}

function startCrop(obj) {
    ensureId(obj);
    cropTargetId = obj.id;
    obj.set({ selectable: false });
    const b = obj.getBoundingRect(true, true);
    cropRect = new fabric.Rect({
        left: b.left, top: b.top, width: b.width, height: b.height,
        fill: 'rgba(0,210,255,0.15)', stroke: '#00d2ff', strokeDashArray: [6, 4], strokeWidth: 1.5,
        cornerColor: '#00d2ff', cornerStyle: 'circle', transparentCorners: false,
        lockRotation: true, excludeFromExport: true
    });
    cropRect.setControlsVisibility({ mtr: false });
    canvas.add(cropRect);
    canvas.setActiveObject(cropRect);
    const panel = document.getElementById('crop-controls');
    if (panel) panel.style.display = 'grid';
    canvas.renderAll();
}

function applyCrop() {
    const obj = findById(cropTargetId);
    if (!obj || !cropRect) { toast('Aucun recadrage actif', 'error'); return; }
    const tl = pointerToImagePixel(obj, { x: cropRect.left, y: cropRect.top });
    const br = pointerToImagePixel(obj, { x: cropRect.left + cropRect.width * cropRect.scaleX, y: cropRect.top + cropRect.height * cropRect.scaleY });
    const x0 = Math.max(0, Math.min(tl.x, br.x));
    const y0 = Math.max(0, Math.min(tl.y, br.y));
    const x1 = Math.min(obj.width, Math.max(tl.x, br.x));
    const y1 = Math.min(obj.height, Math.max(tl.y, br.y));
    const cw = Math.round(x1 - x0), ch = Math.round(y1 - y0);
    if (cw < 2 || ch < 2) { toast('Zone de recadrage invalide', 'error'); return; }

    const { ctx } = getImagePixelCanvas(obj);
    const cropped = ctx.getImageData(x0, y0, cw, ch);
    const off = document.createElement('canvas');
    off.width = cw; off.height = ch;
    off.getContext('2d').putImageData(cropped, 0, 0);
    const url = off.toDataURL('image/png');

    const newLeft = obj.left + x0 * obj.scaleX;
    const newTop = obj.top + y0 * obj.scaleY;

    fabric.Image.fromURL(url, (img) => {
        img.set({
            left: newLeft, top: newTop, originX: obj.originX, originY: obj.originY,
            scaleX: obj.scaleX, scaleY: obj.scaleY, angle: obj.angle,
            flipX: obj.flipX, flipY: obj.flipY, opacity: obj.opacity
        });
        ensureId(img);
        img.filterState = obj.filterState ? { ...obj.filterState } : defaultFilterState();
        const idx = canvas.getObjects().indexOf(obj);
        canvas.remove(obj);
        canvas.insertAt(img, idx, false);
        rebuildFilters(img);
        cancelCrop(true);
        canvas.setActiveObject(img);
        activateSelectToolKeepSelection();
        canvas.renderAll();
        save();
        toast('Recadrage appliqué');
    }, { crossOrigin: 'anonymous' });
}

function cancelCrop(silent) {
    if (cropRect) { canvas.remove(cropRect); cropRect = null; }
    const obj = findById(cropTargetId);
    if (obj) obj.set({ selectable: true });
    cropTargetId = null;
    const panel = document.getElementById('crop-controls');
    if (panel) panel.style.display = 'none';
    canvas.renderAll();
    if (!silent) {
        toast('Recadrage annulé');
        activateSelectToolKeepSelection();
        canvas.discardActiveObject();
        canvas.renderAll();
    }
}

function startPerspective(obj) {
    ensureId(obj);
    perspTargetId = obj.id;
    obj.set({ selectable: false });
    const b = obj.getBoundingRect(true, true);
    const corners = [
        { x: b.left, y: b.top }, { x: b.left + b.width, y: b.top },
        { x: b.left + b.width, y: b.top + b.height }, { x: b.left, y: b.top + b.height }
    ];
    perspPoints = corners.map((c) => {
        const h = new fabric.Circle({
            left: c.x - 7, top: c.y - 7, radius: 7, fill: '#00d2ff', stroke: '#001018', strokeWidth: 2,
            hasControls: false, hasBorders: false, excludeFromExport: true
        });
        h.on('moving', updatePerspOutline);
        canvas.add(h);
        return h;
    });
    updatePerspOutline();
    const panel = document.getElementById('persp-controls');
    if (panel) panel.style.display = 'grid';
    canvas.renderAll();
}

function updatePerspOutline() {
    if (perspLines) canvas.remove(perspLines);
    const pts = perspPoints.map(h => ({ x: h.left + 7, y: h.top + 7 }));
    perspLines = new fabric.Polygon(pts, {
        fill: 'rgba(0,210,255,0.08)', stroke: '#00d2ff', strokeWidth: 1.5,
        selectable: false, evented: false, excludeFromExport: true
    });
    canvas.add(perspLines);
    canvas.bringToFront(perspLines);
    perspPoints.forEach(h => canvas.bringToFront(h));
    canvas.renderAll();
}

function solveLinearSystem(A, b) {
    const n = A.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
        [M[col], M[pivot]] = [M[pivot], M[col]];
        const pv = M[col][col];
        if (Math.abs(pv) < 1e-12) continue;
        for (let c = col; c <= n; c++) M[col][c] /= pv;
        for (let r = 0; r < n; r++) {
            if (r === col) continue;
            const f = M[r][col];
            for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
        }
    }
    return M.map(row => row[n]);
}

function computeHomography(src, dst) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
        const { x: sx, y: sy } = src[i];
        const { x: dx, y: dy } = dst[i];
        A.push([sx, sy, 1, 0, 0, 0, -sx * dx, -sy * dx]); b.push(dx);
        A.push([0, 0, 0, sx, sy, 1, -sx * dy, -sy * dy]); b.push(dy);
    }
    const h = solveLinearSystem(A, b);
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function bilinearSample(sd, w, h, sx, sy, od, di) {
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
    const fx = sx - x0, fy = sy - y0;
    for (let c = 0; c < 4; c++) {
        const i00 = (y0 * w + x0) * 4 + c, i10 = (y0 * w + x1) * 4 + c, i01 = (y1 * w + x0) * 4 + c, i11 = (y1 * w + x1) * 4 + c;
        const top = sd[i00] * (1 - fx) + sd[i10] * fx;
        const bottom = sd[i01] * (1 - fx) + sd[i11] * fx;
        od[di + c] = top * (1 - fy) + bottom * fy;
    }
}

function applyPerspective() {
    const obj = findById(perspTargetId);
    if (!obj || perspPoints.length !== 4) { toast('Aucun redressement actif', 'error'); return; }
    toast('Redressement en cours…');
    const srcCorners = perspPoints.map(h => pointerToImagePixel(obj, { x: h.left + 7, y: h.top + 7 }));
    const w = Math.round(obj.width), h = Math.round(obj.height);
    const dstCorners = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
    const H = computeHomography(dstCorners, srcCorners);
    const { ctx } = getImagePixelCanvas(obj);
    const srcData = ctx.getImageData(0, 0, w, h);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = w; outCanvas.height = h;
    const outCtx = outCanvas.getContext('2d');
    const outData = outCtx.createImageData(w, h);
    const sd = srcData.data, od = outData.data;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const denom = H[6] * x + H[7] * y + H[8];
            const sx = (H[0] * x + H[1] * y + H[2]) / denom;
            const sy = (H[3] * x + H[4] * y + H[5]) / denom;
            const di = (y * w + x) * 4;
            if (sx >= 0 && sy >= 0 && sx < w - 1 && sy < h - 1) {
                bilinearSample(sd, w, h, sx, sy, od, di);
            } else {
                od[di] = 0; od[di + 1] = 0; od[di + 2] = 0; od[di + 3] = 0;
            }
        }
    }
    outCtx.putImageData(outData, 0, 0);
    const url = outCanvas.toDataURL('image/png');

    fabric.Image.fromURL(url, (img) => {
        img.set({
            left: obj.left, top: obj.top, originX: obj.originX, originY: obj.originY,
            scaleX: obj.scaleX, scaleY: obj.scaleY, angle: 0, opacity: obj.opacity
        });
        ensureId(img);
        img.filterState = defaultFilterState();
        const idx = canvas.getObjects().indexOf(obj);
        canvas.remove(obj);
        canvas.insertAt(img, idx, false);
        cancelPerspective(true);
        canvas.setActiveObject(img);
        activateSelectToolKeepSelection();
        canvas.renderAll();
        save();
        toast('Perspective redressée');
    }, { crossOrigin: 'anonymous' });
}

function cancelPerspective(silent) {
    perspPoints.forEach(h => canvas.remove(h));
    if (perspLines) canvas.remove(perspLines);
    perspPoints = []; perspLines = null;
    const obj = findById(perspTargetId);
    if (obj) obj.set({ selectable: true });
    perspTargetId = null;
    const panel = document.getElementById('persp-controls');
    if (panel) panel.style.display = 'none';
    canvas.renderAll();
    if (!silent) {
        toast('Redressement annulé');
        activateSelectToolKeepSelection();
        canvas.discardActiveObject();
        canvas.renderAll();
    }
}

function loadBgRemovalModule() {
    if (!bgRemovalModulePromise) {
        bgRemovalModulePromise = import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.6.0/dist/index.mjs');
    }
    return bgRemovalModulePromise;
}

function setAiBusy(busy) {
    const btn = document.getElementById('btn-ai-remove-bg');
    const wrap = document.getElementById('ai-progress');
    if (btn) { btn.disabled = busy; btn.textContent = busy ? 'Traitement IA en cours…' : '✨ Supprimer l\'arrière-plan (IA)'; }
    if (wrap) wrap.style.display = busy ? 'block' : 'none';
    if (busy) setAiProgress('Préparation', 0, 1);
}

function setAiProgress(key, current, total) {
    const label = document.getElementById('ai-progress-label');
    const fill = document.getElementById('ai-progress-fill');
    const pct = total ? Math.round((current / total) * 100) : 0;
    if (label) label.textContent = `${key} — ${pct}%`;
    if (fill) fill.style.width = pct + '%';
}

async function aiRemoveBackground() {
    const obj = canvas.getActiveObject();
    if (!isImageObject(obj)) { toast('Sélectionnez une image', 'error'); return; }
    setAiBusy(true);
    try {
        const mod = await loadBgRemovalModule();
        const removeBg = mod.default || mod.removeBackground;
        const srcUrl = typeof obj.getSrc === 'function' ? obj.getSrc() : (obj._element && obj._element.src);
        const resultBlob = await removeBg(srcUrl, {
            model: 'isnet_quint8',
            output: { format: 'image/png', quality: 0.92 },
            progress: (key, current, total) => setAiProgress(key, current, total)
        });
        const url = URL.createObjectURL(resultBlob);
        obj.setSrc(url, () => {
            obj.filterState = obj.filterState || defaultFilterState();
            rebuildFilters(obj);
            canvas.renderAll();
            save();
            toast('Arrière-plan supprimé par IA');
            setAiBusy(false);
        }, { crossOrigin: 'anonymous' });
    } catch (err) {
        console.error('Détourage IA : échec', err);
        toast('Détourage IA indisponible (connexion ou navigateur incompatible)', 'error');
        setAiBusy(false);
    }
}

function hideEditingAids() {
    [selectionOverlay, cropRect, perspLines, penGuide, ...penMarkers, ...perspPoints, sourceMarker]
        .forEach(o => { if (o) o.visible = false; });
}
function restoreEditingAidsVisibility() {
    [selectionOverlay, cropRect, perspLines, penGuide, ...penMarkers, ...perspPoints, sourceMarker]
        .forEach(o => { if (o) o.visible = true; });
}

function updateRetouchUI() {
    const show = (id, on) => { const el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; };
    show('retouch-stamp-field', currentTool === 'stamp');
    show('retouch-heal-field', currentTool === 'heal');
    show('retouch-eraser-field', currentTool === 'smarteraser');
    show('retouch-realbrush-field', currentTool === 'realbrush');
    const stampEl = document.getElementById('stamp-source-status');
    if (stampEl) stampEl.textContent = stampSource ? `Source : définie (${stampSource.x}, ${stampSource.y})` : 'Source : non définie — Alt+clic sur l\'image';
    const healEl = document.getElementById('heal-source-status');
    if (healEl) healEl.textContent = healSource ? `Source : définie (${healSource.x}, ${healSource.y})` : 'Source : non définie — Alt+clic sur l\'image';
}

function startRetouch(obj) {
    ensureId(obj);
    retouchTargetId = obj.id;
    obj.set({ selectable: false });
    stampSource = null; stampOffset = null;
    healSource = null; healOffset = null;
    hideSourceMarker();
    canvas.discardActiveObject();
    updateRetouchUI();
    canvas.renderAll();
}

function endRetouch() {
    if (isRetouchPainting) {
        const obj = findById(retouchTargetId);
        if (obj) commitRetouchStroke(obj);
        isRetouchPainting = false;
    }
    const obj = findById(retouchTargetId);
    if (obj) obj.set({ selectable: true });
    retouchTargetId = null;
    retouchWorkCanvas = null; retouchCtx = null;
    stampSource = null; stampOffset = null;
    healSource = null; healOffset = null;
    hideSourceMarker();
    canvas.renderAll();
}

function showSourceMarker(pointer) {
    if (sourceMarker) canvas.remove(sourceMarker);
    sourceMarker = new fabric.Circle({
        left: pointer.x - 7, top: pointer.y - 7, radius: 7,
        fill: 'transparent', stroke: '#00d2ff', strokeWidth: 2, strokeDashArray: [3, 3],
        selectable: false, evented: false, excludeFromExport: true
    });
    canvas.add(sourceMarker);
    canvas.bringToFront(sourceMarker);
    canvas.renderAll();
}
function hideSourceMarker() {
    if (sourceMarker) { canvas.remove(sourceMarker); sourceMarker = null; canvas.renderAll(); }
}

function setStampSource(obj, pointer) {
    const px = pointerToImagePixel(obj, pointer);
    stampSource = { x: px.x, y: px.y };
    stampOffset = null;
    showSourceMarker(pointer);
    updateRetouchUI();
    toast('Point source du tampon défini — peignez pour dupliquer');
}

function setHealSource(obj, pointer) {
    const px = pointerToImagePixel(obj, pointer);
    healSource = { x: px.x, y: px.y };
    healOffset = null;
    showSourceMarker(pointer);
    updateRetouchUI();
    toast('Point source du correcteur défini — peignez sur le défaut');
}

function beginRetouchStroke(obj) {
    const w = Math.max(1, Math.round(obj.width));
    const h = Math.max(1, Math.round(obj.height));
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const ctx = off.getContext('2d');
    ctx.drawImage(obj._element, 0, 0, w, h);
    retouchWorkCanvas = off;
    retouchCtx = ctx;
    obj._element = off;
    obj.dirty = true;
}

function commitRetouchStroke(obj) {
    if (!retouchWorkCanvas) return;
    const url = retouchWorkCanvas.toDataURL('image/png');
    retouchWorkCanvas = null; retouchCtx = null;
    obj.setSrc(url, () => {
        obj.filterState = obj.filterState || defaultFilterState();
        rebuildFilters(obj);
        canvas.renderAll();
        save();
    }, { crossOrigin: 'anonymous' });
}

function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

function brushFalloff(dist, r, hardness) {
    if (dist >= r) return 0;
    const innerR = r * hardness;
    if (dist <= innerR) return 1;
    return 1 - (dist - innerR) / Math.max(1, r - innerR);
}

function sampleColorAt(ctx, w, h, x, y) {
    const cx = Math.max(0, Math.min(w - 1, Math.round(x)));
    const cy = Math.max(0, Math.min(h - 1, Math.round(y)));
    const d = ctx.getImageData(cx, cy, 1, 1).data;
    return { r: d[0], g: d[1], b: d[2] };
}

function sampleAverageColor(ctx, w, h, cx, cy, r) {
    const x0 = Math.max(0, Math.round(cx - r)), y0 = Math.max(0, Math.round(cy - r));
    const x1 = Math.min(w, Math.round(cx + r)), y1 = Math.min(h, Math.round(cy + r));
    const ww = Math.max(1, x1 - x0), hh = Math.max(1, y1 - y0);
    const d = ctx.getImageData(x0, y0, ww, hh).data;
    let rr = 0, gg = 0, bb = 0, n = 0;
    const stride = 4 * Math.max(1, Math.round((ww * hh) / 300));
    for (let i = 0; i < d.length; i += stride) { rr += d[i]; gg += d[i + 1]; bb += d[i + 2]; n++; }
    n = Math.max(1, n);
    return { r: rr / n, g: gg / n, b: bb / n };
}

function buildSoftMask(r, hardness, strength) {
    const size = r * 2;
    const m = document.createElement('canvas');
    m.width = size; m.height = size;
    const mctx = m.getContext('2d');
    const grad = mctx.createRadialGradient(r, r, Math.max(0, r * hardness), r, r, r);
    grad.addColorStop(0, `rgba(0,0,0,${strength})`);
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    mctx.fillStyle = grad;
    mctx.beginPath(); mctx.arc(r, r, r, 0, Math.PI * 2); mctx.fill();
    return m;
}

function stampPixels(ctx, w, h, destX, destY, srcX, srcY, radius, hardness, strength) {
    const r = Math.max(1, Math.round(radius));
    const sx0 = Math.round(srcX - r), sy0 = Math.round(srcY - r);
    if (srcX < 0 || srcY < 0 || srcX >= w || srcY >= h) return;
    const patch = document.createElement('canvas');
    patch.width = r * 2; patch.height = r * 2;
    const pctx = patch.getContext('2d');
    pctx.drawImage(ctx.canvas, sx0, sy0, r * 2, r * 2, 0, 0, r * 2, r * 2);
    pctx.globalCompositeOperation = 'destination-in';
    pctx.drawImage(buildSoftMask(r, hardness, strength), 0, 0);
    ctx.drawImage(patch, Math.round(destX - r), Math.round(destY - r));
}

function healPixels(ctx, w, h, destX, destY, srcX, srcY, radius, hardness, strength) {
    if (srcX < 0 || srcY < 0 || srcX >= w || srcY >= h) return;
    const r = Math.max(1, Math.round(radius));
    const destAvg = sampleAverageColor(ctx, w, h, destX, destY, r);
    const srcAvg = sampleAverageColor(ctx, w, h, srcX, srcY, r);
    const dR = destAvg.r - srcAvg.r, dG = destAvg.g - srcAvg.g, dB = destAvg.b - srcAvg.b;

    const sx0 = Math.round(srcX - r), sy0 = Math.round(srcY - r);
    const patch = document.createElement('canvas');
    patch.width = r * 2; patch.height = r * 2;
    const pctx = patch.getContext('2d');
    pctx.drawImage(ctx.canvas, sx0, sy0, r * 2, r * 2, 0, 0, r * 2, r * 2);

    const imgData = pctx.getImageData(0, 0, r * 2, r * 2);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
        d[i] = clamp255(d[i] + dR * 0.85);
        d[i + 1] = clamp255(d[i + 1] + dG * 0.85);
        d[i + 2] = clamp255(d[i + 2] + dB * 0.85);
    }
    pctx.putImageData(imgData, 0, 0);
    pctx.globalCompositeOperation = 'destination-in';
    pctx.drawImage(buildSoftMask(r, hardness, strength), 0, 0);
    ctx.drawImage(patch, Math.round(destX - r), Math.round(destY - r));
}

function eraseSmartPixels(ctx, w, h, cx, cy, radius, tolerance, refColor) {
    if (!refColor) return;
    const r = Math.max(1, Math.round(radius));
    const x0 = Math.max(0, Math.round(cx - r)), y0 = Math.max(0, Math.round(cy - r));
    const x1 = Math.min(w, Math.round(cx + r)), y1 = Math.min(h, Math.round(cy + r));
    const ww = x1 - x0, hh = y1 - y0;
    if (ww <= 0 || hh <= 0) return;
    const imgData = ctx.getImageData(x0, y0, ww, hh);
    const d = imgData.data;
    const thresh = tolerance * 2.55;
    for (let y = 0; y < hh; y++) {
        for (let x = 0; x < ww; x++) {
            const gx = x0 + x, gy = y0 + y;
            const dist = Math.hypot(gx - cx, gy - cy);
            if (dist > r) continue;
            const i = (y * ww + x) * 4;
            const colorDist = colorDistance(d, i, refColor.r, refColor.g, refColor.b);
            if (colorDist > thresh) continue;
            const edge = brushFalloff(dist, r, 0.35);
            const colorFalloff = 1 - (colorDist / thresh) * 0.6;
            const alphaReduction = Math.max(0, Math.min(1, edge * colorFalloff));
            d[i + 3] = Math.max(0, d[i + 3] * (1 - alphaReduction));
        }
    }
    ctx.putImageData(imgData, x0, y0);
}

function getBrushTexture(texAmt, hardness) {
    const key = Math.round(texAmt * 10) + '_' + Math.round(hardness * 10);
    if (brushTextureCache[key]) return brushTextureCache[key];
    const size = 128;
    const off = document.createElement('canvas');
    off.width = size; off.height = size;
    const ctx = off.getContext('2d');
    const imgData = ctx.createImageData(size, size);
    const cx = size / 2, cy = size / 2, R = size / 2;
    const edgeExp = 0.6 + hardness * 3;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const i = (y * size + x) * 4;
            const d = Math.hypot(x - cx, y - cy) / R;
            let a = d > 1 ? 0 : Math.pow(1 - d, edgeExp);
            const grain = (Math.sin(x * 0.7 + y * 0.31) * Math.cos(y * 0.55 - x * 0.22) + (Math.random() * 2 - 1) * 0.8) * texAmt * 0.45;
            a = Math.max(0, Math.min(1, a + a * grain));
            imgData.data[i] = 255; imgData.data[i + 1] = 255; imgData.data[i + 2] = 255;
            imgData.data[i + 3] = Math.round(a * 255);
        }
    }
    ctx.putImageData(imgData, 0, 0);
    brushTextureCache[key] = off;
    return off;
}

function buildTintedTexture(color, texAmt, hardness) {
    const tex = getBrushTexture(texAmt, hardness);
    const tinted = document.createElement('canvas');
    tinted.width = tex.width; tinted.height = tex.height;
    const tctx = tinted.getContext('2d');
    tctx.fillStyle = color;
    tctx.fillRect(0, 0, tex.width, tex.height);
    tctx.globalCompositeOperation = 'destination-in';
    tctx.drawImage(tex, 0, 0);
    return tinted;
}

function paintRealisticDab(ctx, x, y, radius, tintedTex, opacity, rotation) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
    ctx.translate(x, y);
    ctx.rotate(rotation);
    ctx.drawImage(tintedTex, -radius, -radius, radius * 2, radius * 2);
    ctx.restore();
}

function applyRetouchAt(obj, imgPt, nativeEvt) {
    if (!retouchCtx) return;
    const w = retouchWorkCanvas.width, h = retouchWorkCanvas.height;
    const size = parseInt(document.getElementById('retouchSize').value, 10) || 30;
    const hardness = (parseInt(document.getElementById('retouchHardness').value, 10) || 60) / 100;
    const strength = (parseInt(document.getElementById('retouchStrength').value, 10) || 80) / 100;
    const radius = Math.max(1, size / 2);
    const dx = Math.round(imgPt.x), dy = Math.round(imgPt.y);

    if (currentTool === 'stamp' && stampOffset) {
        stampPixels(retouchCtx, w, h, dx, dy, Math.round(imgPt.x - stampOffset.dx), Math.round(imgPt.y - stampOffset.dy), radius, hardness, strength);
    } else if (currentTool === 'heal' && healOffset) {
        healPixels(retouchCtx, w, h, dx, dy, Math.round(imgPt.x - healOffset.dx), Math.round(imgPt.y - healOffset.dy), radius, hardness, strength);
    } else if (currentTool === 'smarteraser') {
        const tolerance = parseInt(document.getElementById('eraserTolerance').value, 10) || 30;
        eraseSmartPixels(retouchCtx, w, h, dx, dy, radius, tolerance, eraserRefColor);
    } else if (currentTool === 'realbrush' && realBrushTintedTexture) {
        const rawPressure = nativeEvt && typeof nativeEvt.pressure === 'number' && nativeEvt.pressure > 0 ? nativeEvt.pressure : 0.55;
        const pressure = Math.max(0.15, Math.min(1, rawPressure * retouchSpeedFactor));
        const r = radius * (0.5 + pressure * 0.7);
        const opacity = Math.min(1, strength * (0.35 + pressure * 0.65));
        paintRealisticDab(retouchCtx, imgPt.x, imgPt.y, r, realBrushTintedTexture, opacity, Math.random() * Math.PI * 2);
    }
    obj.dirty = true;
}

canvas.on('mouse:down', (o) => {
    if (!RETOUCH_TOOLS.includes(currentTool)) return;
    const obj = findById(retouchTargetId);
    if (!obj) { toast('Sélectionnez une image à retoucher', 'error'); return; }
    const pointer = canvas.getPointer(o.e);

    if ((currentTool === 'stamp' || currentTool === 'heal') && o.e.altKey) {
        if (currentTool === 'stamp') setStampSource(obj, pointer); else setHealSource(obj, pointer);
        return;
    }
    if (currentTool === 'stamp' && !stampSource) { toast('Alt + clic pour définir le point source du tampon d\'abord', 'error'); return; }
    if (currentTool === 'heal' && !healSource) { toast('Alt + clic pour définir le point source du correcteur d\'abord', 'error'); return; }

    beginRetouchStroke(obj);
    isRetouchPainting = true;
    retouchSpeedFactor = 1;
    retouchLastTime = Date.now();
    const imgPt = pointerToImagePixel(obj, pointer);
    retouchLastImgPt = imgPt;

    if (currentTool === 'stamp') stampOffset = { dx: imgPt.x - stampSource.x, dy: imgPt.y - stampSource.y };
    if (currentTool === 'heal') healOffset = { dx: imgPt.x - healSource.x, dy: imgPt.y - healSource.y };
    if (currentTool === 'smarteraser') eraserRefColor = sampleColorAt(retouchCtx, retouchWorkCanvas.width, retouchWorkCanvas.height, imgPt.x, imgPt.y);
    if (currentTool === 'realbrush') {
        const texAmt = (parseInt(document.getElementById('brushTexture').value, 10) || 60) / 100;
        const hardness = (parseInt(document.getElementById('retouchHardness').value, 10) || 60) / 100;
        realBrushTintedTexture = buildTintedTexture(document.getElementById('mainColor').value, texAmt, hardness);
    }

    applyRetouchAt(obj, imgPt, o.e);
    canvas.requestRenderAll();
});

canvas.on('mouse:move', (o) => {
    if (!isRetouchPainting || !RETOUCH_TOOLS.includes(currentTool)) return;
    const obj = findById(retouchTargetId);
    if (!obj || !retouchCtx) return;
    const pointer = canvas.getPointer(o.e);
    const pt = pointerToImagePixel(obj, pointer);

    const now = Date.now();
    const dt = Math.max(8, now - retouchLastTime);
    const moveDist = Math.hypot(pt.x - retouchLastImgPt.x, pt.y - retouchLastImgPt.y);
    retouchSpeedFactor = Math.max(0.4, Math.min(1, 1 - (moveDist / dt) * 1.8));
    retouchLastTime = now;

    const steps = Math.max(1, Math.ceil(moveDist / Math.max(2, radiusFromUI() * 0.3)));
    for (let s = 1; s <= steps; s++) {
        const ix = retouchLastImgPt.x + (pt.x - retouchLastImgPt.x) * s / steps;
        const iy = retouchLastImgPt.y + (pt.y - retouchLastImgPt.y) * s / steps;
        applyRetouchAt(obj, { x: ix, y: iy }, o.e);
    }
    retouchLastImgPt = pt;
    canvas.requestRenderAll();
});

canvas.on('mouse:up', () => {
    if (!isRetouchPainting) return;
    isRetouchPainting = false;
    const obj = findById(retouchTargetId);
    if (obj) commitRetouchStroke(obj);
    retouchLastImgPt = null;
});

function radiusFromUI() {
    const size = parseInt(document.getElementById('retouchSize').value, 10) || 30;
    return size / 2;
}

function duplicateObject() {
    const obj = canvas.getActiveObject();
    if (!obj) return;
    obj.clone((clone) => {
        clone.set({ left: obj.left + 20, top: obj.top + 20 });
        if (clone.type === 'activeSelection') {
            clone.canvas = canvas;
            clone.forEachObject((o) => { ensureId(o); canvas.add(o); });
            clone.setCoords();
        } else {
            ensureId(clone);
            canvas.add(clone);
        }
        canvas.setActiveObject(clone);
        canvas.renderAll();
        save();
    }, CUSTOM_PROPS);
}

function flipObject(axis) {
    const obj = canvas.getActiveObject();
    if (!obj) return;
    if (axis === 'h') obj.set('flipX', !obj.flipX);
    if (axis === 'v') obj.set('flipY', !obj.flipY);
    canvas.renderAll(); save();
}

function centerObjectOnCanvas(axis) {
    const obj = canvas.getActiveObject();
    if (!obj) return;
    if (axis === 'h') obj.centerH();
    if (axis === 'v') obj.centerV();
    obj.setCoords();
    canvas.renderAll(); save();
}

function deleteObject() {
    const active = canvas.getActiveObjects();
    if (!active.length) return;
    if (active.some(o => o.locked)) { toast('Calque verrouillé', 'error'); return; }
    active.forEach(o => {
        if (o._isMaskFor) {
            const content = findById(o._isMaskFor);
            if (content) content.set({ clipPath: null, _clipMaskId: null });
        }
        if (o._clipMaskId) {
            const maskShape = findById(o._clipMaskId);
            if (maskShape) canvas.remove(maskShape);
        }
        canvas.remove(o);
    });
    canvas.discardActiveObject();
    save();
}

function newProject() {
    if (canvas.getObjects().length && !confirm('Effacer la toile actuelle ? Cette action est irréversible.')) return;
    canvas.clear();
    canvas.setBackgroundColor('#ffffff', canvas.renderAll.bind(canvas));
    document.getElementById('bgColor').value = '#ffffff';
    textCounter = 0;
    save();
    toast('Nouvelle toile créée');
}

let draggedLayerObj = null;

function layerThumb(obj) {
    try {
        return obj.toDataURL({ format: 'png', multiplier: 64 / Math.max(1, obj.width * (obj.scaleX || 1), obj.height * (obj.scaleY || 1)) });
    } catch (e) {
        return null;
    }
}

function layerIcon(obj) {
    return { 'i-text': 'T', image: '▣', rect: '▭', ellipse: '◯', triangle: '△', line: '／', path: '∿', group: '▤' }[obj.type] || '◆';
}
function layerLabel(obj) {
    return { 'i-text': 'Texte', image: 'Image', rect: 'Rectangle', ellipse: 'Ellipse', triangle: 'Triangle', line: 'Ligne', path: 'Tracé', group: 'Groupe' }[obj.type] || 'Calque';
}
function icon(n) { return '<svg class="ic"><use href="#i-' + n + '"/></svg>'; }

function updateLayerUI() {
    const stack = document.getElementById('layer-stack');
    if (!stack) return;
    stack.innerHTML = '';
    const objects = canvas.getObjects().filter(o => !o._isMaskFor && !o.excludeFromExport);
    const activeObjs = canvas.getActiveObjects();

    if (!objects.length) {
        stack.innerHTML = '<div class="ps-empty-hint">Aucun calque</div>';
        return;
    }

    objects.slice().reverse().forEach((obj) => {
        ensureId(obj);
        const row = document.createElement('div');
        row.className = 'ps-layer' +
            (activeObjs.includes(obj) ? ' selected' : '') +
            (obj.locked ? ' locked' : '') +
            (obj.visible === false ? ' hidden-layer' : '');
        row.draggable = true;
        row.dataset.id = obj.id;

        const thumb = document.createElement('div');
        thumb.className = 'thumb';
        const dataUrl = layerThumb(obj);
        if (dataUrl) thumb.style.backgroundImage = `url(${dataUrl})`;
        else thumb.textContent = layerIcon(obj);

        const name = document.createElement('div');
        name.className = 'name';
        name.textContent = obj.customName || layerLabel(obj);
        name.title = 'Double-clic pour renommer';
        name.ondblclick = (e) => {
            e.stopPropagation();
            const input = document.createElement('input');
            input.value = obj.customName || layerLabel(obj);
            name.innerHTML = '';
            name.appendChild(input);
            input.focus();
            input.select();
            const commit = () => {
                obj.set('customName', input.value.trim() || layerLabel(obj));
                updateLayerUI();
                save();
            };
            input.onblur = commit;
            input.onkeydown = (ke) => { if (ke.key === 'Enter') input.blur(); };
        };

        const visBtn = document.createElement('div');
        visBtn.className = 'lyr-btn' + (obj.visible === false ? ' off' : '');
        visBtn.innerHTML = icon(obj.visible === false ? 'eye-off' : 'eye');
        visBtn.title = 'Afficher / masquer';
        visBtn.onclick = (e) => {
            e.stopPropagation();
            obj.set('visible', obj.visible === false);
            canvas.renderAll();
            updateLayerUI();
            save();
        };

        const lockBtn = document.createElement('div');
        lockBtn.className = 'lyr-btn' + (obj.locked ? '' : ' off');
        lockBtn.innerHTML = icon(obj.locked ? 'lock' : 'unlock');
        lockBtn.title = 'Verrouiller / déverrouiller';
        lockBtn.onclick = (e) => {
            e.stopPropagation();
            const locked = !obj.locked;
            obj.set({ locked, selectable: !locked, evented: !locked });
            if (locked && canvas.getActiveObject() === obj) canvas.discardActiveObject();
            canvas.renderAll();
            updateLayerUI();
            save();
        };

        row.appendChild(thumb);
        row.appendChild(name);
        if (obj._clipMaskId) {
            const tag = document.createElement('span');
            tag.className = 'mask-tag';
            tag.textContent = 'Masque';
            row.appendChild(tag);
        }
        row.appendChild(visBtn);
        row.appendChild(lockBtn);

        row.onclick = () => {
            if (obj.locked) { toast('Calque verrouillé', 'error'); return; }
            canvas.setActiveObject(obj);
            canvas.renderAll();
            syncSelection();
        };

        row.ondragstart = (e) => {
            draggedLayerObj = obj;
            row.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
        };
        row.ondragend = () => { row.classList.remove('dragging'); };
        row.ondragover = (e) => { e.preventDefault(); row.classList.add('drag-over'); };
        row.ondragleave = () => row.classList.remove('drag-over');
        row.ondrop = (e) => {
            e.preventDefault();
            row.classList.remove('drag-over');
            if (!draggedLayerObj || draggedLayerObj === obj) return;
            const targetIndex = canvas.getObjects().indexOf(obj);
            canvas.moveTo(draggedLayerObj, targetIndex);
            canvas.renderAll();
            updateLayerUI();
            save();
        };

        stack.appendChild(row);
    });
}

function moveLayer(dir) {
    const obj = canvas.getActiveObject();
    if (!obj) return;
    if (obj.locked) { toast('Calque verrouillé', 'error'); return; }
    if (dir === 'up') canvas.bringForward(obj);
    else if (dir === 'down') canvas.sendBackwards(obj);
    else if (dir === 'top') canvas.bringToFront(obj);
    else if (dir === 'bottom') canvas.sendToBack(obj);
    canvas.renderAll();
    updateLayerUI();
    save();
}

function save() {
    if (suspendHistory) return;
    historyStack = historyStack.slice(0, historyIndex + 1);
    historyStack.push(JSON.stringify(canvas.toJSON(CUSTOM_PROPS)));
    if (historyStack.length > 40) historyStack.shift();
    historyIndex = historyStack.length - 1;
    updateLayerUI();
    updateHistoryButtons();
}

function loadHistoryState() {
    suspendHistory = true;
    canvas.loadFromJSON(historyStack[historyIndex], () => {
        canvas.renderAll();
        updateLayerUI();
        updateHistoryButtons();
        syncSelection();
        suspendHistory = false;
    });
}

function undo() {
    if (historyIndex <= 0) return;
    historyIndex--;
    loadHistoryState();
}

function redo() {
    if (historyIndex >= historyStack.length - 1) return;
    historyIndex++;
    loadHistoryState();
}

function updateHistoryButtons() {
    const undoBtn = document.getElementById('btn-undo');
    const redoBtn = document.getElementById('btn-redo');
    if (undoBtn) undoBtn.toggleAttribute('disabled', historyIndex <= 0);
    if (redoBtn) redoBtn.toggleAttribute('disabled', historyIndex >= historyStack.length - 1);
}

document.getElementById('bgColor').oninput = function () {
    canvas.setBackgroundColor(this.value, canvas.renderAll.bind(canvas));
};
document.getElementById('bgColor').onchange = () => save();

function applyCanvasSize() {
    const w = parseInt(document.getElementById('canvasW').value, 10);
    const h = parseInt(document.getElementById('canvasH').value, 10);
    if (!w || !h || w < 10 || h < 10) { toast('Dimensions invalides', 'error'); return; }
    canvas.setWidth(w);
    canvas.setHeight(h);
    canvas.renderAll();
    updateCanvasDims();
    save();
    toast('Toile redimensionnée');
}

function updateCanvasDims() {
    const el = document.getElementById('canvas-dims');
    if (el) el.textContent = `${canvas.getWidth()} × ${canvas.getHeight()} px`;
}

function setZoom(delta, reset) {
    zoomLevel = reset ? 1 : Math.min(3, Math.max(0.2, zoomLevel + delta));
    document.getElementById('canvas-wrap').style.transform = `scale(${zoomLevel})`;
    document.getElementById('zoom-val').innerText = Math.round(zoomLevel * 100) + '%';
}

function download() {
    const format = document.getElementById('exportFormat').value;
    const quality = parseFloat(document.getElementById('exportQuality').value);
    const multiplier = parseFloat(document.getElementById('exportScale').value);
    canvas.discardActiveObject();
    hideEditingAids();
    canvas.renderAll();
    const dataUrl = canvas.toDataURL({ format, quality, multiplier });
    restoreEditingAidsVisibility();
    canvas.renderAll();
    const link = document.createElement('a');
    link.download = 'image.' + (format === 'jpeg' ? 'jpg' : format);
    link.href = dataUrl;
    link.click();
    toast('Image exportée');
}

function exportProject() {
    const data = JSON.stringify(canvas.toJSON(CUSTOM_PROPS));
    const blob = new Blob([data], { type: 'application/json' });
    const link = document.createElement('a');
    link.download = 'projet-lixiod.json';
    link.href = URL.createObjectURL(blob);
    link.click();
    toast('Projet enregistré (.json)');
}

function importProject(input) {
    const file = input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            canvas.loadFromJSON(e.target.result, () => {
                canvas.renderAll();
                updateCanvasDims();
                save();
                toast('Projet chargé');
            });
        } catch (err) {
            toast('Fichier de projet invalide', 'error');
        }
    };
    reader.readAsText(file);
    input.value = '';
}

canvas.on('mouse:down', (o) => {
    if (currentTool === 'wand' || currentTool === 'colorrange') { handleSelectionClick(o, currentTool); return; }
    if (currentTool === 'pen') { handlePenClick(o); return; }
    if (!SHAPE_TOOLS.includes(currentTool)) return;
    const pointer = canvas.getPointer(o.e);
    shapeStart = pointer;
    const fill = document.getElementById('mainColor').value;
    const stroke = document.getElementById('strokeColor').value;
    const strokeWidth = parseInt(document.getElementById('strokeWidth').value, 10) || 0;

    if (currentTool === 'rect') {
        currentShape = new fabric.Rect({ left: pointer.x, top: pointer.y, width: 1, height: 1, fill, stroke, strokeWidth, selectable: false });
    } else if (currentTool === 'circle') {
        currentShape = new fabric.Ellipse({ left: pointer.x, top: pointer.y, rx: 1, ry: 1, fill, stroke, strokeWidth, selectable: false });
    } else if (currentTool === 'triangle') {
        currentShape = new fabric.Triangle({ left: pointer.x, top: pointer.y, width: 1, height: 1, fill, stroke, strokeWidth, selectable: false });
    } else if (currentTool === 'line') {
        currentShape = new fabric.Line([pointer.x, pointer.y, pointer.x, pointer.y], { stroke: stroke || fill, strokeWidth: strokeWidth || 4, selectable: false });
    }
    if (currentShape) { ensureId(currentShape); canvas.add(currentShape); }
});

canvas.on('mouse:move', (o) => {
    if (!currentShape || !shapeStart) return;
    const pointer = canvas.getPointer(o.e);
    if (currentTool === 'rect' || currentTool === 'triangle') {
        currentShape.set({
            width: Math.abs(pointer.x - shapeStart.x),
            height: Math.abs(pointer.y - shapeStart.y),
            left: Math.min(pointer.x, shapeStart.x),
            top: Math.min(pointer.y, shapeStart.y)
        });
    } else if (currentTool === 'circle') {
        currentShape.set({
            rx: Math.abs(pointer.x - shapeStart.x) / 2,
            ry: Math.abs(pointer.y - shapeStart.y) / 2,
            left: Math.min(pointer.x, shapeStart.x),
            top: Math.min(pointer.y, shapeStart.y)
        });
    } else if (currentTool === 'line') {
        currentShape.set({ x2: pointer.x, y2: pointer.y });
    }
    canvas.renderAll();
});

canvas.on('mouse:up', () => {
    if (currentShape) {
        currentShape.set({ selectable: true });
        canvas.setActiveObject(currentShape);
        save();
        setTool('select');
    }
    currentShape = null;
    shapeStart = null;
});

canvas.on('mouse:dblclick', () => {
    if (currentTool === 'pen') finishPenSelection();
});

function describeSelection(obj) {
    if (!obj) return '';
    if (obj.type === 'activeSelection') return `${obj._objects.length} calques sélectionnés`;
    const w = Math.round((obj.width || 0) * (obj.scaleX || 1));
    const h = Math.round((obj.height || 0) * (obj.scaleY || 1));
    return `${obj.customName || obj.type} · ${w}×${h}px`;
}

function syncSelection(e) {
    const obj = (e && e.selected && e.selected[0]) || canvas.getActiveObject();
    if (obj) {
        document.getElementById('opacity').value = obj.opacity !== undefined ? obj.opacity : 1;
        document.getElementById('opacity-val').innerText = Math.round((obj.opacity !== undefined ? obj.opacity : 1) * 100) + '%';
        if (obj.fill && typeof obj.fill === 'string') document.getElementById('mainColor').value = obj.fill;
        if (obj.stroke && typeof obj.stroke === 'string') document.getElementById('strokeColor').value = obj.stroke;
        if (obj.strokeWidth !== undefined) document.getElementById('strokeWidth').value = obj.strokeWidth;
        document.getElementById('blendMode').value = obj.globalCompositeOperation || 'source-over';
        syncShadowUI(obj);
    }
    syncTextUI(obj);
    syncAdjustUI(canvas.getActiveObject());
    document.getElementById('selection-info').textContent = describeSelection(canvas.getActiveObject());
    updateLayerUI();
}

document.getElementById('opacity').oninput = function () {
    const obj = canvas.getActiveObject();
    if (obj) {
        obj.set('opacity', parseFloat(this.value));
        document.getElementById('opacity-val').innerText = Math.round(parseFloat(this.value) * 100) + '%';
        canvas.renderAll();
    }
};
document.getElementById('opacity').onchange = () => save();

canvas.on('object:modified', (e) => {
    if (selectionMask && e.target && e.target.id === selectionMask.targetId) clearSelectionUI();
    save();
});
canvas.on('selection:created', syncSelection);
canvas.on('selection:updated', syncSelection);
canvas.on('selection:cleared', () => {
    document.getElementById('selection-info').textContent = '';
    syncTextUI(null);
    syncAdjustUI(null);
    updateLayerUI();
});

function toggleSection(headEl) {
    headEl.parentElement.classList.toggle('collapsed');
}

window.addEventListener('keydown', (e) => {
    const active = canvas.getActiveObject();
    const typing = active && active.isEditing;
    const inField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName);

    if (typing || inField) return;

    if (currentTool === 'pen' && e.key === 'Enter') { e.preventDefault(); finishPenSelection(); return; }
    if (currentTool === 'pen' && e.key === 'Escape') { e.preventDefault(); cancelPenSelection(); return; }
    if (currentTool === 'crop' && e.key === 'Escape') { e.preventDefault(); cancelCrop(); return; }
    if (currentTool === 'perspective' && e.key === 'Escape') { e.preventDefault(); cancelPerspective(); return; }

    if ((e.key === 'Delete' || e.key === 'Backspace') && active) {
        if (active.excludeFromExport) return;
        e.preventDefault();
        deleteObject();
        return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault(); undo(); return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault(); redo(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && active) {
        if (active.excludeFromExport) return;
        e.preventDefault(); duplicateObject(); return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g' && active) {
        if (active.excludeFromExport) return;
        e.preventDefault();
        if (active.type === 'activeSelection') groupSelection(); else if (active.type === 'group') ungroupSelection();
        return;
    }
    if (e.key === 'Escape') {
        canvas.discardActiveObject(); canvas.renderAll(); syncSelection(); return;
    }
    if (!active || isImageObject(active)) {
        if (e.key.toLowerCase() === 'v') { setTool('select'); return; }
        if (e.key.toLowerCase() === 'b') { setTool('draw'); return; }
        if (e.key.toLowerCase() === 'r') { setTool('rect'); return; }
        if (e.key.toLowerCase() === 'o') { setTool('circle'); return; }
        if (e.key.toLowerCase() === 'l') { setTool('line'); return; }
        if (e.key.toLowerCase() === 't') { addText(); return; }
        if (e.key.toLowerCase() === 'w') { setTool('wand'); return; }
        if (e.key.toLowerCase() === 'u') { setTool('colorrange'); return; }
        if (e.key.toLowerCase() === 'p') { setTool('pen'); return; }
        if (e.key.toLowerCase() === 'c') { setTool('crop'); return; }
        if (e.key.toLowerCase() === 'x') { setTool('perspective'); return; }
        if (e.key.toLowerCase() === 's') { setTool('stamp'); return; }
        if (e.key.toLowerCase() === 'h') { setTool('heal'); return; }
        if (e.key.toLowerCase() === 'g') { setTool('smarteraser'); return; }
        if (e.key.toLowerCase() === 'j') { setTool('realbrush'); return; }
    }
    if (active && !active.locked && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        if (e.key === 'ArrowUp') active.top -= step;
        if (e.key === 'ArrowDown') active.top += step;
        if (e.key === 'ArrowLeft') active.left -= step;
        if (e.key === 'ArrowRight') active.left += step;
        active.setCoords();
        canvas.renderAll();
    }
});

updateCanvasDims();
save();
updateHistoryButtons();
syncTextUI(null);
syncAdjustUI(null);
updateRetouchUI();
