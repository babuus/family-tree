import ForceGraph3D from '3d-force-graph';
import ForceGraph from 'force-graph';
import * as THREE from 'three';
import { showToast } from './toast.js';

const STORAGE_KEY = 'family-tree-data-v1';

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

const container = document.getElementById('tree-3d');

let nodes = [];
let edges = [];
let contacts = [];
let selectedId = null;
let mainPersonId = '';
let visibleNodeIds = null;
let highlightEdgeIds = new Set();
let collapsedIds = new Set();
let linkFromId = null;
let is3D = false;
let graph = null;
let autosaveTimer = null;

function markDirty() {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    saveTree().catch((err) => showToast(`Autosave failed: ${err.message}`, 'error'));
  }, 800);
}

function computeAncestry(rootId) {
  highlightEdgeIds = new Set();
  if (!rootId) return;
  const visited = new Set([rootId]);
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.shift();
    edges.forEach((e) => {
      if (e.relation === 'parent' && e.to === cur) {
        highlightEdgeIds.add(e.id);
        if (!visited.has(e.from)) {
          visited.add(e.from);
          queue.push(e.from);
        }
      }
    });
  }
}

function computeVisibleTree(rootId) {
  if (!rootId) {
    visibleNodeIds = null;
    return;
  }
  const vis = new Set([rootId]);
  const upQueue = [rootId];
  const upVisited = new Set([rootId]);
  while (upQueue.length > 0) {
    const cur = upQueue.shift();
    edges.forEach((e) => {
      if (e.relation === 'parent' && e.to === cur) {
        vis.add(e.from);
        if (!upVisited.has(e.from)) {
          upVisited.add(e.from);
          upQueue.push(e.from);
        }
        if (cur === rootId) {
          edges.forEach((e2) => {
            if (e2.relation === 'parent' && e2.from === e.from) vis.add(e2.to);
          });
        }
      }
    });
  }
  const downQueue = [rootId];
  const downVisited = new Set([rootId]);
  while (downQueue.length > 0) {
    const cur = downQueue.shift();
    edges.forEach((e) => {
      if (e.relation === 'parent' && e.from === cur) {
        vis.add(e.to);
        if (!downVisited.has(e.to)) {
          downVisited.add(e.to);
          downQueue.push(e.to);
        }
      }
    });
  }
  visibleNodeIds = vis;
}

// Assign each connected family branch its own Z-depth plane so families never collapse together
function computeFamilyDepths(visNodes) {
  const adj = new Map(visNodes.map((n) => [n.id, []]));
  edges.forEach((e) => {
    if (adj.has(e.from) && adj.has(e.to)) {
      adj.get(e.from).push(e.to);
      adj.get(e.to).push(e.from);
    }
  });
  const branchOf = new Map();
  let bIdx = 0;
  visNodes.forEach((n) => {
    if (branchOf.has(n.id)) return;
    const q = [n.id];
    branchOf.set(n.id, bIdx);
    while (q.length > 0) {
      const cur = q.shift();
      (adj.get(cur) || []).forEach((nxt) => {
        if (!branchOf.has(nxt)) {
          branchOf.set(nxt, bIdx);
          q.push(nxt);
        }
      });
    }
    bIdx++;
  });
  return branchOf;
}

function makeBubbleTexture(n) {
  const w = 128;
  const h = 152;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  const isFemale = n.gender === 'female';
  const isSel = n.id === selectedId;
  const isLight = document.documentElement.classList.contains('light-mode');

  // Outer gilded gold frame
  ctx.fillStyle = isSel ? '#f59e0b' : '#b48a3e';
  ctx.fillRect(0, 0, w, h);

  // Inner wood/parchment mat
  const mat = 10;
  ctx.fillStyle = isLight ? '#f5ead1' : '#2d1e15';
  ctx.fillRect(mat, mat, w - mat * 2, h - mat * 2);

  // Portrait area
  const pad = 16;
  const pw = w - pad * 2;
  const ph = h - pad * 2;
  ctx.fillStyle = isFemale ? '#5c1919' : '#1b2e4b';
  ctx.fillRect(pad, pad, pw, ph);

  // Serif initials
  ctx.font = '700 44px Georgia, "Times New Roman", serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#f3e5c0';
  ctx.fillText(getInitials(n.name), w / 2, h / 2 + 2);

  // Inner gold trim
  ctx.strokeStyle = isSel ? '#fbbf24' : '#d4af37';
  ctx.lineWidth = 3;
  ctx.strokeRect(pad, pad, pw, ph);

  const tex = new THREE.CanvasTexture(c);
  if (n.avatar_url) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(pad, pad, pw, ph);
      ctx.clip();
      ctx.drawImage(img, pad, pad, pw, ph);
      ctx.restore();
      ctx.strokeStyle = isSel ? '#fbbf24' : '#d4af37';
      ctx.lineWidth = 3;
      ctx.strokeRect(pad, pad, pw, ph);
      tex.needsUpdate = true;
    };
    img.src = n.avatar_url;
  }
  return tex;
}

function makeLabelSprite(text) {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 54;
  const ctx = c.getContext('2d');
  const isLight = document.documentElement.classList.contains('light-mode');
  if (text) {
    ctx.fillStyle = isLight ? '#efe1be' : '#2c2017';
    ctx.fillRect(16, 4, 288, 46);
    ctx.strokeStyle = '#b48a3e';
    ctx.lineWidth = 3;
    ctx.strokeRect(16, 4, 288, 46);
    ctx.fillStyle = isLight ? '#2c1e16' : '#f3e5c0';
    ctx.font = '600 22px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 160, 27);
  }
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(48, 8, 1);
  sprite.position.set(0, -15, 0);
  return sprite;
}

const avatarImageCache = new Map();

function get2DAvatarImage(url) {
  if (!url) return null;
  if (avatarImageCache.has(url)) return avatarImageCache.get(url);
  const entry = { img: new Image(), loaded: false };
  entry.img.crossOrigin = 'anonymous';
  entry.img.onload = () => {
    entry.loaded = true;
    if (graph && !is3D) graph.refresh();
  };
  entry.img.src = url;
  avatarImageCache.set(url, entry);
  return entry;
}

function getInitials(name) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

function getRelationToSelected(nodeId) {
  if (!selectedId || nodeId === selectedId) return null;
  for (const e of edges) {
    if (e.relation === 'spouse' && ((e.from === selectedId && e.to === nodeId) || (e.to === selectedId && e.from === nodeId))) {
      return 'Spouse';
    }
    if (e.relation === 'parent' && e.from === nodeId && e.to === selectedId) {
      return 'Parent';
    }
    if (e.relation === 'parent' && e.from === selectedId && e.to === nodeId) {
      return 'Child';
    }
  }
  return null;
}

function getDirectRelatives(nodeId) {
  const rels = new Set();
  for (const e of edges) {
    if (e.from === nodeId) rels.add(e.to);
    else if (e.to === nodeId) rels.add(e.from);
  }
  return [...rels];
}

function hasHiddenRelatives(nodeId, visibleSet) {
  if (!visibleSet) return false;
  for (const relId of getDirectRelatives(nodeId)) {
    if (!visibleSet.has(relId)) return true;
  }
  return false;
}

function revealDirectRelatives(nodeId) {
  let changed = false;
  if (collapsedIds.has(nodeId)) {
    collapsedIds.delete(nodeId);
    changed = true;
  }
  const rels = getDirectRelatives(nodeId);
  if (visibleNodeIds) {
    for (const relId of rels) {
      if (!visibleNodeIds.has(relId)) {
        visibleNodeIds.add(relId);
        changed = true;
      }
    }
  }
  if (changed) renderGraph();
  return changed;
}

function renderGraph() {
  const isLight = document.documentElement.classList.contains('light-mode');
  const bg = isLight ? '#d8cab2' : '#211813';

  // Hide descendants of collapsed nodes
  const hiddenByCollapse = new Set();
  collapsedIds.forEach((cid) => {
    const q = [cid];
    while (q.length > 0) {
      const cur = q.shift();
      edges.forEach((e) => {
        if (e.relation === 'parent' && e.from === cur && !hiddenByCollapse.has(e.to)) {
          hiddenByCollapse.add(e.to);
          q.push(e.to);
        }
      });
    }
  });

  const visibleNodes = (visibleNodeIds ? nodes.filter((n) => visibleNodeIds.has(n.id)) : nodes).filter(
    (n) => !hiddenByCollapse.has(n.id)
  );
  const nodeMap = new Map(visibleNodes.map((n) => [n.id, n]));

  const displayNodes = visibleNodes.map((n) => {
    if (!is3D) {
      const { x, y, z, fx, fy, fz, ...rest } = n;
      return rest;
    }
    return { ...n };
  });
  const displayLinks = [];

  const parentsByChild = new Map();
  edges.forEach((e) => {
    if (!nodeMap.has(e.from) || !nodeMap.has(e.to)) return;
    if (e.relation === 'parent') {
      if (!parentsByChild.has(e.to)) parentsByChild.set(e.to, []);
      parentsByChild.get(e.to).push(e);
    } else {
      displayLinks.push({ id: e.id, source: e.from, target: e.to, relation: e.relation });
    }
  });

  const unionNodes = new Map();
  parentsByChild.forEach((pEdges, childId) => {
    if (pEdges.length === 2) {
      const p1 = nodeMap.get(pEdges[0].from);
      const p2 = nodeMap.get(pEdges[1].from);
      if (p1 && p2) {
        const uId = `union_${[p1.id, p2.id].sort().join('_')}`;
        if (!unionNodes.has(uId)) {
          unionNodes.set(uId, true);
          const hasCoords = !is3D && p1.x != null && p1.y != null && p2.x != null && p2.y != null;
          displayNodes.push({
            id: uId,
            isUnion: true,
            name: '',
            ...(hasCoords
              ? {
                  x: (p1.x + p2.x) / 2,
                  y: (p1.y + p2.y) / 2,
                  fx: (p1.x + p2.x) / 2,
                  fy: (p1.y + p2.y) / 2,
                }
              : {}),
          });
          displayLinks.push({ id: pEdges[0].id, source: p1.id, target: uId, relation: 'union', origIds: pEdges.map((x) => x.id) });
          displayLinks.push({ id: pEdges[1].id, source: p2.id, target: uId, relation: 'union', origIds: pEdges.map((x) => x.id) });
        }
        displayLinks.push({ id: `${uId}_${childId}`, source: uId, target: childId, relation: 'parent', origIds: pEdges.map((x) => x.id) });
        return;
      }
    }
    pEdges.forEach((e) => {
      displayLinks.push({ id: e.id, source: e.from, target: e.to, relation: 'parent' });
    });
  });

  if (!graph) {
    const getLinkColor = (l) => {
      const isHi = highlightEdgeIds.has(l.id) || (l.origIds && l.origIds.some((id) => highlightEdgeIds.has(id)));
      if (isHi) return '#d97706';
      if (!is3D) {
        if (selectedId) {
          return l.relation === 'spouse' || l.relation === 'union'
            ? (isLight ? 'rgba(153, 27, 27, 0.14)' : 'rgba(212, 175, 55, 0.12)')
            : (isLight ? 'rgba(92, 64, 51, 0.10)' : 'rgba(212, 175, 55, 0.08)');
        }
        return l.relation === 'spouse' || l.relation === 'union'
          ? (isLight ? 'rgba(153, 27, 27, 0.55)' : 'rgba(212, 175, 55, 0.55)')
          : (isLight ? 'rgba(92, 64, 51, 0.42)' : 'rgba(212, 175, 55, 0.35)');
      }
      if (selectedId) {
        return l.relation === 'spouse' || l.relation === 'union' ? 'rgba(236,72,153,0.18)' : 'rgba(99,102,241,0.15)';
      }
      return l.relation === 'spouse' || l.relation === 'union' ? '#ec4899' : '#6366f1';
    };
    const getLinkWidth = (l) => {
      const isHi = highlightEdgeIds.has(l.id) || (l.origIds && l.origIds.some((id) => highlightEdgeIds.has(id)));
      return isHi ? 2.5 : !is3D ? 1 : 1.2;
    };
    const handleNodeClick = (n) => {
      if (n.isUnion) return;
      if (linkFromId && linkFromId !== n.id) {
        const p1 = nodes.find((x) => x.id === linkFromId);
        const choice = prompt(
          `Link "${p1?.name || 'Person 1'}" to "${n.name || 'Person 2'}":\nType: parent, child, or spouse`,
          'parent'
        );
        if (choice) {
          const rel = choice.trim().toLowerCase();
          if (rel === 'parent') edges.push({ id: `e_${Date.now()}`, from: linkFromId, to: n.id, relation: 'parent' });
          else if (rel === 'child') edges.push({ id: `e_${Date.now()}`, from: n.id, to: linkFromId, relation: 'parent' });
          else if (rel === 'spouse') edges.push({ id: `e_${Date.now()}`, from: linkFromId, to: n.id, relation: 'spouse' });
          markDirty();
          renderGraph();
        }
        linkFromId = null;
        return;
      }
      revealDirectRelatives(n.id);
      selectPerson(n.id);
    };

    if (!is3D) {
      graph = ForceGraph()(container)
        .backgroundColor(bg)
        .width(container.clientWidth || window.innerWidth - 260)
        .height(container.clientHeight || window.innerHeight - 60)
        .enableNodeDrag(true)
        .nodeCanvasObject((n, ctx, globalScale) => {
          const lightMode = document.documentElement.classList.contains('light-mode');
          if (n.isUnion) {
            ctx.beginPath();
            ctx.arc(n.x, n.y, 2.2, 0, 2 * Math.PI);
            ctx.fillStyle = lightMode ? '#991b1b' : '#d4af37';
            ctx.fill();
            return;
          }
          const fw = 36;
          const fh = 44;
          const x0 = n.x - fw / 2;
          const y0 = n.y - fh / 2;
          const isFemale = n.gender === 'female';
          const isSel = n.id === selectedId;
          const relLabel = getRelationToSelected(n.id);
          const isRelated = isSel || !!relLabel || edges.some((e) => highlightEdgeIds.has(e.id) && (e.from === n.id || e.to === n.id));
          const dimmed = Boolean(selectedId && !isRelated);

          ctx.save();
          ctx.globalAlpha = dimmed ? 0.22 : 1;

          // Wall shadow behind photo frame
          ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
          ctx.beginPath();
          ctx.roundRect(x0 + 1.5, y0 + 2, fw, fh, 2);
          ctx.fill();

          // Outer gilded gold frame
          ctx.fillStyle = isSel ? '#f59e0b' : '#b48a3e';
          ctx.beginPath();
          ctx.roundRect(x0, y0, fw, fh, 2);
          ctx.fill();

          // Inner dark wood / cream mat
          const mat = 2.2;
          ctx.fillStyle = lightMode ? '#f5ead1' : '#2d1e15';
          ctx.fillRect(x0 + mat, y0 + mat, fw - mat * 2, fh - mat * 2);

          // Portrait area
          const pad = 3.2;
          const px = x0 + pad;
          const py = y0 + pad;
          const pw = fw - pad * 2;
          const ph = fh - pad * 2;

          ctx.fillStyle = isFemale ? '#5c1919' : '#1b2e4b';
          ctx.fillRect(px, py, pw, ph);

          const avEntry = get2DAvatarImage(n.avatar_url);
          if (avEntry && avEntry.loaded) {
            ctx.save();
            ctx.beginPath();
            ctx.rect(px, py, pw, ph);
            ctx.clip();
            ctx.drawImage(avEntry.img, px, py, pw, ph);
            ctx.restore();
          } else {
            ctx.font = `700 ${Math.round(pw * 0.55)}px Georgia, "Times New Roman", serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#f3e5c0';
            ctx.fillText(getInitials(n.name), n.x, n.y + 0.5);
          }

          // Inner gold trim around portrait
          ctx.strokeStyle = isSel ? '#fbbf24' : '#d4af37';
          ctx.lineWidth = 0.6;
          ctx.strokeRect(px, py, pw, ph);

          // Small gender crest at top-right of frame
          const br = 2.8;
          const bx = x0 + fw - 1.5;
          const by = y0 + 1.5;
          ctx.beginPath();
          ctx.arc(bx, by, br, 0, 2 * Math.PI);
          ctx.fillStyle = isFemale ? '#991b1b' : '#1e3a5f';
          ctx.fill();
          ctx.lineWidth = 0.5;
          ctx.strokeStyle = '#d4af37';
          ctx.stroke();
          ctx.font = `bold ${Math.round(br * 1.4)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#f3e5c0';
          ctx.fillText(isFemale ? '♀' : '♂', bx, by + 0.2);

          // Gold '+' expand badge at bottom-right if this person has hidden relatives
          if (hasHiddenRelatives(n.id, nodeMap)) {
            const er = 3.2;
            const ex = x0 + fw - 1.5;
            const ey = y0 + fh - 1.5;
            ctx.beginPath();
            ctx.arc(ex, ey, er, 0, 2 * Math.PI);
            ctx.fillStyle = '#d97706';
            ctx.fill();
            ctx.lineWidth = 0.6;
            ctx.strokeStyle = '#fef3c7';
            ctx.stroke();
            ctx.font = `bold ${Math.round(er * 1.5)}px sans-serif`;
            ctx.fillStyle = '#fef3c7';
            ctx.fillText('+', ex, ey + 0.2);
          }

          // Brass nameplate below the frame (only when a name is present)
          const rawLabel = (n.name || '').trim();
          const shortLabel = rawLabel.length > 14 ? `${rawLabel.slice(0, 13)}…` : rawLabel;
          const text = rawLabel ? (collapsedIds.has(n.id) ? `${shortLabel} ▸` : shortLabel) : '';
          const fontSize = 6.5;
          const padY = 1.8;
          const pillH = fontSize + padY * 2;
          const pillY = y0 + fh + 2.5;

          if (text) {
            ctx.font = `600 ${fontSize}px Georgia, "Times New Roman", serif`;
            const textWidth = ctx.measureText(text).width;
            const padX = 3.5;
            const pillW = Math.max(textWidth + padX * 2, fw);

            ctx.fillStyle = isSel ? '#78350f' : lightMode ? '#efe1be' : '#2c2017';
            ctx.beginPath();
            ctx.roundRect(n.x - pillW / 2, pillY, pillW, pillH, 1.5);
            ctx.fill();
            ctx.lineWidth = isSel ? 0.9 : 0.6;
            ctx.strokeStyle = isSel ? '#fbbf24' : '#b48a3e';
            ctx.stroke();

            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = isSel ? '#fef3c7' : lightMode ? '#2c1e16' : '#f3e5c0';
            ctx.fillText(text, n.x, pillY + pillH / 2);
          }

          // Relationship badge when another person is selected
          if (relLabel) {
            const relFontSize = 5.5;
            ctx.font = `italic 600 ${relFontSize}px Georgia, "Times New Roman", serif`;
            ctx.fillStyle = '#fbbf24';
            ctx.fillText(relLabel, n.x, pillY + pillH + 5);
          }

          ctx.restore();
        })
        .nodePointerAreaPaint((n, color, ctx) => {
          ctx.fillStyle = color;
          if (n.isUnion) {
            ctx.beginPath();
            ctx.arc(n.x, n.y, 5, 0, 2 * Math.PI);
            ctx.fill();
          } else {
            ctx.fillRect(n.x - 20, n.y - 24, 40, 56);
          }
        })
        .linkColor(getLinkColor)
        .linkLineDash((l) => (l.relation === 'spouse' ? [4, 3] : null))
        .linkCurvature(0)
        .linkWidth(getLinkWidth)
        .linkDirectionalArrowLength(0)
        .linkDirectionalArrowRelPos(1)
        .onNodeDragEnd((n) => {
          n.fx = n.x;
          n.fy = n.y;
          const orig = nodes.find((x) => x.id === n.id);
          if (orig) {
            orig.x = Math.round(n.x);
            orig.y = Math.round(n.y);
            markDirty();
          }
        })
        .onNodeClick(handleNodeClick);
      graph.d3Force('link').distance((l) => (l.relation === 'spouse' || l.relation === 'union' ? 28 : 55));
      graph.d3Force('charge').strength(-120);
    } else {
      graph = ForceGraph3D()(container)
        .backgroundColor(bg)
        .width(container.clientWidth || window.innerWidth - 260)
        .height(container.clientHeight || window.innerHeight - 60)
        .enableNodeDrag(true)
        .nodeThreeObject((n) => {
          if (n.isUnion) {
            const geo = new THREE.SphereGeometry(2.5, 12, 12);
            const mat = new THREE.MeshBasicMaterial({ color: '#ec4899' });
            return new THREE.Mesh(geo, mat);
          }
          const group = new THREE.Group();
          const mat = new THREE.SpriteMaterial({ map: makeBubbleTexture(n), transparent: true });
          const bubble = new THREE.Sprite(mat);
          bubble.scale.set(16, 19, 1);
          group.add(bubble);
          const label = (n.name || '').trim();
          if (label) {
            group.add(makeLabelSprite(collapsedIds.has(n.id) ? `${label} ▸` : label));
          }
          return group;
        })
        .linkColor(getLinkColor)
        .linkCurvature(0)
        .linkOpacity(0.55)
        .linkDirectionalArrowLength((l) => (l.relation === 'spouse' || l.relation === 'union' ? 0 : 3.5))
        .linkDirectionalArrowRelPos(1)
        .linkWidth(getLinkWidth)
        .linkDirectionalParticles((l) => {
          const isHi = highlightEdgeIds.has(l.id) || (l.origIds && l.origIds.some((id) => highlightEdgeIds.has(id)));
          return isHi ? 3 : 0;
        })
        .linkDirectionalParticleWidth(3)
        .onNodeDragEnd((n) => {
          const orig = nodes.find((x) => x.id === n.id);
          if (orig) {
            orig.x = Math.round(n.x);
            orig.y = Math.round(-n.y);
            markDirty();
          }
        })
        .onNodeClick(handleNodeClick)
        .dagMode('radialout')
        .dagLevelDistance(75)
        .onDagError(() => false);

      const controls = graph.controls();
      if (controls) {
        controls.enableRotate = true;
        controls.enableZoom = true;
        controls.enablePan = true;
        controls.screenSpacePanning = true;
        controls.zoomToCursor = true;
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.zoomSpeed = 1.5;
        controls.panSpeed = 1.4;
        controls.minDistance = 5;
        controls.maxDistance = 10000;
      }
    }
  } else {
    graph.backgroundColor(bg);
  }

  graph.graphData({ nodes: displayNodes, links: displayLinks });
}

function selectPerson(id) {
  selectedId = id;
  computeAncestry(id);
  if (graph) {
    graph.linkColor(graph.linkColor()).linkWidth(graph.linkWidth()).linkDirectionalParticles(graph.linkDirectionalParticles());
  }
  const panel = document.getElementById('detail-panel');
  const n = nodes.find((x) => x.id === id);
  if (!n) {
    panel.classList.remove('open');
    return;
  }

  document.getElementById('p-avatar-url').value = n.avatar_url || '';
  const avPrev = document.getElementById('p-avatar-preview');
  avPrev.innerHTML = n.avatar_url
    ? `<img src="${n.avatar_url}" style="width:100%;height:100%;object-fit:cover;" />`
    : (n.name || '?').charAt(0).toUpperCase();
  document.getElementById('p-name').value = n.name || '';
  document.getElementById('p-gender').value = n.gender || 'male';
  document.getElementById('p-birth').value = n.birth_date || '';
  document.getElementById('p-wedding').value = n.wedding_date || '';
  document.getElementById('p-phone').value = n.phone || '';
  document.getElementById('p-email').value = n.email || '';
  document.getElementById('p-notes').value = n.notes || '';

  const relEl = document.getElementById('p-relations');
  const parents = edges.filter((e) => e.to === id && e.relation === 'parent').map((e) => nodes.find((x) => x.id === e.from)).filter(Boolean);
  const children = edges.filter((e) => e.from === id && e.relation === 'parent').map((e) => nodes.find((x) => x.id === e.to)).filter(Boolean);
  const spouses = edges.filter((e) => (e.from === id || e.to === id) && e.relation === 'spouse').map((e) => nodes.find((x) => x.id === (e.from === id ? e.to : e.from))).filter(Boolean);

  const chips = (arr, label) =>
    arr.length
      ? `<div style="margin-bottom:6px;"><span style="color:var(--text-secondary);">${label}:</span> ${arr.map((p) => `<span class="rel-chip" data-id="${p.id}">${p.name || '(Unnamed)'}</span>`).join('')}</div>`
      : '';

  relEl.innerHTML =
    chips(parents, 'Parents') + chips(spouses, 'Spouse') + chips(children, 'Children') ||
    '<span style="color:var(--text-secondary);">No relations yet.</span>';

  relEl.querySelectorAll('.rel-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      if (visibleNodeIds && !visibleNodeIds.has(chip.dataset.id)) {
        const prev = new Set(visibleNodeIds);
        computeVisibleTree(chip.dataset.id);
        prev.forEach((pid) => visibleNodeIds.add(pid));
        renderGraph();
      }
      selectPerson(chip.dataset.id);
    });
  });

  panel.classList.add('open');
}

function autoArrange() {
  const childrenOf = new Map();
  const parentsOf = new Map();
  const spousesOf = new Map();
  nodes.forEach((n) => {
    childrenOf.set(n.id, new Set());
    parentsOf.set(n.id, new Set());
    spousesOf.set(n.id, new Set());
  });
  edges.forEach((e) => {
    if (e.relation === 'parent') {
      childrenOf.get(e.from)?.add(e.to);
      parentsOf.get(e.to)?.add(e.from);
    } else if (e.relation === 'spouse') {
      spousesOf.get(e.from)?.add(e.to);
      spousesOf.get(e.to)?.add(e.from);
    }
  });

  const COUPLE_GAP = 42;
  const SIBLING_GAP = 60;
  const ROW_GAP = 80;
  const placed = new Set();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  // Subtree width calculation: a unit is (person + inline spouse without own parents)
  function getInlineSpouse(id) {
    for (const spId of spousesOf.get(id) || []) {
      if ((parentsOf.get(spId)?.size || 0) === 0 && !placed.has(spId)) return spId;
    }
    return null;
  }

  function getChildrenOfUnit(id, spId) {
    const kids = new Set(childrenOf.get(id) || []);
    if (spId) {
      for (const k of childrenOf.get(spId) || []) kids.add(k);
    }
    return [...kids].filter((k) => !placed.has(k));
  }

  function measureSubtree(id, visited = new Set()) {
    if (visited.has(id)) return 0;
    visited.add(id);
    const spId = getInlineSpouse(id);
    if (spId) visited.add(spId);
    const selfW = spId ? COUPLE_GAP + 40 : 40;
    const kids = getChildrenOfUnit(id, spId).filter((k) => !visited.has(k));
    if (kids.length === 0) return selfW;
    let kidsW = 0;
    kids.forEach((k, i) => {
      kidsW += measureSubtree(k, visited) + (i > 0 ? SIBLING_GAP : 0);
    });
    return Math.max(selfW, kidsW);
  }

  function layoutSubtree(id, centerX, y, zOffset = 0) {
    if (placed.has(id)) return;
    placed.add(id);
    const n = nodeMap.get(id);
    const spId = getInlineSpouse(id);
    if (spId) placed.add(spId);

    if (spId) {
      const sp = nodeMap.get(spId);
      if (n) { n.x = Math.round(centerX - COUPLE_GAP / 2); n.y = Math.round(y); n.z = zOffset; }
      if (sp) { sp.x = Math.round(centerX + COUPLE_GAP / 2); sp.y = Math.round(y); sp.z = zOffset; }
    } else if (n) {
      n.x = Math.round(centerX);
      n.y = Math.round(y);
      n.z = zOffset;
    }

    const kids = getChildrenOfUnit(id, spId);
    if (kids.length === 0) return;

    const widths = kids.map((k) => measureSubtree(k, new Set(placed)));
    const totalW = widths.reduce((a, b) => a + b, 0) + (kids.length - 1) * SIBLING_GAP;
    let curX = centerX - totalW / 2;
    kids.forEach((k, i) => {
      const w = widths[i];
      layoutSubtree(k, curX + w / 2, y + ROW_GAP, zOffset);
      curX += w + SIBLING_GAP;
    });
  }

  // Start from roots (no parents)
  const roots = nodes.filter((n) => (parentsOf.get(n.id)?.size || 0) === 0);
  let nextX = 0;
  roots.forEach((r) => {
    if (placed.has(r.id)) return;
    const w = measureSubtree(r.id, new Set(placed));
    layoutSubtree(r.id, nextX + w / 2, 0, 0);
    nextX += w + SIBLING_GAP * 1.5;
  });

  // Any remaining disconnected/cyclic nodes
  nodes.forEach((n) => {
    if (!placed.has(n.id)) {
      layoutSubtree(n.id, nextX, 0, 0);
      nextX += SIBLING_GAP;
    }
  });

  markDirty();
  renderGraph();
  if (graph) graph.zoomToFit(500);
  showToast('Tree arranged neatly!', 'success');
}

async function saveTree() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ name: 'Family Tree', nodes, edges }));
  showToast('Saved locally', 'success');
}

async function init() {

  window.addEventListener('resize', () => {
    if (graph) {
      graph.width(container.clientWidth || window.innerWidth - 260);
      graph.height(container.clientHeight || window.innerHeight - 60);
    }
  });

  if (typeof ResizeObserver !== 'undefined' && container) {
    new ResizeObserver(() => {
      if (graph && container.clientWidth && container.clientHeight) {
        graph.width(container.clientWidth).height(container.clientHeight);
      }
    }).observe(container);
  }
  document.getElementById('zoom-in-btn').addEventListener('click', () => {
    if (!graph) return;
    if (is3D) {
      const pos = graph.cameraPosition();
      graph.cameraPosition({ x: pos.x * 0.75, y: pos.y * 0.75, z: pos.z * 0.75 }, undefined, 300);
    } else {
      graph.zoom(graph.zoom() * 1.35, 300);
    }
  });
  document.getElementById('zoom-out-btn').addEventListener('click', () => {
    if (!graph) return;
    if (is3D) {
      const pos = graph.cameraPosition();
      graph.cameraPosition({ x: pos.x * 1.3, y: pos.y * 1.3, z: pos.z * 1.3 }, undefined, 300);
    } else {
      graph.zoom(graph.zoom() * 0.75, 300);
    }
  });
  document.getElementById('fit-btn').addEventListener('click', () => {
    if (graph) graph.zoomToFit(500);
  });
  document.getElementById('arrange-btn').addEventListener('click', () => {
    if (!is3D && graph) {
      nodes.forEach((n) => { delete n.fx; delete n.fy; delete n.fz; });
      renderGraph();
      graph.d3ReheatSimulation();
      setTimeout(() => graph?.zoomToFit(500), 600);
      showToast('Re-arranging in 2D...', 'success');
    } else {
      autoArrange();
    }
  });
  document.getElementById('toggle-dim-btn').addEventListener('click', (e) => {
    is3D = !is3D;
    e.currentTarget.textContent = is3D ? '3D' : '2D';
    const container = document.getElementById('tree-canvas');
    if (graph && graph._destructor) graph._destructor();
    if (container) container.innerHTML = '';
    graph = null;
    if (graph) {
      graph.zoomToFit(400);
    }
    else renderGraph();
    setTimeout(() => graph?.zoomToFit(400), 250);
  });
  document.getElementById('close-detail-btn').addEventListener('click', () => selectPerson(null));

  document.getElementById('mobile-main-person-btn').addEventListener('click', () => {
    const sel = document.getElementById('main-person-select');
    if (sel) { sel.focus(); sel.click(); }
  });

  document.getElementById('main-person-select').addEventListener('change', (e) => {
    mainPersonId = e.target.value;
    computeVisibleTree(mainPersonId);
    renderGraph();
    if (!mainPersonId) { selectPerson(null); if (graph) graph.zoomToFit(500); return; }
    const match = nodes.find((n) => n.id === mainPersonId);
    if (match) { selectPerson(match.id); if (graph) graph.zoomToFit(500); }
  });

  document.getElementById('tree-search').addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    if (!q) return;
    const match = nodes.find((n) => (n.name || '').toLowerCase().includes(q));
    if (match) {
      selectPerson(match.id);
      if (graph) {
        if (is3D) graph.cameraPosition({ x: match.x, y: -match.y, z: 220 }, { x: match.x, y: -match.y, z: 0 }, 500);
        else { graph.centerAt(match.x, match.y, 400); graph.zoom(2.5, 400); }
      }
    }
  });

  document.getElementById('p-avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    showToast('Loading picture...', 'info');
    const url = await fileToDataUrl(file);
    document.getElementById('p-avatar-url').value = url;
    document.getElementById('p-avatar-preview').innerHTML = `<img src="${url}" style="width:100%;height:100%;object-fit:cover;" />`;
    showToast('Picture loaded! Click Update Details.', 'success');
  });

  document.getElementById('person-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const n = nodes.find((x) => x.id === selectedId);
    if (!n) return;
    n.avatar_url = document.getElementById('p-avatar-url').value;
    n.name = document.getElementById('p-name').value.trim();
    n.gender = document.getElementById('p-gender').value;
    n.birth_date = document.getElementById('p-birth').value;
    n.wedding_date = document.getElementById('p-wedding').value;
    n.phone = document.getElementById('p-phone').value;
    n.email = document.getElementById('p-email').value;
    n.notes = document.getElementById('p-notes').value;
    markDirty();
    renderGraph();
    selectPerson(n.id);
  });

  const addRelative = (relType) => {
    const base = nodes.find((x) => x.id === selectedId);
    if (!base) return;
    const id = `p_${Date.now()}`;
    const dx = relType === 'spouse' ? 180 : 0;
    const dy = relType === 'child' ? 120 : relType === 'parent' ? -120 : 0;
    nodes.push({ id, name: `New ${relType}`, gender: 'male', x: base.x + dx, y: base.y + dy });
    if (visibleNodeIds) visibleNodeIds.add(id);
    if (relType === 'child') edges.push({ id: `e_${Date.now()}`, from: base.id, to: id, relation: 'parent' });
    if (relType === 'parent') edges.push({ id: `e_${Date.now()}`, from: id, to: base.id, relation: 'parent' });
    if (relType === 'spouse') edges.push({ id: `e_${Date.now()}`, from: base.id, to: id, relation: 'spouse' });
    markDirty();
    renderGraph();
    selectPerson(id);
  };

  document.getElementById('add-child-btn').addEventListener('click', () => addRelative('child'));
  document.getElementById('add-spouse-btn').addEventListener('click', () => addRelative('spouse'));
  document.getElementById('add-parent-btn').addEventListener('click', () => addRelative('parent'));

  document.getElementById('link-person-btn').addEventListener('click', () => {
    if (!selectedId) return;
    linkFromId = selectedId;
    showToast('Now click the target person in 3D to link!', 'info');
  });

  document.getElementById('toggle-collapse-btn').addEventListener('click', () => {
    if (!selectedId) return;
    if (collapsedIds.has(selectedId)) {
      collapsedIds.delete(selectedId);
    } else {
      collapsedIds.add(selectedId);
    }
    renderGraph();
  });

  document.getElementById('expand-next-btn').addEventListener('click', () => {
    if (!selectedId) return;
    if (revealDirectRelatives(selectedId)) return;
    const getChildren = (id) => edges.filter((e) => e.relation === 'parent' && e.from === id).map((e) => e.to);
    const queue = [selectedId];
    const visited = new Set([selectedId]);
    let foundLevel = [];

    // BFS to find the shallowest collapsed node(s) under selectedId
    while (queue.length > 0 && foundLevel.length === 0) {
      const levelSize = queue.length;
      for (let i = 0; i < levelSize; i++) {
        const cur = queue.shift();
        if (collapsedIds.has(cur)) {
          foundLevel.push(cur);
        } else {
          for (const childId of getChildren(cur)) {
            if (!visited.has(childId)) {
              visited.add(childId);
              queue.push(childId);
            }
          }
        }
      }
    }

    if (foundLevel.length === 0) return;
    for (const id of foundLevel) {
      collapsedIds.delete(id);
      for (const childId of getChildren(id)) {
        if (getChildren(childId).length > 0) {
          collapsedIds.add(childId);
        }
      }
    }
    renderGraph();
  });

  document.getElementById('delete-person-btn').addEventListener('click', () => {
    nodes = nodes.filter((x) => x.id !== selectedId);
    edges = edges.filter((e) => e.from !== selectedId && e.to !== selectedId);
    markDirty();
    renderGraph();
    selectPerson(null);
  });

  document.getElementById('themeToggle')?.addEventListener('click', () => {
    const isLight = document.documentElement.classList.toggle('light-mode');
    localStorage.setItem('financescope-theme', isLight ? 'light' : 'dark');
    renderGraph();
  });

  document.getElementById('add-root-btn')?.addEventListener('click', () => {
    const id = 'p_' + Date.now();
    nodes.push({ id, name: 'New Person', gender: 'male', x: 0, y: 0, z: 0 });
    markDirty();
    renderGraph();
    selectPerson(id);
  });

  document.getElementById('export-btn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ name: 'Family Tree', nodes, edges }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'family-tree.json';
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('Exported family-tree.json', 'success');
  });

  document.getElementById('import-file')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
      edges = Array.isArray(parsed.edges) ? parsed.edges : [];
      markDirty();
      renderGraph();
      if (graph) graph.zoomToFit(400);
      showToast('Imported family tree!', 'success');
    } catch (err) {
      showToast('Invalid JSON file', 'error');
    }
    e.target.value = '';
  });

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      nodes = data.nodes || [];
      edges = data.edges || [];
    } else {
      const res = await fetch('/default-tree.json');
      const data = res.ok ? await res.json() : { nodes: [], edges: [] };
      nodes = data.nodes || [];
      edges = data.edges || [];
    }
    const mainSel = document.getElementById('main-person-select');
    if (mainSel) {
      const named = nodes.filter((n) => (n.name || '').trim()).sort((a, b) => a.name.localeCompare(b.name));
      mainSel.innerHTML = '<option value="">All</option>' + named.map((n) => `<option value="${n.id}">${n.name}</option>`).join('');
    }
    renderGraph();
    if (graph) graph.zoomToFit(400);
  } catch (err) {
    console.error('Failed to load family tree:', err);
    showToast(`Load failed: ${err.message}`, 'error');
  }
}

init();
