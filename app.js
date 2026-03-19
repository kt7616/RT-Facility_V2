// ================================================================
// 放射線治療施設マップ - メインアプリケーション
// DIRAC/RT フィルター + OSRM GeoJSON メッシュ + 人口集計テーブル
// ================================================================

"use strict";

// --- 定数 ---
const TIME_BREAKS = [0, 15, 30, 45, 60, 90, 120, 180, Infinity];
const TIME_LABELS = [
  "15分以内", "15-30分", "30-45分", "45-60分",
  "60-90分", "90-120分", "120-180分", "180分超"
];
const TIME_PALETTES = {
  coolwarm: {
    colors: ["#2166ac","#4393c3","#92c5de","#fddbc7","#f4a582","#d6604d","#b2182b","#67001f"]
  },
  rainbow: {
    colors: ["#3288bd","#66c2a5","#abdda4","#e6f598","#fee08b","#fdae61","#f46d43","#d53e4f"]
  },
  turbo: {
    colors: ["#30123b","#4560d6","#1ae4b6","#71fd5f","#c5ef33","#f9ba38","#cb2b03","#7a0402"]
  },
  plasma: {
    colors: ["#0c0786","#45039e","#9b179e","#bc3685","#d7566c","#ec7853","#fcc726","#eff821"]
  },
  cividis: {
    colors: ["#00204c","#00336e","#565c6c","#6f7073","#898578","#a69c75","#e3cd5b","#ffe945"]
  },
  heat: {
    colors: ["#ffffcc","#ffeda0","#feb24c","#fd8d3c","#fc4e2a","#e31a1c","#800026","#4d004b"]
  },
};
const MESH_FILL_OPACITY = 0.75;

// --- 人口カラースケール ---
const POP_BREAKS = [0, 10, 25, 75, 200, 500, 1500, 4000, 10000, 25000, Infinity];
const POP_LABELS = [
  "10人未満", "10-25", "25-75", "75-200", "200-500",
  "500-1500", "1500-4000", "4000-1万", "1-2.5万", "2.5万人超"
];
const POP_PALETTES = {
  coolwarm: {
    name: "青→灰→赤",
    colors: ["#2166ac","#4393c3","#92c5de","#d1e5f0","#e0e0e0",
             "#fddbc7","#f4a582","#d6604d","#b2182b","#67001f"]
  },
  rainbow: {
    name: "Spectral（レインボー）",
    colors: ["#3288bd","#66c2a5","#abdda4","#e6f598","#fee08b",
             "#fdae61","#f46d43","#d53e4f","#9e0142","#5e004f"]
  },
  turbo: {
    name: "Turbo（改良レインボー）",
    colors: ["#30123b","#4560d6","#36a8f9","#1ae4b6","#71fd5f",
             "#c5ef33","#f9ba38","#f66b18","#cb2b03","#7a0402"]
  },
  plasma: {
    name: "Plasma（紫→橙→黄）",
    colors: ["#0c0786","#45039e","#7200a8","#9b179e","#bc3685",
             "#d7566c","#ec7853","#fa9d3a","#fcc726","#eff821"]
  },
  cividis: {
    name: "Cividis（色覚配慮）",
    colors: ["#00204c","#00336e","#37476b","#565c6c","#6f7073",
             "#898578","#a69c75","#c3b46c","#e3cd5b","#ffe945"]
  },
  heat: {
    name: "YlOrRd（黄→橙→赤）",
    colors: ["#ffffcc","#ffeda0","#fed976","#feb24c","#fd8d3c",
             "#fc4e2a","#e31a1c","#bd0026","#800026","#4d004b"]
  },
};
let colorPalette = "coolwarm";

// --- 状態管理 ---
let map;
let allFacilities = [];
let rtCategories = {};
let prefectures = [];
let prefData = {};      // { code: { mesh, durMatrix, muni, border, loaded, loading } }
let prefLayers = {};    // { code: { meshLayer, muniLayer, borderLayer } }
let markerLayer;
let activeSet = new Set();
let manualOverrides = {};
let markers = {};
let debounceTimer = null;
let loadedCount = 0;
let meshMode = "travel"; // "travel" | "population" | "off"
let smoothGradient = true;
let summaryPrefCode = "all";
let meshLookup = {};    // { mesh_code: { population, travel_min, nearest } }
let legendControl = null;
let tileLayer = null;
let pinnedPopup = null;

// --- マーカー色（全施設統一） ---
const MARKER_COLOR_ON = "#4a90d9";
const MARKER_COLOR_OFF = "#ccc";

// ================================================================
// ユーティリティ
// ================================================================

function classifyTime(minutes) {
  for (let i = 1; i < TIME_BREAKS.length; i++) {
    if (minutes <= TIME_BREAKS[i]) return i - 1;
  }
  return TIME_LABELS.length - 1;
}

function classifyPop(pop) {
  for (var i = 1; i < POP_BREAKS.length; i++) {
    if (pop <= POP_BREAKS[i]) return i - 1;
  }
  return POP_LABELS.length - 1;
}

// 色の線形補間（グラデーション用）
function lerpColor(c1, c2, t) {
  var r1 = parseInt(c1.slice(1, 3), 16), g1 = parseInt(c1.slice(3, 5), 16), b1 = parseInt(c1.slice(5, 7), 16);
  var r2 = parseInt(c2.slice(1, 3), 16), g2 = parseInt(c2.slice(3, 5), 16), b2 = parseInt(c2.slice(5, 7), 16);
  var r = Math.round(r1 + (r2 - r1) * t);
  var g = Math.round(g1 + (g2 - g1) * t);
  var b = Math.round(b1 + (b2 - b1) * t);
  return "#" + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

// breaks[0..n] の区間に colors[0..n-1] を配置し、値に応じて滑らかに補間
function gradientColor(value, breaks, colors) {
  var n = colors.length;
  if (value <= breaks[0]) return colors[0];
  if (value >= breaks[n - 1]) return colors[n - 1];
  for (var i = 1; i < n; i++) {
    if (value <= breaks[i]) {
      var t = (value - breaks[i - 1]) / (breaks[i] - breaks[i - 1]);
      return lerpColor(colors[i - 1], colors[i], t);
    }
  }
  return colors[n - 1];
}

// 緯度経度から8桁メッシュコードを算出 (JIS X 0410)
function latLngToMeshCode(lat, lon) {
  var AA = Math.floor(lat * 1.5);
  var BB = Math.floor(lon) - 100;
  var C = Math.floor((lat - AA / 1.5) * 12);
  var D = Math.floor((lon - BB - 100) * 8);
  var E = Math.floor((lat - AA / 1.5 - C / 12) * 120);
  var F = Math.floor((lon - BB - 100 - D / 8) * 80);
  return "" + AA + ("0" + BB).slice(-2) + C + D + E + F;
}

// Mercator Y変換（Leaflet SphericalMercatorと同一）
function latToMercY(lat) {
  var rad = lat * Math.PI / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function formatNumber(n) {
  return n.toLocaleString("ja-JP");
}

function escapeAttr(str) {
  return str.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
            .replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// ================================================================
// データ読み込み
// ================================================================

async function loadJSON(url, retries) {
  if (retries === undefined) retries = 3;
  for (var attempt = 0; attempt < retries; attempt++) {
    try {
      var res = await fetch(url + "?_t=" + Date.now());
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (e) {
      if (attempt < retries - 1) {
        await new Promise(function (r) { setTimeout(r, 500 * (attempt + 1)); });
      } else {
        throw new Error("Failed to load: " + url + " (" + e.message + ")");
      }
    }
  }
}

async function loadInitialData() {
  const [prefList, facData] = await Promise.all([
    loadJSON("data/prefectures.json"),
    loadJSON("data/facilities.json")
  ]);
  prefectures = prefList;
  allFacilities = facData.facilities;
  rtCategories = facData.rt_categories;

  // 都道府県データ構造を初期化
  prefectures.forEach(function (p) {
    prefData[p.code] = { loaded: false, loading: false };
    prefLayers[p.code] = {
      bgLayer: L.layerGroup(),
      muniLayer: L.layerGroup(),
      meshLayer: L.layerGroup(),
      borderLayer: L.layerGroup()
    };
  });
}

async function loadPrefectureData(code) {
  if (prefData[code].loaded || prefData[code].loading) return;
  prefData[code].loading = true;

  var pref = prefectures.find(function (p) { return p.code === code; });
  var dir = "data/" + pref.dir_name;

  try {
    // メッシュと走行時間行列は必須、境界は任意
    var coreResults = await Promise.all([
      loadJSON(dir + "/mesh.geojson"),
      loadJSON(dir + "/dur_matrix.json")
    ]);
    prefData[code].mesh = coreResults[0];
    prefData[code].durMatrix = coreResults[1];

    // 境界ファイル（失敗してもメッシュ描画に影響なし）
    try { prefData[code].muni = await loadJSON(dir + "/muni.geojson"); } catch (e) { /* optional */ }
    try { prefData[code].border = await loadJSON(dir + "/border.geojson"); } catch (e) { /* optional */ }

    prefData[code].loaded = true;
    renderStaticLayers(code);
  } catch (e) {
    console.warn("Failed to load data for " + code + ": " + e.message);
  }

  prefData[code].loading = false;
  loadedCount++;
  updateLoadingProgress();
}

function updateLoadingProgress() {
  var el = document.getElementById("loadingOverlay");
  if (!el) return;
  var total = prefectures.length;
  var pct = Math.round(loadedCount / total * 100);
  var pref = prefectures[loadedCount - 1];
  var name = pref ? pref.name : "";
  el.textContent = "データ読み込み中... " + loadedCount + "/" + total +
    " (" + pct + "%) " + name;
}

// ================================================================
// フィルター計算
// ================================================================

function computeActiveSet() {
  var newSet = new Set();
  document.querySelectorAll('.dirac-filter:checked').forEach(function (cb) {
    var field = cb.dataset.field;
    allFacilities.forEach(function (f) {
      if (f["dirac_" + field] > 0) newSet.add(f.id);
    });
  });
  document.querySelectorAll('.rt-filter:checked').forEach(function (cb) {
    var item = cb.dataset.item;
    allFacilities.forEach(function (f) {
      if (f.rt_items.includes(item)) newSet.add(f.id);
    });
  });
  for (var id in manualOverrides) {
    if (manualOverrides[id]) newSet.add(id); else newSet.delete(id);
  }
  activeSet = newSet;
}

// ================================================================
// 走行時間計算 (OSRM dur_matrix ベース)
// ================================================================

// 施設名→IDの逆引きマップ（旧形式dur_matrix互換用）
var nameToIdMap = null;
function getNameToIdMap() {
  if (nameToIdMap) return nameToIdMap;
  nameToIdMap = {};
  allFacilities.forEach(function (f) { nameToIdMap[f.name] = f.id; });
  return nameToIdMap;
}

// 施設ID→施設名の逆引きマップ
var idToNameMap = null;
function getIdToNameMap() {
  if (idToNameMap) return idToNameMap;
  idToNameMap = {};
  allFacilities.forEach(function (f) { idToNameMap[f.id] = f.name; });
  return idToNameMap;
}

function computeTravelMin(code) {
  var data = prefData[code];
  if (!data.loaded || !data.durMatrix) return null;

  // R jsonlite の auto_unbox で単一要素が scalar になる場合に対応
  var colnames = data.durMatrix.colnames;
  if (!Array.isArray(colnames)) colnames = [colnames];
  var matrix = data.durMatrix.data;

  // activeSet に含まれる施設のインデックスを取得
  // colnamesがID形式("rt_12345")か名前形式("東北大学病院")かを自動判定
  var activeIdx = [];
  var nmap = getNameToIdMap();
  colnames.forEach(function (col, i) {
    // まずIDとして直接マッチ
    if (activeSet.has(col)) {
      activeIdx.push(i);
    } else {
      // 旧形式: 施設名 → IDに変換してマッチ
      var mappedId = nmap[col];
      if (mappedId && activeSet.has(mappedId)) {
        activeIdx.push(i);
      }
    }
  });

  if (activeIdx.length === 0) return null;

  // 各メッシュについて最小所要時間と最寄り施設を計算
  var inm = getIdToNameMap();
  return matrix.map(function (row) {
    var minDur = Infinity;
    var minIdx = -1;
    for (var j = 0; j < activeIdx.length; j++) {
      var v = row[activeIdx[j]];
      if (v >= 0 && v < minDur) { minDur = v; minIdx = activeIdx[j]; }
    }
    if (minDur === Infinity) return null;
    var facId = colnames[minIdx];
    var facName = inm[facId] || facId;
    return { min: minDur / 60, nearest: facName };
  });
}

// ================================================================
// ズーム連動スケール
// ================================================================

function getZoomScales() {
  var z = map.getZoom();
  // 共通: zoom 5→0.3, zoom 10→1.0
  var base = Math.max(0.3, Math.min(1.5, 0.3 + (z - 5) * 0.14));
  return {
    border: base,
    // 市区町村: ズームイン時にもう少し太く（都道府県より1段細い程度）
    muni: Math.max(0.3, Math.min(2.0, 0.3 + (z - 5) * 0.17)),
    // マーカー: ズームイン時に最大2倍程度
    marker: Math.max(0.3, Math.min(2.0, 0.3 + (z - 5) * 0.17)),
  };
}

function onZoomChange() {
  var s = getZoomScales();
  // 境界線の太さを更新
  prefectures.forEach(function (p) {
    var layers = prefLayers[p.code];
    layers.muniLayer.eachLayer(function (l) {
      if (l.setStyle) l.setStyle({ weight: 0.5 * s.muni });
    });
    layers.borderLayer.eachLayer(function (l) {
      if (l.setStyle) l.setStyle({ weight: 1.2 * s.border });
    });
  });
  // マーカーサイズを更新
  updateMarkerStyles();
}

// ================================================================
// 静的レイヤ描画（市区町村境界・都道府県境界）
// ================================================================

function renderStaticLayers(code) {
  var data = prefData[code];
  var layers = prefLayers[code];
  var s = getZoomScales();

  // 市区町村境界（muniPane: メッシュの下）
  if (data.muni) {
    L.geoJSON(data.muni, {
      pane: 'muniPane',
      style: { fill: false, color: "#888", weight: 0.5 * s.muni, opacity: 0.6 }
    }).addTo(layers.muniLayer);
  }

  // 都道府県境界（borderPane: メッシュの上）
  if (data.border) {
    L.geoJSON(data.border, {
      pane: 'borderPane',
      style: { fill: false, color: "#333", weight: 1.2 * s.border, opacity: 0.8 }
    }).addTo(layers.borderLayer);

    // 背景白塗り（bgPane: 最背面、背景地図OFF時に表示）
    L.geoJSON(data.border, {
      pane: 'bgPane',
      interactive: false,
      style: { fill: true, fillColor: "#fff", fillOpacity: 1, stroke: false }
    }).addTo(layers.bgLayer);
  }
}

// ================================================================
// メッシュレイヤ描画 (GeoJSON ポリゴン)
// ================================================================

function renderMeshLayer(code) {
  var data = prefData[code];
  var layers = prefLayers[code];
  if (!data.loaded || !data.mesh) return;

  layers.meshLayer.clearLayers();
  if (meshMode === "off") return;

  var features = data.mesh.features;
  var LAT_STEP = 1 / 120;
  var LON_STEP = 1 / 80;

  // 走行時間モード: travelMin必要
  var travelMin = null;
  if (meshMode === "travel") {
    travelMin = computeTravelMin(code);
    if (!travelMin) return;
  }

  // Pass 1: セル収集 + バウンディングボックス計算
  var cells = [];
  var minLat = Infinity, maxLat = -Infinity;
  var minLon = Infinity, maxLon = -Infinity;

  for (var i = 0; i < features.length; i++) {
    var pop = features[i].properties.population || 0;
    var coords = features[i].geometry.coordinates[0];
    var swLat = coords[0][1];
    var swLon = coords[0][0];
    var color, tmin, nearest;

    if (meshMode === "travel") {
      var tm = travelMin[i];
      if (tm == null) continue;
      tmin = Math.round(tm.min * 10) / 10;
      nearest = tm.nearest;
      color = smoothGradient
        ? gradientColor(tm.min, TIME_BREAKS, TIME_PALETTES[colorPalette].colors)
        : TIME_PALETTES[colorPalette].colors[classifyTime(tm.min)];
    } else {
      // population モード
      var popColors = POP_PALETTES[colorPalette].colors;
      color = smoothGradient
        ? gradientColor(pop, POP_BREAKS, popColors)
        : popColors[classifyPop(pop)];
      tmin = null;
      nearest = null;
    }

    if (swLat < minLat) minLat = swLat;
    if (swLat + LAT_STEP > maxLat) maxLat = swLat + LAT_STEP;
    if (swLon < minLon) minLon = swLon;
    if (swLon + LON_STEP > maxLon) maxLon = swLon + LON_STEP;
    cells.push({ swLat: swLat, swLon: swLon, color: color, pop: pop, tmin: tmin, nearest: nearest });
  }

  if (cells.length === 0) return;

  var cols = Math.round((maxLon - minLon) / LON_STEP);
  if (cols <= 0) return;

  // Pass 2: Mercator空間でキャンバス描画
  var mercMinY = latToMercY(minLat);
  var mercMaxY = latToMercY(maxLat);
  var mercRange = mercMaxY - mercMinY;
  var medLat = (minLat + maxLat) / 2;
  var mercCellH = latToMercY(medLat + LAT_STEP) - latToMercY(medLat);
  var mercRows = Math.max(1, Math.round(mercRange / mercCellH));

  var cvs = document.createElement('canvas');
  cvs.width = cols;
  cvs.height = mercRows;
  var ctx = cvs.getContext('2d');

  for (var j = 0; j < cells.length; j++) {
    var c = cells[j];
    var colIdx = Math.round((c.swLon - minLon) / LON_STEP);
    var mTop = latToMercY(c.swLat + LAT_STEP);
    var mBot = latToMercY(c.swLat);
    var pixTop = Math.round((mercMaxY - mTop) / mercRange * mercRows);
    var pixBot = Math.round((mercMaxY - mBot) / mercRange * mercRows);
    var pixH = pixBot - pixTop;
    if (pixH < 1) pixH = 1;
    if (colIdx >= 0 && colIdx < cols && pixTop >= 0 && pixBot <= mercRows) {
      ctx.fillStyle = c.color;
      ctx.fillRect(colIdx, pixTop, 1, pixH);
    }
    var mc = latLngToMeshCode(c.swLat + LAT_STEP / 2, c.swLon + LON_STEP / 2);
    meshLookup[mc] = { population: c.pop, travel_min: c.tmin, nearest: c.nearest };
  }

  L.imageOverlay(cvs.toDataURL(), [[minLat, minLon], [maxLat, maxLon]], {
    opacity: MESH_FILL_OPACITY,
    interactive: false,
    pane: 'meshPane',
    className: 'mesh-image'
  }).addTo(layers.meshLayer);
}

// ================================================================
// 地図初期化
// ================================================================

function initMap() {
  map = L.map("map");

  // カスタムペイン: 背景塗り(200) < 市区町村(240) < メッシュ画像(250) < 都道府県境界(450)
  map.createPane('bgPane');
  map.getPane('bgPane').style.zIndex = 200;

  map.createPane('muniPane');
  map.getPane('muniPane').style.zIndex = 240;

  map.createPane('meshPane');
  map.getPane('meshPane').style.zIndex = 250;

  map.createPane('borderPane');
  map.getPane('borderPane').style.zIndex = 450;

  map.fitBounds([[24, 122], [46, 146]]);

  tileLayer = L.tileLayer("https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", {
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">国土地理院</a> | 経路: <a href="http://project-osrm.org/">OSRM</a> / <a href="https://www.openstreetmap.org/copyright">&copy; OpenStreetMap</a>',
    maxZoom: 18
  }).addTo(map);

  // 各都道府県のレイヤグループをmapに追加（bgLayerは初期非表示）
  prefectures.forEach(function (p) {
    var layers = prefLayers[p.code];
    layers.muniLayer.addTo(map);
    layers.meshLayer.addTo(map);
    layers.borderLayer.addTo(map);
  });

  // マーカーレイヤ（メッシュの上）
  markerLayer = L.layerGroup().addTo(map);

  // メッシュホバー情報表示（マップレベルで処理）
  var meshTooltip = L.tooltip({ sticky: true, direction: "top", offset: [0, -10] });
  var lastMeshCode = null;
  map.on("mousemove", function (e) {
    if (meshMode === "off") { if (lastMeshCode) { map.closeTooltip(meshTooltip); lastMeshCode = null; } return; }
    var mc = latLngToMeshCode(e.latlng.lat, e.latlng.lng);
    if (mc === lastMeshCode) { meshTooltip.setLatLng(e.latlng); return; }
    var info = meshLookup[mc];
    if (!info) { if (lastMeshCode) { map.closeTooltip(meshTooltip); lastMeshCode = null; } return; }
    lastMeshCode = mc;
    var content;
    if (meshMode === "travel" && info.nearest) {
      content = "<b>最寄り施設：" + info.nearest + "</b><br>" +
        info.travel_min + "分 / 人口" + formatNumber(info.population);
    } else {
      content = "人口 " + formatNumber(info.population) + "人";
    }
    meshTooltip.setLatLng(e.latlng).setContent(content);
    if (!meshTooltip._map) meshTooltip.addTo(map);
  });
  map.on("mouseout", function () { map.closeTooltip(meshTooltip); lastMeshCode = null; });

  // ズーム変更時に線幅・マーカーサイズを更新
  map.on('zoomend', onZoomChange);

  addLegend();
}

// ================================================================
// 凡例
// ================================================================

function addLegend() {
  legendControl = L.control({ position: "bottomright" });
  legendControl.onAdd = function () {
    var div = L.DomUtil.create("div", "map-legend");
    return div;
  };
  legendControl.addTo(map);
  updateLegend();
}

function updateLegend() {
  if (!legendControl || !legendControl.getContainer()) return;
  var div = legendControl.getContainer();
  if (meshMode === "off") {
    div.style.display = "none";
    return;
  }
  div.style.display = "";
  var labels, colors, title, note;
  if (meshMode === "population") {
    labels = POP_LABELS; colors = POP_PALETTES[colorPalette].colors;
    title = "メッシュ人口<br>(1kmメッシュ)";
    note = "※令和2年国勢調査";
  } else {
    labels = TIME_LABELS; colors = TIME_PALETTES[colorPalette].colors;
    title = "最寄り施設への<br>推定走行時間";
    note = "※OSRMによる自動車走行時間推計";
  }
  var html = "<b>" + title + "</b><br>";
  if (smoothGradient) {
    // グラデーションバー
    var stops = colors.map(function (c, i) {
      return c + " " + Math.round(i / (colors.length - 1) * 100) + "%";
    }).join(",");
    html += '<div style="height:14px;border-radius:3px;margin:6px 0 4px;border:1px solid rgba(0,0,0,0.1);background:linear-gradient(to right,' + stops + ')"></div>';
    var keyBreaks, keySuffix;
    if (meshMode === "population") {
      keyBreaks = [0, 75, 500, 4000, "2.5万+"];
    } else {
      keyBreaks = ["0", "30", "60", "120", "180+"];
      keySuffix = "分";
    }
    html += '<div style="display:flex;justify-content:space-between;font-size:10px;color:#666">';
    keyBreaks.forEach(function (v) {
      html += "<span>" + v + (keySuffix && String(v).indexOf("+") === -1 ? keySuffix : "") + "</span>";
    });
    html += "</div>";
  } else {
    labels.forEach(function (label, i) {
      html += '<i style="background:' + colors[i] + '"></i>' + label + "<br>";
    });
  }
  html += '<div class="legend-note">' + note + '</div>';
  div.innerHTML = html;
}

// ================================================================
// マーカー描画
// ================================================================

function renderMarkers() {
  markerLayer.clearLayers();
  markers = {};
  var s = getZoomScales().marker;

  allFacilities.forEach(function (f) {
    var isActive = activeSet.has(f.id);
    var marker = L.circleMarker([f.lat, f.lon], {
      radius: 6 * s,
      fillColor: isActive ? MARKER_COLOR_ON : "#ccc",
      color: isActive ? "#333" : "#666",
      weight: 1,
      fillOpacity: isActive ? 0.9 : 1.0,
      pane: "markerPane",
    });
    marker.bindPopup(buildPopupContent(f), {
      direction: "top", offset: [0, -6], closeButton: false, autoPan: false
    });
    marker.on("mouseover", function () {
      if (!pinnedPopup) marker.openPopup();
    });
    marker.on("mouseout", function () {
      if (!pinnedPopup) marker.closePopup();
    });
    marker.on("click", function () { toggleFacility(f.id); });
    marker.on("contextmenu", function (e) {
      // 既存のピン留めポップアップを閉じる
      if (pinnedPopup) { map.removeLayer(pinnedPopup); pinnedPopup = null; }
      marker.closePopup();
      pinnedPopup = L.popup({ closeButton: true, autoPan: true })
        .setLatLng(e.latlng)
        .setContent(buildPopupContent(f))
        .openOn(map);
      pinnedPopup.on("remove", function () { pinnedPopup = null; });
    });
    marker.addTo(markerLayer);
    markers[f.id] = marker;
  });
}

function updateMarkerStyles() {
  var s = getZoomScales().marker;
  allFacilities.forEach(function (f) {
    var m = markers[f.id];
    if (!m) return;
    var isActive = activeSet.has(f.id);
    m.setStyle({
      radius: 6 * s,
      fillColor: isActive ? MARKER_COLOR_ON : "#ccc",
      color: isActive ? "#333" : "#666",
      weight: 1,
      fillOpacity: isActive ? 0.9 : 1.0,
    });
    if (isActive) m.bringToFront();
  });
}

// ================================================================
// 施設トグル
// ================================================================

function toggleFacility(id) {
  var isCurrentlyActive = activeSet.has(id);
  manualOverrides[id] = !isCurrentlyActive;
  computeActiveSet();
  updateMarkerStyles();
  refreshAllMeshLayers();
  updateStats();
  updateSummaryTable();
}

// ================================================================
// メッシュ更新
// ================================================================

function refreshAllMeshLayers() {
  meshLookup = {};
  prefectures.forEach(function (p) {
    if (!prefData[p.code].loaded) return;
    renderMeshLayer(p.code);
  });
}

function setMeshMode(mode) {
  meshMode = mode;
  var visible = (mode !== "off");
  var basemapOn = document.getElementById("basemapToggle") && document.getElementById("basemapToggle").checked;
  prefectures.forEach(function (p) {
    var layers = prefLayers[p.code];
    if (visible) {
      // 市区町村は背景地図ON時のみ表示
      if (basemapOn && !map.hasLayer(layers.muniLayer)) layers.muniLayer.addTo(map);
      if (!map.hasLayer(layers.meshLayer)) layers.meshLayer.addTo(map);
      if (!map.hasLayer(layers.borderLayer)) layers.borderLayer.addTo(map);
    } else {
      if (map.hasLayer(layers.muniLayer)) map.removeLayer(layers.muniLayer);
      if (map.hasLayer(layers.meshLayer)) map.removeLayer(layers.meshLayer);
      if (map.hasLayer(layers.borderLayer)) map.removeLayer(layers.borderLayer);
    }
  });
  if (visible) refreshAllMeshLayers();
  updateLegend();
  updateSummaryTable();
}

function setMarkerVisibility(visible) {
  if (visible) {
    if (!map.hasLayer(markerLayer)) markerLayer.addTo(map);
  } else {
    if (map.hasLayer(markerLayer)) map.removeLayer(markerLayer);
  }
}

// ================================================================
// サイドバー構築
// ================================================================

function buildSidebar() {
  var sidebar = document.getElementById("sidebar");
  var html = '<div class="stats-panel" id="statsPanel"></div>';

  // --- 表示切替 ---
  html += '<div class="filter-section mesh-toggle">';
  html += '<label class="filter-label">';
  html += '<span class="filter-text" style="font-weight:bold">メッシュ表示</span>';
  html += '<select id="meshModeSelect" style="padding:3px 6px;font-size:12px;border:1px solid #d5d9e0;border-radius:5px;background:#fff">';
  html += '<option value="travel" selected>走行時間</option>';
  html += '<option value="population">人口</option>';
  html += '<option value="off">OFF</option>';
  html += '</select>';
  html += '</label>';
  html += '<label class="filter-label" id="paletteRow">';
  html += '<span class="filter-text" style="font-weight:bold">配色</span>';
  html += '<select id="colorPaletteSelect" style="padding:3px 6px;font-size:12px;border:1px solid #d5d9e0;border-radius:5px;background:#fff">';
  Object.keys(POP_PALETTES).forEach(function (key) {
    var sel = key === colorPalette ? " selected" : "";
    html += '<option value="' + key + '"' + sel + '>' + POP_PALETTES[key].name + '</option>';
  });
  html += '</select>';
  html += '</label>';
  html += '<label class="filter-label" id="gradientRow">';
  html += '<input type="checkbox" id="gradientToggle" checked>';
  html += '<span class="filter-text" style="font-weight:bold">グラデーション表示</span>';
  html += '</label>';
  html += '<label class="filter-label">';
  html += '<input type="checkbox" id="markerToggle" checked>';
  html += '<span class="filter-text" style="font-weight:bold">施設マーカー表示</span>';
  html += '</label>';
  html += '<label class="filter-label">';
  html += '<input type="checkbox" id="basemapToggle" checked>';
  html += '<span class="filter-text" style="font-weight:bold">背景地図</span>';
  html += '</label></div>';

  // --- 全ON/全OFF/リセット ボタン ---
  html += '<div class="filter-section filter-buttons">';
  html += '<button onclick="selectAllFiltered()">全ON</button>';
  html += '<button onclick="deselectAllFiltered()">全OFF</button>';
  html += '<button onclick="resetToDefaults()">リセット</button>';
  html += '</div>';

  // --- DIRAC フィルター ---
  html += '<div class="filter-section">';
  html += '<h3 class="section-title">DIRAC 装置フィルター</h3>';
  html += '<p class="section-desc">装置保有施設を選択</p>';
  var diracFilters = [
    { field: "photon", label: "X線・電子線治療装置", checked: true },
    { field: "proton", label: "粒子線治療装置", checked: true },
    { field: "brachy", label: "密封小線源治療装置", checked: false },
  ];
  diracFilters.forEach(function (df) {
    var count = allFacilities.filter(function (f) { return f["dirac_" + df.field] > 0; }).length;
    var checked = df.checked ? "checked" : "";
    html += '<label class="filter-label">';
    html += '<input type="checkbox" class="dirac-filter" data-field="' + df.field + '" ' + checked + '>';
    html += '<span class="filter-text">' + df.label + '</span>';
    html += '<span class="filter-count">' + count + '</span>';
    html += '</label>';
  });
  html += '</div>';

  // --- RT 施設基準フィルター ---
  html += '<div class="filter-section">';
  html += '<h3 class="section-title">施設基準フィルター</h3>';
  html += '<p class="section-desc">チェックで該当施設をON（和集合）</p>';

  var catOrder = [
    "外部照射（体外照射）", "定位放射線治療", "放射線治療管理・体制",
    "密封小線源治療", "粒子線治療", "核医学治療・放射性同位元素内用療法関連",
    "ホウ素中性子捕捉療法",
  ];
  var shortNames = {
    "強度変調放射線治療（ＩＭＲＴ）": "IMRT（強度変調）",
    "画像誘導放射線治療（ＩＧＲＴ）": "IGRT（画像誘導）",
    "体外照射呼吸性移動対策加算": "呼吸性移動対策（体外）",
    "定位放射線治療": "定位放射線治療（SRT/SRS）",
    "定位放射線治療呼吸性移動対策加算": "呼吸性移動対策（定位）",
    "画像誘導密封小線源治療加算": "画像誘導小線源治療",
    "放射線治療病室管理加算（治療用放射性同位元素による場合）": "治療病室管理（RI）",
    "放射線治療病室管理加算（密封小線源による場合）": "治療病室管理（小線源）",
  };

  var orderedCats = catOrder.filter(function (c) { return c in rtCategories; });
  Object.keys(rtCategories).forEach(function (c) {
    if (!orderedCats.includes(c)) orderedCats.push(c);
  });

  orderedCats.forEach(function (cat) {
    var items = rtCategories[cat];
    if (!items) return;
    var catCount = allFacilities.filter(function (f) {
      return items.some(function (item) { return f.rt_items.includes(item); });
    }).length;
    var isDefaultCat = (cat === "外部照射（体外照射）" || cat === "定位放射線治療" || cat === "粒子線治療");
    var openClass = isDefaultCat ? " open" : "";
    var arrowOpen = isDefaultCat ? " open" : "";

    html += '<div class="rt-category">';
    html += '<div class="rt-cat-header" onclick="toggleCatSection(this)">';
    html += '<span class="arrow' + arrowOpen + '">&#9654;</span>';
    html += '<input type="checkbox" class="cat-checkbox" data-cat="' + escapeAttr(cat) + '" onclick="onCatCheckboxClick(event, this)">';
    html += '<span class="cat-label">' + cat + '</span>';
    html += '<span class="cat-count">' + catCount + '</span>';
    html += '</div>';
    html += '<div class="rt-cat-items' + openClass + '">';
    items.forEach(function (item) {
      var count = allFacilities.filter(function (f) { return f.rt_items.includes(item); }).length;
      var displayName = shortNames[item] || item;
      var checked = isDefaultCat ? " checked" : "";
      html += '<label class="filter-label">';
      html += '<input type="checkbox" class="rt-filter" data-item="' + escapeAttr(item) + '" data-cat="' + escapeAttr(cat) + '"' + checked + '>';
      html += '<span class="filter-text">' + displayName + '</span>';
      html += '<span class="filter-count">' + count + '</span>';
      html += '</label>';
    });
    html += '</div></div>';
  });
  html += '</div>';

  // --- 凡例 ---
  html += '<div class="filter-section">';
  html += '<h3 class="section-title">マーカー凡例</h3>';
  html += '<div class="legend-items">';
  html += '<div class="legend-item"><span class="legend-dot" style="background:#4a90d9"></span>選択中の施設</div>';
  html += '<div class="legend-item"><span class="legend-dot" style="background:#ccc"></span>非選択</div>';
  html += '</div></div>';

  // --- 出典 ---
  html += '<div class="filter-section credit-section">';
  html += '<h3 class="section-title">データソース</h3>';
  html += '<ul class="credit-list">';
  html += '<li><b>施設基準:</b> <a href="https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryouhoken/shisetsukijun/index.html" target="_blank">地方厚生局 届出受理名簿</a></li>';
  html += '<li><b>DIRAC:</b> <a href="https://dirac.iaea.org/" target="_blank">IAEA DIRAC</a></li>';
  html += '<li><b>人口:</b> <a href="https://www.e-stat.go.jp/" target="_blank">令和2年国勢調査 (e-Stat)</a></li>';
  html += '<li><b>走行時間:</b> <a href="http://project-osrm.org/" target="_blank">OSRM</a> / <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a></li>';
  html += '<li><b>行政境界:</b> <a href="https://gadm.org/" target="_blank">GADM v4.1</a></li>';
  html += '<li><b>地図:</b> <a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">国土地理院</a></li>';
  html += '</ul></div>';

  sidebar.innerHTML = html;

  // イベントリスナー
  sidebar.querySelectorAll(".rt-filter").forEach(function (cb) {
    cb.addEventListener("change", function () {
      updateCatCheckboxStates();
      onFilterChange();
    });
  });
  sidebar.querySelectorAll(".dirac-filter").forEach(function (cb) {
    cb.addEventListener("change", onFilterChange);
  });
  document.getElementById("meshModeSelect").addEventListener("change", function () {
    setMeshMode(this.value);
    document.getElementById("paletteRow").style.display = this.value !== "off" ? "" : "none";
    document.getElementById("gradientRow").style.display = this.value !== "off" ? "" : "none";
  });
  document.getElementById("colorPaletteSelect").addEventListener("change", function () {
    colorPalette = this.value;
    refreshAllMeshLayers();
    updateLegend();
    updateSummaryTable();
  });
  document.getElementById("gradientToggle").addEventListener("change", function () {
    smoothGradient = this.checked;
    refreshAllMeshLayers();
    updateLegend();
  });
  document.getElementById("markerToggle").addEventListener("change", function () {
    setMarkerVisibility(this.checked);
  });
  document.getElementById("basemapToggle").addEventListener("change", function () {
    if (this.checked) {
      if (!map.hasLayer(tileLayer)) tileLayer.addTo(map);
      prefectures.forEach(function (p) {
        var layers = prefLayers[p.code];
        if (map.hasLayer(layers.bgLayer)) map.removeLayer(layers.bgLayer);
        if (!map.hasLayer(layers.muniLayer)) layers.muniLayer.addTo(map);
      });
      map.getContainer().style.background = "";
    } else {
      if (map.hasLayer(tileLayer)) map.removeLayer(tileLayer);
      prefectures.forEach(function (p) {
        var layers = prefLayers[p.code];
        if (!map.hasLayer(layers.bgLayer)) layers.bgLayer.addTo(map);
        if (map.hasLayer(layers.muniLayer)) map.removeLayer(layers.muniLayer);
      });
      map.getContainer().style.background = "#e8e8e8";
    }
  });

  // 親チェックボックスの初期状態を設定
  updateCatCheckboxStates();
}

function toggleCatSection(header) {
  header.nextElementSibling.classList.toggle("open");
  header.querySelector(".arrow").classList.toggle("open");
}

function onCatCheckboxClick(event, cb) {
  event.stopPropagation();
  var cat = cb.dataset.cat;
  var checked = cb.checked;
  cb.indeterminate = false;
  document.querySelectorAll('.rt-filter').forEach(function (child) {
    if (child.dataset.cat === cat) child.checked = checked;
  });
  if (checked) {
    var header = cb.closest('.rt-cat-header');
    var items = header.nextElementSibling;
    if (!items.classList.contains('open')) {
      items.classList.add('open');
      header.querySelector('.arrow').classList.add('open');
    }
  }
  manualOverrides = {};
  scheduleUpdate();
}

function updateCatCheckboxStates() {
  document.querySelectorAll('.cat-checkbox[data-cat]').forEach(function (catCb) {
    var cat = catCb.dataset.cat;
    var total = 0, checked = 0;
    document.querySelectorAll('.rt-filter').forEach(function (child) {
      if (child.dataset.cat === cat) { total++; if (child.checked) checked++; }
    });
    if (checked === 0) {
      catCb.checked = false;
      catCb.indeterminate = false;
    } else if (checked === total) {
      catCb.checked = true;
      catCb.indeterminate = false;
    } else {
      catCb.checked = false;
      catCb.indeterminate = true;
    }
  });
}

// ================================================================
// フィルター変更ハンドラ
// ================================================================

function onFilterChange() {
  manualOverrides = {};
  scheduleUpdate();
}

function scheduleUpdate() {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(function () {
    computeActiveSet();
    updateMarkerStyles();
    refreshAllMeshLayers();
    updateStats();
    updateSummaryTable();
  }, 200);
}

// ================================================================
// 統計パネル
// ================================================================

function updateStats() {
  var panel = document.getElementById("statsPanel");
  if (!panel) return;
  var total = allFacilities.length;
  var active = activeSet.size;
  var bySource = { rt: 0, dirac: 0, both: 0 };
  activeSet.forEach(function (id) {
    var f = allFacilities.find(function (fac) { return fac.id === id; });
    if (f) bySource[f.source]++;
  });
  panel.innerHTML =
    '<div class="stat-main">表示中: <b>' + active + '</b> / ' + total + ' 施設</div>' +
    '<div class="stat-breakdown">' +
    '<span class="stat-chip both">両方: ' + bySource.both + '</span>' +
    '<span class="stat-chip rt">施設基準: ' + bySource.rt + '</span>' +
    '<span class="stat-chip dirac">DIRAC: ' + bySource.dirac + '</span>' +
    '</div>';
}

// ================================================================
// 人口集計テーブル
// ================================================================

function buildSummarySelect() {
  var sel = document.getElementById("summaryPrefSelect");
  if (!sel) return;

  var html = '<option value="all"' + (summaryPrefCode === "all" ? " selected" : "") + '>全都道府県</option>';
  prefectures.forEach(function (p) {
    var selected = p.code === summaryPrefCode ? " selected" : "";
    html += '<option value="' + p.code + '"' + selected + '>' + p.name + '</option>';
  });
  sel.innerHTML = html;

  sel.addEventListener("change", function () {
    summaryPrefCode = this.value;
    updateSummaryTable();
  });
}

function updateSummaryTable() {
  var tbody = document.querySelector("#summaryTable tbody");
  if (!tbody) return;

  var targetPrefs = summaryPrefCode === "all"
    ? prefectures
    : prefectures.filter(function (p) { return p.code === summaryPrefCode; });

  if (meshMode === "population") {
    // 人口帯別集計
    var bins = POP_LABELS.map(function () { return { count: 0, pop: 0 }; });
    var totalPop = 0;

    targetPrefs.forEach(function (p) {
      var data = prefData[p.code];
      if (!data || !data.loaded || !data.mesh) return;
      data.mesh.features.forEach(function (f) {
        var pop = f.properties.population || 0;
        var cat = classifyPop(pop);
        bins[cat].count++;
        bins[cat].pop += pop;
        totalPop += pop;
      });
    });

    tbody.innerHTML = "";
    var cumPop = 0;
    bins.forEach(function (bin, i) {
      cumPop += bin.pop;
      var pct = totalPop > 0 ? (bin.pop / totalPop * 100) : 0;
      var cumPct = totalPop > 0 ? (cumPop / totalPop * 100) : 0;
      var tr = document.createElement("tr");
      tr.className = "pct-bar";
      tr.style.setProperty("--bar-w", pct + "%");
      tr.innerHTML =
        '<td style="color:' + POP_PALETTES[colorPalette].colors[i] + ';font-weight:bold">' + POP_LABELS[i] + "</td>" +
        "<td>" + formatNumber(bin.count) + "</td>" +
        "<td>" + formatNumber(bin.pop) + "</td>" +
        "<td>" + pct.toFixed(1) + "</td>" +
        "<td>" + cumPct.toFixed(1) + "</td>";
      tbody.appendChild(tr);
    });
  } else {
    // 走行時間帯別集計（従来）
    var bins = TIME_LABELS.map(function () { return { count: 0, pop: 0 }; });
    var totalPop = 0;

    targetPrefs.forEach(function (p) {
      var data = prefData[p.code];
      if (!data || !data.loaded) return;
      var travelMin = computeTravelMin(p.code);
      if (!travelMin) return;
      var features = data.mesh.features;
      travelMin.forEach(function (tm, i) {
        if (tm == null) return;
        var cat = classifyTime(tm.min);
        var pop = features[i].properties.population || 0;
        bins[cat].count++;
        bins[cat].pop += pop;
        totalPop += pop;
      });
    });

    tbody.innerHTML = "";
    var cumPop = 0;
    bins.forEach(function (bin, i) {
      cumPop += bin.pop;
      var pct = totalPop > 0 ? (bin.pop / totalPop * 100) : 0;
      var cumPct = totalPop > 0 ? (cumPop / totalPop * 100) : 0;
      var tr = document.createElement("tr");
      tr.className = "pct-bar";
      tr.style.setProperty("--bar-w", pct + "%");
      tr.innerHTML =
        '<td style="color:' + TIME_PALETTES[colorPalette].colors[i] + ';font-weight:bold">' + TIME_LABELS[i] + "</td>" +
        "<td>" + formatNumber(bin.count) + "</td>" +
        "<td>" + formatNumber(bin.pop) + "</td>" +
        "<td>" + pct.toFixed(1) + "</td>" +
        "<td>" + cumPct.toFixed(1) + "</td>";
      tbody.appendChild(tr);
    });
  }
}

// ================================================================
// 検索機能
// ================================================================

function initSearch() {
  var input = document.getElementById("searchInput");
  var results = document.getElementById("searchResults");
  if (!input || !results) return;

  input.addEventListener("input", function () {
    var q = input.value.trim().toLowerCase();
    if (q.length < 2) { results.innerHTML = ""; results.classList.remove("open"); return; }
    var matches = allFacilities.filter(function (f) {
      return f.name.toLowerCase().includes(q) ||
        (f.name_en && f.name_en.toLowerCase().includes(q)) ||
        (f.address && f.address.toLowerCase().includes(q));
    }).slice(0, 10);

    if (matches.length === 0) {
      results.innerHTML = '<div class="search-item">該当なし</div>';
    } else {
      results.innerHTML = matches.map(function (f) {
        return '<div class="search-item" data-id="' + f.id + '">' +
          f.name + '<small>' + (f.address || "") + '</small></div>';
      }).join("");
    }
    results.classList.add("open");

    results.querySelectorAll(".search-item[data-id]").forEach(function (el) {
      el.addEventListener("click", function () {
        var fac = allFacilities.find(function (f) { return f.id === el.dataset.id; });
        if (fac) {
          map.setView([fac.lat, fac.lon], 12);
          if (!activeSet.has(fac.id)) {
            manualOverrides[fac.id] = true;
            computeActiveSet();
            updateMarkerStyles();
            refreshAllMeshLayers();
            updateStats();
            updateSummaryTable();
          }
          if (markers[fac.id]) markers[fac.id].openPopup();
        }
        results.classList.remove("open");
        input.value = "";
      });
    });
  });
  document.addEventListener("click", function (e) {
    if (!e.target.closest(".search-box")) results.classList.remove("open");
  });
}

// ================================================================
// ポップアップ
// ================================================================

function buildPopupContent(f) {
  var html = '<div class="popup-content">';
  html += '<div class="popup-name">' + f.name + '</div>';
  if (f.name_en) html += '<div class="popup-en">' + f.name_en + '</div>';
  if (f.address) html += '<div class="popup-addr">' + f.address + '</div>';
  if (f.pref_name) html += '<div class="popup-pref">' + f.pref_name + '</div>';
  if (f.dirac_photon > 0 || f.dirac_proton > 0 || f.dirac_brachy > 0) {
    html += '<div class="popup-section">DIRAC装置:</div>';
    if (f.dirac_photon > 0) html += '<div class="popup-item">X線・電子線: ' + f.dirac_photon + '台</div>';
    if (f.dirac_proton > 0) html += '<div class="popup-item">粒子線: ' + f.dirac_proton + '台</div>';
    if (f.dirac_brachy > 0) html += '<div class="popup-item">小線源: ' + f.dirac_brachy + '台</div>';
  }
  if (f.rt_items.length > 0) {
    html += '<div class="popup-section">施設基準 (' + f.rt_items.length + '項目):</div>';
    f.rt_items.forEach(function (item) { html += '<div class="popup-item">' + item + '</div>'; });
  }
  html += '</div>';
  return html;
}

// ================================================================
// 集計テーブル リサイズ
// ================================================================

function initSummaryResize() {
  var handle = document.getElementById("summaryResizeHandle");
  var section = document.getElementById("summarySection");
  if (!handle || !section) return;
  var startY, startH;
  handle.addEventListener("mousedown", function (e) {
    e.preventDefault();
    startY = e.clientY;
    startH = section.offsetHeight;
    function onMove(ev) {
      var newH = startH - (ev.clientY - startY);
      newH = Math.max(80, Math.min(newH, window.innerHeight * 0.6));
      section.style.height = newH + "px";
      if (map) map.invalidateSize();
    }
    function onUp() {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  // タッチ対応
  handle.addEventListener("touchstart", function (e) {
    var touch = e.touches[0];
    startY = touch.clientY;
    startH = section.offsetHeight;
    function onTouchMove(ev) {
      ev.preventDefault();
      var t = ev.touches[0];
      var newH = startH - (t.clientY - startY);
      newH = Math.max(80, Math.min(newH, window.innerHeight * 0.6));
      section.style.height = newH + "px";
      if (map) map.invalidateSize();
    }
    function onTouchEnd() {
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onTouchEnd);
    }
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onTouchEnd);
  }, { passive: false });
}

// ================================================================
// 免責事項モーダル
// ================================================================

function initDisclaimer() {
  var check = document.getElementById("agreeCheck");
  var btn = document.getElementById("agreeBtn");
  var closeBtn = document.getElementById("closeBtn");
  var modal = document.getElementById("disclaimerModal");
  if (check && btn) {
    check.addEventListener("change", function () { btn.classList.toggle("enabled", check.checked); });
    btn.addEventListener("click", function () { if (check.checked) modal.classList.add("hidden"); });
  }
  if (closeBtn) closeBtn.addEventListener("click", function () { modal.classList.add("hidden"); });
}

function showDisclaimer() {
  var modal = document.getElementById("disclaimerModal");
  document.getElementById("agreeSection").classList.add("hidden");
  document.getElementById("closeSection").classList.remove("hidden");
  modal.classList.remove("hidden");
}

// ================================================================
// ツールバー
// ================================================================

function selectAllFiltered() {
  document.querySelectorAll(".dirac-filter, .rt-filter").forEach(function (cb) { cb.checked = true; });
  manualOverrides = {};
  updateCatCheckboxStates();
  scheduleUpdate();
}

function deselectAllFiltered() {
  document.querySelectorAll(".dirac-filter, .rt-filter").forEach(function (cb) { cb.checked = false; });
  manualOverrides = {};
  updateCatCheckboxStates();
  scheduleUpdate();
}

function resetToDefaults() {
  var defaultCats = ["外部照射（体外照射）", "定位放射線治療", "粒子線治療"];
  var defaultDirac = { photon: true, proton: true, brachy: false };
  document.querySelectorAll(".rt-filter").forEach(function (cb) {
    cb.checked = defaultCats.indexOf(cb.dataset.cat) >= 0;
  });
  document.querySelectorAll(".dirac-filter").forEach(function (cb) {
    cb.checked = !!defaultDirac[cb.dataset.field];
  });
  manualOverrides = {};
  updateCatCheckboxStates();
  scheduleUpdate();
}

// ================================================================
// 起動
// ================================================================

(async function main() {
  initDisclaimer();
  var overlay = document.getElementById("loadingOverlay");

  try {
    // Phase 1: 基礎データ読み込み
    overlay.textContent = "基礎データを読み込み中...";
    await loadInitialData();

    // Phase 2: 地図・UI初期化
    overlay.textContent = "地図を初期化中...";
    initMap();
    buildSidebar();
    buildSummarySelect();
    initSearch();
    initSummaryResize();

    // Phase 3: フィルター適用 & マーカー描画
    computeActiveSet();
    updateStats();
    renderMarkers();

    // Phase 4: 都道府県データ読み込み（同時接続制限のためバッチ化）
    overlay.textContent = "都道府県データを読み込み中...";
    var LOAD_BATCH = 6;
    for (var bi = 0; bi < prefectures.length; bi += LOAD_BATCH) {
      var batch = prefectures.slice(bi, bi + LOAD_BATCH);
      await Promise.all(batch.map(function (p) { return loadPrefectureData(p.code); }));
    }

    // Phase 5: メッシュ描画（UIスレッドをブロックしないよう段階的に）
    overlay.textContent = "メッシュを描画中...";
    for (var i = 0; i < prefectures.length; i++) {
      var p = prefectures[i];
      if (!prefData[p.code].loaded) continue;
      overlay.textContent = "描画中... " + (i + 1) + "/" + prefectures.length + " " + p.name;
      // UIスレッド解放
      await new Promise(function (r) { setTimeout(r, 0); });
      try {
        renderMeshLayer(p.code);
      } catch (e) {
        console.warn("Render error for " + p.code + ":", e);
      }
    }

    // Phase 6: 集計テーブル更新
    updateSummaryTable();

  } catch (e) {
    console.error("起動エラー:", e);
    if (overlay) overlay.textContent = "エラー: " + e.message;
    return;
  }

  if (overlay) overlay.classList.add("hidden");
})();
