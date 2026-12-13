import { upload } from 'https://esm.sh/@vercel/blob@2/client';
const $ = (s) => document.querySelector(s);
const views = ['auth', 'pick', 'phone', 'laptop'];
let mode = 'signup';
let device = null;   // 'phone' | 'laptop'
let folder = null;   // currently open folder
let tiles = [];      // files shown on laptop

function say(text, good) {
  const m = $('#msg');
  m.textContent = text || '';
  m.hidden = !text;
  m.classList.toggle('good', !!good);
}
function show(v) {
  views.forEach((x) => ($('#v-' + x).hidden = x !== v));
  $('#logout').hidden = v === 'auth';
  say('');
}
async function api(url, opts = {}) {
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(opts.body);
  }
  const r = await fetch(url, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}
const size = (n) => (n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.ceil(n / 1e3) + ' KB');
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- profile ----------
document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => {
    mode = t.dataset.mode;
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('on', x === t));
    $('#go').textContent = mode === 'signup' ? 'Create my profile' : 'Open my profile';
  })
);
$('#go').addEventListener('click', async () => {
  try {
    const r = await api('/api/' + mode, { method: 'POST', body: { username: $('#u').value, password: $('#p').value } });
    enter(r.username);
  } catch (e) { say(e.message); }
});
$('#p').addEventListener('keydown', (e) => e.key === 'Enter' && $('#go').click());
$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' });
  $('#p').value = '';
  show('auth');
});
function enter(name) {
  $('#who').textContent = name;
  show('pick');
}
api('/api/me').then((r) => r.username && enter(r.username));

// ---------- phone or laptop ----------
$('#pick-phone').onclick = () => { device = 'phone'; folder = null; show('phone'); phoneFolders(); };
$('#pick-laptop').onclick = () => { device = 'laptop'; folder = null; show('laptop'); laptopFolders(); };
document.querySelectorAll('.back').forEach((b) =>
  b.addEventListener('click', () => (b.dataset.back === 'phone' ? phoneFolders() : laptopFolders()))
);

// ---------- phone: create folder, upload ----------
async function phoneFolders() {
  folder = null;
  $('#phone-folders').hidden = false;
  $('#phone-up').hidden = true;
  say('');
  const list = await api('/api/folders');
  $('#pf-list').innerHTML = list.length
    ? list.map((f) => `<li class="link" data-id="${f.id}" data-name="${esc(f.name)}"><span class="grow">${esc(f.name)}</span><span class="hint">${f.count} files</span></li>`).join('')
    : '<li><span class="hint">No folders yet. Name one above to get started.</span></li>';
  document.querySelectorAll('#pf-list .link').forEach((li) =>
    li.addEventListener('click', () => openPhoneFolder({ id: li.dataset.id, name: li.dataset.name }))
  );
}
$('#mk').onclick = async () => {
  try {
    const f = await api('/api/folders', { method: 'POST', body: { name: $('#newname').value } });
    $('#newname').value = '';
    openPhoneFolder(f);
  } catch (e) { say(e.message); }
};
function openPhoneFolder(f) {
  folder = f;
  $('#phone-folders').hidden = true;
  $('#phone-up').hidden = false;
  $('#pu-title').textContent = f.name;
  $('#queue').innerHTML = '';
}
async function sendOne(file, bar) {
  const id = crypto.randomUUID();
  const blob = await upload(`${folder.id}/${id}`, file, { // the original file, untouched
    access: 'private',
    handleUploadUrl: '/api/blob-token',
    clientPayload: JSON.stringify({ folderId: folder.id }),
    contentType: file.type || 'application/octet-stream',
    multipart: file.size > 20e6,
    onUploadProgress: (p) => (bar.style.width = p.percentage + '%'),
  });
  await api(`/api/folders/${folder.id}/files`, {
    method: 'POST',
    body: { id, pathname: blob.pathname, name: file.name, size: file.size, type: file.type },
  });
}
$('#files').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  const q = $('#queue');
  const rows = files.map((f) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="grow">${esc(f.name)}</span><span class="hint">${size(f.size)}</span><div class="progress"><i></i></div>`;
    q.appendChild(li);
    return li;
  });
  let ok = 0, next = 0;
const worker = async () => {
  while (next < files.length) {
    const i = next++;
    try {
      await sendOne(files[i], rows[i].querySelector('i'));
      rows[i].classList.add('done');
      rows[i].querySelector('i').style.width = '100%';
      ok++;
    } catch (err) {
      rows[i].querySelector('.hint').textContent = (err.message || 'Failed') + ' - choose it again to retry';
    }
  }
};
await Promise.all([worker(), worker(), worker()]);
  say(`${ok} of ${files.length} uploaded to "${folder.name}".`, ok === files.length);
});

// ---------- laptop: browse, select, download ----------
async function laptopFolders() {
  folder = null;
  $('#lap-folders').hidden = false;
  $('#lap-files').hidden = true;
  say('');
  const list = await api('/api/folders');
  $('#lf-list').innerHTML = list.length
    ? list.map((f) => `<li class="link" data-id="${f.id}" data-name="${esc(f.name)}"><span class="grow">${esc(f.name)}</span><span class="hint">${f.count} files</span></li>`).join('')
    : '<li><span class="hint">No folders yet. Open Berry Drop on your phone and upload something first.</span></li>';
  document.querySelectorAll('#lf-list .link').forEach((li) =>
    li.addEventListener('click', () => openLaptopFolder({ id: li.dataset.id, name: li.dataset.name }))
  );
}
async function openLaptopFolder(f) {
  folder = f;
  $('#lap-folders').hidden = true;
  $('#lap-files').hidden = false;
  $('#lf-title').textContent = f.name;
  tiles = await api(`/api/folders/${f.id}/files`);
  $('#grid').innerHTML = tiles.length
    ? tiles.map(tile).join('')
    : '<p class="hint">This folder is empty.</p>';
  $('#all').checked = false;
  document.querySelectorAll('.tile input').forEach((c) => c.addEventListener('change', refresh));
  refresh();
}
const rawUrl = (id) => `/api/folders/${folder.id}/files/${id}/raw?dl=1`;
function tile(f) {
  const icon = f.type.startsWith('video/') ? '🎬' : f.type.startsWith('image/') ? '🍓' : '📄';
  return `<div class="tile" data-id="${f.id}"><input type="checkbox" aria-label="Select ${esc(f.name)}"><div class="thumb">${icon}</div>
    <div class="meta"><b title="${esc(f.name)}">${esc(f.name)}</b>${size(f.size)} · <a href="${rawUrl(f.id)}">Download</a></div></div>`;
}
const selected = () => [...document.querySelectorAll('.tile')].filter((t) => t.querySelector('input').checked).map((t) => t.dataset.id);
function refresh() {
  document.querySelectorAll('.tile').forEach((t) => t.classList.toggle('sel', t.querySelector('input').checked));
  const n = selected().length;
  $('#count').textContent = n ? `${n} selected` : `${tiles.length} files`;
  $('#dl-sel').disabled = $('#del').disabled = !n;
  $('#all').checked = n > 0 && n === tiles.length;
}
$('#all').onchange = (e) => {
  document.querySelectorAll('.tile input').forEach((c) => (c.checked = e.target.checked));
  refresh();
};
async function zip(ids) { // name kept; now downloads each original one after another
  const list = ids.length ? ids : tiles.map((t) => t.id);
  say(`Downloading ${list.length} file(s). If Chrome asks, allow multiple downloads.`, true);
  for (const id of list) {
    const a = document.createElement('a');
    a.href = rawUrl(id);
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    await new Promise((r) => setTimeout(r, 900));
  }
}
$('#dl-sel').onclick = () => zip(selected());
$('#dl-all').onclick = () => zip([]);
$('#del').onclick = async () => {
  const ids = selected();
  if (!confirm(`Delete ${ids.length} file(s) from Berry Keep? This cannot be undone.`)) return;
  await Promise.all(ids.map((id) => api(`/api/folders/${folder.id}/files/${id}`, { method: 'DELETE' })));
  openLaptopFolder(folder);
};
