export function showToast(message, type = 'info') {
  const toolbar = document.querySelector('.tree-toolbar');
  const topOffset = toolbar ? Math.max(76, Math.round(toolbar.getBoundingClientRect().bottom + 10)) : 76;
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.style.cssText =
      `position:fixed; top:${topOffset}px; left:50%; transform:translateX(-50%); z-index:9999; display:flex; flex-direction:column; gap:8px; align-items:center; pointer-events:none; max-width:calc(100vw - 32px); width:max-content;`;
    document.body.appendChild(container);
  } else {
    container.style.top = `${topOffset}px`;
  }

  const colors = {
    success: { bg: 'rgba(16, 185, 129, 0.92)', border: '#10b981', icon: '✓' },
    error: { bg: 'rgba(239, 68, 68, 0.92)', border: '#ef4444', icon: '✕' },
    info: { bg: 'rgba(30, 41, 59, 0.92)', border: '#6366f1', icon: '•' },
  };
  const c = colors[type] || colors.info;

  const toast = document.createElement('div');
  toast.style.cssText = `
    background:${c.bg}; color:#fff; border:1px solid ${c.border};
    backdrop-filter:blur(10px); padding:8px 16px; border-radius:999px;
    font-size:0.85rem; font-weight:600; box-shadow:0 8px 24px rgba(0,0,0,0.25);
    display:flex; align-items:center; gap:8px; opacity:0;
    transform:translateY(-8px); transition:all 0.2s ease;
  `;
  toast.innerHTML = `<span>${c.icon}</span><span>${message}</span>`;
  container.appendChild(toast);

  requestAnimationFrame(() => {
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';
  });

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-8px)';
    setTimeout(() => toast.remove(), 220);
  }, 2400);
}
