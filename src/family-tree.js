import { showToast } from './toast.js';
import { createIcons, icons } from 'lucide';

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => createIcons({ icons }));
  } else {
    createIcons({ icons });
  }
}

const STORAGE_KEY = 'family-tree-data-v1';

const FRAME_W = 84;
const FRAME_H = 104;
const SPOUSE_GAP = 34;
const SIBLING_GAP = 44;
const GEN_GAP = 165;

const container = document.getElementById('tree-3d');
const canvas = document.createElement('canvas');
canvas.style.width = '100%';
canvas.style.height = '100%';
canvas.style.display = 'block';
canvas.style.touchAction = 'none';
container.innerHTML = '';
container.appendChild(canvas);
const ctx = canvas.getContext('2d');

let nodes = [];
let edges = [];
let selectedId = null;
let mainPersonId = '';
let visibleNodeIds = null;
let linkFromId = null;
let autosaveTimer = null;

// Camera state (world -> screen: sx = (wx - camX) * camZoom + vw/2)
let camX = 0;
let camY = 0;
let camZoom = 1;

// Interaction state
let isPanning = false;
let draggedNode = null;
let dragMoved = false;
let lastPointer = { x: 0, y: 0 };
let hoverNodeId = null;

const avatarCache = new Map();
function getAvatarImage(url) {
  if (!url) return null;
  let entry = avatarCache.get(url);
  if (!entry) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    entry = { img, loaded: false };
    img.onload = () => {
      entry.loaded = true;
      draw();
    };
    img.src = url;
    avatarCache.set(url, entry);
  }
  return entry;
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function getInitials(name) {
  const parts = (name || '?').trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function markDirty() {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    saveTree();
  }, 500);
}

const API_URL = 'https://5zvxmd24gf2sqsx67prq2pd66e0lodov.lambda-url.ap-south-1.on.aws/?tree_id=default';

async function saveTree() {
  const payload = { name: 'Family Tree', nodes, edges };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  try {
    await fetch(API_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (e) {
    console.error('Failed to sync tree to DB:', e);
  }
}

function resizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight - 60;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  draw();
}

function screenToWorld(sx, sy) {
  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight - 60;
  return {
    x: (sx - w / 2) / camZoom + camX,
    y: (sy - h / 2) / camZoom + camY,
  };
}

function getVisibleNodes() {
  if (!visibleNodeIds) return nodes;
  return nodes.filter((n) => visibleNodeIds.has(n.id));
}

function computeFamilyFilter(personId) {
  if (!personId) {
    visibleNodeIds = null;
    return;
  }
  const fam = new Set([personId]);

  // 1. Walk upward to all ancestors (parents, grandparents, ...)
  const upQueue = [personId];
  const ancestors = new Set([personId]);
  while (upQueue.length > 0) {
    const cur = upQueue.shift();
    edges.forEach((e) => {
      if (e.relation === 'parent' && e.to === cur && !ancestors.has(e.from)) {
        ancestors.add(e.from);
        fam.add(e.from);
        upQueue.push(e.from);
      }
    });
  }

  // 2. Include direct siblings (other children of personId's parents)
  const directParents = edges.filter((e) => e.relation === 'parent' && e.to === personId).map((e) => e.from);
  directParents.forEach((pid) => {
    edges.forEach((e) => {
      if (e.relation === 'parent' && e.from === pid) {
        fam.add(e.to);
      }
    });
  });

  // 3. Walk downward from personId to all descendants (children, grandchildren, ...)
  const downQueue = [personId];
  const descendants = new Set([personId]);
  while (downQueue.length > 0) {
    const cur = downQueue.shift();
    edges.forEach((e) => {
      if (e.relation === 'parent' && e.from === cur && !descendants.has(e.to)) {
        descendants.add(e.to);
        fam.add(e.to);
        downQueue.push(e.to);
      }
    });
  }

  // 4. Include spouses of everyone in the direct family (e.g. Nandhini's husband, parents' spouses, children's spouses)
  const coreIds = Array.from(fam);
  coreIds.forEach((id) => {
    edges.forEach((e) => {
      if (e.relation === 'spouse') {
        if (e.from === id) fam.add(e.to);
        if (e.to === id) fam.add(e.from);
      }
    });
  });

  visibleNodeIds = fam;
}

function getHiddenConnections(personId) {
  if (!visibleNodeIds) return { parents: false, children: false, spouses: false };
  let parents = false;
  let children = false;
  let spouses = false;
  edges.forEach((e) => {
    if (e.relation === 'parent') {
      if (e.to === personId && !visibleNodeIds.has(e.from)) parents = true;
      if (e.from === personId && !visibleNodeIds.has(e.to)) children = true;
    } else if (e.relation === 'spouse') {
      if (e.from === personId && !visibleNodeIds.has(e.to)) spouses = true;
      if (e.to === personId && !visibleNodeIds.has(e.from)) spouses = true;
    }
  });
  return { parents, children, spouses };
}

function expandPersonConnections(personId) {
  if (!personId || !visibleNodeIds) return;
  let added = 0;
  edges.forEach((e) => {
    if (e.from === personId && !visibleNodeIds.has(e.to)) {
      visibleNodeIds.add(e.to);
      added++;
    }
    if (e.to === personId && !visibleNodeIds.has(e.from)) {
      visibleNodeIds.add(e.from);
      added++;
    }
  });
  if (added > 0) {
    autoArrange(true);
    showToast(`Revealed ${added} more connection${added > 1 ? 's' : ''}`, 'success');
  } else {
    showToast('No further hidden connections', 'info');
  }
}

function autoArrange(fit = true) {
  const vis = getVisibleNodes();
  if (!vis.length) {
    draw();
    return;
  }
  const visSet = new Set(vis.map((n) => n.id));
  const nodeMap = new Map(vis.map((n) => [n.id, n]));

  const parentsOf = new Map();
  const childrenOf = new Map();
  const spousesOf = new Map();
  vis.forEach((n) => {
    parentsOf.set(n.id, []);
    childrenOf.set(n.id, []);
    spousesOf.set(n.id, []);
  });

  edges.forEach((e) => {
    if (!visSet.has(e.from) || !visSet.has(e.to)) return;
    if (e.relation === 'parent') {
      childrenOf.get(e.from).push(e.to);
      parentsOf.get(e.to).push(e.from);
    } else if (e.relation === 'spouse') {
      spousesOf.get(e.from).push(e.to);
      spousesOf.get(e.to).push(e.from);
    }
  });

  const visited = new Set();

  // Build a family unit [spouses..., primary, spouses...] and its children's subtrees
  function buildSubtree(personId) {
    if (visited.has(personId)) return null;
    visited.add(personId);
    const person = nodeMap.get(personId);
    const spIds = spousesOf.get(personId).filter((id) => !visited.has(id) && nodeMap.has(id));
    let pair = [person];
    if (spIds.length === 1) {
      const sp = nodeMap.get(spIds[0]);
      visited.add(sp.id);
      pair = person.gender === 'female' && sp.gender !== 'female' ? [sp, person] : [person, sp];
    } else if (spIds.length >= 2) {
      const leftSpouses = [];
      const rightSpouses = [];
      spIds.forEach((id, idx) => {
        const sp = nodeMap.get(id);
        visited.add(sp.id);
        if (idx % 2 === 0) leftSpouses.unshift(sp);
        else rightSpouses.push(sp);
      });
      pair = [...leftSpouses, person, ...rightSpouses];
    }

    const childIds = new Set();
    pair.forEach((p) => {
      childrenOf.get(p.id).forEach((cid) => childIds.add(cid));
    });

    const childTrees = [];
    childIds.forEach((cid) => {
      const sub = buildSubtree(cid);
      if (sub) childTrees.push(sub);
    });

    const pairW = pair.length * FRAME_W + Math.max(0, pair.length - 1) * SPOUSE_GAP;
    const childrenW = childTrees.reduce((sum, c) => sum + c.width, 0) + Math.max(0, childTrees.length - 1) * SIBLING_GAP;
    const width = Math.max(pairW, childrenW);

    return { pair, pairW, childTrees, childrenW, width };
  }

  function layoutSubtree(tree, centerX, y) {
    const startX = centerX - tree.pairW / 2 + FRAME_W / 2;
    tree.pair.forEach((member, i) => {
      member.x = Math.round(startX + i * (FRAME_W + SPOUSE_GAP));
      member.y = Math.round(y);
    });

    let curX = centerX - tree.childrenW / 2;
    tree.childTrees.forEach((child) => {
      const childCenterX = curX + child.width / 2;
      layoutSubtree(child, childCenterX, y + GEN_GAP);
      curX += child.width + SIBLING_GAP;
    });
  }

  // Start from true top-level roots: neither they nor their spouse have parents
  const isTrueRoot = (n) => {
    if (parentsOf.get(n.id).length > 0) return false;
    return !spousesOf.get(n.id).some((spId) => parentsOf.get(spId).length > 0);
  };
  const roots = vis.filter(isTrueRoot);
  const forest = [];
  roots.forEach((r) => {
    const t = buildSubtree(r.id);
    if (t) forest.push(t);
  });
  // Catch any remaining nodes (e.g. cycles or disconnected)
  vis.forEach((n) => {
    const t = buildSubtree(n.id);
    if (t) forest.push(t);
  });

  const FAMILY_GAP = 90;
  const totalForestW = forest.reduce((s, t) => s + t.width, 0) + Math.max(0, forest.length - 1) * FAMILY_GAP;
  let curX = -totalForestW / 2;
  forest.forEach((t) => {
    layoutSubtree(t, curX + t.width / 2, 0);
    curX += t.width + FAMILY_GAP;
  });

  markDirty();
  if (fit) fitView();
  else draw();
}

function fitView() {
  const vis = getVisibleNodes();
  if (!vis.length) {
    camX = 0;
    camY = 0;
    camZoom = 1;
    draw();
    return;
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  vis.forEach((n) => {
    const x = n.x ?? 0;
    const y = n.y ?? 0;
    minX = Math.min(minX, x - FRAME_W / 2);
    maxX = Math.max(maxX, x + FRAME_W / 2);
    minY = Math.min(minY, y - FRAME_H / 2);
    maxY = Math.max(maxY, y + FRAME_H / 2 + 24);
  });
  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight - 60;
  const pad = 80;
  const bw = Math.max(100, maxX - minX + pad * 2);
  const bh = Math.max(100, maxY - minY + pad * 2);
  camZoom = Math.max(0.2, Math.min(1.5, Math.min(w / bw, h / bh)));
  camX = (minX + maxX) / 2;
  camY = (minY + maxY) / 2;
  draw();
}

function drawInfinityWall(w, h, lightMode) {
  ctx.fillStyle = lightMode ? '#ebd9b4' : '#16100c';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-camX, -camY);

  const halfW = w / (2 * camZoom);
  const halfH = h / (2 * camZoom);
  const tile = camZoom < 0.35 ? 240 : camZoom < 0.7 ? 140 : 90;
  const startX = Math.floor((camX - halfW) / tile) * tile;
  const endX = camX + halfW + tile;
  const startY = Math.floor((camY - halfH) / tile) * tile;
  const endY = camY + halfH + tile;

  ctx.strokeStyle = lightMode ? 'rgba(139, 98, 42, 0.12)' : 'rgba(212, 175, 55, 0.08)';
  ctx.lineWidth = Math.max(0.6, 1 / camZoom);
  ctx.beginPath();
  for (let x = startX; x <= endX; x += tile) {
    for (let y = startY; y <= endY; y += tile) {
      ctx.moveTo(x + tile / 2, y);
      ctx.lineTo(x + tile, y + tile / 2);
      ctx.lineTo(x + tile / 2, y + tile);
      ctx.lineTo(x, y + tile / 2);
      ctx.closePath();
    }
  }
  ctx.stroke();
  ctx.restore();
}

function drawArrowHead(x, y, angle, size, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-size, -size * 0.55);
  ctx.lineTo(-size, size * 0.55);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFrame(n, lightMode) {
  const x = (n.x ?? 0) - FRAME_W / 2;
  const y = (n.y ?? 0) - FRAME_H / 2;
  const isSel = linkFromId ? (n.id === linkFromId || n.id === pendingLinkTargetId) : (n.id === selectedId);
  const isHover = n.id === hoverNodeId;
  const isFemale = n.gender === 'female';

  ctx.save();

  // Wall shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.beginPath();
  ctx.roundRect(x + 4, y + 5, FRAME_W, FRAME_H, 6);
  ctx.fill();

  // Selection / hover magical glow
  if (isSel || isHover) {
    ctx.shadowColor = isSel ? '#f59e0b' : '#d4af37';
    ctx.shadowBlur = isSel ? 18 : 10;
  }

  // Outer gilded gold frame
  ctx.fillStyle = isSel ? '#f59e0b' : '#b48a3e';
  ctx.beginPath();
  ctx.roundRect(x, y, FRAME_W, FRAME_H, 6);
  ctx.fill();
  ctx.shadowBlur = 0;

  // Inner mat
  const mat = 5;
  ctx.fillStyle = lightMode ? '#f5ead1' : '#2b1d14';
  ctx.fillRect(x + mat, y + mat, FRAME_W - mat * 2, FRAME_H - mat * 2);

  // Portrait area
  const pad = 8;
  const px = x + pad;
  const py = y + pad;
  const pw = FRAME_W - pad * 2;
  const ph = FRAME_H - pad * 2;

  ctx.fillStyle = isFemale ? '#5c1919' : '#1b2e4b';
  ctx.fillRect(px, py, pw, ph);

function drawImageCover(ctx, img, dx, dy, dw, dh) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  const targetRatio = dw / dh;
  const imgRatio = iw / ih;
  let sx = 0, sy = 0, sw = iw, sh = ih;
  if (imgRatio > targetRatio) {
    sw = ih * targetRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / targetRatio;
    sy = (ih - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

  const av = getAvatarImage(n.avatar_url);
  if (av && av.loaded) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(px, py, pw, ph);
    ctx.clip();
    drawImageCover(ctx, av.img, px, py, pw, ph);
    ctx.restore();
  } else {
    ctx.font = `700 ${Math.round(pw * 0.42)}px "Cinzel", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f3e5c0';
    ctx.fillText(getInitials(n.name), n.x, n.y);
  }

  // Inner gold trim
  ctx.strokeStyle = isSel ? '#fbbf24' : '#d4af37';
  ctx.lineWidth = 1.2;
  ctx.strokeRect(px, py, pw, ph);

  // Ornate corner flourishes
  const fl = 8;
  ctx.strokeStyle = isSel ? '#fef08a' : '#e5c158';
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.moveTo(x + 2, y + fl); ctx.lineTo(x + 2, y + 2); ctx.lineTo(x + fl, y + 2);
  ctx.moveTo(x + FRAME_W - fl, y + 2); ctx.lineTo(x + FRAME_W - 2, y + 2); ctx.lineTo(x + FRAME_W - 2, y + fl);
  ctx.moveTo(x + 2, y + FRAME_H - fl); ctx.lineTo(x + 2, y + FRAME_H - 2); ctx.lineTo(x + fl, y + FRAME_H - 2);
  ctx.moveTo(x + FRAME_W - fl, y + FRAME_H - 2); ctx.lineTo(x + FRAME_W - 2, y + FRAME_H - 2); ctx.lineTo(x + FRAME_W - 2, y + FRAME_H - fl);
  ctx.stroke();

  // Gender crest
  const bx = x + FRAME_W - 4;
  const by = y + 4;
  ctx.beginPath();
  ctx.arc(bx, by, 7, 0, Math.PI * 2);
  ctx.fillStyle = isFemale ? '#991b1b' : '#1e3a5f';
  ctx.fill();
  ctx.strokeStyle = '#d4af37';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.font = 'bold 9px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f3e5c0';
  ctx.fillText(isFemale ? '♀' : '♂', bx, by + 0.5);

  // Brass nameplate below frame
  const label = (n.name || 'Unnamed').trim();
  const shortLabel = label.length > 14 ? `${label.slice(0, 13)}…` : label;
  ctx.font = '600 12px "Cinzel", Georgia, serif';
  const tw = ctx.measureText(shortLabel).width;
  const pillW = Math.max(tw + 14, FRAME_W);
  const pillH = 20;
  const pillX = n.x - pillW / 2;
  const pillY = y + FRAME_H + 6;

  ctx.fillStyle = isSel ? '#78350f' : lightMode ? '#f3e5c2' : '#261a12';
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 4);
  ctx.fill();
  ctx.strokeStyle = '#b48a3e';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.fillStyle = isSel ? '#fef3c7' : lightMode ? '#2c1e16' : '#f3e5c0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(shortLabel, n.x, pillY + pillH / 2 + 0.5);

  ctx.restore();
}

function getFocusSet(personId) {
  if (!personId) return null;
  const set = new Set([personId]);
  edges.forEach((e) => {
    if (e.from === personId) set.add(e.to);
    if (e.to === personId) set.add(e.from);
  });
  return set;
}

function draw() {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.width / dpr;
  const h = canvas.height / dpr;
  const lightMode = document.documentElement.classList.contains('light-mode');

  ctx.save();
  ctx.scale(dpr, dpr);
  drawInfinityWall(w, h, lightMode);

  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.scale(camZoom, camZoom);
  ctx.translate(-camX, -camY);

  const vis = getVisibleNodes();
  const visMap = new Map(vis.map((n) => [n.id, n]));

  const activeFocusId = selectedId || hoverNodeId;
  const focusSet = linkFromId
    ? new Set([linkFromId, ...(pendingLinkTargetId ? [pendingLinkTargetId] : [])])
    : getFocusSet(activeFocusId);

  const lineColor = lightMode ? '#6b3e1b' : '#d4af37';
  const spouseColor = lightMode ? '#991b1b' : '#e5c158';

  // 1. Draw spouse horizontal bars & collect marriage midpoints
  const spouseCount = new Map();
  edges.forEach((e) => {
    if (e.relation !== 'spouse') return;
    if (!visMap.has(e.from) || !visMap.has(e.to)) return;
    spouseCount.set(e.from, (spouseCount.get(e.from) || 0) + 1);
    spouseCount.set(e.to, (spouseCount.get(e.to) || 0) + 1);
  });

  const unionMidpoints = new Map();
  let archIndex = 0;
  edges.forEach((e) => {
    if (e.relation !== 'spouse') return;
    const a = visMap.get(e.from);
    const b = visMap.get(e.to);
    if (!a || !b) return;
    const left = (a.x ?? 0) <= (b.x ?? 0) ? a : b;
    const right = left === a ? b : a;
    const isNonAdjacent = Math.abs((right.x ?? 0) - (left.x ?? 0)) > FRAME_W + SPOUSE_GAP + 24;

    ctx.strokeStyle = lightMode ? '#db2777' : '#f472b6';
    ctx.lineWidth = 2.4;

    let midX, midY;
    if (isNonAdjacent) {
      const archY = Math.min(left.y ?? 0, right.y ?? 0) - FRAME_H / 2 - 14 - archIndex * 14;
      archIndex++;
      const lx = left.x ?? 0;
      const ly = (left.y ?? 0) - FRAME_H / 2;
      const rx = right.x ?? 0;
      const ry = (right.y ?? 0) - FRAME_H / 2;
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx, archY);
      ctx.lineTo(rx, archY);
      ctx.lineTo(rx, ry);
      ctx.stroke();
      midX = (lx + rx) / 2;
      midY = archY;
    } else {
      const x1 = (left.x ?? 0) + FRAME_W / 2;
      const y1 = left.y ?? 0;
      const x2 = (right.x ?? 0) - FRAME_W / 2;
      const y2 = right.y ?? 0;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      midX = (x1 + x2) / 2;
      midY = (y1 + y2) / 2;
    }

    const key = [a.id, b.id].sort().join('_');
    unionMidpoints.set(key, { x: midX, y: midY });
  });

  // 2. Group parent edges by child so two parents share one arrow from their marriage bar midpoint
  const parentsByChild = new Map();
  edges.forEach((e) => {
    if (e.relation !== 'parent') return;
    if (!visMap.has(e.from) || !visMap.has(e.to)) return;
    if (!parentsByChild.has(e.to)) parentsByChild.set(e.to, []);
    parentsByChild.get(e.to).push(e.from);
  });

  parentsByChild.forEach((pIds, childId) => {
    const child = visMap.get(childId);
    if (!child) return;
    const tx = child.x ?? 0;
    const ty = (child.y ?? 0) - FRAME_H / 2;

    let sx, sy;
    if (pIds.length === 2) {
      const key = [...pIds].sort().join('_');
      const mid = unionMidpoints.get(key);
      if (mid) {
        sx = mid.x;
        sy = mid.y;
      } else {
        const p1 = visMap.get(pIds[0]);
        const p2 = visMap.get(pIds[1]);
        sx = ((p1.x ?? 0) + (p2.x ?? 0)) / 2;
        sy = ((p1.y ?? 0) + (p2.y ?? 0)) / 2 + FRAME_H / 2;
      }
    } else {
      const p = visMap.get(pIds[0]);
      sx = p.x ?? 0;
      sy = (p.y ?? 0) + FRAME_H / 2;
    }

    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const midY = sy + (ty - sy) * 0.5;
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(sx, midY, tx, midY, tx, ty - 4);
    ctx.stroke();
    drawArrowHead(tx, ty, Math.PI / 2, 8, lineColor);
  });

  // 3. Draw photo frames & half-line stubs for hidden connections
  vis.forEach((n) => {
    ctx.save();
    if (focusSet && !focusSet.has(n.id)) ctx.globalAlpha = 0.22;
    drawFrame(n, lightMode);
    ctx.restore();
    if (visibleNodeIds) {
      const hid = getHiddenConnections(n.id);
      const stubLen = 24;
      const drawStub = (x1, y1, x2, y2) => {
        ctx.save();
        ctx.strokeStyle = spouseColor;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x2, y2, 7, 0, Math.PI * 2);
        ctx.fillStyle = '#d97706';
        ctx.fill();
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.font = 'bold 10px sans-serif';
        ctx.fillStyle = '#fef3c7';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('+', x2, y2 + 0.5);
        ctx.restore();
      };
      if (hid.parents) drawStub(n.x, n.y - FRAME_H / 2, n.x, n.y - FRAME_H / 2 - stubLen);
      if (hid.children) drawStub(n.x, n.y + FRAME_H / 2 + 26, n.x, n.y + FRAME_H / 2 + 26 + stubLen);
      if (hid.spouses) drawStub(n.x + FRAME_W / 2, n.y, n.x + FRAME_W / 2 + stubLen, n.y);
    }
  });

  ctx.restore();
  ctx.restore();
}

function hitTestPlusBadge(wx, wy) {
  if (!visibleNodeIds) return null;
  const vis = getVisibleNodes();
  const stubLen = 24;
  const r = 11;
  for (let i = vis.length - 1; i >= 0; i--) {
    const n = vis[i];
    const hid = getHiddenConnections(n.id);
    const pts = [];
    if (hid.parents) pts.push([n.x, n.y - FRAME_H / 2 - stubLen]);
    if (hid.children) pts.push([n.x, n.y + FRAME_H / 2 + 26 + stubLen]);
    if (hid.spouses) pts.push([n.x + FRAME_W / 2 + stubLen, n.y]);
    for (const [bx, by] of pts) {
      if (Math.hypot(wx - bx, wy - by) <= r) return n;
    }
  }
  return null;
}

function hitTestNode(wx, wy) {
  const vis = getVisibleNodes();
  for (let i = vis.length - 1; i >= 0; i--) {
    const n = vis[i];
    const x = (n.x ?? 0) - FRAME_W / 2;
    const y = (n.y ?? 0) - FRAME_H / 2;
    if (wx >= x && wx <= x + FRAME_W && wy >= y && wy <= y + FRAME_H + 26) {
      return n;
    }
  }
  return null;
}

// Pointer events for Pan, Drag, Click, Pinch-to-Zoom, and Long-Press
const activePointers = new Map();
let pointerDownPos = { x: 0, y: 0 };
let longPressTimer = null;
let longPressTriggered = false;
let lastPinchDist = null;
let lastPinchMid = null;

function clearLongPress() {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
}

function getPinchMetrics() {
  const pts = Array.from(activePointers.values());
  if (pts.length < 2) return null;
  const [p1, p2] = pts;
  const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  return { dist, mid };
}

canvas.addEventListener('pointerdown', (e) => {
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  canvas.setPointerCapture(e.pointerId);

  if (activePointers.size === 2) {
    // Switch to pinch-to-zoom mode
    clearLongPress();
    draggedNode = null;
    isPanning = false;
    const metrics = getPinchMetrics();
    lastPinchDist = metrics.dist;
    lastPinchMid = metrics.mid;
    return;
  }

  if (activePointers.size > 2) return;

  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const { x: wx, y: wy } = screenToWorld(sx, sy);

  const plusHit = hitTestPlusBadge(wx, wy);
  if (plusHit) {
    expandPersonConnections(plusHit.id);
    return;
  }

  const hit = hitTestNode(wx, wy);

  dragMoved = false;
  longPressTriggered = false;
  pointerDownPos = { x: e.clientX, y: e.clientY };
  lastPointer = { x: e.clientX, y: e.clientY };

  if (hit) {
    draggedNode = hit;
    clearLongPress();
    longPressTimer = setTimeout(() => {
      if (!dragMoved && draggedNode && activePointers.size === 1) {
        longPressTriggered = true;
        if (navigator.vibrate) navigator.vibrate(30);
        openNodeContextMenu(draggedNode);
        draggedNode = null;
      }
    }, 500);
  } else {
    isPanning = true;
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
  }

  if (activePointers.size === 2) {
    const metrics = getPinchMetrics();
    if (metrics && lastPinchDist && lastPinchMid) {
      const rect = canvas.getBoundingClientRect();
      const sx = metrics.mid.x - rect.left;
      const sy = metrics.mid.y - rect.top;
      const before = screenToWorld(sx, sy);

      const scaleFactor = metrics.dist / lastPinchDist;
      camZoom = Math.max(0.15, Math.min(4, camZoom * scaleFactor));

      const after = screenToWorld(sx, sy);
      camX += before.x - after.x;
      camY += before.y - after.y;

      // Also pan with midpoint movement
      camX -= (metrics.mid.x - lastPinchMid.x) / camZoom;
      camY -= (metrics.mid.y - lastPinchMid.y) / camZoom;

      lastPinchDist = metrics.dist;
      lastPinchMid = metrics.mid;
      draw();
    }
    return;
  }

  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const moveThreshold = e.pointerType === 'touch' ? 8 : 4;
  const distFromDown = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);

  if (draggedNode) {
    if (!dragMoved && distFromDown > moveThreshold) {
      dragMoved = true;
      clearLongPress();
    }
    if (dragMoved) {
      const dx = (e.clientX - lastPointer.x) / camZoom;
      const dy = (e.clientY - lastPointer.y) / camZoom;
      draggedNode.x = (draggedNode.x ?? 0) + dx;
      draggedNode.y = (draggedNode.y ?? 0) + dy;
      draw();
    }
    lastPointer = { x: e.clientX, y: e.clientY };
    return;
  }

  if (isPanning) {
    if (!dragMoved && distFromDown > moveThreshold) {
      dragMoved = true;
    }
    const dx = (e.clientX - lastPointer.x) / camZoom;
    const dy = (e.clientY - lastPointer.y) / camZoom;
    camX -= dx;
    camY -= dy;
    lastPointer = { x: e.clientX, y: e.clientY };
    draw();
    return;
  }

  const { x: wx, y: wy } = screenToWorld(sx, sy);
  const hit = hitTestNode(wx, wy);
  const nextHover = hit ? hit.id : null;
  if (nextHover !== hoverNodeId) {
    hoverNodeId = nextHover;
    canvas.style.cursor = hoverNodeId ? 'pointer' : 'grab';
    draw();
  }
});

function handlePointerEnd(e) {
  clearLongPress();
  activePointers.delete(e.pointerId);
  if (canvas.hasPointerCapture(e.pointerId)) {
    canvas.releasePointerCapture(e.pointerId);
  }
  if (activePointers.size < 2) {
    lastPinchDist = null;
    lastPinchMid = null;
  }
  if (longPressTriggered) {
    longPressTriggered = false;
    draggedNode = null;
    isPanning = false;
    return;
  }
  if (draggedNode) {
    if (dragMoved) {
      draggedNode.x = Math.round(draggedNode.x);
      draggedNode.y = Math.round(draggedNode.y);
      markDirty();
    } else {
      handleNodeClick(draggedNode);
    }
  } else if (isPanning && !dragMoved) {
    selectPerson(null);
  }
  draggedNode = null;
  isPanning = false;
}

canvas.addEventListener('pointerup', handlePointerEnd);
canvas.addEventListener('pointercancel', handlePointerEnd);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const rect = canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const before = screenToWorld(sx, sy);
  const factor = e.deltaY < 0 ? 1.12 : 0.89;
  camZoom = Math.max(0.15, Math.min(4, camZoom * factor));
  const after = screenToWorld(sx, sy);
  camX += before.x - after.x;
  camY += before.y - after.y;
  draw();
}, { passive: false });

let pendingLinkTargetId = null;

function openLinkRelationModal(fromId, toId) {
  const modal = document.getElementById('link-relation-modal');
  const desc = document.getElementById('link-relation-desc');
  const select = document.getElementById('link-relation-select');
  if (!modal || !select) return;

  const fromNode = nodes.find((node) => node.id === fromId);
  const toNode = nodes.find((node) => node.id === toId);
  const fromName = fromNode ? fromNode.name : 'selected person';
  const toName = toNode ? toNode.name : 'this person';

  const existing = edges.find((e) => (e.from === fromId && e.to === toId) || (e.from === toId && e.to === fromId));
  let currentRel = 'child';
  if (existing) {
    if (existing.relation === 'spouse') currentRel = 'spouse';
    else if (existing.from === fromId && existing.to === toId) currentRel = 'child';
    else currentRel = 'parent';
  }

  if (desc) {
    desc.textContent = existing
      ? `Already linked (${currentRel}). Change relationship from ${fromName} to ${toName}:`
      : `Relationship from ${fromName} to ${toName}:`;
  }
  select.value = currentRel;
  pendingLinkTargetId = toId;
  modal.style.display = 'flex';
  select.focus();
}

function closeLinkRelationModal() {
  const modal = document.getElementById('link-relation-modal');
  if (modal) modal.style.display = 'none';
  pendingLinkTargetId = null;
}

function applyLinkRelation(fromId, toId, rel) {
  const r = (rel || '').trim().toLowerCase();
  if (r !== 'child' && r !== 'parent' && r !== 'spouse') {
    showToast('Invalid relation. Use child, parent, or spouse.', 'error');
    return false;
  }
  const hadExisting = edges.some((e) => (e.from === fromId && e.to === toId) || (e.from === toId && e.to === fromId));
  edges = edges.filter((e) => !((e.from === fromId && e.to === toId) || (e.from === toId && e.to === fromId)));

  if (r === 'child') {
    edges.push({ id: `e_${Date.now()}`, from: fromId, to: toId, relation: 'parent' });
  } else if (r === 'parent') {
    edges.push({ id: `e_${Date.now()}`, from: toId, to: fromId, relation: 'parent' });
  } else if (r === 'spouse') {
    edges.push({ id: `e_${Date.now()}`, from: fromId, to: toId, relation: 'spouse' });
  }
  markDirty();
  computeFamilyFilter(mainPersonId);
  autoArrange(false);
  selectPerson(toId);
  showToast(hadExisting ? 'Relation updated!' : 'Linked!', 'success');
  return true;
}

function enterLinkMode(fromId) {
  const fromNode = nodes.find((n) => n.id === fromId);
  if (!fromNode) return;
  linkFromId = fromId;
  pendingLinkTargetId = null;
  document.getElementById('detail-panel')?.classList.remove('open');
  const toolbar = document.querySelector('.tree-toolbar');
  if (toolbar) toolbar.style.display = 'none';
  const bar = document.getElementById('link-mode-bar');
  const status = document.getElementById('link-mode-status');
  const submitBtn = document.getElementById('link-mode-submit');
  if (status) status.textContent = `Tap portrait to link with ${fromNode.name || 'Unnamed'}`;
  if (submitBtn) submitBtn.disabled = true;
  if (bar) bar.style.display = 'flex';
  draw();
}

function exitLinkMode() {
  linkFromId = null;
  pendingLinkTargetId = null;
  const bar = document.getElementById('link-mode-bar');
  if (bar) bar.style.display = 'none';
  const toolbar = document.querySelector('.tree-toolbar');
  if (toolbar) toolbar.style.display = 'flex';
  draw();
}

const linkRelationForm = document.getElementById('link-relation-form');
if (linkRelationForm) {
  linkRelationForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const select = document.getElementById('link-relation-select');
    if (linkFromId && pendingLinkTargetId && select) {
      applyLinkRelation(linkFromId, pendingLinkTargetId, select.value);
    }
    closeLinkRelationModal();
    exitLinkMode();
  });
}

const linkRelationCancel = document.getElementById('link-relation-cancel');
if (linkRelationCancel) {
  linkRelationCancel.addEventListener('click', () => {
    linkFromId = null;
    closeLinkRelationModal();
    showToast('Link cancelled', 'info');
  });
}

const linkRelationModal = document.getElementById('link-relation-modal');
if (linkRelationModal) {
  linkRelationModal.addEventListener('click', (e) => {
    if (e.target === linkRelationModal) {
      linkFromId = null;
      closeLinkRelationModal();
      showToast('Link cancelled', 'info');
    }
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && linkRelationModal && linkRelationModal.style.display === 'flex') {
    linkFromId = null;
    closeLinkRelationModal();
    showToast('Link cancelled', 'info');
  }
});

function handleNodeClick(n) {
  if (linkFromId) {
    if (linkFromId === n.id) {
      showToast('Select a different portrait', 'info');
      return;
    }
    pendingLinkTargetId = n.id;
    const status = document.getElementById('link-mode-status');
    const submitBtn = document.getElementById('link-mode-submit');
    if (status) status.textContent = `Selected: ${n.name || 'Unnamed'}`;
    if (submitBtn) submitBtn.disabled = false;
    draw();
    return;
  }
  selectPerson(n.id);
}

function renderPersonDropdown(filterText = '') {
  const list = document.getElementById('person-dropdown-list');
  if (!list) return;
  const q = filterText.trim().toLowerCase();
  list.innerHTML = '';

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = `combobox-item${!mainPersonId ? ' active' : ''}`;
  allBtn.textContent = 'All Families';
  allBtn.addEventListener('click', () => selectMainPersonFromDropdown('', ''));
  if (!q || 'all families'.includes(q)) {
    list.appendChild(allBtn);
  }

  nodes.forEach((n) => {
    const name = n.name || 'Unnamed';
    if (q && !name.toLowerCase().includes(q)) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `combobox-item${mainPersonId === n.id ? ' active' : ''}`;
    btn.textContent = name;
    btn.addEventListener('click', () => selectMainPersonFromDropdown(n.id, name));
    list.appendChild(btn);
  });
}

function selectMainPersonFromDropdown(id, label) {
  mainPersonId = id;
  const hidden = document.getElementById('main-person-select');
  if (hidden) hidden.value = id;
  const input = document.getElementById('person-search-input');
  if (input) input.value = id ? label : '';
  document.getElementById('person-dropdown-list')?.classList.remove('open');

  computeFamilyFilter(mainPersonId);
  autoArrange(true);
  if (mainPersonId) {
    const target = nodes.find((n) => n.id === mainPersonId);
    if (target) {
      camX = target.x ?? 0;
      camY = target.y ?? 0;
      camZoom = 1.1;
    }
  }
  draw();
}

function renderCustomDates(dates = []) {
  const list = document.getElementById('p-custom-dates-list');
  if (!list) return;
  list.innerHTML = '';
  dates.forEach((item) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; gap:6px; align-items:center;';
    row.innerHTML = `
      <input type="text" class="custom-date-label" placeholder="e.g. Death Date" value="${(item.label || '').replace(/"/g, '&quot;')}" style="flex:1; min-width:0;" />
      <input type="date" class="custom-date-value" value="${item.date || ''}" style="width:130px;" />
      <button type="button" class="btn btn-danger" style="padding:4px 8px; min-height:32px;" title="Remove date">×</button>
    `;
    row.querySelector('button').addEventListener('click', () => row.remove());
    list.appendChild(row);
  });
}

function renderGallery(gallery = []) {
  const grid = document.getElementById('p-gallery-grid');
  if (!grid) return;
  grid.innerHTML = '';
  gallery.forEach((url, idx) => {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:relative; aspect-ratio:1/1; border-radius:6px; overflow:hidden; border:1px solid var(--border-color); background:#140e0b;';
    wrap.innerHTML = `
      <img src="${url}" style="width:100%; height:100%; object-fit:cover; display:block;" />
      <button type="button" style="position:absolute; top:2px; right:2px; width:20px; height:20px; border-radius:50%; border:none; background:rgba(153,27,27,0.9); color:#fff; font-size:12px; line-height:1; cursor:pointer; display:flex; align-items:center; justify-content:center;" title="Remove photo">×</button>
    `;
    wrap.querySelector('button').addEventListener('click', () => {
      if (!selectedId) return;
      const p = nodes.find((n) => n.id === selectedId);
      if (!p || !Array.isArray(p.gallery)) return;
      p.gallery.splice(idx, 1);
      renderGallery(p.gallery);
      markDirty();
    });
    grid.appendChild(wrap);
  });
}

function populateMainPersonSelect() {
  const hidden = document.getElementById('main-person-select');
  if (hidden) hidden.value = mainPersonId || '';
  const input = document.getElementById('person-search-input');
  renderPersonDropdown(input ? input.value : '');
}

function selectPerson(id) {
  selectedId = id;
  const panel = document.getElementById('detail-panel');
  if (!id) {
    panel.classList.remove('open');
    draw();
    return;
  }
  const person = nodes.find((n) => n.id === id);
  if (!person) return;

  panel.classList.add('open');
  document.getElementById('p-name').value = person.name || '';
  document.getElementById('p-gender').value = person.gender || 'male';
  document.getElementById('p-birth').value = person.birth_date || '';
  document.getElementById('p-wedding').value = person.wedding_date || '';
  document.getElementById('p-job').value = person.job || '';
  document.getElementById('p-address').value = person.address || '';
  document.getElementById('p-phone').value = person.phone || '';
  document.getElementById('p-email').value = person.email || '';
  document.getElementById('p-notes').value = person.notes || '';
  document.getElementById('p-avatar-url').value = person.avatar_url || '';
  renderCustomDates(person.custom_dates || []);
  renderGallery(person.gallery || []);

  const preview = document.getElementById('p-avatar-preview');
  if (person.avatar_url) {
    preview.innerHTML = `<img src="${person.avatar_url}" style="width:100%;height:100%;object-fit:cover;" />`;
  } else {
    preview.textContent = getInitials(person.name);
  }

  const relDiv = document.getElementById('p-relations');
  relDiv.innerHTML = '';
  edges.forEach((e) => {
    if (e.from !== id && e.to !== id) return;
    const otherId = e.from === id ? e.to : e.from;
    const other = nodes.find((x) => x.id === otherId);
    if (!other) return;
    let label = e.relation;
    if (e.relation === 'parent') {
      label = e.from === id ? 'Child' : 'Parent';
    } else if (e.relation === 'spouse') {
      label = 'Spouse';
    }
    const chip = document.createElement('span');
    chip.className = 'rel-chip';
    chip.textContent = `${label}: ${other.name || 'Unnamed'} ×`;
    chip.title = 'Click to remove relation';
    chip.onclick = () => {
      edges = edges.filter((x) => x.id !== e.id);
      markDirty();
      computeFamilyFilter(mainPersonId);
      selectPerson(id);
      draw();
    };
    relDiv.appendChild(chip);
  });

  draw();
}

function addRelative(type) {
  if (!selectedId) return;
  const newId = `p_${Date.now()}`;
  const newNode = {
    id: newId,
    name: type === 'spouse' ? 'Spouse' : type === 'parent' ? 'Parent' : 'Child',
    gender: type === 'spouse' ? 'female' : 'male',
  };
  nodes.push(newNode);
  if (type === 'child') {
    edges.push({ id: `e_${Date.now()}`, from: selectedId, to: newId, relation: 'parent' });
  } else if (type === 'parent') {
    edges.push({ id: `e_${Date.now()}`, from: newId, to: selectedId, relation: 'parent' });
  } else if (type === 'spouse') {
    edges.push({ id: `e_${Date.now()}`, from: selectedId, to: newId, relation: 'spouse' });
  }
  populateMainPersonSelect();
  computeFamilyFilter(mainPersonId);
  autoArrange(false);
  selectPerson(newId);
  markDirty();
}

function bindEvents() {
  window.addEventListener('resize', resizeCanvas);

  document.getElementById('zoom-in-btn').addEventListener('click', () => {
    camZoom = Math.min(4, camZoom * 1.25);
    draw();
  });
  document.getElementById('zoom-out-btn').addEventListener('click', () => {
    camZoom = Math.max(0.15, camZoom * 0.8);
    draw();
  });
  document.getElementById('fit-btn').addEventListener('click', fitView);
  document.getElementById('arrange-btn').addEventListener('click', () => {
    autoArrange(true);
    showToast('Portrait wall arranged!', 'success');
  });

  const searchInput = document.getElementById('person-search-input');
  const dropdownList = document.getElementById('person-dropdown-list');
  const dropdownToggle = document.getElementById('person-dropdown-toggle');

  if (searchInput && dropdownList) {
    searchInput.addEventListener('focus', () => {
      renderPersonDropdown(searchInput.value);
      dropdownList.classList.add('open');
    });
    searchInput.addEventListener('input', (e) => {
      renderPersonDropdown(e.target.value);
      dropdownList.classList.add('open');
    });
  }

  if (dropdownToggle && dropdownList) {
    dropdownToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const isOpen = dropdownList.classList.contains('open');
      if (isOpen) {
        dropdownList.classList.remove('open');
      } else {
        renderPersonDropdown('');
        dropdownList.classList.add('open');
        searchInput?.focus();
      }
    });
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#person-combobox')) {
      dropdownList?.classList.remove('open');
    }
  });

  const settingsModal = document.getElementById('settings-modal');
  const settingsBtn = document.getElementById('settings-btn');
  const settingsCloseBtn = document.getElementById('settings-close-btn');
  const closeSettings = () => { if (settingsModal) settingsModal.style.display = 'none'; };

  settingsBtn?.addEventListener('click', () => {
    if (settingsModal) settingsModal.style.display = 'flex';
  });
  settingsCloseBtn?.addEventListener('click', closeSettings);
  settingsModal?.addEventListener('click', (e) => {
    if (e.target === settingsModal) closeSettings();
  });
  settingsModal?.querySelectorAll('button, label').forEach((el) => {
    if (el.id !== 'settings-close-btn') {
      el.addEventListener('click', closeSettings);
    }
  });

  document.getElementById('add-root-btn').addEventListener('click', () => {
    const newId = `p_${Date.now()}`;
    nodes.push({ id: newId, name: 'New Person', gender: 'male', x: camX, y: camY });
    populateMainPersonSelect();
    computeFamilyFilter(mainPersonId);
    selectPerson(newId);
    markDirty();
  });

  document.getElementById('close-detail-btn').addEventListener('click', () => selectPerson(null));

  document.getElementById('add-custom-date-btn')?.addEventListener('click', () => {
    const list = document.getElementById('p-custom-dates-list');
    if (!list) return;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; gap:6px; align-items:center;';
    row.innerHTML = `
      <input type="text" class="custom-date-label" placeholder="e.g. Death Date" style="flex:1; min-width:0;" />
      <input type="date" class="custom-date-value" style="width:130px;" />
      <button type="button" class="btn btn-danger" style="padding:4px 8px; min-height:32px;" title="Remove date">×</button>
    `;
    row.querySelector('button').addEventListener('click', () => row.remove());
    list.appendChild(row);
  });

  document.getElementById('p-gallery-file')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length || !selectedId) return;
    const p = nodes.find((n) => n.id === selectedId);
    if (!p) return;
    if (!Array.isArray(p.gallery)) p.gallery = [];
    for (const file of files) {
      const url = await fileToDataUrl(file);
      p.gallery.push(url);
    }
    renderGallery(p.gallery);
    markDirty();
    showToast(`Added ${files.length} photo(s) to gallery`, 'success');
  });

  document.getElementById('person-form').addEventListener('submit', (e) => {
    e.preventDefault();
    if (!selectedId) return;
    const p = nodes.find((n) => n.id === selectedId);
    if (!p) return;
    if (!confirm(`Save changes to "${p.name || 'this person'}"?`)) return;
    p.name = document.getElementById('p-name').value.trim();
    p.gender = document.getElementById('p-gender').value;
    p.birth_date = document.getElementById('p-birth').value;
    p.wedding_date = document.getElementById('p-wedding').value;
    p.job = document.getElementById('p-job').value.trim();
    p.address = document.getElementById('p-address').value.trim();
    p.phone = document.getElementById('p-phone').value;
    p.email = document.getElementById('p-email').value;
    p.notes = document.getElementById('p-notes').value;
    p.avatar_url = document.getElementById('p-avatar-url').value;
    const customDates = [];
    document.querySelectorAll('#p-custom-dates-list > div').forEach((row) => {
      const label = row.querySelector('.custom-date-label')?.value.trim();
      const date = row.querySelector('.custom-date-value')?.value;
      if (label || date) customDates.push({ label: label || 'Event', date: date || '' });
    });
    p.custom_dates = customDates;
    populateMainPersonSelect();
    markDirty();
    draw();
    showToast('Details updated', 'success');
  });

  const cropModal = document.getElementById('avatar-crop-modal');
  const cropCanvas = document.getElementById('avatar-crop-canvas');
  const cropZoom = document.getElementById('avatar-crop-zoom');
  let cropImg = null;
  let cropScale = 1;
  let cropOffsetX = 0;
  let cropOffsetY = 0;
  let cropDragging = false;
  let cropLastX = 0;
  let cropLastY = 0;

  function renderCropPreview() {
    if (!cropCanvas || !cropImg) return;
    const c = cropCanvas.getContext('2d');
    const size = cropCanvas.width;
    c.clearRect(0, 0, size, size);
    const iw = cropImg.naturalWidth || cropImg.width;
    const ih = cropImg.naturalHeight || cropImg.height;
    const baseScale = Math.max(size / iw, size / ih);
    const totalScale = baseScale * cropScale;
    const dw = iw * totalScale;
    const dh = ih * totalScale;
    const maxOffX = Math.max(0, (dw - size) / 2);
    const maxOffY = Math.max(0, (dh - size) / 2);
    cropOffsetX = Math.max(-maxOffX, Math.min(maxOffX, cropOffsetX));
    cropOffsetY = Math.max(-maxOffY, Math.min(maxOffY, cropOffsetY));
    const dx = (size - dw) / 2 + cropOffsetX;
    const dy = (size - dh) / 2 + cropOffsetY;
    c.imageSmoothingEnabled = true;
    c.imageSmoothingQuality = 'high';
    c.drawImage(cropImg, dx, dy, dw, dh);
  }

  function closeCropModal() {
    if (cropModal) cropModal.style.display = 'none';
    cropImg = null;
  }

  cropCanvas?.addEventListener('pointerdown', (e) => {
    cropDragging = true;
    cropLastX = e.clientX;
    cropLastY = e.clientY;
    cropCanvas.setPointerCapture(e.pointerId);
  });
  cropCanvas?.addEventListener('pointermove', (e) => {
    if (!cropDragging) return;
    cropOffsetX += e.clientX - cropLastX;
    cropOffsetY += e.clientY - cropLastY;
    cropLastX = e.clientX;
    cropLastY = e.clientY;
    renderCropPreview();
  });
  cropCanvas?.addEventListener('pointerup', () => { cropDragging = false; });
  cropCanvas?.addEventListener('pointercancel', () => { cropDragging = false; });

  cropZoom?.addEventListener('input', (e) => {
    cropScale = parseFloat(e.target.value) || 1;
    renderCropPreview();
  });

  document.getElementById('crop-cancel-btn')?.addEventListener('click', closeCropModal);
  document.getElementById('crop-cancel-x')?.addEventListener('click', closeCropModal);

  document.getElementById('crop-apply-btn')?.addEventListener('click', () => {
    if (!cropCanvas || !cropImg) return;
    const croppedUrl = cropCanvas.toDataURL('image/jpeg', 0.9);
    document.getElementById('p-avatar-url').value = croppedUrl;
    document.getElementById('p-avatar-preview').innerHTML = `<img src="${croppedUrl}" style="width:100%;height:100%;object-fit:cover;" />`;
    if (selectedId) {
      const p = nodes.find((n) => n.id === selectedId);
      if (p) {
        p.avatar_url = croppedUrl;
        markDirty();
        draw();
      }
    }
    closeCropModal();
    showToast('Photo updated', 'success');
  });

  document.getElementById('p-avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const dataUrl = await fileToDataUrl(file);
    const img = new Image();
    img.onload = () => {
      cropImg = img;
      cropScale = 1;
      cropOffsetX = 0;
      cropOffsetY = 0;
      if (cropZoom) cropZoom.value = '1';
      if (cropModal) cropModal.style.display = 'flex';
      renderCropPreview();
      createIcons({ icons });
    };
    img.src = dataUrl;
  });

  document.getElementById('add-child-btn').addEventListener('click', () => addRelative('child'));
  document.getElementById('add-spouse-btn').addEventListener('click', () => addRelative('spouse'));
  document.getElementById('add-parent-btn').addEventListener('click', () => addRelative('parent'));

  document.getElementById('link-person-btn').addEventListener('click', () => {
    if (!selectedId) return;
    enterLinkMode(selectedId);
  });

  document.getElementById('link-mode-cancel')?.addEventListener('click', () => {
    exitLinkMode();
    showToast('Link cancelled', 'info');
  });

  document.getElementById('link-mode-submit')?.addEventListener('click', () => {
    if (linkFromId && pendingLinkTargetId) {
      openLinkRelationModal(linkFromId, pendingLinkTargetId);
    }
  });

  const expandBtn = document.getElementById('expand-next-btn');
  if (expandBtn) {
    expandBtn.textContent = 'Show More';
    expandBtn.addEventListener('click', () => {
      if (!selectedId) return;
      expandPersonConnections(selectedId);
    });
  }

  document.getElementById('delete-person-btn').addEventListener('click', () => {
    if (!selectedId) return;
    nodes = nodes.filter((n) => n.id !== selectedId);
    edges = edges.filter((e) => e.from !== selectedId && e.to !== selectedId);
    selectedId = null;
    populateMainPersonSelect();
    computeFamilyFilter(mainPersonId);
    selectPerson(null);
    markDirty();
    draw();
  });

  document.getElementById('export-btn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ name: 'Family Tree', nodes, edges }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'family-tree.json';
    a.click();
  });

  document.getElementById('import-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      nodes = Array.isArray(data.nodes) ? data.nodes : [];
      edges = Array.isArray(data.edges) ? data.edges : [];
      populateMainPersonSelect();
      computeFamilyFilter('');
      autoArrange(true);
      markDirty();
      showToast('Imported family tree', 'success');
    } catch {
      showToast('Invalid JSON file', 'error');
    }
  });

  document.getElementById('themeToggle').addEventListener('click', () => {
    const isLight = document.documentElement.classList.toggle('light-mode');
    localStorage.setItem('financescope-theme', isLight ? 'light' : 'dark');
    draw();
  });
}

async function init() {
  try {
    const res = await fetch(API_URL);
    if (res.ok) {
      const data = await res.json();
      nodes = Array.isArray(data.nodes) ? data.nodes : [];
      edges = Array.isArray(data.edges) ? data.edges : [];
      if (nodes.length > 0) {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ name: 'Family Tree', nodes, edges }));
      }
    }
  } catch (e) {
    console.error('Failed to load from DB:', e);
  }

  if (nodes.length === 0) {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        nodes = Array.isArray(data.nodes) ? data.nodes : [];
        edges = Array.isArray(data.edges) ? data.edges : [];
      }
    } catch (e) {
      console.error('Failed to load family tree:', e);
    }
  }

  if (nodes.length === 0) {
    try {
      const res = await fetch('./default-tree.json');
      if (res.ok) {
        const data = await res.json();
        nodes = Array.isArray(data.nodes) ? data.nodes : [];
        edges = Array.isArray(data.edges) ? data.edges : [];
      }
    } catch (e) {
      console.error('Failed to load default-tree.json:', e);
    }
  }

  if (nodes.length === 0) {
    nodes = [
      { id: 'h1', name: 'Husband', gender: 'male' },
      { id: 'w1', name: 'Wife', gender: 'female' },
      { id: 's1', name: 'Son', gender: 'male' },
      { id: 'd1', name: 'Daughter', gender: 'female' },
    ];
    edges = [
      { id: 'e1', from: 'h1', to: 'w1', relation: 'spouse' },
      { id: 'e2', from: 'h1', to: 's1', relation: 'parent' },
      { id: 'e3', from: 'w1', to: 's1', relation: 'parent' },
      { id: 'e4', from: 'h1', to: 'd1', relation: 'parent' },
      { id: 'e5', from: 'w1', to: 'd1', relation: 'parent' },
    ];
  }

  populateMainPersonSelect();
  bindEvents();
  resizeCanvas();
  autoArrange(true);
}

let contextMenuNodeId = null;

function openNodeContextMenu(node) {
  const modal = document.getElementById('node-context-menu');
  const title = document.getElementById('ctx-person-name');
  if (!modal || !node) return;
  contextMenuNodeId = node.id;
  if (title) title.textContent = node.name || 'Person Actions';
  modal.style.display = 'flex';
}

function closeNodeContextMenu() {
  const modal = document.getElementById('node-context-menu');
  if (modal) modal.style.display = 'none';
  contextMenuNodeId = null;
}

const ctxMenuModal = document.getElementById('node-context-menu');
if (ctxMenuModal) {
  ctxMenuModal.addEventListener('click', (e) => {
    if (e.target === ctxMenuModal) closeNodeContextMenu();
  });
  const ctxCloseBtn = document.getElementById('ctx-close-btn');
  if (ctxCloseBtn) ctxCloseBtn.addEventListener('click', closeNodeContextMenu);

  ctxMenuModal.querySelectorAll('[data-ctx-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('data-ctx-action');
      const id = contextMenuNodeId;
      closeNodeContextMenu();
      if (!id) return;

      if (action === 'details') {
        selectPerson(id);
      } else if (action === 'add-child') {
        selectedId = id;
        document.getElementById('add-child-btn')?.click();
      } else if (action === 'add-spouse') {
        selectedId = id;
        document.getElementById('add-spouse-btn')?.click();
      } else if (action === 'add-parent') {
        selectedId = id;
        document.getElementById('add-parent-btn')?.click();
      } else if (action === 'link') {
        enterLinkMode(id);
      } else if (action === 'main') {
        const sel = document.getElementById('main-person-select');
        if (sel) {
          sel.value = id;
          sel.dispatchEvent(new Event('change'));
        }
      } else if (action === 'toggle-collapse') {
        selectedId = id;
        document.getElementById('toggle-collapse-btn')?.click();
      } else if (action === 'delete') {
        selectedId = id;
        document.getElementById('delete-person-btn')?.click();
      }
    });
  });
}

const mobileMoreBtn = document.getElementById('mobile-more-btn');
const mobileMoreModal = document.getElementById('mobile-more-modal');
if (mobileMoreBtn && mobileMoreModal) {
  mobileMoreBtn.addEventListener('click', () => {
    mobileMoreModal.style.display = 'flex';
  });
  mobileMoreModal.addEventListener('click', (e) => {
    if (e.target === mobileMoreModal) mobileMoreModal.style.display = 'none';
  });
  document.getElementById('mobile-more-close')?.addEventListener('click', () => {
    mobileMoreModal.style.display = 'none';
  });
  document.getElementById('mobile-arrange-btn')?.addEventListener('click', () => {
    mobileMoreModal.style.display = 'none';
    document.getElementById('arrange-btn')?.click();
  });
  document.getElementById('mobile-export-btn')?.addEventListener('click', () => {
    mobileMoreModal.style.display = 'none';
    document.getElementById('export-btn')?.click();
  });
  document.getElementById('mobile-import-label')?.addEventListener('click', () => {
    mobileMoreModal.style.display = 'none';
  });
}

let is3DMode = false;
let graph3D = null;

async function render3DSpace() {
  const container3D = document.getElementById('tree-3d-container');
  if (!container3D) return;

  const [{ default: ForceGraph3D }, THREE] = await Promise.all([
    import('3d-force-graph'),
    import('three'),
  ]);

  const lightMode = document.documentElement.classList.contains('light-mode');
  const bgColor = lightMode ? '#e8d8b5' : '#140e0b';
  const visNodes = getVisibleNodes();
  const visIds = new Set(visNodes.map((n) => n.id));

  const gNodes = visNodes.map((n) => {
    const genDepth = Math.round((n.y ?? 0) / GEN_GAP) * 35;
    return {
      id: n.id,
      name: n.name || 'Unnamed',
      gender: n.gender || 'other',
      avatar: n.avatar || '',
      fx: (n.x ?? 0) * 0.55,
      fy: -(n.y ?? 0) * 0.55,
      fz: genDepth,
      raw: n,
    };
  });

  const gLinks = edges
    .filter((e) => visIds.has(e.from) && visIds.has(e.to))
    .map((e) => ({
      source: e.from,
      target: e.to,
      relation: e.relation,
    }));

  const drawWizardCard = (c, node, img) => {
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);

    const isSelected = node.id === selectedId;
    const border = isSelected
      ? '#ef4444'
      : node.gender === 'female'
      ? '#f472b6'
      : '#d4af37';

    // Ornate Wizarding Card Background
    g.fillStyle = lightMode ? '#f8eed4' : '#241913';
    g.strokeStyle = border;
    g.lineWidth = isSelected ? 7 : 4.5;
    g.beginPath();
    g.roundRect(6, 6, 328, 108, 16);
    g.fill();
    g.stroke();

    // Inner gold filigree border
    g.strokeStyle = 'rgba(212, 175, 55, 0.45)';
    g.lineWidth = 1.5;
    g.beginPath();
    g.roundRect(13, 13, 314, 94, 11);
    g.stroke();

    // Portrait circle (left side)
    const cx = 62;
    const cy = 60;
    const r = 34;
    g.save();
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.closePath();
    g.clip();

    if (img && img.complete && img.naturalWidth > 0) {
      g.drawImage(img, cx - r, cy - r, r * 2, r * 2);
    } else {
      g.fillStyle = lightMode ? '#7f1d1d' : '#3b2418';
      g.fillRect(cx - r, cy - r, r * 2, r * 2);
      g.fillStyle = '#e5c158';
      g.font = 'bold 28px Cinzel, Georgia, serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText((node.name || '?')[0].toUpperCase(), cx, cy + 2);
    }
    g.restore();

    // Gold ring around portrait
    g.strokeStyle = '#d4af37';
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.stroke();

    // Name text
    g.fillStyle = lightMode ? '#2c1e16' : '#f3e5c0';
    g.font = 'bold 24px Cinzel, Georgia, serif';
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    const label = node.name.length > 14 ? node.name.slice(0, 13) + '…' : node.name;
    g.fillText(label, 110, 60);
  };

  if (!graph3D) {
    graph3D = ForceGraph3D()(container3D)
      .backgroundColor(bgColor)
      .showNavInfo(false)
      .nodeThreeObject((node) => {
        const c = document.createElement('canvas');
        c.width = 340;
        c.height = 120;
        drawWizardCard(c, node, null);

        const tex = new THREE.CanvasTexture(c);
        const focusSet = getFocusSet(selectedId);
        const isDimmed = focusSet && !focusSet.has(node.id);
        const mat = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          opacity: isDimmed ? 0.2 : 1,
        });
        const sprite = new THREE.Sprite(mat);
        sprite.scale.set(78, 28, 1);

        if (node.avatar) {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            drawWizardCard(c, node, img);
            tex.needsUpdate = true;
          };
          img.src = node.avatar;
        }

        return sprite;
      })
      .linkColor((link) => {
        const focusSet = getFocusSet(selectedId);
        const srcId = typeof link.source === 'object' ? link.source.id : link.source;
        const tgtId = typeof link.target === 'object' ? link.target.id : link.target;
        if (focusSet && srcId !== selectedId && tgtId !== selectedId) {
          return 'rgba(150, 150, 150, 0.12)';
        }
        if (link.relation === 'spouse') return lightMode ? '#db2777' : '#f472b6';
        return lightMode ? '#78350f' : '#e5c158';
      })
      .linkWidth((link) => {
        const srcId = typeof link.source === 'object' ? link.source.id : link.source;
        const tgtId = typeof link.target === 'object' ? link.target.id : link.target;
        if (selectedId && (srcId === selectedId || tgtId === selectedId)) return 3.5;
        return link.relation === 'spouse' ? 2.5 : 1.8;
      })
      .linkDirectionalArrowLength((link) => (link.relation === 'parent' ? 6 : 0))
      .linkDirectionalArrowRelPos(1)
      .onNodeClick((node) => {
        selectPerson(node.id);
        render3DSpace();
        if (graph3D && node.x !== undefined) {
          graph3D.cameraPosition(
            { x: node.x, y: node.y + 25, z: node.z + 200 },
            { x: node.x, y: node.y, z: node.z },
            600
          );
        }
      });
  } else {
    graph3D.backgroundColor(bgColor);
  }

  graph3D.d3Force('link')?.distance(55);
  graph3D.d3Force('charge')?.strength(-140);
  graph3D.width(container3D.clientWidth || window.innerWidth);
  graph3D.height(container3D.clientHeight || window.innerHeight - 60);
  graph3D.graphData({ nodes: gNodes, links: gLinks });
  setTimeout(() => graph3D?.zoomToFit(500, 60), 600);
}

const viewModeBtn = document.getElementById('view-mode-btn');
if (viewModeBtn) {
  viewModeBtn.addEventListener('click', () => {
    is3DMode = !is3DMode;
    const container2D = document.getElementById('tree-3d');
    const container3D = document.getElementById('tree-3d-container');
    if (is3DMode) {
      if (container2D) container2D.style.display = 'none';
      if (container3D) container3D.style.display = 'block';
      viewModeBtn.innerHTML = '<i data-lucide="map" class="icon-sm"></i><span>Switch to 2D</span>';
      createIcons({ icons });
      render3DSpace();
    } else {
      if (container3D) container3D.style.display = 'none';
      if (container2D) container2D.style.display = 'block';
      viewModeBtn.innerHTML = '<i data-lucide="box" class="icon-sm"></i><span>Switch to 3D</span>';
      createIcons({ icons });
      resizeCanvas();
      draw();
    }
  });
}

init();
