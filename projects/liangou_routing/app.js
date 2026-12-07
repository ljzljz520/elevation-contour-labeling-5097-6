/* 「水从另沟流走」独立图形工程 —— 制图画布 + 潮水位 + 南/北支沟连通核对。 */
(function () {
  "use strict";
  var C = window.Contour;
  var sample = window.PROJECT_SAMPLE;
  var state = { water: sample.scenario.waterLevel };
  function $(id) { return document.getElementById(id); }
  function k(i, j) { return i + "_" + j; }
  function fmt(v, d) { return Number(v).toFixed(d === undefined ? 1 : d); }

  var mm = C.gridMinMax(sample);
  function transform(w, h) {
    var rx = sample.nx - 1, ry = sample.ny - 1, pad = 24;
    var scale = Math.min((w - pad * 2) / rx, (h - pad * 2) / ry);
    var ox = (w - rx * scale) / 2, oy = (h - ry * scale) / 2;
    return { scale: scale,
      X: function (x) { return ox + x * scale; },
      Y: function (y) { return oy + (ry - y) * scale; } };
  }
  function hillColor(v) {
    var t = Math.max(0, Math.min(1, (v - mm.min) / (mm.max - mm.min)));
    var stops = [[0, [176, 214, 196]], [0.55, [232, 217, 168]], [1, [244, 239, 230]]];
    for (var q = 1; q < stops.length; q++) {
      if (t <= stops[q][0]) {
        var u = (t - stops[q - 1][0]) / (stops[q][0] - stops[q - 1][0]);
        var a = stops[q - 1][1], b = stops[q][1];
        return "rgb(" + Math.round(a[0] + (b[0] - a[0]) * u) + "," +
          Math.round(a[1] + (b[1] - a[1]) * u) + "," +
          Math.round(a[2] + (b[2] - a[2]) * u) + ")";
      }
    }
    return "#f4efe6";
  }

  function draw() {
    var cv = $("map");
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = cv.clientWidth || 760, h = cv.clientHeight || 520;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    var ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var tr = transform(w, h);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#e9e2d2"; ctx.fillRect(0, 0, w, h);

    for (var j = 0; j < sample.ny - 1; j++) {
      for (var i = 0; i < sample.nx - 1; i++) {
        var avg = (sample.z[j][i] + sample.z[j][i + 1] +
          sample.z[j + 1][i] + sample.z[j + 1][i + 1]) / 4;
        ctx.fillStyle = hillColor(avg);
        var x0 = tr.X(sample.xs[i]), x1 = tr.X(sample.xs[i + 1]);
        ctx.fillRect(x0, tr.Y(sample.ys[j + 1]), x1 - x0, tr.scale);
      }
    }

    var res = C.extractContours(sample, {
      interval: sample.defaultInterval, origin: sample.levelOrigin || 0 });
    res.levels.forEach(function (lv) {
      ctx.lineJoin = "round";
      lv.lines.forEach(function (ln) {
        if (ln.points.length < 2) return;
        ctx.beginPath();
        ln.points.forEach(function (p, idx) {
          var px = tr.X(p[0]), py = tr.Y(p[1]);
          if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        });
        if (ln.closed) ctx.closePath();
        ctx.strokeStyle = lv.major ? "#6e3410" : "#9c6a38";
        ctx.lineWidth = lv.major ? 2.0 : 1.0;
        ctx.stroke();
      });
    });

    var flood = C.floodAtLevel(sample, state.water, sample.flood.seed);
    var wet = {};
    flood.wet.forEach(function (n) { wet[k(n[0], n[1])] = true; });
    ctx.fillStyle = "rgba(43,132,196,0.38)";
    flood.wet.forEach(function (n) {
      ctx.fillRect(tr.X(n[0]) - tr.scale / 2, tr.Y(n[1]) - tr.scale / 2,
        tr.scale, tr.scale);
    });

    // 溢流路径
    var spill = C.floodSpill(sample, sample.flood.seed, sample.flood.targets);
    Object.keys(spill).forEach(function (name, idx) {
      ctx.beginPath();
      spill[name].path.forEach(function (p, q2) {
        var px = tr.X(sample.xs[p[0]]), py = tr.Y(sample.ys[p[1]]);
        if (q2 === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = idx === 0 ? "rgba(31,111,139,0.8)" : "rgba(120,60,160,0.7)";
      ctx.lineWidth = 2.2; ctx.setLineDash([6, 4]); ctx.stroke();
      ctx.setLineDash([]);
    });

    (sample.landmarks || []).forEach(function (lm) {
      var px = tr.X(sample.xs[lm.i]), py = tr.Y(sample.ys[lm.j]);
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = lm.kind === "sill" ? "#1f6f8b"
        : (lm.kind === "gully" ? "#2b84c4" : "#7a3b12");
      ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = "#fff"; ctx.stroke();
      ctx.font = 'bold 10.5px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,253,247,0.9)";
      ctx.strokeText(lm.name, px + 6, py - 6);
      ctx.fillStyle = "#155066"; ctx.fillText(lm.name, px + 6, py - 6);
    });

    renderReadout(wet, flood.count);
  }

  function renderReadout(wet, count) {
    var t = sample.flood.targets;
    function gully(label, node) {
      var reached = !!wet[k(node[0], node[1])];
      return label + " (" + node[0] + "," + node[1] + ")：" +
        (reached ? "<span class='ok'>已被漫到 ✓（水从这里流走）</span>"
          : "<span class='bad'>尚未漫到 ✗（仍封闭）</span>");
    }
    var spill = C.floodSpill(sample, sample.flood.seed, sample.flood.targets);
    $("readout").innerHTML =
      "潮水位 <b>W=" + fmt(state.water) + "</b> · 连通淹没节点 <b>" + count + "</b><br>" +
      gully("南支沟（另沟）", t.branch_s) + "<br>" +
      gully("北支沟", t.branch_n) +
      "<hr>南支沟溢流门槛 <b>" + fmt(spill.branch_s.spillLevel) + "</b> · " +
      "北支沟溢流门槛 <b>" + fmt(spill.branch_n.spillLevel) + "</b><br>" +
      "<span class='hint'>" + sample.scenario.claim + "</span>";
    $("waterVal").textContent = fmt(state.water);
  }

  function init() {
    var slider = $("water");
    slider.value = state.water;
    slider.addEventListener("input", function () {
      state.water = parseFloat(this.value); draw();
    });
    window.addEventListener("resize", draw);
    draw();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();
})();
