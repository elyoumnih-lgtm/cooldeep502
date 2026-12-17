const J = (d, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json" } });
const enc = new TextEncoder();
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

async function pbk(pw, salt) {
  const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: 100000 }, k, 256));
}
const isAdmin = (env, email) => !!env.ADMIN_EMAIL && email === env.ADMIN_EMAIL.trim().toLowerCase();

async function auth(req, env) {
  const t = (req.headers.get("authorization") || "").replace("Bearer ", "");
  if (!t) return null;
  const u = await env.DB.prepare(
    "SELECT u.id,u.email,u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?"
  ).bind(t, Date.now()).first();
  return u ? { ...u, admin: isAdmin(env, u.email) } : null;
}
async function newSession(env, uid) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB.prepare("INSERT INTO sessions VALUES (?,?,?)").bind(token, uid, Date.now() + 30 * 864e5).run();
  return token;
}

export async function onRequest({ request: req, env }) {
  const P = new URL(req.url).pathname.split("/").filter(Boolean).slice(1);
  const M = req.method, DB = env.DB;
  const [a, b, c, d] = P;
  try {
    // ---------- auth ----------
    if (a === "register" && M === "POST") {
      const { email, name, password } = await req.json();
      if (!email || !name || !password || password.length < 8)
        return J({ error: "عمر كلشي، وكلمة السر خاصها 8 حروف على الأقل." }, 400);
      const em = email.trim().toLowerCase(), salt = crypto.randomUUID();
      try {
        const r = await DB.prepare("INSERT INTO users (email,name,salt,hash) VALUES (?,?,?,?)")
          .bind(em, name.trim(), salt, await pbk(password, salt)).run();
        const id = r.meta.last_row_id;
        return J({ token: await newSession(env, id),
          user: { id, email: em, name: name.trim(), admin: isAdmin(env, em) } }, 201);
      } catch { return J({ error: "هاد الإيميل مسجل من قبل." }, 409); }
    }
    if (a === "login" && M === "POST") {
      const { email, password } = await req.json();
      const u = await DB.prepare("SELECT * FROM users WHERE email=?").bind((email || "").trim().toLowerCase()).first();
      if (!u || (await pbk(password || "", u.salt)) !== u.hash) return J({ error: "الإيميل ولا كلمة السر غالطين." }, 401);
      return J({ token: await newSession(env, u.id),
        user: { id: u.id, email: u.email, name: u.name, admin: isAdmin(env, u.email) } });
    }
    if (a === "logout" && M === "POST") {
      const t = (req.headers.get("authorization") || "").replace("Bearer ", "");
      await DB.prepare("DELETE FROM sessions WHERE token=?").bind(t).run();
      return J({ ok: true });
    }
    if (a === "me") {
      const u = await auth(req, env);
      return u ? J(u) : J({ error: "unauthorized" }, 401);
    }

    // ---------- songs ----------
    if (a === "songs") {
      if (!b && M === "GET") {
        const { results } = await DB.prepare(
          "SELECT id,title,artist,(cover_key IS NOT NULL) AS has_cover FROM songs ORDER BY id DESC").all();
        return J(results);
      }
      if (!b && M === "POST") {
        const u = await auth(req, env);
        if (!u?.admin) return J({ error: "forbidden" }, 403);
        const f = await req.formData();
        const file = f.get("file");
        if (!file || typeof file === "string") return J({ error: "no file" }, 400);
        const title = (f.get("title") || file.name.replace(/\.[^.]+$/, "")).toString();
        const artist = (f.get("artist") || "").toString();
        const key = `songs/${crypto.randomUUID()}`;
        await env.BUCKET.put(key, file.stream(), { httpMetadata: { contentType: file.type || "audio/mpeg" } });
        let ckey = null;
        const cover = f.get("cover");
        if (cover && typeof cover !== "string" && cover.size) {
          ckey = `covers/${crypto.randomUUID()}`;
          await env.BUCKET.put(ckey, cover.stream(), { httpMetadata: { contentType: cover.type || "image/jpeg" } });
        }
        const r = await DB.prepare("INSERT INTO songs (title,artist,r2_key,cover_key) VALUES (?,?,?,?)")
          .bind(title, artist, key, ckey).run();
        return J({ id: r.meta.last_row_id }, 201);
      }
      if (b && c === "audio" && M === "GET") {
        const s = await DB.prepare("SELECT r2_key FROM songs WHERE id=?").bind(b).first();
        if (!s) return J({ error: "not found" }, 404);
        const ranged = req.headers.has("range");
        const o = await env.BUCKET.get(s.r2_key, ranged ? { range: req.headers } : {});
        if (!o) return J({ error: "missing" }, 404);
        const h = new Headers(); o.writeHttpMetadata(h);
        h.set("etag", o.httpEtag); h.set("accept-ranges", "bytes");
        let status = 200, len = o.size;
        if (ranged && o.range) {
          const off = o.range.offset ?? 0; len = o.range.length ?? o.size - off;
          h.set("content-range", `bytes ${off}-${off + len - 1}/${o.size}`); status = 206;
        }
        h.set("content-length", String(len));
        return new Response(o.body, { status, headers: h });
      }
      if (b && c === "cover" && M === "GET") {
        const s = await DB.prepare("SELECT cover_key FROM songs WHERE id=?").bind(b).first();
        if (!s?.cover_key) return J({ error: "no cover" }, 404);
        const o = await env.BUCKET.get(s.cover_key);
        if (!o) return J({ error: "missing" }, 404);
        const h = new Headers(); o.writeHttpMetadata(h);
        h.set("cache-control", "public, max-age=86400");
        return new Response(o.body, { headers: h });
      }
      if (b && !c && M === "DELETE") {
        const u = await auth(req, env);
        if (!u?.admin) return J({ error: "forbidden" }, 403);
        const s = await DB.prepare("SELECT r2_key,cover_key FROM songs WHERE id=?").bind(b).first();
        if (s) {
          await env.BUCKET.delete(s.r2_key);
          if (s.cover_key) await env.BUCKET.delete(s.cover_key);
          await DB.batch([
            DB.prepare("DELETE FROM songs WHERE id=?").bind(b),
            DB.prepare("DELETE FROM favorites WHERE song_id=?").bind(b),
            DB.prepare("DELETE FROM playlist_songs WHERE song_id=?").bind(b),
          ]);
        }
        return J({ ok: true });
      }
    }

    // ---------- favorites & playlists (need login) ----------
    if (a === "favorites" || a === "playlists") {
      const u = await auth(req, env);
      if (!u) return J({ error: "unauthorized" }, 401);

      if (a === "favorites") {
        if (!b && M === "GET") {
          const { results } = await DB.prepare("SELECT song_id FROM favorites WHERE user_id=?").bind(u.id).all();
          return J(results.map(r => r.song_id));
        }
        if (b && M === "PUT") {
          await DB.prepare("INSERT OR IGNORE INTO favorites VALUES (?,?)").bind(u.id, b).run();
          return J({ ok: true });
        }
        if (b && M === "DELETE") {
          await DB.prepare("DELETE FROM favorites WHERE user_id=? AND song_id=?").bind(u.id, b).run();
          return J({ ok: true });
        }
      }

      if (a === "playlists") {
        if (!b && M === "GET") {
          const ps = (await DB.prepare("SELECT id,name FROM playlists WHERE user_id=? ORDER BY id").bind(u.id).all()).results;
          const links = (await DB.prepare(
            "SELECT ps.playlist_id pid, ps.song_id sid FROM playlist_songs ps JOIN playlists p ON p.id=ps.playlist_id WHERE p.user_id=? ORDER BY ps.rowid"
          ).bind(u.id).all()).results;
          return J(ps.map(p => ({ ...p, songs: links.filter(l => l.pid === p.id).map(l => l.sid) })));
        }
        if (!b && M === "POST") {
          const { name } = await req.json();
          if (!name?.trim()) return J({ error: "name" }, 400);
          const r = await DB.prepare("INSERT INTO playlists (user_id,name) VALUES (?,?)").bind(u.id, name.trim()).run();
          return J({ id: r.meta.last_row_id }, 201);
        }
        const own = b && await DB.prepare("SELECT id FROM playlists WHERE id=? AND user_id=?").bind(b, u.id).first();
        if (!own) return J({ error: "not found" }, 404);
        if (!c && M === "DELETE") {
          await DB.batch([
            DB.prepare("DELETE FROM playlist_songs WHERE playlist_id=?").bind(b),
            DB.prepare("DELETE FROM playlists WHERE id=?").bind(b),
          ]);
          return J({ ok: true });
        }
        if (c === "songs" && d && M === "PUT") {
          await DB.prepare("INSERT OR IGNORE INTO playlist_songs VALUES (?,?)").bind(b, d).run();
          return J({ ok: true });
        }
        if (c === "songs" && d && M === "DELETE") {
          await DB.prepare("DELETE FROM playlist_songs WHERE playlist_id=? AND song_id=?").bind(b, d).run();
          return J({ ok: true });
        }
      }
    }
    return J({ error: "not found" }, 404);
  } catch (e) {
    return J({ error: "server error" }, 500);
  }
}
