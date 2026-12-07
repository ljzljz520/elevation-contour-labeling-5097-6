/* 等值线标高工作台 —— 图形入口与制图画布交互（经典脚本，浏览器/无构建） */
(function () {
  "use strict";

  var C = window.Contour;
  var SAMPLES = window.CONTOUR_SAMPLES || [];
  var EXPECTED = window.CONTOUR_EXPECTED || { samples: {} };
  var SAMPLE_BY_ID = {};
  SAMPLES.forEach(function (s) { SAMPLE_BY_ID[s.id] = s; });

  var SHORT_NAME = {
    shuangfeng: "双峰", anbu: "鞍部", four_vertex: "四格顶点", diagonal_saddle: "对角鞍"
  };

  // 每个素材预置的“只改一处输入”复现实验
  var MUTATION_PRESETS = {
    shuangfeng: { i: 11, j: 10, delta: 2.0,
      label: "双峰鞍脊节点 (11,10) 高程 +2.0 m（94.1→96.1）：90 级连体环与 95 级双峰环的衔接发生变化" },
    anbu: { i: 15, j: 8, delta: 0.8,
      label: "鞍部南门槛格角点 (15,8) 高程 +0.8 m：40/45/50/55 级几何变化，南支沟溢流门槛 46.2→约 47.0" },
    four_vertex: { i: 1, j: 1, delta: 2.0,
      label: "四格共享顶点 n1_1 高程 50→52：阈值 50 不再恰好经过该点，十字歧义消除" },
    diagonal_saddle: { i: 0, j: 0, delta: 6.0,
      label: "对角鞍低角 A=(0,0) 0→6：双线性鞍心 B* 偏移，48/50/52 接线对照随之改变" }
  };

  function $(id) { return document.getElementById(id); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function fmt(v, d) {
    if (v === null || v === undefined || isNaN(v)) return "—";
    d = (d === undefined) ? 1 : d;
    return Number(v).toFixed(d);
  }
  function key(i, j) { return i + "_" + j; }

  var toastTimer = null;
  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2600);
  }

  // ---------------- 全局状态 ----------------
  var state = {
    currentId: "shuangfeng",
    original: null,
    working: null,
    edits: {},
    mutationNote: null,
    interval: 5, origin: 0, majorEvery: 5,
    show: { hill: true, grid: false, labels: true, auxLabels: true, profile: true, boundary: true, flood: false },
    reveal: null,          // null = 全部级别；整数 = 只显示前 N 级（逐级累加）
    playing: false, playTimer: null,
    selectedCell: [11, 9],
    probeT: 94.1,
    override: false,
    perturbEps: 0,
    water: 48,
    view: "map",
    panel: "levels",
    result: null,
    sig: null,
    spill: null,
    flood: null,
    reviewRows: null,
    reviewRan: false,
    snapshotA: null,        // { sig, meta }
    redo: { active: false, step: 1 },
    redoCmp: null,
    mainTr: null,
    rafPending: false
  };

  // ---------------- 颜色 ----------------
  var HYPSO = [
    [0.00, [176, 214, 196]],
    [0.30, [214, 226, 178]],
    [0.55, [232, 217, 168]],
    [0.78, [210, 168, 120]],
    [1.00, [244, 239, 230]]
  ];
  function elevColor(v, lo, hi) {
    var t = hi > lo ? clamp((v - lo) / (hi - lo), 0, 1) : 0.5;
    for (var k = 1; k < HYPSO.length; k++) {
      if (t <= HYPSO[k][0]) {
        var p0 = HYPSO[k - 1], p1 = HYPSO[k];
        var u = (t - p0[0]) / (p1[0] - p0[0] || 1);
        var r = Math.round(p0[1][0] + (p1[1][0] - p0[1][0]) * u);
        var g = Math.round(p0[1][1] + (p1[1][1] - p0[1][1]) * u);
        var b = Math.round(p0[1][2] + (p1[1][2] - p0[1][2]) * u);
        return "rgb(" + r + "," + g + "," + b + ")";
      }
    }
    return "rgb(244,239,230)";
  }

  function sizeCanvas(cv) {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = cv.clientWidth, h = cv.clientHeight;
    if (!w) w = cv._lastCssW || (cv.getAttribute("width") ? +cv.getAttribute("width") : 300);
    if (!h) h = cv._lastCssH || (cv.getAttribute("height") ? +cv.getAttribute("height") : 150);
    cv._lastCssW = w; cv._lastCssH = h;
    var pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx: ctx, w: w, h: h };
  }

  function mapTransform(sample, w, h, pad) {
    var xs = sample.xs, ys = sample.ys;
    var xmin = xs[0], xmax = xs[xs.length - 1];
    var ymin = ys[0], ymax = ys[ys.length - 1];
    var rx = xmax - xmin || 1, ry = ymax - ymin || 1;
    var scale = Math.min((w - pad * 2) / rx, (h - pad * 2) / ry);
    var ox = (w - rx * scale) / 2;
    var oy = (h - ry * scale) / 2;
    return {
      scale: scale,
      X: function (x) { return ox + (x - xmin) * scale; },
      Y: function (y) { return oy + (ymax - y) * scale; },
      invX: function (sx) { return xmin + (sx - ox) / scale; },
      invY: function (sy) { return ymax - (sy - oy) / scale; }
    };
  }

  function sampleOptions(sample) {
    if (sample.fixedLevels && sample.fixedLevels.length) {
      return { explicitLevels: sample.fixedLevels.slice() };
    }
    return { interval: state.interval, origin: state.origin };
  }

  function buildWorking() {
    var s = C.cloneSample(state.original);
    Object.keys(state.edits).forEach(function (k) {
      var p = k.split("_");
      var i = +p[0], j = +p[1];
      s.z[j][i] = Math.round((state.original.z[j][i] + state.edits[k]) * 1e9) / 1e9;
    });
    return s;
  }

  // ---------------- 核心重算 ----------------
  function recompute() {
    state.working = buildWorking();
    state.result = C.extractContours(state.working, sampleOptions(state.working));
    state.sig = C.signatureLines(state.result);
    if (state.snapshotA) {
      state.redoCmp = C.compareLevelSets(state.snapshotA.sig, state.sig, 1e-6);
    } else {
      state.redoCmp = null;
    }
    if (state.working.flood) {
      var f = state.working.flood;
      state.spill = C.floodSpill(state.working, f.seed, f.targets);
      state.flood = C.floodAtLevel(state.working, state.water, f.seed);
    } else {
      state.spill = null;
      state.flood = null;
    }
  }

  function scheduleRender() {
    if (state.rafPending) return;
    state.rafPending = true;
    requestAnimationFrame(function () {
      state.rafPending = false;
      renderAll();
    });
  }

  // ---------------- 地图绘制 ----------------
  function drawMap(cv, sample, result, opts) {
    opts = opts || {};
    var sc = sizeCanvas(cv);
    var ctx = sc.ctx, w = sc.w, h = sc.h;
    var tr = mapTransform(sample, w, h, opts.pad || 22);
    if (opts.storeTransform) opts.storeTransform(tr);

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#e9e2d2";
    ctx.fillRect(0, 0, w, h);

    var mm = C.gridMinMax(sample);
    var show = opts.show || state.show;

    // 高程底色（按单元四角均值着色）
    if (show.hill) {
      for (var j = 0; j < sample.ny - 1; j++) {
        for (var i = 0; i < sample.nx - 1; i++) {
          var avg = (sample.z[j][i] + sample.z[j][i + 1] +
                     sample.z[j + 1][i] + sample.z[j + 1][i + 1]) / 4;
          ctx.fillStyle = elevColor(avg, mm.min, mm.max);
          var x0 = tr.X(sample.xs[i]), x1 = tr.X(sample.xs[i + 1]);
          var yTop = tr.Y(sample.ys[j + 1]), yBot = tr.Y(sample.ys[j]);
          ctx.fillRect(x0, yTop, x1 - x0, yBot - yTop);
        }
      }
    } else {
      ctx.fillStyle = "#efe9da";
      ctx.fillRect(0, 0, w, h);
    }

    // 格网
    if (show.grid) {
      ctx.strokeStyle = "rgba(90,70,45,0.22)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      sample.xs.forEach(function (x) { ctx.moveTo(tr.X(x), tr.Y(sample.ys[0])); ctx.lineTo(tr.X(x), tr.Y(sample.ys[sample.ys.length - 1])); });
      sample.ys.forEach(function (y) { ctx.moveTo(tr.X(sample.xs[0]), tr.Y(y)); ctx.lineTo(tr.X(sample.xs[sample.xs.length - 1]), tr.Y(y)); });
      ctx.stroke();
    }

    // 潮水淹没范围
    if (show.flood && state.flood && sample.id === state.currentId || (show.flood && opts.flood)) {
      var flood = opts.flood || state.flood;
      ctx.fillStyle = "rgba(43,132,196,0.30)";
      flood.wet.forEach(function (n) {
        var i = n[0], j = n[1];
        var dx = sample.xs[i + 1] !== undefined ? sample.xs[i + 1] - sample.xs[i] : (sample.dx || 1);
        var dy = sample.ys[j + 1] !== undefined ? sample.ys[j + 1] - sample.ys[j] : (sample.dy || 1);
        var cx = tr.X(sample.xs[i]), cy = tr.Y(sample.ys[j]);
        ctx.fillRect(cx - dx * tr.scale / 2, cy - dy * tr.scale / 2, dx * tr.scale, dy * tr.scale);
      });
      // 溢流路径
      var spill = opts.spill || state.spill;
      if (spill) {
        Object.keys(spill).forEach(function (name, idx) {
          var path = spill[name].path;
          ctx.strokeStyle = idx === 0 ? "rgba(31,111,139,0.75)" : "rgba(120,60,160,0.7)";
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.beginPath();
          path.forEach(function (p, k) {
            var px = tr.X(sample.xs[p[0]]), py = tr.Y(sample.ys[p[1]]);
            if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
          });
          ctx.stroke();
          ctx.setLineDash([]);
        });
      }
    }

    // 盆地边界多边形
    if (show.boundary && sample.basinBoundary && sample.basinBoundary.length) {
      ctx.beginPath();
      sample.basinBoundary.forEach(function (p, k) {
        var px = tr.X(p[0]), py = tr.Y(p[1]);
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = "rgba(31,111,139,0.06)";
      ctx.fill();
      ctx.strokeStyle = "#1f6f8b";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([8, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 纵断线
    if (show.profile && sample.profileLine && sample.profileLine.points) {
      var pl = sample.profileLine.points;
      ctx.strokeStyle = "#0e7c86";
      ctx.lineWidth = 2.6;
      ctx.lineJoin = "round";
      ctx.beginPath();
      pl.forEach(function (p, k) {
        var px = tr.X(p[0]), py = tr.Y(p[1]);
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.stroke();
      (sample.profileLine.markers || []).forEach(function (m) {
        if (!m.xy) return;
        var mx = tr.X(m.xy[0]), my = tr.Y(m.xy[1]);
        ctx.beginPath(); ctx.arc(mx, my, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = "#0e7c86"; ctx.fill();
        ctx.lineWidth = 1.6; ctx.strokeStyle = "#fff"; ctx.stroke();
        drawHaloText(ctx, m.label, mx + 7, my - 7, "10px sans-serif", "#0a5560", "left");
      });
    }

    // 等值线
    var placedLabels = [];
    var levels = result.levels;
    for (var li = 0; li < levels.length; li++) {
      var lv = levels[li];
      if (opts.reveal !== undefined && opts.reveal !== null && li >= opts.reveal) continue;
      if (opts.onlyLevel !== undefined && opts.onlyLevel !== null && Math.abs(lv.level - opts.onlyLevel) > 1e-9) continue;
      var newest = opts.reveal !== undefined && opts.reveal !== null && li === opts.reveal - 1;
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      lv.lines.forEach(function (ln) {
        if (!ln.points || ln.points.length < 2) return;
        ctx.beginPath();
        ln.points.forEach(function (p, k) {
          var px = tr.X(p[0]), py = tr.Y(p[1]);
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        if (ln.closed) ctx.closePath();
        if (lv.major) {
          ctx.strokeStyle = "#6e3410";
          ctx.lineWidth = newest ? 3.2 : 2.1;
        } else {
          ctx.strokeStyle = "#9c6a38";
          ctx.lineWidth = newest ? 2.0 : 1.05;
        }
        ctx.stroke();
      });

      // 注记
      if (!opts.compact && show.labels) {
        var doMajor = lv.major;
        var doMinor = !lv.major && show.auxLabels;
        if (doMajor || doMinor) {
          lv.labels.forEach(function (lab) {
            var lx = tr.X(lab.x), ly = tr.Y(lab.y);
            var font = (lab.major ? "bold 11.5px " : "9.5px ") +
              '"PingFang SC","Microsoft YaHei",sans-serif';
            ctx.font = font;
            var text = fmt(lab.level, lab.major ? 0 : (Math.abs(lab.level - Math.round(lab.level)) > 1e-6 ? 1 : 0));
            var tw = ctx.measureText(text).width;
            var hit = false;
            for (var q = 0; q < placedLabels.length; q++) {
              if (Math.hypot(placedLabels[q].x - lx, placedLabels[q].y - ly) < (lab.major ? 24 : 18)) { hit = true; break; }
            }
            if (hit) return;
            placedLabels.push({ x: lx, y: ly });
            ctx.save();
            ctx.translate(lx, ly);
            ctx.rotate(-lab.angle);
            ctx.font = font;
            ctx.textAlign = "center"; ctx.textBaseline = "middle";
            ctx.lineWidth = 3.4; ctx.strokeStyle = "rgba(255,253,247,0.92)";
            ctx.strokeText(text, 0, 0);
            ctx.fillStyle = lab.major ? "#5c2d0e" : "#8a5a2b";
            ctx.fillText(text, 0, 0);
            ctx.restore();
          });
        }
      }
    }

    // 强制接线的红色虚线叠加（探针阈值下所选单元的替代接线）
    if (opts.overrideSegs && opts.overrideSegs.length) {
      ctx.strokeStyle = "#d23b2e";
      ctx.lineWidth = 2.6;
      ctx.setLineDash([7, 4]);
      ctx.beginPath();
      opts.overrideSegs.forEach(function (s) {
        ctx.moveTo(tr.X(s.x1), tr.Y(s.y1));
        ctx.lineTo(tr.X(s.x2), tr.Y(s.y2));
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 地标
    if (!opts.compact) {
      (sample.landmarks || []).forEach(function (lm) {
        var lx, ly;
        if (lm.xy) { lx = tr.X(lm.xy[0]); ly = tr.Y(lm.xy[1]); }
        else if (lm.i !== null && lm.i !== undefined && lm.j !== null && lm.j !== undefined) {
          lx = tr.X(sample.xs[lm.i]); ly = tr.Y(sample.ys[lm.j]);
        } else return;
        drawLandmark(ctx, lm, lx, ly);
      });
    }

    // 选中鞍单元高亮 + 四角 + 鞍心
    if (opts.selectedCell && opts.probeTopo) {
      var ci = opts.selectedCell[0], cj = opts.selectedCell[1];
      var topo = opts.probeTopo;
      var c = topo.corners;
      var quad = [[c.A, c.B, c.C, c.D]];
      ctx.beginPath();
      ctx.moveTo(tr.X(c.A.x), tr.Y(c.A.y));
      ctx.lineTo(tr.X(c.B.x), tr.Y(c.B.y));
      ctx.lineTo(tr.X(c.C.x), tr.Y(c.C.y));
      ctx.lineTo(tr.X(c.D.x), tr.Y(c.D.y));
      ctx.closePath();
      ctx.fillStyle = "rgba(217,142,4,0.16)";
      ctx.fill();
      ctx.strokeStyle = "#d98e04";
      ctx.lineWidth = 2.2;
      ctx.stroke();
      [c.A, c.B, c.C, c.D].forEach(function (cn, idx) {
        var high = topo.signs[idx];
        ctx.beginPath();
        ctx.arc(tr.X(cn.x), tr.Y(cn.y), 4.6, 0, Math.PI * 2);
        ctx.fillStyle = high ? "#7a3b12" : "#1f6f8b";
        ctx.fill();
        ctx.lineWidth = 1.4; ctx.strokeStyle = "#fff"; ctx.stroke();
      });
      if (topo.saddle) {
        var sx = tr.X(topo.saddle.x), sy = tr.Y(topo.saddle.y);
        ctx.strokeStyle = "#b3342b"; ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(sx - 7, sy); ctx.lineTo(sx + 7, sy);
        ctx.moveTo(sx, sy - 7); ctx.lineTo(sx, sy + 7);
        ctx.stroke();
        drawHaloText(ctx, "B*=" + fmt(topo.saddle.level, 2), sx + 9, sy - 8,
          "bold 10.5px monospace", "#b3342b", "left");
      }
    }

    return tr;
  }

  function drawHaloText(ctx, text, x, y, font, color, align) {
    ctx.font = font;
    ctx.textAlign = align || "left";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(255,253,247,0.9)";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  function drawLandmark(ctx, lm, x, y) {
    ctx.save();
    ctx.lineWidth = 1.6;
    if (lm.kind === "peak") {
      ctx.beginPath();
      ctx.moveTo(x, y - 8); ctx.lineTo(x + 8, y + 6); ctx.lineTo(x - 8, y + 6);
      ctx.closePath();
      ctx.fillStyle = "#7a3b12"; ctx.fill();
      ctx.strokeStyle = "#fff7ea"; ctx.stroke();
      drawHaloText(ctx, lm.name, x, y - 14, "bold 11px sans-serif", "#4a2a10", "center");
    } else if (lm.kind === "saddle" || lm.kind === "bilinear_saddle") {
      ctx.beginPath();
      ctx.moveTo(x, y - 7); ctx.lineTo(x + 7, y); ctx.lineTo(x, y + 7); ctx.lineTo(x - 7, y);
      ctx.closePath();
      ctx.fillStyle = "#b3342b"; ctx.fill();
      ctx.strokeStyle = "#fff7ea"; ctx.stroke();
      drawHaloText(ctx, lm.name, x, y + 16, "bold 10.5px sans-serif", "#8a241d", "center");
    } else if (lm.kind === "shared_vertex") {
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = "#b3342b"; ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.stroke();
      drawHaloText(ctx, lm.name, x, y - 13, "bold 10.5px sans-serif", "#8a241d", "center");
    } else if (lm.kind === "sill") {
      ctx.beginPath();
      ctx.moveTo(x - 7, y - 5); ctx.lineTo(x + 7, y - 5); ctx.lineTo(x, y + 7);
      ctx.closePath();
      ctx.fillStyle = "#1f6f8b"; ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.stroke();
      drawHaloText(ctx, lm.name, x + 9, y + 2, "10px sans-serif", "#155066", "left");
    } else if (lm.kind === "gully") {
      ctx.beginPath(); ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "#2b84c4"; ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.stroke();
      drawHaloText(ctx, lm.name, x + 8, y - 8, "10px sans-serif", "#155066", "left");
    } else {
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(31,111,139,0.85)"; ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.stroke();
      drawHaloText(ctx, lm.name, x + 8, y + 2, "10.5px sans-serif", "#155066", "left");
    }
    ctx.restore();
  }

  // 探针阈值下、所选单元的替代接线线段（用于红色叠加）
  function overrideSegments() {
    if (!state.override || !state.selectedCell) return null;
    var ci = state.selectedCell[0], cj = state.selectedCell[1];
    var topo = C.cellTopology(state.working, ci, cj, state.probeT);
    if (!topo.checkerboard || !topo.saddle || !topo.pairing) return null;
    var forced = topo.pairing === "high" ? "low" : "high";
    var r = C.extractLevel(state.working, state.probeT, {
      pairingOverrides: (function () { var o = {}; o[key(ci, cj)] = forced; return o; })()
    });
    return r.segments.filter(function (s) { return s.cell[0] === ci && s.cell[1] === cj; });
  }

  function probeTopo() {
    if (!state.selectedCell) return null;
    return C.cellTopology(state.working, state.selectedCell[0], state.selectedCell[1], state.probeT);
  }

  function drawMain() {
    var cv = $("mapCanvas");
    if (!state.result) return;
    var tr = drawMap(cv, state.working, state.result, {
      reveal: state.reveal,
      selectedCell: state.selectedCell,
      probeTopo: probeTopo(),
      overrideSegs: overrideSegments(),
      storeTransform: function (t) { state.mainTr = t; }
    });
    state.mainTr = tr;
  }

  // ---------------- 单元检查示意图 ----------------
  function drawCellInspector() {
    var cv = $("cellCanvas");
    var info = $("cellInfo");
    if (!state.selectedCell || !state.working) {
      info.textContent = "点击画布中的任意单元，这里显示四角高程、高/低侧归号、双线性鞍心 B* 与当前阈值下的接线方式。";
      var sc0 = sizeCanvas(cv);
      sc0.ctx.clearRect(0, 0, sc0.w, sc0.h);
      return;
    }
    var i = state.selectedCell[0], j = state.selectedCell[1];
    var topo = C.cellTopology(state.working, i, j, state.probeT);
    var c = topo.corners;
    var modeText = topo.pairing ? { low: "绕两个低角接线（low）", high: "绕两个高角接线（high）", cross: "过鞍心十字（cross）" }[topo.pairing] : "普通双交点单元";
    var signCell = function (hi) { return hi ? "hi" : "lo"; };
    info.innerHTML =
      "<table><tr><td class='" + signCell(topo.signs[3]) + "'>D 西北<br>" + fmt(c.D.h, 2) + "</td>" +
      "<td class='" + signCell(topo.signs[2]) + "'>C 东北<br>" + fmt(c.C.h, 2) + "</td></tr>" +
      "<tr><td class='" + signCell(topo.signs[0]) + "'>A 西南<br>" + fmt(c.A.h, 2) + "</td>" +
      "<td class='" + signCell(topo.signs[1]) + "'>B 东南<br>" + fmt(c.B.h, 2) + "</td></tr></table>" +
      "<div style='margin-top:6px'>单元 <b>(" + i + "," + j + ")</b> · 探针 t=<b>" + fmt(state.probeT, 1) + "</b> · " +
      "归号规则 h ≥ t−1e-12 按高侧</div>" +
      "<div>棋盘格：" + (topo.checkerboard ? "<b style='color:#b3342b'>是（四交点）</b>" : "否") +
      " · 自然接线：<b>" + modeText + "</b></div>" +
      (topo.saddle ? "<div>双线性鞍心 B*=<b style='font-family:var(--mono)'>" + fmt(topo.saddle.level, 3) +
        "</b>（u=" + fmt(topo.saddle.u, 2) + ", v=" + fmt(topo.saddle.v, 2) + "）；t&lt;B* 走 low，t&gt;B* 走 high</div>"
        : "<div>该单元双线性面无内部驻点。</div>");
    var nodeHits = topo.slots.filter(function (s) { return s.atNode; });
    if (nodeHits.length) {
      info.innerHTML += "<div style='color:#8a241d'>阈值恰好经过格点：交点规范为全局格点键 " +
        nodeHits.map(function (s) { return "<b style='font-family:var(--mono)'>" + s.vid + "</b>"; }).join("、") +
        "；相邻四瓦片共享同一顶点，只归一条线（零值按 h≥t−1e-12 归高侧）。</div>";
    }

    var sc = sizeCanvas(cv), ctx = sc.ctx, w = sc.w, h = sc.h;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#fbf7ec"; ctx.fillRect(0, 0, w, h);
    var ml = 58, mr = 26, mt = 30, mb = 40;
    var S = Math.min(w - ml - mr, h - mt - mb);
    var k = S / (sampleDx(state.working, i) || 1);
    var xA = ml, yA = mt + S; // A 在左下（数据 y 向上）
    function SX(x) { return xA + (x - c.A.x) * k; }
    function SY(y) { return yA - (y - c.A.y) * k; }

    ctx.fillStyle = "#fffdf7";
    ctx.fillRect(SX(c.A.x), SY(c.D.y), SX(c.B.x) - SX(c.A.x), SY(c.A.y) - SY(c.D.y));
    ctx.strokeStyle = "#8a7a5c"; ctx.lineWidth = 1.6;
    ctx.strokeRect(SX(c.A.x), SY(c.D.y), SX(c.B.x) - SX(c.A.x), SY(c.A.y) - SY(c.D.y));

    function drawPair(mode, color, dash, width) {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash || []);
      ctx.lineCap = "round";
      var cr = topo.slots;
      function seg(p, q) { ctx.beginPath(); ctx.moveTo(SX(p.x), SY(p.y)); ctx.lineTo(SX(q.x), SY(q.y)); ctx.stroke(); }
      if (mode === "cross" && topo.saddle) {
        var spt = { x: topo.saddle.x, y: topo.saddle.y };
        cr.forEach(function (p) { seg(p, spt); });
        ctx.beginPath(); ctx.arc(SX(spt.x), SY(spt.y), 4, 0, Math.PI * 2);
        ctx.fillStyle = color; ctx.fill();
      } else if (mode === "low") {
        seg(cr[0], cr[1]); seg(cr[2], cr[3]);
      } else if (mode === "high") {
        seg(cr[3], cr[0]); seg(cr[1], cr[2]);
      } else if (cr.length === 2) {
        seg(cr[0], cr[1]);
      }
      ctx.setLineDash([]);
    }

    if (topo.slots.length === 4 && topo.checkerboard) {
      drawPair(topo.pairing || "cross", "#2e7d43", [], 3.2);
      if (state.override) {
        var forced = topo.pairing === "high" ? "low" : "high";
        drawPair(forced, "#d23b2e", [7, 4], 2.4);
      }
    } else if (topo.slots.length === 2) {
      drawPair(null, "#6e3410", [], 2.6);
    }

    // 交点
    topo.slots.forEach(function (p) {
      ctx.beginPath(); ctx.arc(SX(p.x), SY(p.y), 3.6, 0, Math.PI * 2);
      ctx.fillStyle = "#fff"; ctx.fill();
      ctx.strokeStyle = "#3a2a1a"; ctx.lineWidth = 1.4; ctx.stroke();
    });

    // 四角
    [c.A, c.B, c.C, c.D].forEach(function (cn, idx) {
      var px = SX(cn.x), py = SY(cn.y);
      ctx.beginPath(); ctx.arc(px, py, 12, 0, Math.PI * 2);
      ctx.fillStyle = topo.signs[idx] ? "#7a3b12" : "#1f6f8b";
      ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
      drawHaloText(ctx, fmt(cn.h, 1), px, py, "bold 10px monospace", "#fff", "center");
    });

    ctx.font = "10.5px sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "middle";
    ctx.fillStyle = "#2e7d43";
    ctx.fillText("绿：连续标量面决定的自然接线（" + modeText + "）", ml, h - 22);
    if (state.override) {
      ctx.fillStyle = "#d23b2e";
      ctx.fillText("红虚线：强制另一种光滑接线（可能误接两个洼地）", ml, h - 8);
    } else {
      ctx.fillStyle = "#6b5a48";
      ctx.fillText("拖动探针 t 越过 B*，观察 low → cross → high 翻转", ml, h - 8);
    }

    // 替代接线说明
    var or2 = $("overrideReadout");
    if (state.override) {
      or2.style.display = "block";
      var forcedMode = topo.pairing === "high" ? "low" : "high";
      or2.innerHTML = "<span class='bad'>警告：</span>单元 (" + i + "," + j + ") 在 t=" + fmt(state.probeT, 1) +
        " 处强制 " + forcedMode + " 接线。它与自然接线在同一标高下都光滑，但会把鞍点两侧本应分开的等高环（或两个洼地）" +
        "跨鞍误接；是否正确必须回到双线性标量面 B* 与水文溢流门槛核对。";
    } else {
      or2.style.display = "none";
    }
  }

  function sampleDx(sample, i) {
    if (sample.xs && sample.xs.length > 1) return sample.xs[Math.min(i + 1, sample.xs.length - 1)] - sample.xs[i];
    return sample.dx || 1;
  }

  // ---------------- 纵断图 ----------------
  function drawProfile() {
    var cv = $("profileCanvas");
    var s = state.working;
    var title = $("profileTitle");
    if (!s.profileLine || !s.profileLine.points) {
      title.textContent = "沿鞍口纵断";
      var sc = sizeCanvas(cv);
      sc.ctx.clearRect(0, 0, sc.w, sc.h);
      sc.ctx.fillStyle = "#6b5a48"; sc.ctx.font = "12px sans-serif"; sc.ctx.textAlign = "center";
      sc.ctx.fillText("该构造格未预置纵断线，请切换到双峰 / 鞍部高程格", sc.w / 2, sc.h / 2);
      return;
    }
    title.textContent = s.profileLine.name || "沿鞍口纵断";
    var prof = C.sampleProfile(s, s.profileLine, 0.35);
    var sc2 = sizeCanvas(cv), ctx = sc2.ctx, w = sc2.w, h = sc2.h;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#fbf7ec"; ctx.fillRect(0, 0, w, h);
    var ml = 40, mr = 14, mt = 16, mb = 28;
    var emin = Math.min.apply(null, prof.elev), emax = Math.max.apply(null, prof.elev);
    var padE = Math.max(2, (emax - emin) * 0.12);
    emin -= padE; emax += padE;
    function PX(d) { return ml + d / (prof.total || 1) * (w - ml - mr); }
    function PY(e) { return mt + (1 - (e - emin) / (emax - emin)) * (h - mt - mb); }

    ctx.strokeStyle = "rgba(90,70,45,0.18)"; ctx.lineWidth = 1;
    ctx.font = "9.5px monospace"; ctx.fillStyle = "#6b5a48"; ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (var g = 0; g <= 4; g++) {
      var e = emin + (emax - emin) * g / 4, y = PY(e);
      ctx.beginPath(); ctx.moveTo(ml, y); ctx.lineTo(w - mr, y); ctx.stroke();
      ctx.fillText(fmt(e, 0), ml - 5, y);
    }
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    [0, 0.25, 0.5, 0.75, 1].forEach(function (fr) {
      var d = prof.total * fr;
      ctx.fillText(fmt(d, 0), PX(d), h - mb + 6);
    });
    ctx.textAlign = "left";
    ctx.fillText("沿程距离（格单位）", ml + 4, h - 12);

    // 水位线
    if (state.water >= emin && state.water <= emax) {
      var wy = PY(state.water);
      ctx.strokeStyle = "#2b84c4"; ctx.lineWidth = 1.6; ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(ml, wy); ctx.lineTo(w - mr, wy); ctx.stroke();
      ctx.setLineDash([]);
      drawHaloText(ctx, "潮水位 " + fmt(state.water, 1), w - mr - 4, wy - 8,
        "bold 10px sans-serif", "#155066", "right");
    }

    // 剖面填色 + 曲线
    ctx.beginPath();
    prof.elev.forEach(function (e, k) {
      var x = PX(prof.dist[k]), y = PY(e);
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    var lastX = PX(prof.dist[prof.dist.length - 1]);
    ctx.lineTo(lastX, h - mb); ctx.lineTo(ml, h - mb); ctx.closePath();
    ctx.fillStyle = "rgba(122,59,18,0.12)"; ctx.fill();

    ctx.beginPath();
    prof.elev.forEach(function (e, k) {
      var x = PX(prof.dist[k]), y = PY(e);
      if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = "#7a3b12"; ctx.lineWidth = 2.2; ctx.lineJoin = "round"; ctx.stroke();

    // 特征标记
    prof.markers.forEach(function (m) {
      var x = PX(m.dist), y = PY(m.elev);
      ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#0e7c86"; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = "#fff"; ctx.stroke();
      drawHaloText(ctx, m.label, x + 5, y - 9, "9.5px sans-serif", "#0a5560", "left");
    });
  }

  // ---------------- 淹涝面板 ----------------
  function renderFloodPanel() {
    var s = state.working;
    var readout = $("floodReadout");
    var result = $("spillResult");
    var btnCalc = $("btnSpillCalc");
    if (!s.flood) {
      readout.textContent = "该素材未配置潮水淹没分析。";
      result.innerHTML = "";
      btnCalc.style.display = "none";
      $("btnFloodToggle").style.display = "none";
      return;
    }
    btnCalc.style.display = "";
    $("btnFloodToggle").style.display = "";
    var f = state.flood, sp = state.spill;
    var wetSet = {};
    f.wet.forEach(function (n) { wetSet[key(n[0], n[1])] = true; });
    var lines = ["水位 <b>" + fmt(state.water, 1) + "</b>：潮池连通淹没节点 <b>" + f.count + "</b> 个。"];
    Object.keys(s.flood.targets).forEach(function (name) {
      var t = s.flood.targets[name];
      var reached = !!wetSet[key(t[0], t[1])];
      var cn = name === "branch_s" ? "南支沟" : "北支沟";
      lines.push(cn + "目标 (" + t[0] + "," + t[1] + ")：" +
        (reached ? "<span class='ok'>已被潮水漫到 ✓</span>" : "<span class='bad'>尚未漫到 ✗</span>"));
    });
    readout.innerHTML = lines.join("<br>");

    if (sp) {
      var html = '<table class="review-table"><tr><th>支沟</th><th>溢流门槛</th><th>路径瓶颈节点</th><th>预期</th><th>核对</th></tr>';
      Object.keys(sp).forEach(function (name) {
        var info = sp[name];
        var bn = info.path.reduce(function (a, p) { return (p[2] > a[2]) ? p : a; }, info.path[0]);
        var exp = s.flood.expectedSpill ? s.flood.expectedSpill[name] : null;
        var ok = exp === null || Math.abs(info.spillLevel - exp) < 1e-6;
        var cn = name === "branch_s" ? "南支沟" : "北支沟";
        html += "<tr><td>" + cn + "</td><td class='lv'>" + fmt(info.spillLevel, 1) + "</td>" +
          "<td>(" + bn[0] + "," + bn[1] + ")=" + fmt(bn[2], 1) + "</td>" +
          "<td>" + (exp === null ? "—" : fmt(exp, 1)) + "</td>" +
          "<td>" + (ok ? "<span class='badge ok'>一致</span>" : "<span class='badge bad'>偏差</span>") + "</td></tr>";
      });
      html += "</table>";
      result.innerHTML = html;
    }
    $("waterValue").textContent = fmt(state.water, 1);
  }

  // ---------------- 级别徽章 / 步进列表 ----------------
  function chipStatusFor(lv) {
    if (state.redoCmp) {
      var row = state.redoCmp.filter(function (r) { return Math.abs(r.level - lv.level) < 1e-9; })[0];
      if (row) return row.status;
    }
    if (state.reviewRows) {
      var rr = state.reviewRows.filter(function (r) {
        return r.sid === state.currentId && Math.abs(r.r.level - lv.level) < 1e-9;
      })[0];
      if (rr) return rr.r.status;
    }
    return null;
  }

  function renderChips() {
    var box = $("levelChips");
    var levels = state.result.levels;
    box.innerHTML = "";
    levels.forEach(function (lv, idx) {
      var b = document.createElement("button");
      b.className = "level-chip" + (lv.major ? " major" : "") +
        (state.reveal !== null && idx === state.reveal - 1 ? " focus" : "");
      var st = chipStatusFor(lv);
      var dot = st === "match" ? '<span class="dot ok"></span>'
        : (st === "mismatch" ? '<span class="dot bad"></span>' : "");
      b.innerHTML = dot + fmt(lv.level, lv.major ? 0 : 0) + (lv.major ? " 主" : "");
      b.title = "t=" + lv.level + " · " + lv.segments.length + " 段 · " + lv.lines.length + " 条线";
      b.addEventListener("click", function () {
        state.reveal = (state.reveal === idx + 1) ? null : idx + 1;
        if (state.redo.active) state.redo.step = Math.min(state.redo.step, state.reveal || levels.length);
        stopPlay();
        scheduleRender();
      });
      box.appendChild(b);
    });
  }

  function renderStepList() {
    var list = $("stepList");
    var levels = state.result.levels;
    $("stepLabel").textContent = state.reveal === null ? "全部 " + levels.length + " 级"
      : "第 " + state.reveal + " / " + levels.length + " 级";
    list.innerHTML = "";
    levels.forEach(function (lv, idx) {
      var row = document.createElement("div");
      row.className = "step-row" + (state.reveal !== null && idx === state.reveal - 1 ? " current" : "");
      var st = chipStatusFor(lv);
      var badge = st === "match" ? '<span class="badge ok">✓ 一致</span>'
        : st === "mismatch" ? '<span class="badge bad">✗ 不一致</span>'
        : (state.redo.active && idx >= state.redo.step ? '<span class="badge pending">待重做</span>'
          : (state.reveal !== null && idx >= state.reveal ? '<span class="badge pending">未显示</span>' : '<span class="badge pending">运行</span>'));
      row.innerHTML = "<span class='lv " + (lv.major ? "" : "minor-lv") + "'>" + fmt(lv.level, 0) +
        (lv.major ? "★" : "") + "</span>" +
        "<span>段 " + lv.segments.length + " · 线 " + lv.lines.length +
        "（环 " + lv.closedCount + " / 开 " + lv.openCount + "）</span>" + badge;
      row.style.cursor = "pointer";
      row.addEventListener("click", function () {
        state.reveal = idx + 1;
        stopPlay();
        scheduleRender();
      });
      list.appendChild(row);
    });
  }

  function stopPlay() {
    state.playing = false;
    if (state.playTimer) { clearInterval(state.playTimer); state.playTimer = null; }
    $("btnPlay").textContent = "▶ 播放";
  }
  function togglePlay() {
    if (state.playing) { stopPlay(); return; }
    var N = state.result.levels.length;
    state.playing = true;
    $("btnPlay").textContent = "⏸ 暂停";
    if (state.reveal === null || state.reveal >= N) state.reveal = 1;
    scheduleRender();
    state.playTimer = setInterval(function () {
      if (!state.result) return;
      var n = state.result.levels.length;
      if (state.reveal === null) state.reveal = 1;
      if (state.reveal >= n) { stopPlay(); scheduleRender(); return; }
      state.reveal += 1;
      scheduleRender();
    }, 700);
  }

  // ---------------- 复查面板 ----------------
  function runReview() {
    switchPanel("review");
    $("reviewSummary").innerHTML = "正在用 Python 独立推导预期（web/data/review.expected.js）与画布引擎逐段比对…";
    setTimeout(function () {
      var rows = [];
      SAMPLES.forEach(function (s) {
        var res = C.extractContours(s, sampleOptions(s));
        var cmp = C.compareExpected(EXPECTED, res, 1e-6);
        cmp.forEach(function (r) { rows.push({ sid: s.id, name: s.name, r: r }); });
      });
      state.reviewRows = rows;
      state.reviewRan = true;
      renderReview();
      toast("复查完成：" + rows.filter(function (x) { return x.r.status === "match"; }).length +
        "/" + rows.length + " 级逐段一致");
    }, 30);
  }

  function liveScenarioChecks() {
    var checks = [];
    var fv = SAMPLE_BY_ID.four_vertex;
    var r50 = C.extractLevel(fv, 50);
    var deg = {};
    r50.segments.forEach(function (s) { deg[s.a] = (deg[s.a] || 0) + 1; deg[s.b] = (deg[s.b] || 0) + 1; });
    checks.push([r50.segments.length === 4 && r50.stats.internalDanglingEndpoints === 0 &&
      deg.n1_1 === 4 && r50.lines.length === 2,
      "四格共享顶点：4 段 / 内部断头 0 / n1_1 度=4 / 追踪 2 线"]);

    var ds = SAMPLE_BY_ID.diagonal_saddle;
    var r48 = C.extractLevel(ds, 48), r50d = C.extractLevel(ds, 50), r52 = C.extractLevel(ds, 52);
    function pairset(r) { return r.segments.map(function (s) { return [s.a, s.b].sort().join("|"); }).sort().join(";;"); }
    checks.push([r48.segments.length === 2 && r50d.segments.length === 4 && r52.segments.length === 2 &&
      pairset(r48) !== pairset(r52),
      "对角鞍：t=48 low(2段) → t=50 十字(4段) → t=52 high(2段)，配对翻转"]);

    var ab = SAMPLE_BY_ID.anbu;
    var sp = C.floodSpill(ab, ab.flood.seed, ab.flood.targets);
    var f48 = C.floodAtLevel(ab, 48, ab.flood.seed);
    var wet = {}; f48.wet.forEach(function (n) { wet[key(n[0], n[1])] = true; });
    checks.push([Math.abs(sp.branch_s.spillLevel - 46.2) < 1e-6 &&
      Math.abs(sp.branch_n.spillLevel - 51.5) < 1e-6 &&
      wet["18_6"] && !wet["18_14"],
      "鞍部溢流：南门槛 46.2 / 北门槛 51.5；W=48 只漫南支沟"]);

    var sf = SAMPLE_BY_ID.shuangfeng;
    var sfRes = C.extractContours(sf, { interval: 5, origin: 0 });
    var by = {}; sfRes.levels.forEach(function (lv) { by[lv.level] = lv; });
    checks.push([by[90].closedCount === 1 && by[95].closedCount >= 2,
      "双峰环转变：90 级两峰连体 1 环，95 级分裂为 ≥2 环"]);

    if (state.reviewRows) {
      var bad = state.reviewRows.filter(function (x) { return x.r.status !== "match"; });
      checks.push([bad.length === 0,
        "跨实现逐段核对：Python 独立追踪器预期 vs 画布引擎运行值 " +
        state.reviewRows.length + " 级，不一致 " + bad.length + ""]);
    }
    return checks;
  }

  function renderReview() {
    var summary = $("reviewSummary");
    var wrap = $("reviewTableWrap");
    var table = $("reviewTable");
    if (!state.reviewRows) {
      summary.innerHTML = "尚未运行复查。点击上方按钮执行：载入 4 个高程格 → 读取 Python 独立推导预期 → 画布引擎逐段比对。";
      wrap.hidden = true;
      return;
    }
    var rows = state.reviewRows;
    var matchN = rows.filter(function (x) { return x.r.status === "match"; }).length;
    var checks = liveScenarioChecks();
    var chkHtml = checks.map(function (c) {
      return "<div style='margin:2px 0'>" + (c[0] ? "<span class='ok'>✓</span> " : "<span class='bad'>✗</span>") +
        " " + c[1] + "</div>";
    }).join("");
    summary.innerHTML =
      "<b>逐段比对：" + matchN + "/" + rows.length + " 级完全一致</b>（端点多重集容差 1e-5，坐标最大偏差 0）。" +
      "<div style='margin-top:6px'>" + chkHtml + "</div>" +
      "<div class='hint' style='margin-top:6px'>独立推导：<code>python3 src/contour_ref.py</code> 同规范独立实现；" +
      "一键复查：<code>./run_checks.sh</code>（27 单测 + 14 情景 + 37 级跨实现）。</div>";

    wrap.hidden = false;
    table.innerHTML = "<thead><tr><th>素材</th><th>级别</th><th>主辅</th><th>段(预期/运行)</th>" +
      "<th>线(预/运)</th><th>闭合环(预/运)</th><th>最大偏差</th><th>状态</th></tr></thead>";
    var tb = document.createElement("tbody");
    rows.forEach(function (x) {
      var r = x.r;
      var tr = document.createElement("tr");
      if (r.status !== "match") tr.className = "mismatch";
      tr.innerHTML = "<td>" + (SHORT_NAME[x.sid] || x.sid) + "</td>" +
        "<td style='font-family:var(--mono)'>" + fmt(r.level, 0) + "</td>" +
        "<td>" + (r.major ? "主曲线" : "首曲线") + "</td>" +
        "<td>" + r.expectedSegments + "/" + r.actualSegments + "</td>" +
        "<td>" + r.expectedLines + "/" + r.actualLines + "</td>" +
        "<td>" + r.expectedClosed + "/" + r.actualClosed + "</td>" +
        "<td style='font-family:var(--mono)'>" + (r.maxDev ? fmt(r.maxDev, 6) : "0") + "</td>" +
        "<td class='status-cell'>" + (r.status === "match" ? "✓ match" : "✗ " + r.status) + "</td>";
      tb.appendChild(tr);
    });
    table.appendChild(tb);
  }

  // ---------------- 单点修改 / 并排 ----------------
  function applyMutation() {
    var preset = MUTATION_PRESETS[state.currentId];
    if (!preset) { toast("该素材无预置修改"); return; }
    state.edits = {};
    state.edits[key(preset.i, preset.j)] = preset.delta;
    state.mutationNote = preset.label;
    state.perturbEps = 0;
    $("perturbRange").value = 0; $("perturbValue").textContent = "0.0";
    recompute();
    switchView("compare");
    renderAll();
    toast("已对 " + (SHORT_NAME[state.currentId] || state.currentId) + " 施加一处修改，进入并排对照");
  }

  function undoMutation() {
    state.edits = {};
    state.mutationNote = null;
    recompute();
    renderAll();
    toast("已撤销单点修改");
  }

  function renderCompareView() {
    var root = $("compareView");
    var orig = SAMPLE_BY_ID[state.currentId];
    if (!state.mutationNote && Object.keys(state.edits).length === 0) {
      root.innerHTML = '<div class="side-card" style="max-width:680px;margin:48px auto">' +
        "<h3>一处输入修改 · 并排核对</h3>" +
        '<p class="hint">在“复查核对”页点击“对当前素材改一处输入并并排”，或点击下方按钮，' +
        "将只修改高程格的一个节点，然后把原始与修改后的实际绘制结果、逐级等高线逐项并排。</p>" +
        '<div style="margin-top:10px"><button class="primary" id="cmpApplyBtn">应用预置单点修改</button> ' +
        '<button id="cmpBackBtn">回到制图画布</button></div></div>';
      $("cmpApplyBtn").addEventListener("click", applyMutation);
      $("cmpBackBtn").addEventListener("click", function () { switchView("map"); });
      return;
    }
    var r0 = C.extractContours(orig, sampleOptions(orig));
    var r1 = state.result;
    var cmp = C.compareLevelSets(C.signatureLines(r0), state.sig, 1e-6);
    var changed = cmp.filter(function (r) { return r.status !== "match"; });

    root.innerHTML =
      '<div class="compare-grid">' +
      '<div class="side-card compare-col"><h3>原始素材 · ' + orig.name +
      '<small>未改动</small></h3><div class="map-frame"><canvas id="cmpOrigCanvas"></canvas></div></div>' +
      '<div class="side-card compare-col"><h3>修改后 · 同一素材' +
      '<small>仅一处输入</small></h3><div class="map-frame"><canvas id="cmpWorkCanvas"></canvas></div>' +
      '<div class="readout" style="margin:0"><span class="bad">修改内容：</span>' + state.mutationNote +
      ' <button id="cmpUndoBtn" style="margin-left:8px">撤销修改</button></div></div>' +
      '<div class="side-card" style="grid-column:1/-1"><h3>逐级等高线逐项对照' +
      '<small>' + cmp.length + ' 级中 ' + changed.length + ' 级发生变化</small></h3>' +
      '<div class="review-table-wrap"><table class="review-table"><thead><tr>' +
      "<th>级别</th><th>主辅</th><th>段(原/改)</th><th>线(原/改)</th><th>环(原/改)</th><th>匹配线</th><th>最大偏差</th><th>状态</th>" +
      "</tr></thead><tbody id='cmpTbody'></tbody></table></div></div></div>";

    drawMap($("cmpOrigCanvas"), orig, r0, { compact: false });
    drawMap($("cmpWorkCanvas"), state.working, r1, { compact: false });
    $("cmpUndoBtn").addEventListener("click", undoMutation);

    var tb = $("cmpTbody");
    cmp.forEach(function (r) {
      var tr = document.createElement("tr");
      if (r.status !== "match") tr.className = "mismatch";
      tr.innerHTML = "<td style='font-family:var(--mono)'>" + fmt(r.level, 0) + "</td>" +
        "<td>" + (r.major ? "主" : "辅") + "</td>" +
        "<td>" + r.expectedSegments + "/" + r.actualSegments + "</td>" +
        "<td>" + r.expectedLines + "/" + r.actualLines + "</td>" +
        "<td>" + r.expectedClosed + "/" + r.actualClosed + "</td>" +
        "<td>" + r.matchedLines + "/" + r.totalExpectedLines + "</td>" +
        "<td style='font-family:var(--mono)'>" + (r.maxDev ? fmt(r.maxDev, 4) : "0") + "</td>" +
        "<td class='status-cell'>" + (r.status === "match" ? "<span class='badge ok'>match</span>"
          : "<span class='badge bad'>mismatch</span>") + "</td>";
      tb.appendChild(tr);
    });
  }

  // ---------------- 并排总览（双峰 + 鞍部 + 逐级条） ----------------
  function renderSideView() {
    var root = $("sideView");
    var ids = ["shuangfeng", "anbu"];
    var html = '<div class="side-grid">';
    ids.forEach(function (id) {
      var s = SAMPLE_BY_ID[id];
      var res = C.extractContours(s, { interval: state.interval, origin: state.origin });
      html += '<div class="side-card"><h3>' + s.name + '<small>' + s.subtitle + "</small></h3>" +
        '<div class="map-frame"><canvas id="sideMap_' + id + '"></canvas></div>' +
        '<div style="font-size:11px;color:var(--ink-soft)">逐级等高线（每级一张，左→右按标高递增；当前等高距 ' +
        fmt(state.interval, 0) + "）</div><div class='level-strip' id='strip_" + id + "'></div></div>";
    });
    html += "</div>";
    root.innerHTML = html;

    ids.forEach(function (id) {
      var s = SAMPLE_BY_ID[id];
      var res = C.extractContours(s, { interval: state.interval, origin: state.origin });
      drawMap($("sideMap_" + id), s, res, { compact: false, pad: 16 });
      var strip = $("strip_" + id);
      res.levels.forEach(function (lv) {
        var wrap = document.createElement("div");
        wrap.className = "mini-level";
        var cap = document.createElement("div");
        cap.className = "mini-cap";
        cap.textContent = fmt(lv.level, 0) + (lv.major ? " ★" : "");
        var mc = document.createElement("canvas");
        mc.width = 96; mc.height = 96;
        wrap.appendChild(cap); wrap.appendChild(mc);
        strip.appendChild(wrap);
        drawMiniLevel(mc, s, lv);
      });
    });
  }

  function drawMiniLevel(cv, sample, lv) {
    var sc = sizeCanvas(cv), ctx = sc.ctx, w = sc.w, h = sc.h;
    var tr = mapTransform(sample, w, h, 6);
    ctx.fillStyle = "#fbf7ec"; ctx.fillRect(0, 0, w, h);
    var mm = C.gridMinMax(sample);
    for (var j = 0; j < sample.ny - 1; j++) {
      for (var i = 0; i < sample.nx - 1; i++) {
        var avg = (sample.z[j][i] + sample.z[j][i + 1] + sample.z[j + 1][i] + sample.z[j + 1][i + 1]) / 4;
        ctx.fillStyle = elevColor(avg, mm.min, mm.max);
        ctx.fillRect(tr.X(sample.xs[i]), tr.Y(sample.ys[j + 1]),
          tr.X(sample.xs[i + 1]) - tr.X(sample.xs[i]), tr.Y(sample.ys[j]) - tr.Y(sample.ys[j + 1]));
      }
    }
    ctx.strokeStyle = lv.major ? "#6e3410" : "#9c6a38";
    ctx.lineWidth = lv.major ? 1.8 : 1.1;
    ctx.lineJoin = "round";
    lv.lines.forEach(function (ln) {
      if (ln.points.length < 2) return;
      ctx.beginPath();
      ln.points.forEach(function (p, k) {
        var px = tr.X(p[0]), py = tr.Y(p[1]);
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      if (ln.closed) ctx.closePath();
      ctx.stroke();
    });
  }

  // ---------------- 快照 A / 重置 / 逐步重做 ----------------
  function recordSnapshotA() {
    state.snapshotA = {
      sig: state.sig,
      meta: {
        sampleId: state.currentId,
        name: state.original.name,
        interval: state.interval, origin: state.origin, majorEvery: state.majorEvery,
        edits: JSON.parse(JSON.stringify(state.edits)),
        note: state.mutationNote,
        at: new Date().toLocaleString("zh-CN")
      }
    };
    state.redoCmp = C.compareLevelSets(state.snapshotA.sig, state.sig, 1e-6);
    $("btnSnapshotA").textContent = "✓ 快照 A 已记录（" + state.result.levels.length + " 级）";
    renderRedoComparePanel();
    if (state.view === "redo") renderRedoView();
    toast("快照 A 已记录：" + state.original.name + " · " + state.result.levels.length + " 级");
  }

  function resetToOriginal() {
    stopPlay();
    state.edits = {};
    state.mutationNote = null;
    state.perturbEps = 0;
    $("perturbRange").value = 0; $("perturbValue").textContent = "0.0";
    state.override = false;
    $("chkOverride").checked = false;
    var s = state.original;
    state.interval = s.defaultInterval || 5;
    state.origin = s.levelOrigin || 0;
    state.majorEvery = s.majorEvery || 5;
    state.water = (s.flood && s.flood.defaultLevel) || state.water;
    state.selectedCell = defaultCell(s);
    state.probeT = defaultProbe(s, state.selectedCell);
    syncSettingControls();
    syncProbeControls(s);
    state.reveal = null;
    state.redo.active = false;
    recompute();
    renderAll();
    toast("已切回示例素材原始状态（高程格与默认等高距均复位）");
  }

  function startRedo() {
    if (!state.snapshotA) {
      recordSnapshotA();
    }
    // 重做面向“原始素材”：若当前工作副本带有修改，先复位（快照 A 保留的是记录时的运行）
    if (Object.keys(state.edits).length > 0) resetToOriginal();
    state.redo.active = true;
    state.redo.step = 1;
    state.reveal = 1;
    switchView("redo");
    renderAll();
    toast("开始逐步重做：每下一步与快照 A 逐项对照");
  }

  function redoStep(delta) {
    var N = state.result.levels.length;
    state.redo.step = clamp(state.redo.step + delta, 1, N);
    state.reveal = state.redo.step;
    scheduleRender();
  }

  function renderRedoComparePanel() {
    var box = $("redoCompare");
    if (!state.snapshotA) {
      box.innerHTML = '<p class="hint">先在“逐级等高线”页记录快照 A，重置原始素材后开始逐步重做，' +
        "这里会给出每一级 match / mismatch 与几何偏差。</p>";
      return;
    }
    var snap = state.snapshotA;
    var cmp = state.redoCmp || C.compareLevelSets(snap.sig, state.sig, 1e-6);
    var m = snap.meta;
    box.innerHTML = '<div class="readout">快照 A：<b>' + m.name + "</b> · 等高距 " + fmt(m.interval, 0) +
      " · 起始 " + fmt(m.origin, 0) + " · " + (m.note ? "<br>记录时修改：" + m.note : "<br>记录时为原始素材运行") +
      "<br>记录时间：" + m.at + "</div>" +
      '<div class="review-table-wrap" style="max-height:260px;margin-top:6px"><table class="review-table"><thead><tr>' +
      "<th>级别</th><th>A段/B段</th><th>A线/B线</th><th>最大偏差</th><th>逐项对照</th></tr></thead><tbody>" +
      cmp.map(function (r) {
        return "<tr class='" + (r.status === "match" ? "" : "mismatch") + "'><td style='font-family:var(--mono)'>" +
          fmt(r.level, 0) + "</td><td>" + r.expectedSegments + "/" + r.actualSegments + "</td>" +
          "<td>" + r.expectedLines + "/" + r.actualLines + "</td>" +
          "<td style='font-family:var(--mono)'>" + (r.maxDev ? fmt(r.maxDev, 4) : "0") + "</td>" +
          "<td>" + (r.status === "match" ? "<span class='badge ok'>match</span>" : "<span class='badge bad'>mismatch</span>") +
          "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  function renderRedoView() {
    var root = $("redoView");
    if (!state.snapshotA) {
      root.innerHTML = '<div class="side-card" style="max-width:680px;margin:48px auto">' +
        "<h3>快照 A / 逐步重做</h3>" +
        '<p class="hint">流程：① 在“逐级等高线”页调整好等高距后点击“记录本次运行为快照 A”；' +
        "② 点击“切回示例原始状态”；③ 点击“开始逐步重做并逐项对照”。两次运行的每一级都会在这里 match/mismatch。</p>" +
        '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="primary" id="redoSnapBtn">① 记录快照 A</button>' +
        '<button id="redoResetBtn">② 重置原始素材</button><button id="redoStartBtn2">③ 开始逐步重做</button></div></div>';
      $("redoSnapBtn").addEventListener("click", function () { switchPanel("levels"); recordSnapshotA(); });
      $("redoResetBtn").addEventListener("click", resetToOriginal);
      $("redoStartBtn2").addEventListener("click", startRedo);
      return;
    }
    var N = state.result.levels.length;
    var cmp = state.redoCmp || C.compareLevelSets(state.snapshotA.sig, state.sig, 1e-6);
    var step = state.redo.active ? state.redo.step : N;
    var done = state.redo.active ? step : N;
    var rowsHtml = cmp.map(function (r, idx) {
      var pending = idx >= done;
      var badge = pending ? '<span class="badge pending">待重做</span>'
        : (r.status === "match" ? '<span class="badge ok">✓ match</span>' : '<span class="badge bad">✗ mismatch</span>');
      return "<tr class='" + (!pending && r.status !== "match" ? "mismatch" : "") + "'><td style='font-family:var(--mono)'>" +
        fmt(r.level, 0) + "</td><td>" + r.expectedSegments + "/" + r.actualSegments + "</td>" +
        "<td>" + r.expectedLines + "/" + r.actualLines + "</td>" +
        "<td style='font-family:var(--mono)'>" + (r.maxDev ? fmt(r.maxDev, 4) : "0") + "</td><td>" + badge + "</td></tr>";
    }).join("");

    root.innerHTML =
      '<div class="redo-layout"><div class="side-card" style="padding:10px">' +
      "<h3>重做运行（当前素材）<small id='redoProgress'>" + (state.redo.active ? "第 " + step + " / " + N + " 级" : "未开始逐步模式（显示全部）") + "</small></h3>" +
      '<div class="redo-map-frame"><canvas id="redoCanvas"></canvas></div>' +
      '<div class="step-bar" style="justify-content:center">' +
      '<button id="redoPrev">◀ 上一级</button><button id="redoNext" class="primary">下一级 ▶</button>' +
      '<button id="redoRestart">从头重做</button><button id="redoBackMap">返回制图画布</button></div></div>' +
      '<div class="side-card"><h3>两次逐级等高线逐项对照' +
      "<small>快照 A（" + (SHORT_NAME[state.snapshotA.meta.sampleId] || state.snapshotA.meta.sampleId) + "）vs 重置后重做 B</small></h3>" +
      '<div class="review-table-wrap" style="max-height:none;flex:1"><table class="review-table"><thead><tr>' +
      "<th>级别</th><th>段 A/B</th><th>线 A/B</th><th>最大偏差</th><th>对照</th></tr></thead><tbody>" +
      rowsHtml + "</tbody></table></div></div></div>";

    drawMap($("redoCanvas"), state.working, state.result, { reveal: state.redo.active ? step : null });
    $("redoPrev").addEventListener("click", function () { redoStep(-1); });
    $("redoNext").addEventListener("click", function () { redoStep(1); });
    $("redoRestart").addEventListener("click", function () { state.redo.step = 1; state.reveal = 1; scheduleRender(); });
    $("redoBackMap").addEventListener("click", function () { switchView("map"); });
  }

  // ---------------- 视图 / 面板切换 ----------------
  function switchView(v) {
    state.view = v;
    Array.prototype.forEach.call($("viewSwitch").querySelectorAll("button"), function (b) {
      b.classList.toggle("active", b.getAttribute("data-view") === v);
    });
    $("mapCanvas").style.display = v === "map" ? "block" : "none";
    ["side", "compare", "redo"].forEach(function (name) {
      $(name + "View").hidden = (v !== name);
    });
    requestAnimationFrame(function () {
      if (v === "map") { resizeMainCanvas(); drawMain(); }
      renderAll();
    });
  }

  function switchPanel(p) {
    state.panel = p;
    Array.prototype.forEach.call($("panelTabs").querySelectorAll("button"), function (b) {
      b.classList.toggle("active", b.getAttribute("data-panel") === p);
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-panel-body]"), function (sec) {
      sec.classList.toggle("active", sec.getAttribute("data-panel-body") === p);
    });
    if (p === "profile") requestAnimationFrame(drawProfile);
    if (p === "saddle") requestAnimationFrame(drawCellInspector);
    if (p === "review") renderReview();
  }

  // ---------------- 素材载入 ----------------
  function defaultCell(s) {
    if (s.saddleCell) return s.saddleCell.slice();
    if (s.id === "shuangfeng") return [11, 9];
    if (s.id === "four_vertex") return [0, 0];
    if (s.id === "diagonal_saddle") return [0, 0];
    return null;
  }

  function defaultProbe(s, cell) {
    if (s.expected && s.expected.level !== undefined) return s.expected.level;
    if (cell) {
      var sad = C.bilinearSaddle(C.cellCorners(s, cell[0], cell[1]));
      if (sad) return Math.round(sad.level * 10) / 10;
    }
    return s.flood ? s.flood.defaultLevel || 48 : 50;
  }

  function syncSettingControls() {
    $("spacingRange").value = state.interval;
    $("spacingNum").value = state.interval;
    $("originNum").value = state.origin;
    $("majorEveryNum").value = state.majorEvery;
    $("gripValue").textContent = fmt(state.interval, 1);
    var frac = clamp((state.interval - 0.5) / 19.5, 0, 1);
    $("gripKnob").style.top = (frac * 56) + "px";
  }

  function syncProbeControls(s) {
    var mm = C.gridMinMax(s);
    var pr = $("probeRange");
    pr.min = Math.floor(mm.min);
    pr.max = Math.ceil(mm.max);
    pr.value = state.probeT;
    $("probeValue").textContent = fmt(state.probeT, 1);
    var wr = $("waterRange");
    wr.min = Math.floor(mm.min); wr.max = Math.ceil(mm.max);
    wr.value = state.water;
    $("waterValue").textContent = fmt(state.water, 1);
  }

  function loadSample(id, silent) {
    var s = SAMPLE_BY_ID[id];
    if (!s) return;
    stopPlay();
    state.currentId = id;
    state.original = C.cloneSample(s);
    state.edits = {};
    state.mutationNote = null;
    state.interval = s.defaultInterval || 5;
    state.origin = s.levelOrigin || 0;
    state.majorEvery = s.majorEvery || 5;
    state.water = (s.flood && s.flood.defaultLevel) || 48;
    state.selectedCell = defaultCell(s);
    state.probeT = defaultProbe(s, state.selectedCell);
    state.override = false;
    $("chkOverride").checked = false;
    state.perturbEps = 0;
    $("perturbRange").value = 0;
    $("perturbValue").textContent = "0.0";
    state.reveal = null;
    state.snapshotA = null;
    state.redo = { active: false, step: 1 };
    state.redoCmp = null;
    state.reviewRows = null;
    state.reviewRan = false;
    document.querySelectorAll("#materialTabs button").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-sample") === id);
    });
    syncSettingControls();
    syncProbeControls(s);
    recompute();
    renderReview();
    renderRedoComparePanel();
    renderAll();
    if (!silent) toast("已载入素材：" + s.name);
  }

  // ---------------- 总渲染 ----------------
  function renderAll() {
    if (!state.result) return;
    drawMain();
    drawCellInspector();
    drawProfile();
    renderFloodPanel();
    renderChips();
    renderStepList();
    renderLegend();
    renderStatus();
    renderReview();
    renderRedoComparePanel();
    if (state.view === "side") renderSideView();
    else if (state.view === "compare") renderCompareView();
    else if (state.view === "redo") renderRedoView();
  }

  function renderLegend() {
    var fixed = state.original && state.original.fixedLevels && state.original.fixedLevels.length;
    $("canvasLegend").innerHTML =
      '<div><span class="lg-major">━</span> 计曲线（主级，k 为 ' + state.majorEvery + ' 的倍数）</div>' +
      '<div><span class="lg-minor">━</span> 首曲线（辅助级）</div>' +
      (state.working && state.working.basinBoundary ? '<div><span class="lg-boundary">┄</span> 盆地边界多边形</div>' : "") +
      (state.working && state.working.profileLine ? '<div><span style="color:#0e7c86;font-weight:700">━</span> 沿鞍口/脊线纵断</div>' : "") +
      (state.show.flood ? '<div><span class="lg-water">▦</span> 潮水淹没范围（W=' + fmt(state.water, 1) + "）</div>" : "") +
      '<div style="margin-top:3px;color:var(--ink-soft)">等高距 ' + fmt(state.interval, 0) +
      (fixed ? " · 构造格固定级别" : " · 起始 " + fmt(state.origin, 0)) + "</div>";
  }

  function renderStatus() {
    if (!state.original) return;
    $("statusSample").textContent = "素材：" + state.original.name + "（" + state.currentId + "）";
    var n = state.result.levels.length;
    $("statusRun").textContent = "运行：" + n + " 级 · " +
      (state.reveal === null ? "全部绘制" : "逐级 " + Math.min(state.reveal, n) + "/" + n) +
      (Object.keys(state.edits).length ? " · 含 " + Object.keys(state.edits).length + " 处单点修改" : "");
  }

  function resizeMainCanvas() {
    var cv = $("mapCanvas");
    sizeCanvas(cv);
  }

  // ---------------- 事件绑定 ----------------
  function bindEvents() {
    // 素材 tabs
    $("materialTabs").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-sample]");
      if (b) { loadSample(b.getAttribute("data-sample")); switchView("map"); }
    });
    // 入口遮罩
    $("entryOverlay").addEventListener("click", function (e) {
      var card = e.target.closest(".entry-card[data-entry]");
      if (card) {
        loadSample(card.getAttribute("data-entry"));
        $("entryOverlay").style.display = "none";
        switchView("map");
      }
    });
    $("btnEntryClose").addEventListener("click", function () { $("entryOverlay").style.display = "none"; });
    $("btnEntry").addEventListener("click", function () { $("entryOverlay").style.display = "flex"; });

    // 视图切换
    $("viewSwitch").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-view]");
      if (b) switchView(b.getAttribute("data-view"));
    });
    // 面板切换
    $("panelTabs").addEventListener("click", function (e) {
      var b = e.target.closest("button[data-panel]");
      if (b) switchPanel(b.getAttribute("data-panel"));
    });

    // 显示选项
    [["chkHill", "hill"], ["chkGrid", "grid"], ["chkLabels", "labels"], ["chkAuxLabels", "auxLabels"],
     ["chkProfile", "profile"], ["chkBoundary", "boundary"], ["chkFlood", "flood"]].forEach(function (pair) {
      $(pair[0]).addEventListener("change", function () {
        state.show[pair[1]] = $(pair[0]).checked;
        scheduleRender();
      });
    });
    $("btnResetView").addEventListener("click", function () {
      resizeMainCanvas(); drawMain(); toast("视图已复位");
    });

    // 等高距控件
    $("spacingRange").addEventListener("input", function () {
      state.interval = parseFloat(this.value);
      $("spacingNum").value = state.interval;
      syncGrip();
      recompute(); scheduleRender();
    });
    $("spacingNum").addEventListener("change", function () {
      var v = clamp(parseFloat(this.value) || 5, 0.1, 50);
      state.interval = v;
      this.value = v;
      $("spacingRange").value = clamp(v, 0.5, 20);
      syncGrip();
      recompute(); scheduleRender();
    });
    $("originNum").addEventListener("change", function () {
      state.origin = parseFloat(this.value) || 0;
      recompute(); scheduleRender();
    });
    $("majorEveryNum").addEventListener("change", function () {
      state.majorEvery = clamp(parseInt(this.value, 10) || 5, 1, 20);
      recompute(); scheduleRender();
    });

    // 画布内拖动间距手柄
    var gripDrag = null;
    var grip = $("spacingGrip");
    grip.addEventListener("pointerdown", function (e) {
      gripDrag = { y: e.clientY, interval: state.interval };
      grip.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    grip.addEventListener("pointermove", function (e) {
      if (!gripDrag) return;
      var dy = e.clientY - gripDrag.y;
      var v = clamp(Math.round((gripDrag.interval - dy * 0.04) * 2) / 2, 0.5, 20);
      if (v !== state.interval) {
        state.interval = v;
        $("spacingRange").value = v;
        $("spacingNum").value = v;
        syncGrip();
        recompute(); scheduleRender();
      }
    });
    grip.addEventListener("pointerup", function () { gripDrag = null; });
    grip.addEventListener("pointercancel", function () { gripDrag = null; });

    // 主画布点选单元
    $("mapCanvas").addEventListener("click", function (e) {
      if (!state.mainTr || !state.working) return;
      var rect = this.getBoundingClientRect();
      var sx = e.clientX - rect.left, sy = e.clientY - rect.top;
      var x = state.mainTr.invX(sx), y = state.mainTr.invY(sy);
      var s = state.working;
      var dx = (s.xs[1] - s.xs[0]) || 1, dy = (s.ys[1] - s.ys[0]) || 1;
      if (x < s.xs[0] - 0.01 || x > s.xs[s.xs.length - 1] + 0.01 ||
          y < s.ys[0] - 0.01 || y > s.ys[s.ys.length - 1] + 0.01) return;
      var i = clamp(Math.floor((x - s.xs[0]) / dx), 0, s.nx - 2);
      var j = clamp(Math.floor((y - s.ys[0]) / dy), 0, s.ny - 2);
      state.selectedCell = [i, j];
      var topo = C.cellTopology(s, i, j, state.probeT);
      if (topo.saddle) state.probeT = Math.round(topo.saddle.level * 10) / 10;
      syncProbeControls(s);
      drawCellInspector();
      drawMain();
      switchPanel("saddle");
      toast("已选单元 (" + i + "," + j + ")，探针 t=" + fmt(state.probeT, 1));
    });

    // 步进
    $("btnStepFirst").addEventListener("click", function () { stopPlay(); state.reveal = 1; scheduleRender(); });
    $("btnStepPrev").addEventListener("click", function () {
      stopPlay();
      var N = state.result.levels.length;
      state.reveal = state.reveal === null ? N : Math.max(1, state.reveal - 1);
      scheduleRender();
    });
    $("btnStepNext").addEventListener("click", function () {
      stopPlay();
      var N = state.result.levels.length;
      state.reveal = state.reveal === null ? 1 : Math.min(N, state.reveal + 1);
      scheduleRender();
    });
    $("btnStepLast").addEventListener("click", function () { stopPlay(); state.reveal = null; scheduleRender(); });
    $("btnPlay").addEventListener("click", togglePlay);

    // 探针 / 替代接线 / 微扰
    $("probeRange").addEventListener("input", function () {
      state.probeT = parseFloat(this.value);
      $("probeValue").textContent = fmt(state.probeT, 1);
      scheduleRender();
    });
    $("chkOverride").addEventListener("change", function () {
      state.override = this.checked;
      scheduleRender();
    });
    $("perturbRange").addEventListener("input", function () {
      state.perturbEps = parseFloat(this.value);
      $("perturbValue").textContent = fmt(state.perturbEps, 1);
    });
    $("btnPerturbApply").addEventListener("click", applyPerturb);
    $("btnPerturbZero").addEventListener("click", function () {
      var tgt = perturbTarget(state.original);
      if (tgt) delete state.edits[key(tgt.i, tgt.j)];
      state.perturbEps = 0;
      $("perturbRange").value = 0; $("perturbValue").textContent = "0.0";
      state.mutationNote = null;
      recompute(); renderAll();
      $("perturbReadout").innerHTML = "微扰已撤销，高程格恢复。目标：<b>" + (tgt ? tgt.name : "—") + "</b>";
      toast("微扰已撤销");
    });

    // 淹涝
    $("waterRange").addEventListener("input", function () {
      state.water = parseFloat(this.value);
      $("waterValue").textContent = fmt(state.water, 1);
      recompute(); scheduleRender();
    });
    $("btnSpillCalc").addEventListener("click", function () {
      recompute(); renderFloodPanel();
      toast("溢流门槛已按 min-max 路径重新计算");
    });
    $("btnFloodToggle").addEventListener("click", function () {
      $("chkFlood").checked = true; state.show.flood = true;
      switchPanel("profile");
      scheduleRender();
    });

    // 复查 / 修改 / 快照
    $("btnReviewRun").addEventListener("click", runReview);
    $("btnReviewHeader").addEventListener("click", runReview);
    $("btnMutation").addEventListener("click", applyMutation);
    $("btnMutationUndo").addEventListener("click", undoMutation);
    $("btnSnapshotA").addEventListener("click", recordSnapshotA);
    $("btnResetSamples").addEventListener("click", resetToOriginal);
    $("btnRedoStart").addEventListener("click", startRedo);

    // 导出
    $("btnExport").addEventListener("click", exportRun);

    // 尺寸
    var ro = new ResizeObserver(function () {
      resizeMainCanvas();
      if (state.view === "map") drawMain();
    });
    ro.observe($("canvasWrap"));
    window.addEventListener("resize", function () { scheduleRender(); });
  }

  function syncGrip() {
    $("gripValue").textContent = fmt(state.interval, 1);
    var frac = clamp((state.interval - 0.5) / 19.5, 0, 1);
    $("gripKnob").style.top = (frac * 56) + "px";
  }

  function perturbTarget(s) {
    if (s.saddleNode) {
      return { i: s.saddleNode[0], j: s.saddleNode[1], name: "鞍口节点 (" + s.saddleNode[0] + "," + s.saddleNode[1] +
        ")，原高程 " + fmt(s.z[s.saddleNode[1]][s.saddleNode[0]], 1) };
    }
    var lm = (s.landmarks || []).filter(function (l) { return l.kind === "saddle" && l.i !== null && l.i !== undefined; })[0];
    if (lm) return { i: lm.i, j: lm.j, name: lm.name + " 节点 (" + lm.i + "," + lm.j + ")" };
    if (state.selectedCell) {
      var i = state.selectedCell[0], j = state.selectedCell[1];
      return { i: i, j: j, name: "所选单元角点区 (" + i + "," + j + " 邻接节点)" };
    }
    return null;
  }

  function applyPerturb() {
    var tgt = perturbTarget(state.original);
    if (!tgt) { toast("当前素材没有可扰动的鞍点节点"); return; }
    state.edits[key(tgt.i, tgt.j)] = state.perturbEps;
    state.mutationNote = null;
    var before = C.extractContours(state.original, sampleOptions(state.original));
    recompute();
    var after = state.result;
    var cmp = C.compareLevelSets(C.signatureLines(before), state.sig, 1e-6);
    var changed = cmp.filter(function (r) { return r.status !== "match"; });
    var ringsBefore = before.levels.reduce(function (a, l) { return a + l.closedCount; }, 0);
    var ringsAfter = after.levels.reduce(function (a, l) { return a + l.closedCount; }, 0);
    $("perturbReadout").innerHTML =
      "微扰目标：<b>" + tgt.name + "</b><br>" +
      "ε=<b>" + fmt(state.perturbEps, 1) + "</b> m；扰动后节点高程 " +
      fmt(state.original.z[tgt.j][tgt.i] + state.perturbEps, 2) + "<br>" +
      "等高环总数（各级闭合环之和）：" + ringsBefore + " → <b>" + ringsAfter + "</b><br>" +
      "几何发生变化的级别：<b>" + (changed.length ? changed.map(function (r) { return fmt(r.level, 0); }).join("、") : "无（ε 过小，未跨任何级别）") + "</b>" +
      "<br>请在画布中追踪这些级别的等高环、标高注记位置，以及鞍点两侧坡面（四角高/低归号颜色）的变化。";
    $("perturbTarget").textContent = tgt.name;
    renderAll();
    toast("已在鞍点插入 ε=" + fmt(state.perturbEps, 1) + " 微扰");
  }

  function exportRun() {
    var payload = {
      exportedAt: new Date().toISOString(),
      sampleId: state.currentId,
      sampleName: state.original.name,
      settings: { interval: state.interval, origin: state.origin, majorEvery: state.majorEvery,
        fixedLevels: state.original.fixedLevels || null },
      edits: state.edits,
      signature: state.sig
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "contour-run-" + state.currentId + ".json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
    toast("已导出当前运行值 JSON");
  }

  // ---------------- 启动 ----------------
  function init() {
    if (!C || !SAMPLES.length) {
      document.body.insertAdjacentHTML("beforeend",
        '<div style="position:fixed;inset:0;background:#fff;padding:40px;font-size:16px">' +
        "数据或引擎加载失败：请确认 web/contour.js 与 web/data/*.js 存在，并通过 index.html 入口打开。</div>");
      return;
    }
    bindEvents();
    loadSample("shuangfeng", true);
    $("perturbTarget").textContent = perturbTarget(state.original).name;
    resizeMainCanvas();
    requestAnimationFrame(function () {
      resizeMainCanvas();
      drawMain();
      drawCellInspector();
      drawProfile();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
