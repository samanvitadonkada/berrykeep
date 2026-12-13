// Berry Drop on Vercel.
//  - file bytes live in a PRIVATE Vercel Blob store (uploaded straight from the browser, so no 4.5 MB limit)
//  - profiles, sessions and folder/file records live in Upstash Redis
const express = require('express');
const crypto = require('crypto');
const { Readable } = require('stream');
const { Redis } = require('@upstash/redis');

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN,
});

const app = express();
app.use(express.json());
const path = require('path');
app.use(express.static(path.join(__dirname, 'public')));
const uid = () => crypto.randomUUID();
const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch((e) => res.status(500).json({ error: e.message }));

// ---------- auth ----------
function cookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return m ? decodeURIComponent(m[1]) : null;
}
async function session(req) {
  const t = cookie(req, 'bd');
  return t ? redis.get('sess:' + t) : null;
}
async function startSession(res, userId, username) {
  const token = crypto.randomBytes(32).toString('hex');
  await redis.set('sess:' + token, { userId, username }, { ex: 60 * 60 * 24 * 30 });
  res.setHeader('Set-Cookie', `bd=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${process.env.VERCEL ? '; Secure' : ''}`);
}
const auth = wrap(async (req, res, next) => {
  const s = await session(req);
  if (!s) return res.status(401).json({ error: 'Please open your profile first.' });
  req.userId = s.userId;
  next();
});
// every lookup is scoped to the signed-in user, so folders stay private
const ownFolder = wrap(async (req, res, next) => {
  const f = await redis.get('folder:' + (req.params.id || req.params.fid));
  if (!f || f.userId !== req.userId) return res.status(404).json({ error: 'Folder not found.' });
  req.folder = f;
  next();
});

app.post('/api/signup', wrap(async (req, res) => {
  const name = String(req.body.username || '').trim().toLowerCase();
  const pw = String(req.body.password || '');
  if (!/^[a-z0-9_.-]{3,30}$/.test(name)) return res.status(400).json({ error: 'Username: 3-30 letters, numbers, . _ -' });
  if (pw.length < 6) return res.status(400).json({ error: 'Password needs at least 6 characters.' });
  const salt = crypto.randomBytes(16).toString('hex');
  const user = { id: uid(), name, salt, hash: hash(pw, salt) };
  const made = await redis.set('user:' + name, user, { nx: true });
  if (!made) return res.status(409).json({ error: 'That username is taken.' });
  await startSession(res, user.id, name);
  res.json({ username: name });
}));

app.post('/api/login', wrap(async (req, res) => {
  const name = String(req.body.username || '').trim().toLowerCase();
  const u = await redis.get('user:' + name);
  const ok = u && crypto.timingSafeEqual(Buffer.from(hash(String(req.body.password || ''), u.salt)), Buffer.from(u.hash));
  if (!ok) return res.status(401).json({ error: 'Wrong username or password.' });
  await startSession(res, u.id, name);
  res.json({ username: name });
}));

app.post('/api/logout', wrap(async (req, res) => {
  const t = cookie(req, 'bd');
  if (t) await redis.del('sess:' + t);
  res.setHeader('Set-Cookie', 'bd=; Max-Age=0; Path=/');
  res.json({ ok: true });
}));

app.get('/api/me', wrap(async (req, res) => {
  const s = await session(req);
  res.json({ username: s ? s.username : null });
}));

// ---------- folders ----------
app.get('/api/folders', auth, wrap(async (req, res) => {
  const ids = await redis.smembers('ufolders:' + req.userId);
  const list = await Promise.all(ids.map(async (id) => {
    const f = await redis.get('folder:' + id);
    return f && { id, name: f.name, count: await redis.hlen('files:' + id) };
  }));
  res.json(list.filter(Boolean));
}));

app.post('/api/folders', auth, wrap(async (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'Give the folder a name.' });
  const f = { id: uid(), userId: req.userId, name };
  await redis.set('folder:' + f.id, f);
  await redis.sadd('ufolders:' + req.userId, f.id);
  res.json({ id: f.id, name, count: 0 });
}));

app.get('/api/folders/:id/files', auth, ownFolder, wrap(async (req, res) => {
  const all = Object.values((await redis.hgetall('files:' + req.folder.id)) || {});
  all.sort((a, b) => b.created - a.created);
  res.json(all.map(({ id, name, size, type }) => ({ id, name, size, type })));
}));

// ---------- upload: browser -> Blob directly, original bytes, no resizing ----------
app.post('/api/blob-token', wrap(async (req, res) => {
  const { handleUpload } = await import('@vercel/blob/client');
  try {
    res.json(await handleUpload({
      body: req.body,
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        const s = await session(req);
        if (!s) throw new Error('Please open your profile first.');
        const { folderId } = JSON.parse(clientPayload || '{}');
        const f = folderId && (await redis.get('folder:' + folderId));
        if (!f || f.userId !== s.userId || !pathname.startsWith(folderId + '/')) throw new Error('Not your folder.');
        return { addRandomSuffix: false, tokenPayload: clientPayload };
      },
      onUploadCompleted: async () => {},
    }));
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
}));

// the browser calls this after the upload finishes, to record the file in the folder
app.post('/api/folders/:id/files', auth, ownFolder, wrap(async (req, res) => {
  const { id, pathname, name, size, type } = req.body;
  if (!id || typeof pathname !== 'string' || !pathname.startsWith(req.folder.id + '/')) return res.status(400).json({ error: 'Bad upload record.' });
  await redis.hset('files:' + req.folder.id, { [id]: { id, pathname, name: String(name).slice(0, 255), size: +size || 0, type: String(type || ''), created: Date.now() } });
  res.json({ id });
}));

// ---------- download: checks the profile, then streams the untouched original ----------
app.get('/api/folders/:fid/files/:id/raw', auth, ownFolder, wrap(async (req, res) => {
  const f = await redis.hget('files:' + req.folder.id, req.params.id);
  if (!f) return res.status(404).json({ error: 'File not found.' });
  const { get } = await import('@vercel/blob');
  const r = await get(f.pathname, { access: 'private' });
  if (!r || r.statusCode !== 200) return res.status(404).json({ error: 'File not found.' });
  res.setHeader('Content-Type', f.type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  Readable.fromWeb(r.stream).pipe(res);
}));

app.delete('/api/folders/:fid/files/:id', auth, ownFolder, wrap(async (req, res) => {
  const f = await redis.hget('files:' + req.folder.id, req.params.id);
  if (f) {
    const { del } = await import('@vercel/blob');
    await del(f.pathname);
    await redis.hdel('files:' + req.folder.id, req.params.id);
  }
  res.json({ ok: true });
}));

module.exports = app;
if (require.main === module) app.listen(process.env.PORT || 3000, () => console.log('Berry Drop running'));
