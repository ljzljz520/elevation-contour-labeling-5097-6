/*!
 * 等值线标高引擎（零依赖，浏览器 <script> 与 Node require 共用）
 *
 * 拓扑规则（与 src/independent_trace.py 同一规范，两套独立实现）：
 *  1. 单元内四条边按线性插值求交点；阈值恰过格点时交点规范到“格点顶点键”，
 *     使四个相邻瓦片共享同一等高顶点（跨瓦片同高顶点只归一条线）。
 *  2. 四交点的对角鞍单元，按连续双线性标量面的鞍心标高 B* 决定接线：
 *     t < B* 绕两个低角接线；t > B* 绕两个高角接线；t == B* 过鞍心成十字。
 *  3. 零值格点统一按“高侧”(h >= t) 归号，避免阈值过点时的连线歧义。
 *  4. 所有单元线段汇入全局顶点图后追踪为环/线；度 4 鞍点按对顶方向配对。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.Contour = factory();
  }
})(typeof self !== "undefined" ? self : (typeof globalThis !== "undefined" ? globalThis : this),
function () {
  "use strict";

  var EPS = 1e-9;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function round9(v) { return Math.round(v * 1e9) / 1e9; }

  // -------------------------------------------------------------------------
  // 标高分级
  // -------------------------------------------------------------------------

  function gridMinMax(sample) {
    var lo = Infinity, hi = -Infinity;
    for (var j = 0; j < sample.ny; j++) {
      var row = sample.z[j];
      for (var i = 0; i < sample.nx; i++) {
        if (row[i] < lo) lo = row[i];
        if (row[i] > hi) hi = row[i];
      }
    }
    return { min: lo, max: hi };
  }

  function levelsFor(sample, interval, origin, explicit) {
    if (explicit && explicit.length) {
      return explicit.slice().sort(function (a, b) { return a - b; }).map(round9);
    }
    interval = interval || sample.defaultInterval || 5;
    origin = (origin === undefined || origin === null) ? (sample.levelOrigin || 0) : origin;
    var mm = gridMinMax(sample);
    var k0 = Math.ceil((mm.min - origin - EPS) / interval);
    var k1 = Math.floor((mm.max - origin + EPS) / interval);
    var out = [];
    for (var k = k0; k <= k1; k++) {
      out.push(round9(origin + k * interval));
    }
    return out;
  }

  function levelMeta(sample, level, interval, origin) {
    interval = interval || sample.defaultInterval || 5;
    origin = (origin === undefined || origin === null) ? (sample.levelOrigin || 0) : origin;
    var k = Math.round((level - origin) / interval);
    var every = sample.majorEvery || 5;
    return { k: k, major: ((k % every) + every) % every === 0 };
  }

  function bilinear(sample, x, y) {
    var fx = x / sample.dx, fy = y / sample.dy;
    var i = clamp(Math.floor(fx), 0, sample.nx - 2);
    var j = clamp(Math.floor(fy), 0, sample.ny - 2);
    var u = clamp(fx - i, 0, 1), v = clamp(fy - j, 0, 1);
    var a = sample.z[j][i], b = sample.z[j][i + 1];
    var c = sample.z[j + 1][i + 1], d = sample.z[j + 1][i];
    return (1 - u) * (1 - v) * a + u * (1 - v) * b + u * v * c + (1 - u) * v * d;
  }

  // -------------------------------------------------------------------------
  // 单元几何 / 鞍点判定
  // -------------------------------------------------------------------------

  function cellCorners(sample, i, j) {
    var xs = sample.xs, ys = sample.ys, z = sample.z;
    return {
      A: { i: i,     j: j,     x: xs[i],     y: ys[j],     h: z[j][i] },
      B: { i: i + 1, j: j,     x: xs[i + 1], y: ys[j],     h: z[j][i + 1] },
      C: { i: i + 1, j: j + 1, x: xs[i + 1], y: ys[j + 1], h: z[j + 1][i + 1] },
      D: { i: i,     j: j + 1, x: xs[i],     y: ys[j + 1], h: z[j + 1][i] }
    };
  }

  // 双线性鞍心标高与坐标（B = a + Au + Cv + Duv）
  function bilinearSaddle(c) {
    var a = c.A.h, b = c.B.h, cc = c.C.h, d = c.D.h;
    var A = b - a, C = d - a, D = a - b + cc - d;
    if (Math.abs(D) < 1e-12) return null;
    var u = -C / D, v = -A / D;
    if (u < -EPS || u > 1 + EPS || v < -EPS || v > 1 + EPS) return null;
    u = clamp(u, 0, 1); v = clamp(v, 0, 1);
    var bs = a - (A * C) / D; // 驻点处 B* = a - A*C/D
    var x = c.A.x + u * (c.B.x - c.A.x);
    var y = c.A.y + v * (c.D.y - c.A.y);
    return { u: u, v: v, level: bs, x: x, y: y };
  }

  function isHigh(h, t) { return h >= t - 1e-12; }

  // 一条网格边在阈值 t 上的交点描述；无交点返回 null。
  // edge 描述：{kind:'h'|'v', i, j(行/列), p1:{x,y,h,ni,nj}, p2:...}
  function edgeCrossing(edge, t) {
    var p1 = edge.p1, p2 = edge.p2;
    var s1 = isHigh(p1.h, t), s2 = isHigh(p2.h, t);
    if (s1 === s2) return null;
    var vid, x, y;
    if (Math.abs(p1.h - t) <= EPS) {
      vid = "n" + p1.j + "_" + p1.i; x = p1.x; y = p1.y;
    } else if (Math.abs(p2.h - t) <= EPS) {
      vid = "n" + p2.j + "_" + p2.i; x = p2.x; y = p2.y;
    } else {
      var u = (t - p1.h) / (p2.h - p1.h);
      u = clamp(u, 0, 1);
      x = p1.x + u * (p2.x - p1.x);
      y = p1.y + u * (p2.y - p1.y);
      if (u <= EPS) { vid = "n" + p1.j + "_" + p1.i; x = p1.x; y = p1.y; }
      else if (u >= 1 - EPS) { vid = "n" + p2.j + "_" + p2.i; x = p2.x; y = p2.y; }
      else { vid = edge.kind + edge.j + "_" + edge.i; }
    }
    return { vid: vid, x: x, y: y, edge: edge.kind + edge.j + "_" + edge.i,
             atNode: vid[0] === "n" };
  }

  function cellEdges(sample, i, j, c) {
    // 南 AB（水平，行 j，左索引 i）；东 BC（竖直，列 i+1，下索引 j）；
    // 北 CD（水平，行 j+1，左索引 i）；西 DA（竖直，列 i，下索引 j）。
    return [
      { kind: "h", j: j,     i: i,     p1: c.A, p2: c.B },
      { kind: "v", j: j,     i: i + 1, p1: c.B, p2: c.C },
      { kind: "h", j: j + 1, i: i,     p1: c.D, p2: c.C },
      { kind: "v", j: j,     i: i,     p1: c.A, p2: c.D }
    ];
  }

  // 单元在某阈值下的完整拓扑信息（供界面检查器与引擎共用）
  function cellTopology(sample, i, j, t) {
    var c = cellCorners(sample, i, j);
    var edges = cellEdges(sample, i, j, c);
    var crosses = edges.map(function (e) { return edgeCrossing(e, t); });
    var slots = crosses.filter(Boolean);
    var signs = [isHigh(c.A.h, t), isHigh(c.B.h, t), isHigh(c.C.h, t), isHigh(c.D.h, t)];
    var checker = signs[0] === signs[2] && signs[1] === signs[3] && signs[0] !== signs[1];
    var sad = bilinearSaddle(c);
    var pairing = null, switchLevel = sad ? sad.level : null;
    if (slots.length === 4 && checker && sad) {
      if (Math.abs(t - sad.level) <= 1e-7) pairing = "cross";
      else pairing = t < sad.level ? "low" : "high";
    }
    return {
      i: i, j: j, t: t, corners: c, signs: signs,
      crossings: crosses, slots: slots, checkerboard: checker,
      saddle: sad, pairing: pairing
    };
  }

  // -------------------------------------------------------------------------
  // 单级等值线提取（线段图 + 追踪）
  // opts: { pairingOverrides: { "i_j": "low"|"high" } }
  // -------------------------------------------------------------------------

  function extractLevel(sample, t, opts) {
    opts = opts || {};
    var vertices = {}; // vid -> {x,y}
    var segments = []; // {a:vid,b:vid,x1,y1,x2,y2,cell:[i,j]}
    var cellReports = [];

    function addVertex(cr) {
      if (!vertices[cr.vid]) vertices[cr.vid] = { x: cr.x, y: cr.y };
      return cr.vid;
    }
    function addSegment(cr1, cr2, cell) {
      var va = addVertex(cr1), vb = addVertex(cr2);
      if (va === vb) return;
      segments.push({ a: va, b: vb,
        x1: vertices[va].x, y1: vertices[va].y,
        x2: vertices[vb].x, y2: vertices[vb].y,
        cell: cell });
    }

    for (var j = 0; j < sample.ny - 1; j++) {
      for (var i = 0; i < sample.nx - 1; i++) {
        var topo = cellTopology(sample, i, j, t);
        var slots = topo.slots;
        var key = i + "_" + j;
        var override = opts.pairingOverrides && opts.pairingOverrides[key];

        if (slots.length === 2) {
          addSegment(slots[0], slots[1], [i, j]);
        } else if (slots.length === 4 && topo.checkerboard && topo.saddle) {
          var mode = override || topo.pairing;
          var cr = slots; // 顺序：AB(南), BC(东), CD(北), DA(西)
          if (mode === "cross" || (!override && Math.abs(t - topo.saddle.level) <= 1e-7)) {
            var sv = { vid: "saddle_" + key, x: topo.saddle.x, y: topo.saddle.y };
            vertices[sv.vid] = { x: sv.x, y: sv.y };
            for (var q = 0; q < 4; q++) addSegment(cr[q], sv, [i, j]);
          } else if (mode === "low") {
            // 绕两个低角：B(SE) 邻接 AB,BC；D(NW) 邻接 CD,DA
            addSegment(cr[0], cr[1], [i, j]);
            addSegment(cr[2], cr[3], [i, j]);
          } else {
            // high：绕两个高角：A(SW) 邻接 DA,AB（即 cr[3],cr[0]）；
            // C(NE) 邻接 BC,CD（cr[1],cr[2]）
            addSegment(cr[3], cr[0], [i, j]);
            addSegment(cr[1], cr[2], [i, j]);
          }
        }
        if (opts.includeCells) cellReports.push(topo);
      }
    }

    var lines = traceGraph(vertices, segments);
    var graphStats = graphStatistics(sample, vertices, segments);
    return {
      level: t,
      vertices: vertices,
      segments: segments,
      lines: lines.lines,
      closedCount: lines.closedCount,
      openCount: lines.openCount,
      stats: graphStats
    };
  }

  // 角度配对追踪：度 4 顶点按“最直通过”配对
  function traceGraph(vertices, segments) {
    var adj = {};
    segments.forEach(function (s, idx) {
      s.idx = idx;
      (adj[s.a] = adj[s.a] || []).push({ seg: idx, other: s.b });
      (adj[s.b] = adj[s.b] || []).push({ seg: idx, other: s.a });
    });
    var used = new Array(segments.length).fill(false);
    var lines = [];

    function coord(vid) { return vertices[vid]; }

    function walk(startVid, firstSegIdx) {
      var pts = [coord(startVid)];
      var cur = startVid, segIdx = firstSegIdx, prevPt = null;
      var closed = false;
      while (true) {
        used[segIdx] = true;
        var s = segments[segIdx];
        var nextVid = s.a === cur ? s.b : s.a;
        pts.push(coord(nextVid));
        var arrive = { from: pts[pts.length - 2], to: pts[pts.length - 1] };
        prevPt = arrive.from;
        cur = nextVid;
        if (cur === startVid && usedEveryIncident(cur, segIdx)) { closed = true; break; }
        var options = (adj[cur] || []).filter(function (e) { return !used[e.seg]; });
        if (!options.length) break;
        var chosen;
        if (options.length === 1) {
          chosen = options[0];
        } else {
          // 度 4（鞍点）：选与到达方向最同向（最直）的出边
          var din = norm(coord(cur).x - prevPt.x, coord(cur).y - prevPt.y);
          var best = -2, bestE = options[0];
          options.forEach(function (e) {
            var p = coord(e.other);
            var dout = norm(p.x - coord(cur).x, p.y - coord(cur).y);
            var dot = din.x * dout.x + din.y * dout.y;
            if (dot > best) { best = dot; bestE = e; }
          });
          chosen = bestE;
        }
        segIdx = chosen.seg;
      }
      return { points: pts.map(function (p) { return [p.x, p.y]; }),
               closed: closed, length: polyLength(pts) };
    }
    function usedEveryIncident(vid, justUsed) {
      var es = adj[vid] || [];
      return es.every(function (e) { return used[e.seg]; });
    }

    // 先从度 1 端点（多为边框交点）出发
    Object.keys(adj).forEach(function (vid) {
      if (adj[vid].length === 1 && !used[adj[vid][0].seg]) {
        lines.push(walk(vid, adj[vid][0].seg));
      }
    });
    // 剩余的是闭合环
    for (var k = 0; k < segments.length; k++) {
      if (!used[k]) {
        var s0 = segments[k];
        lines.push(walk(s0.a, k));
      }
    }
    var closedCount = lines.filter(function (l) { return l.closed; }).length;
    return { lines: lines, closedCount: closedCount, openCount: lines.length - closedCount };
  }

  function norm(x, y) {
    var l = Math.hypot(x, y) || 1;
    return { x: x / l, y: y / l };
  }

  function polyLength(pts) {
    var L = 0;
    for (var k = 1; k < pts.length; k++) L += Math.hypot(pts[k].x - pts[k - 1].x, pts[k].y - pts[k - 1].y);
    return L;
  }

  function graphStatistics(sample, vertices, segments) {
    var deg = {};
    segments.forEach(function (s) {
      deg[s.a] = (deg[s.a] || 0) + 1;
      deg[s.b] = (deg[s.b] || 0) + 1;
    });
    var internalDangling = 0, borderEndpoints = 0, degree4 = [];
    var nx = sample.nx, ny = sample.ny;
    Object.keys(deg).forEach(function (vid) {
      var p = vertices[vid];
      var onBorder = p.x <= sample.xs[0] + EPS || p.x >= sample.xs[nx - 1] - EPS ||
                     p.y <= sample.ys[0] + EPS || p.y >= sample.ys[ny - 1] - EPS;
      if (deg[vid] === 1) {
        if (onBorder) borderEndpoints++; else internalDangling++;
      }
      if (deg[vid] === 4) degree4.push({ vid: vid, x: p.x, y: p.y, degree: 4 });
    });
    return {
      vertexCount: Object.keys(vertices).length,
      segmentCount: segments.length,
      borderEndpoints: borderEndpoints,
      internalDanglingEndpoints: internalDangling,
      degree4Vertices: degree4
    };
  }

  // -------------------------------------------------------------------------
  // 整幅逐级提取
  // -------------------------------------------------------------------------

  function extractContours(sample, opts) {
    opts = opts || {};
    var interval = opts.interval || sample.defaultInterval || 5;
    var origin = opts.origin !== undefined ? opts.origin : sample.levelOrigin;
    var levels = opts.levels || levelsFor(sample, interval, origin, opts.explicitLevels);
    var perLevel = levels.map(function (t) {
      var r = extractLevel(sample, t, opts);
      var meta = levelMeta(sample, t, interval, origin);
      r.major = meta.major; r.k = meta.k;
      r.labels = placeLabels(r.lines, t, meta.major, opts);
      return r;
    });
    return {
      sampleId: sample.id, interval: interval, origin: origin,
      majorEvery: sample.majorEvery || 5, levels: perLevel
    };
  }

  // 注记布点：每条线取弧长中点附近、切线平稳处；长线可多点
  function placeLabels(lines, level, major, opts) {
    opts = opts || {};
    var minLen = opts.minLabelLength || (major ? 2.2 : 3.2);
    var out = [];
    lines.forEach(function (ln) {
      if (ln.length < minLen || ln.points.length < 2) return;
      var pts = ln.points;
      var targets = ln.length > 14 ? [0.3, 0.7] : [0.5];
      targets.forEach(function (frac) {
        var hit = pointAtArc(pts, ln.length * frac);
        if (!hit) return;
        var a = pointAtArc(pts, Math.max(0, ln.length * frac - 0.6));
        var b = pointAtArc(pts, Math.min(ln.length, ln.length * frac + 0.6));
        var ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
        if (ang > Math.PI / 2) ang -= Math.PI;
        if (ang < -Math.PI / 2) ang += Math.PI;
        out.push({ x: hit[0], y: hit[1], angle: ang, level: level, major: major,
                   closed: ln.closed, lineLength: ln.length });
      });
    });
    return out;
  }

  function pointAtArc(pts, dist) {
    var acc = 0;
    for (var k = 1; k < pts.length; k++) {
      var seg = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      if (acc + seg >= dist) {
        var u = seg === 0 ? 0 : (dist - acc) / seg;
        return [pts[k - 1][0] + u * (pts[k][0] - pts[k - 1][0]),
                pts[k - 1][1] + u * (pts[k][1] - pts[k - 1][1])];
      }
      acc += seg;
    }
    return pts[pts.length - 1].slice();
  }

  // -------------------------------------------------------------------------
  // 纵断采样
  // -------------------------------------------------------------------------

  function sampleProfile(sample, line, step) {
    step = step || 0.4;
    var pts = line.points;
    var cum = [0];
    var total = 0;
    var segs = [];
    for (var k = 1; k < pts.length; k++) {
      var L = Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
      segs.push(L); total += L; cum.push(total);
    }
    var xs = [], ys = [], ds = [];
    var n = Math.max(2, Math.ceil(total / step));
    for (var s = 0; s <= n; s++) {
      var d = total * s / n;
      var segIdx = 0, acc = 0;
      while (segIdx < segs.length - 1 && acc + segs[segIdx] < d) { acc += segs[segIdx]; segIdx++; }
      var u = segs[segIdx] === 0 ? 0 : clamp((d - acc) / segs[segIdx], 0, 1);
      var p0 = pts[segIdx], p1 = pts[segIdx + 1];
      var x = p0[0] + u * (p1[0] - p0[0]), y = p0[1] + u * (p1[1] - p0[1]);
      ds.push(d); xs.push(x); ys.push(y);
    }
    var elev = xs.map(function (x, k2) { return bilinear(sample, x, ys[k2]); });
    var markers = (line.markers || []).map(function (m) {
      var md = markerDistance(pts, m.xy || findWaypoint(pts, m.at));
      return { label: m.label, dist: md, elev: bilinear(sample, m.xy ? m.xy[0] : m.at, m.xy ? m.xy[1] : 10) };
    });
    return { dist: ds, x: xs, y: ys, elev: elev, total: total, markers: markers };
  }

  function findWaypoint(pts, x) {
    for (var k = 0; k < pts.length; k++) if (Math.abs(pts[k][0] - x) < 0.01) return pts[k];
    return pts[0];
  }

  function markerDistance(pts, xy) {
    var d = 0;
    for (var k = 1; k < pts.length; k++) {
      var a = pts[k - 1], b = pts[k];
      var L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      var proj = ((xy[0] - a[0]) * (b[0] - a[0]) + (xy[1] - a[1]) * (b[1] - a[1])) / (L * L || 1);
      if (proj >= 0 && proj <= 1) return d + proj * L;
      d += L;
    }
    return d;
  }

  // -------------------------------------------------------------------------
  // 积水 / 溢流（节点栅格，4 邻接，最小-最大路径 + 给定水位 BFS）
  // -------------------------------------------------------------------------

  function floodSpill(sample, seed, targets) {
    var nx = sample.nx, ny = sample.ny, z = sample.z;
    function costTo(tgt) {
      var si = seed[0], sj = seed[1], ti = tgt[0], tj = tgt[1];
      var dist = {};
      var startKey = si + "_" + sj;
      dist[startKey] = z[sj][si];
      var heap = [[z[sj][si], si, sj]];
      function push(item) {
        heap.push(item);
        var k = heap.length - 1;
        while (k > 0) {
          var p = (k - 1) >> 1;
          if (heap[p][0] <= heap[k][0]) break;
          var tmp = heap[p]; heap[p] = heap[k]; heap[k] = tmp; k = p;
        }
      }
      function pop() {
        var top = heap[0], last = heap.pop();
        if (heap.length) {
          heap[0] = last;
          var k = 0;
          while (true) {
            var l = 2 * k + 1, r = l + 1, m = k;
            if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
            if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
            if (m === k) break;
            var tmp = heap[m]; heap[m] = heap[k]; heap[k] = tmp; k = m;
          }
        }
        return top;
      }
      var prev = {};
      while (heap.length) {
        var cur = pop(), c = cur[0], i = cur[1], j = cur[2];
        var key = i + "_" + j;
        if (c > (dist[key] || Infinity) + 1e-12) continue;
        if (i === ti && j === tj) break;
        var nbrs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (var n = 0; n < 4; n++) {
          var ni = i + nbrs[n][0], nj = j + nbrs[n][1];
          if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
          var nc = Math.max(c, z[nj][ni]);
          var nk = ni + "_" + nj;
          if (nc < (dist[nk] || Infinity) - 1e-12) {
            dist[nk] = nc; prev[nk] = key; push([nc, ni, nj]);
          }
        }
      }
      var tkey = ti + "_" + tj;
      var path = [];
      var walk = tkey;
      while (walk) {
        var parts = walk.split("_");
        path.push([+parts[0], +parts[1], z[+parts[1]][+parts[0]]]);
        if (walk === startKey) break;
        walk = prev[walk];
      }
      return { cost: dist[tkey], path: path.reverse() };
    }
    var out = {};
    Object.keys(targets).forEach(function (name) {
      var r = costTo(targets[name]);
      out[name] = { spillLevel: round9(r.cost), path: r.path };
    });
    return out;
  }

  function floodAtLevel(sample, level, seed) {
    var nx = sample.nx, ny = sample.ny, z = sample.z;
    var seen = {};
    var stack = [seed];
    seen[seed[0] + "_" + seed[1]] = true;
    var wet = [];
    while (stack.length) {
      var node = stack.pop(), i = node[0], j = node[1];
      wet.push([i, j, z[j][i]]);
      var nbrs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      for (var n = 0; n < 4; n++) {
        var ni = i + nbrs[n][0], nj = j + nbrs[n][1];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= ny) continue;
        var k = ni + "_" + nj;
        if (!seen[k] && z[nj][ni] <= level + 1e-9) {
          seen[k] = true; stack.push([ni, nj]);
        }
      }
    }
    return { level: level, wet: wet, count: wet.length };
  }

  // -------------------------------------------------------------------------
  // 样例工作副本与单点修改 / 鞍点微扰
  // -------------------------------------------------------------------------

  function cloneSample(sample) {
    return JSON.parse(JSON.stringify(sample));
  }

  function modifyNode(sample, i, j, delta) {
    var s = cloneSample(sample);
    s.z[j][i] = round9(s.z[j][i] + delta);
    s._mutation = { i: i, j: j, delta: delta,
      before: round9(sample.z[j][i]), after: s.z[j][i] };
    return s;
  }

  // -------------------------------------------------------------------------
  // 两次逐级运行的逐项比较
  // -------------------------------------------------------------------------

  function signatureLines(result) {
    return {
      sampleId: result.sampleId,
      interval: result.interval, origin: result.origin,
      levels: result.levels.map(function (lv) {
        return {
          level: lv.level, major: lv.major,
          segmentCount: lv.segments.length,
          lineCount: lv.lines.length,
          closedCount: lv.closedCount,
          openCount: lv.openCount,
          lines: lv.lines.map(function (ln) { return ln.points; })
        };
      })
    };
  }

  function maxDeviation(a, b) {
    // 两条折线（点数可不同）的采样近似最大偏差：取较长线顶点到另一折线的最近距离
    var worst = 0;
    function pointSegDist(p, q1, q2) {
      var vx = q2[0] - q1[0], vy = q2[1] - q1[1];
      var L2 = vx * vx + vy * vy;
      var u = L2 ? clamp(((p[0] - q1[0]) * vx + (p[1] - q1[1]) * vy) / L2, 0, 1) : 0;
      var x = q1[0] + u * vx, y = q1[1] + u * vy;
      return Math.hypot(p[0] - x, p[1] - y);
    }
    function distToPoly(p, poly) {
      var best = Infinity;
      for (var k = 1; k < poly.length; k++) best = Math.min(best, pointSegDist(p, poly[k - 1], poly[k]));
      return best;
    }
    a.forEach(function (p) { worst = Math.max(worst, distToPoly(p, b)); });
    b.forEach(function (p) { worst = Math.max(worst, distToPoly(p, a)); });
    return worst;
  }

  // 两次逐级运行的逐项比较（入参均为 signatureLines 产物）
  function compareLevelSets(expectedSig, actualSig, tol) {
    tol = tol === undefined ? 1e-6 : tol;
    var expMap = {};
    expectedSig.levels.forEach(function (e) { expMap[round9(e.level)] = e; });
    return actualSig.levels.map(function (a) {
      var e = expMap[round9(a.level)];
      if (!e) return { level: a.level, status: "missing_expected" };
      var matchedLines = 0, maxDev = 0, used = {};
      e.lines.forEach(function (el) {
        var best = -1, bestDev = Infinity;
        a.lines.forEach(function (al, idx) {
          if (used[idx]) return;
          var dev = maxDeviation(el, al);
          if (dev < bestDev) { bestDev = dev; best = idx; }
        });
        if (best >= 0 && bestDev <= Math.max(tol, 0.02 * (el.length || 1))) {
          used[best] = true; matchedLines++; maxDev = Math.max(maxDev, bestDev);
        }
      });
      var countOk = e.segmentCount === a.segmentCount;
      var topoOk = e.lineCount === a.lineCount && e.closedCount === a.closedCount;
      var geomOk = matchedLines === e.lines.length && maxDev <= tol + 1e-6;
      return {
        level: a.level, major: a.major,
        status: (countOk && topoOk && geomOk) ? "match" : "mismatch",
        expectedSegments: e.segmentCount, actualSegments: a.segmentCount,
        expectedLines: e.lineCount, actualLines: a.lineCount,
        expectedClosed: e.closedCount, actualClosed: a.closedCount,
        matchedLines: matchedLines, totalExpectedLines: e.lines.length,
        maxDev: round9(maxDev)
      };
    });
  }

  // 与 Python 独立推导导出的 expected 结构比较（segments 原子对照）
  function compareExpected(expectedDoc, actualResult, tol) {
    tol = tol === undefined ? 1e-6 : tol;
    var expSamples = expectedDoc.samples || {};
    var exp = expSamples[actualResult.sampleId];
    if (!exp) return [{ sampleId: actualResult.sampleId, status: "no_expected" }];
    var expLevels = {};
    exp.levels.forEach(function (e) { expLevels[round9(e.level)] = e; });
    return actualResult.levels.map(function (a) {
      var e = expLevels[round9(a.level)];
      if (!e) return { level: a.level, status: "missing_expected" };
      // 线段端点多重集对照（坐标四舍五入到 6 位）
      var expSegs = (e.segments || []).map(function (s) {
        return [r6(s[0]), r6(s[1]), r6(s[2]), r6(s[3])].sort();
      });
      var actSegs = a.segments.map(function (s) {
        return [r6(s.x1), r6(s.y1), r6(s.x2), r6(s.y2)].sort();
      });
      var missing = 0, extra = 0, maxDev = 0;
      var pool = expSegs.slice();
      actSegs.forEach(function (as) {
        var bi = -1, bd = Infinity;
        pool.forEach(function (es, idx) {
          var d = Math.max(Math.hypot(as[0] - es[0], as[1] - es[1]),
                           Math.hypot(as[2] - es[2], as[3] - es[3]));
          if (d < bd) { bd = d; bi = idx; }
        });
        if (bi >= 0 && bd <= 1e-5) { pool.splice(bi, 1); maxDev = Math.max(maxDev, bd); }
        else extra++;
      });
      missing = pool.length;
      var lineOk = e.lineCount === a.lines.length;
      var closedOk = e.closedCount === a.closedCount;
      var ok = missing === 0 && extra === 0 && lineOk && closedOk;
      return {
        level: a.level, major: a.major, status: ok ? "match" : "mismatch",
        expectedSegments: expSegs.length, actualSegments: actSegs.length,
        missing: missing, extra: extra, maxDev: maxDev,
        expectedLines: e.lineCount, actualLines: a.lines.length,
        expectedClosed: e.closedCount, actualClosed: a.closedCount
      };
    });
  }

  function r6(v) { return Math.round(v * 1e6) / 1e6; }

  return {
    EPS: EPS,
    gridMinMax: gridMinMax,
    levelsFor: levelsFor,
    levelMeta: levelMeta,
    bilinear: bilinear,
    cellCorners: cellCorners,
    bilinearSaddle: bilinearSaddle,
    cellTopology: cellTopology,
    edgeCrossing: edgeCrossing,
    extractLevel: extractLevel,
    extractContours: extractContours,
    traceGraph: traceGraph,
    placeLabels: placeLabels,
    sampleProfile: sampleProfile,
    floodSpill: floodSpill,
    floodAtLevel: floodAtLevel,
    cloneSample: cloneSample,
    modifyNode: modifyNode,
    signatureLines: signatureLines,
    compareLevelSets: compareLevelSets,
    compareExpected: compareExpected,
    maxDeviation: maxDeviation
  };
});
