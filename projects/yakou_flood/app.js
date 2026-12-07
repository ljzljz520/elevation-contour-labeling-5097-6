/* 「垭口被淹」独立图形工程 —— 制图画布 + 水位抬升 + 步行回程核对（零依赖，离线）。
 * 直接双击 index.html 即可打开；数据与引擎均为本地副本。
 */
(function () {
  "use strict";
  var C = window.Contour;
  var sample = window.PROJECT_SAMPLE;
  var W_DEFAULT = sample.scenario.waterLevel;
  var state = { water: W_DEFAULT };

  var HIGH_RETURN = [[6, 11], [6, 10], [6, 9], [5, 9], [4, 9], [3, 9],
    [3, 10], [3, 11], [4, 11], [5, 11], [6, 11]];
  var LOW_RETURN = [[6, 11], [6, 10], [6, 9], [6, 8], [6, 7], [6, 6],
    [6, 5], [6, 4], [6, 3]];

  function $(id) { return document.getElementById(id); }
  function k(i, j) { return i + "_" + j; }
  function fmt(v, d) { return Number(v).toFixed(d === undefined ? 1 : d); }

  function transform(w, h) {
    var n = sample.nx, pad = 26;
    var scale = Math.min((w - pad * 2) / (n - 1), (h - pad * 2) / (n - 1));
    var ox = (w - (n - 1) * scale) / 2, oy = (h - (n - 1) * scale) / 2;
    return {
      scale: scale,
      X: function (x) { return ox + x * scale; },
      Y: function (y) { return oy + (n - 1 - y) * scale; }
    };
  }

  var mm = C.gridMinMax(sample);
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

    // 高程底色
    for (var j = 0; j < sample.ny - 1; j++) {
      for (var i = 0; i < sample.nx - 1; i++) {
        var avg = (sample.z[j][i] + sample.z[j][i + 1] +
          sample.z[j + 1][i] + sample.z[j + 1][i + 1]) / 4;
        ctx.fillStyle = hillColor(avg);
        ctx.fillRect(tr.X(i), tr.Y(j + 1), tr.scale, tr.scale);
      }
    }

    // 逐级等高线
    var res = C.extractContours(sample, {
      interval: sample.defaultInterval, origin: sample.levelOrigin });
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

    // 淹没范围
    var flood = C.floodAtLevel(sample, state.water, sample.flood.seed);
    var wet = {};
    flood.wet.forEach(function (n) { wet[k(n[0], n[1])] = true; });
    ctx.fillStyle = "rgba(43,132,196,0.38)";
    flood.wet.forEach(function (n) {
      ctx.fillRect(tr.X(n[0]) - tr.scale / 2, tr.Y(n[1]) - tr.scale / 2,
        tr.scale, tr.scale);
    });

    // 两条步行回程：可用绿、切断红
    function drawRoute(path, usable) {
      ctx.beginPath();
      path.forEach(function (p, idx) {
        var px = tr.X(p[0]), py = tr.Y(p[1]);
        if (idx === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.strokeStyle = usable ? "rgba(34,120,60,0.95)" : "rgba(190,40,35,0.95)";
      ctx.lineWidth = 3; ctx.setLineDash(usable ? [] : [7, 5]);
      ctx.stroke(); ctx.setLineDash([]);
    }
    var highOk = HIGH_RETURN.every(function (p) { return !wet[k(p[0], p[1])]; });
    var lowOk = LOW_RETURN.every(function (p) { return !wet[k(p[0], p[1])]; });
    drawRoute(HIGH_RETURN, highOk);
    drawRoute(LOW_RETURN, lowOk);

    // 地标
    (sample.landmarks || []).forEach(function (lm) {
      var px = tr.X(sample.xs[lm.i]), py = tr.Y(sample.ys[lm.j]);
      ctx.beginPath(); ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = lm.kind === "saddle" ? "#b3342b"
        : (lm.kind === "peak" ? "#7a3b12" : "#1f6f8b");
      ctx.fill(); ctx.lineWidth = 1.4; ctx.strokeStyle = "#fff"; ctx.stroke();
      ctx.font = 'bold 11px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,253,247,0.9)";
      ctx.strokeText(lm.name, px + 6, py - 6);
      ctx.fillStyle = "#4a2a10"; ctx.fillText(lm.name, px + 6, py - 6);
    });

    renderReadout(wet, highOk, lowOk, flood.count);
  }

  function renderReadout(wet, highOk, lowOk, count) {
    var sc = sample.scenario;
    function row(name, node) {
      return name + " (" + node[0] + "," + node[1] + ") h=" +
        fmt(sample.z[node[1]][node[0]]) + "：" +
        (wet[k(node[0], node[1])] ? "<span class='bad'>已漫</span>"
          : "<span class='ok'>干燥</span>");
    }
    $("readout").innerHTML =
      "潮水位 <b>W=" + fmt(state.water) + "</b> · 连通淹没节点 <b>" + count + "</b><br>" +
      row("南垭口（低）", sc.lowSaddle) + "<br>" +
      row("北垭口（高）", sc.highSaddle) + "<br>" +
      row("家园", sc.home) +
      "<hr>" +
      "经高垭口回程：<b class='" + (highOk ? "ok" : "bad") + "'>" +
      (highOk ? "步行者能用 ✓" : "已断 ✗") + "</b><br>" +
      "经低垭口回程：<b class='" + (lowOk ? "ok" : "bad") + "'>" +
      (lowOk ? "步行者能用 ✓" : "被漫水切断 ✗") + "</b>";
    $("waterVal").textContent = fmt(state.water);
  }

  function init() {
    var slider = $("water");
    slider.value = state.water;
    slider.addEventListener("input", function () {
      state.water = parseFloat(this.value);
      draw();
    });
    window.addEventListener("resize", draw);
    draw();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", init);
  else init();
})();
