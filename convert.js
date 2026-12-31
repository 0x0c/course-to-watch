// GPXの点の一覧を、時計のコースデータに変換する。tools/gpx2course.pyと同じ形式(版3)で、
// 同じ点からは同じバイト列ができる(phone-page/convert.test.mjsで確かめる)。
(function (root) {
  "use strict";
  const WORLD = 256 * 2 ** 19, CHUNK = 64, MAX_CHUNKS = 200, MAX_STEP = 8192;
  const SAME_ROAD = 20, SETTLE = 60, REVERSED = 1, JOINED = 2;
  // 時計へ渡す文字数の上限。超えるときは線を簡略にする。
  const MAX_TEXT = 4000;

  const project = ([lat, lon]) => {
    const s = Math.sin(lat * Math.PI / 180);
    return [(lon + 180) / 360 * WORLD, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD];
  };
  const metresPerPixel = (y) => 40075016.7 / WORLD / Math.cosh(Math.PI * (1 - 2 * y / WORLD));
  // ちょうど半分は偶数へ。Pythonのroundに合わせる。
  const round = (v) => (Math.abs(v % 1) === 0.5 ? 2 * Math.round(v / 2) : Math.round(v));
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  function distance(p, a, b) {
    const vx = b[0] - a[0], vy = b[1] - a[1], q = vx * vx + vy * vy;
    const t = q === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / q));
    return Math.hypot(p[0] - a[0] - t * vx, p[1] - a[1] - t * vy);
  }

  // Ramer-Douglas-Peucker。
  function simplify(points, tolerance) {
    const keep = new Uint8Array(points.length), stack = [[0, points.length - 1]];
    keep[0] = keep[points.length - 1] = 1;
    while (stack.length) {
      const [i, j] = stack.pop();
      let worst = tolerance, at = -1;
      for (let k = i + 1; k < j; k++) {
        const d = distance(points[k], points[i], points[j]);
        if (d > worst) { worst = d; at = k; }
      }
      if (at >= 0) { keep[at] = 1; stack.push([i, at], [at, j]); }
    }
    return points.filter((_, i) => keep[i]);
  }

  // 長い区間を、同じ線の上で分ける。
  function splitLong(points) {
    const out = [points[0]];
    for (let k = 1; k < points.length; k++) {
      const a = points[k - 1], b = points[k];
      const parts = Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / MAX_STEP);
      for (let i = 1; i < parts; i++) {
        out.push([round(a[0] + (b[0] - a[0]) * i / parts), round(a[1] + (b[1] - a[1]) * i / parts)]);
      }
      out.push(b);
    }
    return out;
  }

  // 区間ごとの[基準, 向き]。考え方はgpx2course.pyのanchorsを参照。
  function anchors(points, perPixel) {
    const near = SAME_ROAD / perPixel, step = 10 / perPixel, cells = new Map(), out = [];
    let now = 0, sign = 1, apart = 0;
    for (let k = 1; k < points.length; k++) {
      const a = points[k - 1], b = points[k], length = dist(a, b);
      const ux = (b[0] - a[0]) / length, uy = (b[1] - a[1]) / length;
      const count = Math.max(1, Math.ceil(length / step)), samples = [], ahead = [], back = [];
      for (let i = 0; i < count; i++) {
        const walked = (i + 0.5) / count * length, x = a[0] + ux * walked, y = a[1] + uy * walked;
        const cx = Math.floor(x / near), cy = Math.floor(y / near);
        let best = near, found = null;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
          for (const [px, py, pux, puy, anchor, way] of cells.get(`${cx + dx},${cy + dy}`) || []) {
            const along = ux * pux + uy * puy, d = Math.hypot(px - x, py - y);
            if (Math.abs(along) > 0.8 && d < best) {
              best = d;
              found = [anchor + way * ((x - px) * pux + (y - py) * puy), along > 0 ? way : -way];
            }
          }
        }
        if (found) (found[1] > 0 ? ahead : back).push(found[0] - found[1] * walked);
        samples.push([cx, cy, x, y, walked]);
      }
      const way = back.length > ahead.length ? -1 : 1, votes = way > 0 ? ahead : back;
      const matched = votes.length * 2 > count;
      const first = matched ? votes.sort((p, q) => p - q)[Math.floor(votes.length / 2)] : now;
      if (matched && (way !== sign || Math.abs(first - now) > near)) {
        apart += length;
        if (apart * perPixel >= SETTLE) { now = first; sign = way; apart = 0; }
      } else if (matched) {
        apart = 0;
      }
      out.push([now, sign]);
      for (const [cx, cy, x, y, walked] of samples) {
        const key = `${cx},${cy}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push([x, y, ux, uy, now + sign * walked, sign]);
      }
      now += sign * length;
    }
    return out;
  }

  function splitChunks(points, marks) {
    const out = [];
    let begin = 0, joined = 0;
    for (let i = 1; i <= marks.length; i++) {
      const [first, sign] = marks[i - 1];
      const jump = i < marks.length && (marks[i][1] !== sign ||
        Math.abs(marks[i][0] - first - sign * dist(points[i - 1], points[i])) > 1);
      if (i === marks.length || jump || i - begin === CHUNK - 1) {
        out.push([begin, i, round(marks[begin][0] * sign), (sign < 0 ? REVERSED : 0) | joined]);
        begin = i;
        joined = jump ? 0 : JOINED;
      }
    }
    return out;
  }

  function encode(points, perPixel) {
    const out = [];
    const int = (value, bytes) => { for (let i = 0; i < bytes; i++) out.push(value >> (8 * i) & 255); };
    const varint = (value) => {
      let v = value >= 0 ? value * 2 : -value * 2 - 1;
      for (; v > 127; v = Math.floor(v / 128)) out.push(v & 127 | 128);
      out.push(v);
    };
    let chunks = splitChunks(points, anchors(points, perPixel));
    if (chunks.length > MAX_CHUNKS) {
      let walked = 0;
      chunks = splitChunks(points, points.slice(1).map((p, i) => {
        const mark = [walked, 1];
        walked += dist(points[i], p);
        return mark;
      }));
    }
    out.push(0x43, 3);
    int(points.length, 2);
    for (const v of [...points[0], ...points[points.length - 1]]) int(v, 4);
    for (const [start, end, anchor, flags] of chunks) {
      const part = points.slice(start, end + 1), xs = part.map((p) => p[0]), ys = part.map((p) => p[1]);
      out.push(part.length);
      const size = out.length;
      int(0, 2);
      for (const v of [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), ...part[0], anchor]) int(v, 4);
      out.push(flags);
      const body = out.length;
      for (let i = 1; i < part.length; i++) {
        varint(part[i][0] - part[i - 1][0]);
        varint(part[i][1] - part[i - 1][1]);
      }
      out[size] = out.length - body & 255;
      out[size + 1] = out.length - body >> 8;
    }
    return Uint8Array.from(out);
  }

  // URLにそのまま置けるbase64。時計が元の文字に戻す。
  const toText = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  // area: [西, 南, 東, 北]。その外を通る長さ(m)。約25 mごとに調べる。
  function outside(gps, lengths, [west, south, east, north]) {
    let sum = 0;
    lengths.forEach((length, k) => {
      const [la, lo] = gps[k], [toLa, toLo] = gps[k + 1], steps = Math.ceil(length / 25);
      for (let i = 0; i < steps; i++) {
        const t = (i + 0.5) / steps, y = la + (toLa - la) * t, x = lo + (toLo - lo) * t;
        if (!(south <= y && y <= north && west <= x && x <= east)) sum += length / steps;
      }
    });
    return sum;
  }

  // gps: [[緯度, 経度], ...]
  function convert(gps, area, maxText = MAX_TEXT) {
    const world = gps.map(project), perPixel = metresPerPixel(world[0][1]);
    const lengths = world.slice(1).map((p, i) => dist(world[i], p) * perPixel);
    for (let tolerance = 2; tolerance < 1000; tolerance *= 1.5) {
      let points = simplify(world, tolerance / perPixel).map((p) => p.map(round));
      points = points.filter((p, i) => i === 0 || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);
      if (points.length < 2) throw new Error("コースが短すぎます。");
      points = splitLong(points);
      if (points.length > maxText) continue;
      const bytes = encode(points, perPixel), text = toText(bytes);
      if (text.length > maxText) continue;
      return { bytes, text, points, tolerance, metres: lengths.reduce((a, b) => a + b, 0),
               outside: outside(gps, lengths, area) };
    }
    throw new Error("コースが長すぎます。");
  }

  // FITファイルの位置の並びとコース名。FITでなければnull。
  // 形は、ファイルの見出し、記録の並び、検査用の2バイト。記録は、形の定義か、定義に沿ったデータ。
  function readFit(buffer) {
    const view = new DataView(buffer), RECORD = 20, COURSE = 31, NONE = 0x7fffffff;
    if (view.byteLength < 14 || view.getUint32(8) !== 0x2e464954) return null; // ".FIT"
    const kinds = [], points = [];
    let at = view.getUint8(0), name = "";
    const end = Math.min(at + view.getUint32(4, true), view.byteLength);
    while (at < end) {
      const head = view.getUint8(at++), short = head & 0x80;
      if (!short && head & 0x40) {
        const little = view.getUint8(at + 1) === 0, kind = { number: view.getUint16(at + 2, little), little, fields: [], size: 0 };
        const add = (count, from) => {
          for (let i = 0; i < count; i++) {
            const id = view.getUint8(from + i * 3), size = view.getUint8(from + i * 3 + 1);
            if (from === at + 5) kind.fields.push({ id, size, offset: kind.size });
            kind.size += size;
          }
          return from + count * 3;
        };
        let next = add(view.getUint8(at + 4), at + 5);
        if (head & 0x20) next = add(view.getUint8(next), next + 1); // 独自の項目は、長さだけ数える
        kinds[head & 15] = kind;
        at = next;
        continue;
      }
      const kind = kinds[short ? (head >> 5) & 3 : head & 15];
      if (!kind || at + kind.size > end) throw new Error("FITファイルが途中で切れているか、壊れています。");
      const field = (id) => kind.fields.find((f) => f.id === id);
      if (kind.number === RECORD && field(0)?.size === 4 && field(1)?.size === 4) {
        const [la, lo] = [0, 1].map((id) => view.getInt32(at + field(id).offset, kind.little));
        if (la !== NONE && lo !== NONE) points.push([la, lo].map((v) => v * 180 / 2 ** 31));
      } else if (kind.number === COURSE && field(5)) {
        const bytes = new Uint8Array(buffer, at + field(5).offset, field(5).size), stop = bytes.indexOf(0);
        name = new TextDecoder().decode(stop < 0 ? bytes : bytes.subarray(0, stop));
      }
      at += kind.size;
    }
    return { name, points, more: false };
  }

  root.Course = { convert, readFit, MAX_TEXT };
})(globalThis);
