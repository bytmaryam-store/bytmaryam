"use strict";
const http = require("http");

const REPO = process.env.REPO || "bytmaryam-store/bytmaryam";
const FILE = "reviews.json";
const TOKEN = process.env.GITHUB_TOKEN || "";
const ORIGINS = [
  "https://bytmaryam.onrender.com",
  "https://bytmaryam.mooo.com",
  "http://bytmaryam.mooo.com"
];
const MAX_REVIEWS = 300;
const WINDOW_MS = 60 * 60 * 1000;
const PER_WINDOW = 3;
const MIN_GAP_MS = 20 * 1000;

const hits = new Map();

function corsOrigin(req) {
  const o = req.headers.origin || "";
  return ORIGINS.indexOf(o) >= 0 ? o : "";
}
function send(res, code, body, origin) {
  const h = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": origin || "https://bytmaryam.onrender.com",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  res.writeHead(code, h);
  res.end(JSON.stringify(body));
}
function gh(path, opts) {
  return fetch("https://api.github.com/repos/" + REPO + "/contents/" + path, Object.assign({
    headers: {
      Authorization: "Bearer " + TOKEN,
      Accept: "application/vnd.github+json",
      "User-Agent": "bytmaryam-reviews"
    },
    cache: "no-store"
  }, opts || {}));
}
function b64encode(str) {
  return Buffer.from(str, "utf8").toString("base64");
}
function b64decode(str) {
  return Buffer.from(String(str || "").replace(/\n/g, ""), "base64").toString("utf8");
}
async function readFile() {
  const r = await gh(FILE + "?ref=main&t=" + Date.now());
  if (!r.ok) return { sha: null, data: { reviews: [] } };
  const j = await r.json();
  let data = { reviews: [] };
  try { data = JSON.parse(b64decode(j.content)); } catch (e) {}
  if (!data || !Array.isArray(data.reviews)) data = { reviews: [] };
  return { sha: j.sha, data: data };
}
async function writeFile(data, sha, message) {
  const body = { message: message, content: b64encode(JSON.stringify(data, null, 1)), branch: "main" };
  if (sha) body.sha = sha;
  return gh(FILE, { method: "PUT", body: JSON.stringify(body) });
}

function clean(s, max) {
  return String(s == null ? "" : s)
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter(function (t) { return now - t < WINDOW_MS; });
  if (arr.length >= PER_WINDOW) { hits.set(ip, arr); return true; }
  if (arr.length && now - arr[arr.length - 1] < MIN_GAP_MS) { hits.set(ip, arr); return true; }
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return false;
}
function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0, chunks = [];
    req.on("data", function (c) {
      size += c.length;
      if (size > limit) { reject(new Error("too_large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", function () { resolve(Buffer.concat(chunks).toString("utf8")); });
    req.on("error", reject);
  });
}

const server = http.createServer(async function (req, res) {
  const origin = corsOrigin(req);
  const url = (req.url || "/").split("?")[0];

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": origin || "https://bytmaryam.onrender.com",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin"
    });
    return res.end();
  }
  if (req.method === "GET" && (url === "/" || url === "/health")) {
    return send(res, 200, { ok: true, service: "bytmaryam-reviews" }, origin);
  }
  if (req.method !== "POST" || url !== "/reviews") {
    return send(res, 404, { ok: false, error: "not_found" }, origin);
  }
  if (req.headers.origin && !origin) {
    return send(res, 403, { ok: false, error: "origin" }, "");
  }

  let payload;
  try {
    payload = JSON.parse(await readBody(req, 8000));
  } catch (e) {
    return send(res, 400, { ok: false, error: "bad_request" }, origin);
  }

  if (payload.hp) return send(res, 200, { ok: true }, origin);
  const shown = Number(payload.t) || 0;
  const age = Date.now() - shown;
  if (!shown || age < 2500 || age > 6 * 3600 * 1000) {
    return send(res, 400, { ok: false, error: "timing" }, origin);
  }

  const name = clean(payload.name, 40);
  const text = clean(payload.text, 500);
  let rating = parseInt(payload.rating, 10);
  if (!(rating >= 1 && rating <= 5)) rating = 0;

  if (name.length < 2) return send(res, 400, { ok: false, error: "name" }, origin);
  if (text.length < 3) return send(res, 400, { ok: false, error: "text" }, origin);
  if (/https?:\/\/|www\.|\.com|\.net|\.org|\.info|t\.me|wa\.me/i.test(name + " " + text)) {
    return send(res, 400, { ok: false, error: "links" }, origin);
  }

  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  if (rateLimited(ip)) return send(res, 429, { ok: false, error: "rate" }, origin);

  const review = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    name: name,
    text: text,
    rating: rating,
    ts: new Date().toISOString()
  };

  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const cur = await readFile();
      if (cur.data.reviews.length >= MAX_REVIEWS) {
        return send(res, 429, { ok: false, error: "full" }, origin);
      }
      cur.data.reviews.unshift(review);
      const w = await writeFile(cur.data, cur.sha, "review from " + name);
      if (w.ok) return send(res, 200, { ok: true, review: review }, origin);
      if (w.status !== 409 && w.status !== 422) break;
    }
    return send(res, 502, { ok: false, error: "store" }, origin);
  } catch (e) {
    return send(res, 502, { ok: false, error: "store" }, origin);
  }
});

const port = process.env.PORT || 10000;
server.listen(port, function () {
  console.log("reviews api listening on " + port);
});
